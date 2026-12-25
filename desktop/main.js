const { app, BrowserWindow, ipcMain, session, webFrameMain } = require("electron");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DEFAULT_JAMMING_URL = "https://jamming-lsy7.onrender.com";

function resolveAppConfig() {
  const raw = typeof process.env.JAMMING_URL === "string" ? process.env.JAMMING_URL.trim() : "";
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return { url: parsed.toString(), origin: parsed.origin };
      }
      console.warn(`[Jamming Desktop] Ignoring non-HTTP(S) JAMMING_URL "${raw}", using default.`);
    } catch {
      console.warn(`[Jamming Desktop] Ignoring invalid JAMMING_URL "${raw}", using default.`);
    }
  }
  const fallback = new URL(DEFAULT_JAMMING_URL);
  return { url: fallback.toString(), origin: fallback.origin };
}

const APP_CONFIG = resolveAppConfig();
const VALID_INCOMING_ACTIONS = new Set(["ext-ready", "ready", "play", "pause", "seek", "timeupdate"]);
const VALID_SYNC_COMMANDS = new Set(["play", "pause", "seek"]);

let mainWindow = null;
let cachedVideoHookCode = null;
let activeTargetToken = null;
let isolationEnabled = true;
let headerStripperInstalled = false;
let eventQueue = Promise.resolve();

// token -> { token, frameKey, frame, url, dispatchKey }
const frameRegistry = new Map();
// frameKey ("processId:routingId") -> token
const tokenByFrameKey = new Map();

function enqueueSyncTask(task) {
  const next = eventQueue.catch(() => {}).then(task);
  eventQueue = next;
  return next;
}

function getVideoHookPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "Extension", "video-hook.js");
  }
  return path.join(__dirname, "..", "Extension", "video-hook.js");
}

function loadVideoHookCode() {
  if (cachedVideoHookCode !== null) return cachedVideoHookCode;
  try {
    cachedVideoHookCode = fs.readFileSync(getVideoHookPath(), "utf8");
  } catch (err) {
    console.error("[Jamming Desktop] Failed to read Extension/video-hook.js:", err.message);
    return null;
  }
  return cachedVideoHookCode;
}

function isFrameAlive(frame) {
  if (!frame) return false;
  try {
    if (typeof frame.isDestroyed === "function" && frame.isDestroyed()) return false;
    if (frame.detached === true) return false;
    return true;
  } catch {
    return false;
  }
}

function isMainFrameOriginAllowed(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  const senderFrame = event.senderFrame;
  if (!isFrameAlive(senderFrame) || senderFrame !== mainWindow.webContents.mainFrame) return false;
  try {
    return new URL(senderFrame.url).origin === APP_CONFIG.origin;
  } catch {
    return false;
  }
}

function isInjectableSubframeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  if (rawUrl === "about:blank" || rawUrl === "about:srcdoc") return true;
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "blob:" ||
      parsed.protocol === "data:"
    );
  } catch {
    return false;
  }
}

function unregisterFrameByKey(frameKey) {
  const existingToken = tokenByFrameKey.get(frameKey);
  if (!existingToken) return;
  tokenByFrameKey.delete(frameKey);
  frameRegistry.delete(existingToken);
  if (activeTargetToken === existingToken) {
    activeTargetToken = null;
  }
}

function pruneDeadFrames() {
  for (const [token, entry] of frameRegistry.entries()) {
    if (!isFrameAlive(entry.frame)) {
      frameRegistry.delete(token);
      if (tokenByFrameKey.get(entry.frameKey) === token) {
        tokenByFrameKey.delete(entry.frameKey);
      }
      if (activeTargetToken === token) {
        activeTargetToken = null;
      }
    }
  }
}

function buildInjectedScript(hookCode, token, targetOrigin, dispatchKey) {
  const configJson = JSON.stringify({ token, targetOrigin, dispatchKey });
  return `(() => {
  const __cfg = ${configJson};
  if (Object.prototype.hasOwnProperty.call(window, __cfg.dispatchKey)) return false;
  const __listeners = [];
  const __dispatch = (msg) => {
    let reply = null;
    for (const fn of __listeners) {
      try {
        fn(msg, {}, (resp) => { reply = resp; });
      } catch (_) {}
    }
    return reply;
  };
  try {
    Object.defineProperty(window, __cfg.dispatchKey, {
      value: __dispatch,
      enumerable: false,
      configurable: true,
      writable: false,
    });
  } catch (_) {
    return false;
  }
  const __sendToTop = (msg) => {
    try {
      if (window.top && window.top !== window && __cfg.targetOrigin) {
        window.top.postMessage(
          {
            source: "__JAMMING_DESKTOP_HOOK__",
            token: __cfg.token,
            payload: msg,
          },
          __cfg.targetOrigin
        );
      }
    } catch (_) {}
    return Promise.resolve();
  };
  const chrome = {
    runtime: {
      sendMessage: __sendToTop,
      onMessage: {
        addListener: (fn) => {
          if (typeof fn === "function") __listeners.push(fn);
        },
        removeListener: (fn) => {
          const idx = __listeners.indexOf(fn);
          if (idx >= 0) __listeners.splice(idx, 1);
        },
      },
    },
  };
  ${hookCode}
  return true;
})();`;
}

async function sendToFrame(entry, message) {
  if (!entry || !isFrameAlive(entry.frame)) return null;
  const code = `(() => {
    const fn = window[${JSON.stringify(entry.dispatchKey)}];
    return typeof fn === "function" ? fn(${JSON.stringify(message)}) : null;
  })();`;
  try {
    return await entry.frame.executeJavaScript(code, false);
  } catch {
    return null;
  }
}

async function isFrameStillActive(entry) {
  if (!entry || !isFrameAlive(entry.frame)) return false;
  try {
    const resp = await Promise.race([
      sendToFrame(entry, { type: "JAMMING_PING_FRAME" }),
      new Promise((resolve) => setTimeout(() => resolve(null), 250)),
    ]);
    return Boolean(resp && resp.hasVideo);
  } catch {
    return false;
  }
}

async function injectVideoHookIntoFrame(frame) {
  if (!isFrameAlive(frame) || !mainWindow || mainWindow.isDestroyed()) return;
  if (frame === mainWindow.webContents.mainFrame) return;

  let frameUrl = "";
  let frameKey = "";
  try {
    frameUrl = frame.url || "";
    frameKey = `${frame.processId}:${frame.routingId}`;
  } catch {
    return;
  }
  if (!isInjectableSubframeUrl(frameUrl)) return;

  const hookCode = loadVideoHookCode();
  if (!hookCode) return;

  const existingToken = tokenByFrameKey.get(frameKey);
  if (existingToken) {
    const existing = frameRegistry.get(existingToken);
    if (existing && existing.url === frameUrl && isFrameAlive(existing.frame)) {
      const alive = await sendToFrame(existing, { type: "JAMMING_PING_FRAME" });
      if (alive !== null) return;
    }
    unregisterFrameByKey(frameKey);
  }

  if (!isFrameAlive(frame)) return;

  const token = crypto.randomBytes(16).toString("hex");
  const dispatchKey = `__jmg_rx_${crypto.randomBytes(16).toString("hex")}`;
  const entry = { token, frameKey, frame, url: frameUrl, dispatchKey };

  frameRegistry.set(token, entry);
  tokenByFrameKey.set(frameKey, token);

  const script = buildInjectedScript(hookCode, token, APP_CONFIG.origin, dispatchKey);
  try {
    await frame.executeJavaScript(script, false);
    if (!isolationEnabled) {
      await sendToFrame(entry, { type: "JAMMING_SET_ISOLATION", isolated: false });
    }
  } catch {
    if (tokenByFrameKey.get(frameKey) === token) {
      unregisterFrameByKey(frameKey);
    }
  }
}

function sanitizeVideoEvent(rawPayload, fallbackUrl) {
  if (!rawPayload || typeof rawPayload !== "object") return null;
  if (rawPayload.type !== "EXT_VIDEO_EVENT") return null;
  const action = typeof rawPayload.action === "string" ? rawPayload.action.trim().toLowerCase() : "";
  if (!VALID_INCOMING_ACTIONS.has(action)) return null;

  const currentTime =
    typeof rawPayload.currentTime === "number" &&
    Number.isFinite(rawPayload.currentTime) &&
    rawPayload.currentTime >= 0
      ? rawPayload.currentTime
      : 0;
  const duration =
    typeof rawPayload.duration === "number" &&
    Number.isFinite(rawPayload.duration) &&
    rawPayload.duration >= 0
      ? rawPayload.duration
      : 0;
  const pageUrl =
    typeof rawPayload.pageUrl === "string" ? rawPayload.pageUrl.slice(0, 2048) : fallbackUrl || "";

  const sanitized = {
    action,
    currentTime,
    duration,
    paused: Boolean(rawPayload.paused),
    pageUrl,
    inPageIframe: true,
  };
  if (rawPayload.userInitiated === true) {
    sanitized.userInitiated = true;
  }
  return sanitized;
}

function stripFrameAncestorsDirective(values) {
  if (!Array.isArray(values)) return values;
  return values
    .map((policy) =>
      String(policy)
        .split(";")
        .map((dir) => dir.trim())
        .filter((dir) => dir && !/^frame-ancestors\b/i.test(dir))
        .join("; ")
    )
    .filter(Boolean);
}

function installSubframeHeaderStripper(targetSession) {
  if (headerStripperInstalled) return;
  headerStripperInstalled = true;
  targetSession.webRequest.onHeadersReceived({ urls: ["*://*/*"] }, (details, callback) => {
    const activeWebContentsId =
      mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : -1;
    if (details.resourceType !== "subFrame" || details.webContentsId !== activeWebContentsId) {
      callback({ cancel: false, responseHeaders: details.responseHeaders });
      return;
    }

    const responseHeaders = details.responseHeaders ? { ...details.responseHeaders } : undefined;
    if (responseHeaders) {
      for (const key of Object.keys(responseHeaders)) {
        const lower = key.toLowerCase();
        if (lower === "x-frame-options" || lower === "frame-options") {
          delete responseHeaders[key];
        } else if (lower === "content-security-policy") {
          const cleaned = stripFrameAncestorsDirective(responseHeaders[key]);
          if (cleaned.length > 0) {
            responseHeaders[key] = cleaned;
          } else {
            delete responseHeaders[key];
          }
        }
      }
    }
    callback({ cancel: false, responseHeaders });
  });
}

function registerIpcHandlers() {
  ipcMain.on("jamming:is-allowed-origin", (event) => {
    event.returnValue = isMainFrameOriginAllowed(event);
  });

  ipcMain.on("jamming:reset-sync-target", (event) => {
    if (!isMainFrameOriginAllowed(event)) return;
    enqueueSyncTask(async () => {
      activeTargetToken = null;
    });
  });

  ipcMain.on("jamming:set-isolation", (event, rawIsolated) => {
    if (!isMainFrameOriginAllowed(event)) return;
    isolationEnabled = rawIsolated !== false;
    const msg = { type: "JAMMING_SET_ISOLATION", isolated: isolationEnabled };
    enqueueSyncTask(async () => {
      pruneDeadFrames();
      for (const entry of frameRegistry.values()) {
        await sendToFrame(entry, msg);
      }
    });
  });

  ipcMain.on("jamming:frame-event", (event, data) => {
    if (!isMainFrameOriginAllowed(event)) return;
    const token = typeof data?.token === "string" ? data.token : "";
    if (!token) return;
    const rawPayload = data?.payload;

    enqueueSyncTask(async () => {
      pruneDeadFrames();
      const entry = frameRegistry.get(token);
      if (!entry || !isFrameAlive(entry.frame)) return;

      const sanitized = sanitizeVideoEvent(rawPayload, entry.url);
      if (!sanitized) return;

      if (sanitized.userInitiated === true) {
        activeTargetToken = token;
      } else if (!activeTargetToken) {
        activeTargetToken = token;
      } else if (token !== activeTargetToken) {
        if (sanitized.action === "ext-ready" || sanitized.action === "play") {
          const activeEntry = frameRegistry.get(activeTargetToken);
          const stillActive = activeEntry ? await isFrameStillActive(activeEntry) : false;
          if (!stillActive) {
            activeTargetToken = token;
          } else {
            return;
          }
        } else {
          return;
        }
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("jamming:video-event", sanitized);
      }
    });
  });

  ipcMain.on("jamming:sync-command", (event, rawCmd) => {
    if (!isMainFrameOriginAllowed(event)) return;
    const action = typeof rawCmd?.action === "string" ? rawCmd.action.trim().toLowerCase() : "";
    if (!VALID_SYNC_COMMANDS.has(action)) return;

    const hasValidTime =
      typeof rawCmd?.currentTime === "number" &&
      Number.isFinite(rawCmd.currentTime) &&
      rawCmd.currentTime >= 0;
    const msg = {
      type: "JAMMING_REMOTE_COMMAND",
      action,
      ...(hasValidTime ? { currentTime: rawCmd.currentTime } : {}),
    };

    enqueueSyncTask(async () => {
      pruneDeadFrames();
      const triedTokens = new Set();

      if (activeTargetToken && frameRegistry.has(activeTargetToken)) {
        triedTokens.add(activeTargetToken);
        const activeEntry = frameRegistry.get(activeTargetToken);
        const resp = await sendToFrame(activeEntry, msg);
        if (resp && resp.handled) return;
        activeTargetToken = null;
      }

      for (const [token, entry] of frameRegistry.entries()) {
        if (triedTokens.has(token)) continue;
        const resp = await sendToFrame(entry, msg);
        if (resp && resp.handled) {
          activeTargetToken = token;
          return;
        }
      }
    });
  });
}

function getWindowIconPath() {
  const candidate = path.join(__dirname, "..", "frontend", "img", "icon-512.png");
  return fs.existsSync(candidate) ? candidate : undefined;
}

function createMainWindow() {
  const iconPath = getWindowIconPath();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#10162f",
    autoHideMenuBar: true,
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  // Block popup ads and redirect tabs from third-party streaming embeds
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  // Prevent top-level redirects away from Jamming while allowing subframe navigations
  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    try {
      if (new URL(targetUrl).origin !== APP_CONFIG.origin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  // Mirror Extension/rules.json so sites like hdplay4u.tv can render inside iframes
  installSubframeHeaderStripper(session.defaultSession);

  // Inject Extension/video-hook.js into all subframes (including nested cross-origin iframes)
  mainWindow.webContents.on(
    "did-frame-finish-load",
    (_event, isMainFrame, frameProcessId, frameRoutingId) => {
      if (isMainFrame) return;
      const frame = webFrameMain.fromId(frameProcessId, frameRoutingId);
      if (frame) {
        injectVideoHookIntoFrame(frame);
      }
    }
  );

  mainWindow.webContents.on(
    "did-frame-navigate",
    (_event, _url, _httpResponseCode, _httpStatusText, isMainFrame, frameProcessId, frameRoutingId) => {
      if (isMainFrame) {
        frameRegistry.clear();
        tokenByFrameKey.clear();
        activeTargetToken = null;
        return;
      }
      unregisterFrameByKey(`${frameProcessId}:${frameRoutingId}`);
    }
  );

  mainWindow.on("closed", () => {
    frameRegistry.clear();
    tokenByFrameKey.clear();
    activeTargetToken = null;
    mainWindow = null;
  });

  mainWindow.loadURL(APP_CONFIG.url);
}

app.whenReady().then(() => {
  loadVideoHookCode();
  registerIpcHandlers();
  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
