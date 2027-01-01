const {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  session,
  shell,
  webFrameMain,
} = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// Enable hardware GPU rasterization & zero-copy compositing before app ready
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-zero-copy");
app.commandLine.appendSwitch("ignore-gpu-blocklist");

const DEFAULT_JAMMING_URL = "https://cliko.cc";
const SESSION_PARTITION = "persist:jamming";
const APP_USER_MODEL_ID = "com.jamming.desktop";
const WINDOW_BG_COLOR = "#0b0d17";
const CACHE_META_FILENAME = "cache-meta.json";
const TIMEUPDATE_THROTTLE_MS = 250;
const SHOW_FALLBACK_DELAY_MS = 2500;
const MAX_LOAD_RETRIES = 3;
const LOAD_RETRY_DELAY_MS = 2500;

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
const ALLOWED_APP_ORIGINS = new Set([
  "https://cliko.cc",
  "https://www.cliko.cc",
  "https://jamming-lsy7.onrender.com",
  APP_CONFIG.origin,
]);

function isAllowedAppOrigin(origin) {
  return Boolean(origin && ALLOWED_APP_ORIGINS.has(origin));
}
const VALID_INCOMING_ACTIONS = new Set(["ext-ready", "ready", "play", "pause", "seek", "timeupdate"]);
const VALID_SYNC_COMMANDS = new Set(["play", "pause", "seek"]);

const STRICT_ORIGIN_PERMISSIONS = new Set([
  "media",
  "notifications",
  "clipboard-read",
  "clipboard-sanitized-write",
  "display-capture",
  "speaker-selection",
]);
const EMBED_ALLOWED_PERMISSIONS = new Set(["fullscreen", "mediaKeySystem"]);

const SKIP_SUBFRAME_INJECT_RE =
  /(?:googletagmanager\.com|google-analytics\.com|googlesyndication\.com|googleadservices\.com|doubleclick\.net|adservice\.google\.com|recaptcha\.net|google\.com\/recaptcha|hcaptcha\.com|challenges\.cloudflare\.com|accounts\.google\.com|apis\.google\.com|appleid\.apple\.com|github\.com\/login|facebook\.com\/plugins|connect\.facebook\.net|platform\.twitter\.com|syndication\.twitter\.com|disqus\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)/i;

const OAUTH_PATH_RE = /^\/(?:api\/)?auth\/(?:google|github|apple|spotify)(?:\/|$)/i;
const OAUTH_PROVIDER_HOST_RE =
  /(?:^|\.)(?:accounts\.google\.com|github\.com|appleid\.apple\.com|accounts\.spotify\.com)$/i;

let mainWindow = null;
let appSession = null;
let cachedVideoHookCode = null;
let activeTargetToken = null;
let isolationEnabled = true;
let ipcHandlersRegistered = false;
let eventQueue = Promise.resolve();
let loadRetryCount = 0;
let loadRetryTimer = null;
let showFallbackTimer = null;
let cacheClearInFlight = false;
let mediaWatcherProc = null;
let mediaWatcherStdoutBuffer = "";
let mediaWatcherReady = false;
let mediaWatcherRestartTimer = null;
let mediaWatcherRestartCount = 0;
let isQuitting = false;
let lastNowPlayingPayload = null;
let nowPlayingPushTimer = null;

const MAX_MEDIA_WATCHER_RESTARTS = 5;
const MEDIA_WATCHER_RESTART_DELAY_MS = 2000;
const DID_FINISH_NOW_PLAYING_DELAY_MS = 400;

const configuredSessions = new WeakSet();
const childWindows = new Set();
// token -> { token, frameKey, frame, url, dispatchKey }
const frameRegistry = new Map();
// frameKey ("processId:routingId") -> token
const tokenByFrameKey = new Map();
// frameKey -> in-flight injection promise (prevents duplicate injections)
const inFlightInjections = new Map();
// token -> last forwarded timeupdate timestamp (ms)
const lastTimeUpdateAtByToken = new Map();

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

function resolvePowerShellExecutable() {
  const fullPath = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  return fs.existsSync(fullPath) ? fullPath : "powershell.exe";
}

function getMediaWatcherScriptPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "media-watcher.ps1");
  }
  return path.join(__dirname, "media-watcher.ps1");
}

function pushNowPlayingToWindow(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send("jamming:now-playing", payload === undefined ? null : payload);
  } catch (err) {
    console.warn("[Jamming Desktop] Failed to send now-playing payload:", err.message);
  }
}

function scheduleInitialNowPlayingPush() {
  if (nowPlayingPushTimer) {
    clearTimeout(nowPlayingPushTimer);
    nowPlayingPushTimer = null;
  }
  nowPlayingPushTimer = setTimeout(() => {
    nowPlayingPushTimer = null;
    pushNowPlayingToWindow(lastNowPlayingPayload);
  }, DID_FINISH_NOW_PLAYING_DELAY_MS);
}

function formatMediaControlCommand(rawCmd) {
  if (!rawCmd || typeof rawCmd !== "object") return null;
  const action = typeof rawCmd.action === "string" ? rawCmd.action.trim().toLowerCase() : "";
  if (action === "toggle" || action === "playpause" || action === "play-pause") return "toggle";
  if (action === "play") return "play";
  if (action === "pause") return "pause";
  if (action === "next" || action === "skip-next") return "next";
  if (action === "prev" || action === "previous" || action === "skip-prev") return "prev";
  if (action === "seek") {
    const sec = Number(rawCmd.value);
    if (!Number.isFinite(sec) || sec < 0) return null;
    return `seek:${sec}`;
  }
  return null;
}

function sendMediaControlToWatcher(rawCmd) {
  const command = formatMediaControlCommand(rawCmd);
  if (!command) return;
  if (!mediaWatcherProc || !mediaWatcherProc.stdin || mediaWatcherProc.stdin.destroyed) {
    console.warn("[Jamming Desktop] Media watcher not running; dropped command:", command);
    return;
  }
  try {
    mediaWatcherProc.stdin.write(`${command}\n`, "utf8");
  } catch (err) {
    console.warn("[Jamming Desktop] Failed to write media control command:", err.message);
  }
}

function handleMediaWatcherLine(rawLine) {
  const line = String(rawLine || "").replace(/\r$/g, "").trim();
  if (!line) return;

  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    console.warn("[Jamming Desktop] Invalid JSON from media-watcher:", line.slice(0, 160));
    return;
  }

  if (parsed && typeof parsed === "object" && parsed.__ready === true) {
    mediaWatcherReady = true;
    mediaWatcherRestartCount = 0;
    console.log("[Jamming Desktop] Media watcher ready.");
    return;
  }

  if (parsed === null) {
    lastNowPlayingPayload = null;
  } else if (typeof parsed === "object") {
    lastNowPlayingPayload = {
      title: typeof parsed.title === "string" ? parsed.title : "",
      artist: typeof parsed.artist === "string" ? parsed.artist : "",
      album: typeof parsed.album === "string" ? parsed.album : "",
      app: typeof parsed.app === "string" ? parsed.app : "System Media",
      isPlaying: Boolean(parsed.isPlaying),
      position: typeof parsed.position === "number" && Number.isFinite(parsed.position) ? Math.max(0, parsed.position) : 0,
      duration: typeof parsed.duration === "number" && Number.isFinite(parsed.duration) ? Math.max(0, parsed.duration) : 0,
      cover: typeof parsed.cover === "string" ? parsed.cover : "",
      source: "desktop-gsmtc",
      sentAt: Date.now(),
    };
  } else {
    return;
  }

  pushNowPlayingToWindow(lastNowPlayingPayload);
}

function stopMediaWatcher() {
  if (mediaWatcherRestartTimer) {
    clearTimeout(mediaWatcherRestartTimer);
    mediaWatcherRestartTimer = null;
  }
  if (nowPlayingPushTimer) {
    clearTimeout(nowPlayingPushTimer);
    nowPlayingPushTimer = null;
  }
  mediaWatcherReady = false;
  mediaWatcherStdoutBuffer = "";
  const proc = mediaWatcherProc;
  mediaWatcherProc = null;
  if (!proc) return;
  try {
    if (proc.stdin && !proc.stdin.destroyed) {
      proc.stdin.end();
    }
  } catch (_) {}
  try {
    proc.kill();
  } catch (_) {}
}

function startMediaWatcher() {
  if (process.platform !== "win32" || isQuitting || mediaWatcherProc) return;

  const scriptPath = getMediaWatcherScriptPath();
  if (!fs.existsSync(scriptPath)) {
    console.error("[Jamming Desktop] media-watcher.ps1 is missing on disk at:", scriptPath);
    return;
  }

  const psExe = resolvePowerShellExecutable();
  console.log(`[Jamming Desktop] Spawning media watcher: ${psExe} -File ${scriptPath}`);
  mediaWatcherStdoutBuffer = "";
  mediaWatcherReady = false;

  let proc;
  try {
    proc = spawn(
      psExe,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }
    );
  } catch (err) {
    console.error("[Jamming Desktop] Failed to spawn media watcher:", err.message);
    return;
  }

  mediaWatcherProc = proc;

  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    mediaWatcherStdoutBuffer += chunk;
    let newlineIdx = mediaWatcherStdoutBuffer.indexOf("\n");
    while (newlineIdx !== -1) {
      const line = mediaWatcherStdoutBuffer.slice(0, newlineIdx);
      mediaWatcherStdoutBuffer = mediaWatcherStdoutBuffer.slice(newlineIdx + 1);
      handleMediaWatcherLine(line);
      newlineIdx = mediaWatcherStdoutBuffer.indexOf("\n");
    }
  });

  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk) => {
    const text = String(chunk || "").trim();
    if (text) {
      console.warn("[Jamming Desktop Media] stderr:", text);
    }
  });

  proc.on("error", (err) => {
    console.error("[Jamming Desktop Media] process error:", err.message);
  });

  proc.on("exit", (code, signal) => {
    if (mediaWatcherProc === proc) {
      mediaWatcherProc = null;
    }
    mediaWatcherReady = false;
    mediaWatcherStdoutBuffer = "";
    console.log(`[Jamming Desktop] media-watcher exited (code=${code}, signal=${signal}).`);

    if (
      !isQuitting &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mediaWatcherRestartCount < MAX_MEDIA_WATCHER_RESTARTS
    ) {
      mediaWatcherRestartCount += 1;
      mediaWatcherRestartTimer = setTimeout(() => {
        mediaWatcherRestartTimer = null;
        startMediaWatcher();
      }, MEDIA_WATCHER_RESTART_DELAY_MS);
    }
  });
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
    return isAllowedAppOrigin(new URL(senderFrame.url).origin);
  } catch {
    return false;
  }
}

function getOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : "";
  } catch {
    return "";
  }
}

function parseSafeExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function openExternalSafely(rawUrl) {
  const safeUrl = parseSafeExternalUrl(rawUrl);
  if (!safeUrl) return false;
  shell.openExternal(safeUrl).catch((err) => {
    console.warn("[Jamming Desktop] Failed to open external URL:", err.message);
  });
  return true;
}

function isOAuthPopupRequest(details) {
  const rawUrl = details?.url || "";
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (isAllowedAppOrigin(parsed.origin) && OAUTH_PATH_RE.test(parsed.pathname)) {
    return true;
  }
  const referrerOrigin = getOrigin(details?.referrer?.url || "");
  return isAllowedAppOrigin(referrerOrigin) && OAUTH_PROVIDER_HOST_RE.test(parsed.hostname);
}

function buildCleanUserAgent(rawUa) {
  return String(rawUa || "")
    .replace(/\s+Electron\/[\d.]+/gi, "")
    .replace(/\s+(?:jamming-desktop|Jamming)\/[\d.]+/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function getOrCreateAppSession() {
  if (appSession) return appSession;
  appSession = session.fromPartition(SESSION_PARTITION);
  const cleanUa = buildCleanUserAgent(appSession.getUserAgent() || app.userAgentFallback);
  if (cleanUa) {
    app.userAgentFallback = cleanUa;
    appSession.setUserAgent(cleanUa);
  }
  return appSession;
}

function getCacheMetaPath() {
  return path.join(app.getPath("userData"), CACHE_META_FILENAME);
}

async function clearCacheIfVersionChanged(targetSession) {
  const currentVersion = app.getVersion();
  const metaPath = getCacheMetaPath();
  let lastVersion = null;
  try {
    const raw = fs.readFileSync(metaPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.lastVersion === "string") {
      lastVersion = parsed.lastVersion;
    }
  } catch {
    // Missing or unreadable metadata file — treat as version mismatch
  }

  if (lastVersion === currentVersion) {
    return;
  }

  try {
    // Clear stale HTTP disk cache only on version change; cookies/localStorage stay intact
    await targetSession.clearCache();
    fs.mkdirSync(path.dirname(metaPath), { recursive: true });
    fs.writeFileSync(metaPath, JSON.stringify({ lastVersion: currentVersion }), "utf8");
    console.log(
      `[Jamming Desktop] App version changed (${lastVersion || "none"} -> ${currentVersion}); HTTP cache cleared.`
    );
  } catch (err) {
    console.warn("[Jamming Desktop] Failed to clear HTTP disk cache on version change:", err.message);
  }
}

function isAllowedMainWindowNavigation(targetUrl) {
  if (!targetUrl || typeof targetUrl !== "string") return false;
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return (
      isAllowedAppOrigin(parsed.origin) ||
      OAUTH_PROVIDER_HOST_RE.test(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function isInjectableSubframeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  if (rawUrl === "about:blank" || rawUrl === "about:srcdoc") return false;
  if (SKIP_SUBFRAME_INJECT_RE.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "blob:"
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
  lastTimeUpdateAtByToken.delete(existingToken);
  if (activeTargetToken === existingToken) {
    activeTargetToken = null;
  }
}

function pruneDeadFrames() {
  for (const [token, entry] of frameRegistry.entries()) {
    if (!isFrameAlive(entry.frame)) {
      frameRegistry.delete(token);
      lastTimeUpdateAtByToken.delete(token);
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
      id: "jamming-desktop-hook",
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
  let timer = null;
  try {
    const resp = await Promise.race([
      sendToFrame(entry, { type: "JAMMING_PING_FRAME" }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 250);
      }),
    ]);
    return Boolean(resp && resp.hasVideo);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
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
  if (inFlightInjections.has(frameKey)) return inFlightInjections.get(frameKey);

  const task = (async () => {
    const hookCode = loadVideoHookCode();
    if (!hookCode) return;

    pruneDeadFrames();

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

    const targetOrigin =
      getOrigin(mainWindow.webContents.mainFrame?.url || "") || APP_CONFIG.origin;
    const script = buildInjectedScript(hookCode, token, targetOrigin, dispatchKey);
    try {
      await frame.executeJavaScript(script, false);
      if (!isolationEnabled && tokenByFrameKey.get(frameKey) === token) {
        await sendToFrame(entry, { type: "JAMMING_SET_ISOLATION", isolated: false });
      }
    } catch {
      if (tokenByFrameKey.get(frameKey) === token) {
        unregisterFrameByKey(frameKey);
      }
    }
  })();

  inFlightInjections.set(frameKey, task);
  try {
    await task;
  } finally {
    if (inFlightInjections.get(frameKey) === task) {
      inFlightInjections.delete(frameKey);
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

function configureSession(targetSession) {
  if (!targetSession || configuredSessions.has(targetSession)) return;
  configuredSessions.add(targetSession);

  // Scope header stripping strictly to subFrame responses so images, JS, CSS, API calls, and media chunks bypass IPC
  targetSession.webRequest.onHeadersReceived(
    { urls: ["*://*/*"], types: ["subFrame"] },
    (details, callback) => {
      const activeWebContentsId =
        mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : -1;
      if (details.webContentsId !== activeWebContentsId || !details.responseHeaders) {
        callback({});
        return;
      }

      const responseHeaders = { ...details.responseHeaders };
      let modified = false;
      for (const key of Object.keys(responseHeaders)) {
        const lower = key.toLowerCase();
        if (lower === "x-frame-options" || lower === "frame-options") {
          delete responseHeaders[key];
          modified = true;
        } else if (lower === "content-security-policy") {
          const cleaned = stripFrameAncestorsDirective(responseHeaders[key]);
          if (cleaned.length > 0) {
            if (
              cleaned.length !== responseHeaders[key].length ||
              cleaned.some((val, i) => val !== responseHeaders[key][i])
            ) {
              responseHeaders[key] = cleaned;
              modified = true;
            }
          } else {
            delete responseHeaders[key];
            modified = true;
          }
        }
      }
      callback(modified ? { responseHeaders } : {});
    }
  );

  const logPermissionDenied = (handler, permission, reqOrigin, webContents, details) => {
    console.warn("[Jamming Desktop] Permission denied:", {
      handler,
      permission,
      reqOrigin,
      hasWebContents: Boolean(webContents),
      isMainFrame: details?.isMainFrame,
    });
  };

  targetSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const isMainWin = Boolean(
      !webContents ||
        (mainWindow && !mainWindow.isDestroyed() && webContents === mainWindow.webContents)
    );
    const reqOrigin = getOrigin(details?.securityOrigin || requestingOrigin || "");
    const embedOrigin = getOrigin(details?.embeddingOrigin || "");
    const isMainOrigin = reqOrigin
      ? isAllowedAppOrigin(reqOrigin)
      : Boolean(
          webContents &&
            isMainWin &&
            details?.isMainFrame !== false &&
            isAllowedAppOrigin(
              getOrigin(webContents.mainFrame?.url || webContents.getURL?.() || "")
            )
        );

    let allowed = false;
    if (STRICT_ORIGIN_PERMISSIONS.has(permission)) {
      allowed = isMainWin && isMainOrigin && (!webContents || details?.isMainFrame !== false);
    } else if (EMBED_ALLOWED_PERMISSIONS.has(permission)) {
      allowed = isMainOrigin || (isMainWin && isAllowedAppOrigin(embedOrigin));
    }

    if (!allowed) {
      logPermissionDenied("check", permission, reqOrigin, webContents, details);
    }
    return allowed;
  });

  targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const isMainWin = Boolean(
      mainWindow && !mainWindow.isDestroyed() && webContents === mainWindow.webContents
    );
    const reqOrigin = getOrigin(details?.securityOrigin || details?.requestingUrl || "");
    const mainFrameOrigin = isMainWin
      ? getOrigin(webContents.mainFrame?.url || webContents.getURL?.() || "")
      : "";
    const isMainOrigin = reqOrigin
      ? isAllowedAppOrigin(reqOrigin)
      : Boolean(isMainWin && details?.isMainFrame && isAllowedAppOrigin(mainFrameOrigin));

    let allowed = false;
    if (STRICT_ORIGIN_PERMISSIONS.has(permission)) {
      allowed = isMainWin && isMainOrigin && details?.isMainFrame !== false;
    } else if (EMBED_ALLOWED_PERMISSIONS.has(permission)) {
      allowed = isMainOrigin || (isMainWin && isAllowedAppOrigin(mainFrameOrigin));
    }

    if (!allowed) {
      logPermissionDenied("request", permission, reqOrigin, webContents, details);
    }
    callback(allowed);
  });

  targetSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const origin = getOrigin(request.securityOrigin || request.frame?.url || "");
      if (!isAllowedAppOrigin(origin)) {
        callback(null);
        return;
      }
      const sources = await desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 0, height: 0 },
      });
      if (!sources || sources.length === 0) {
        callback(null);
        return;
      }
      const preferred =
        sources.find((source) => typeof source.id === "string" && source.id.startsWith("screen:")) ||
        sources[0];
      const streamSelection = { video: preferred };
      if (request.audioRequested && process.platform === "win32") {
        streamSelection.audio = "loopback";
      }
      callback(streamSelection);
    } catch (err) {
      console.error("[Jamming Desktop] Display media capture failed:", err.message);
      callback(null);
    }
  });
}

function registerIpcHandlers() {
  if (ipcHandlersRegistered) return;
  ipcHandlersRegistered = true;

  ipcMain.on("jamming:is-allowed-origin", (event) => {
    event.returnValue = isMainFrameOriginAllowed(event);
  });

  ipcMain.on("jamming:request-now-playing", (event) => {
    if (!isMainFrameOriginAllowed(event)) return;
    pushNowPlayingToWindow(lastNowPlayingPayload);
  });

  ipcMain.on("jamming:media-control", (event, rawCmd) => {
    if (!isMainFrameOriginAllowed(event)) return;
    sendMediaControlToWatcher(rawCmd);
  });

  ipcMain.on("jamming:open-external", (event, rawUrl) => {
    if (!isMainFrameOriginAllowed(event)) return;
    openExternalSafely(rawUrl);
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
      await Promise.allSettled(
        Array.from(frameRegistry.values()).map((entry) => sendToFrame(entry, msg))
      );
    });
  });

  ipcMain.on("jamming:frame-event", (event, data) => {
    if (!isMainFrameOriginAllowed(event)) return;
    const token = typeof data?.token === "string" ? data.token : "";
    if (!token) return;
    const rawPayload = data?.payload;
    const rawAction =
      typeof rawPayload?.action === "string" ? rawPayload.action.trim().toLowerCase() : "";

    // Fast path: throttle timeupdate per token and bypass eventQueue / isFrameStillActive()
    if (rawAction === "timeupdate") {
      const entry = frameRegistry.get(token);
      if (!entry || !isFrameAlive(entry.frame)) {
        if (entry) unregisterFrameByKey(entry.frameKey);
        return;
      }
      if (!activeTargetToken) {
        activeTargetToken = token;
      } else if (token !== activeTargetToken) {
        return;
      }
      const now = Date.now();
      const lastAt = lastTimeUpdateAtByToken.get(token) || 0;
      if (now - lastAt < TIMEUPDATE_THROTTLE_MS) return;

      const sanitized = sanitizeVideoEvent(rawPayload, entry.url);
      if (!sanitized) return;
      lastTimeUpdateAtByToken.set(token, now);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("jamming:video-event", sanitized);
      }
      return;
    }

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
  const candidate = app.isPackaged
    ? path.join(process.resourcesPath, "assets", "icon-512.png")
    : path.join(__dirname, "..", "frontend", "img", "icon-512.png");
  return fs.existsSync(candidate) ? candidate : undefined;
}

function resetFrameState() {
  frameRegistry.clear();
  tokenByFrameKey.clear();
  inFlightInjections.clear();
  lastTimeUpdateAtByToken.clear();
  activeTargetToken = null;
}

function clearWindowTimers() {
  if (showFallbackTimer) {
    clearTimeout(showFallbackTimer);
    showFallbackTimer = null;
  }
  if (loadRetryTimer) {
    clearTimeout(loadRetryTimer);
    loadRetryTimer = null;
  }
}

function closeChildWindows() {
  for (const child of childWindows) {
    if (child && !child.isDestroyed()) {
      child.close();
    }
  }
  childWindows.clear();
}

function createMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    return;
  }

  clearWindowTimers();
  loadRetryCount = 0;

  const ses = getOrCreateAppSession();
  configureSession(ses);

  const iconPath = getWindowIconPath();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    backgroundColor: WINDOW_BG_COLOR,
    autoHideMenuBar: true,
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      partition: SESSION_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: [`--jamming-origin=${APP_CONFIG.origin}`],
    },
  });

  const showMainWindow = () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  };

  mainWindow.once("ready-to-show", showMainWindow);
  showFallbackTimer = setTimeout(showMainWindow, SHOW_FALLBACK_DELAY_MS);

  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat) return;
    const key = String(input.key || "").toLowerCase();
    const hasCtrl = Boolean(input.control || input.meta);

    if (hasCtrl && input.shift && !input.alt && key === "r") {
      event.preventDefault();
      if (cacheClearInFlight) return;
      cacheClearInFlight = true;
      ses
        .clearCache()
        .catch((err) => {
          console.warn("[Jamming Desktop] Failed to clear HTTP disk cache:", err.message);
        })
        .finally(() => {
          cacheClearInFlight = false;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.reloadIgnoringCache();
          }
        });
      return;
    }

    if (
      (hasCtrl && input.shift && !input.alt && key === "i") ||
      (!hasCtrl && !input.shift && !input.alt && key === "f12")
    ) {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.toggleDevTools();
      }
    }
  });

  // Allow OAuth popups in a clean child BrowserWindow sharing persist:jamming;
  // route Jamming-initiated external links to the default browser; deny third-party ad popups.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isOAuthPopupRequest(details)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          parent: mainWindow,
          modal: false,
          autoHideMenuBar: true,
          backgroundColor: WINDOW_BG_COLOR,
          ...(iconPath ? { icon: iconPath } : {}),
          webPreferences: {
            session: ses,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }

    const referrerOrigin = getOrigin(details?.referrer?.url || "");
    if (isAllowedAppOrigin(referrerOrigin)) {
      openExternalSafely(details?.url || "");
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("did-create-window", (childWindow) => {
    childWindows.add(childWindow);
    childWindow.setMenuBarVisibility(false);

    childWindow.webContents.setWindowOpenHandler(({ url }) => {
      openExternalSafely(url);
      return { action: "deny" };
    });

    childWindow.webContents.on("will-navigate", (event, targetUrl) => {
      if (!parseSafeExternalUrl(targetUrl)) {
        event.preventDefault();
      }
    });

    childWindow.on("closed", () => {
      childWindows.delete(childWindow);
    });
  });

  // Prevent top-level redirects away from Jamming except OAuth providers, while allowing subframe navigations
  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    if (!isAllowedMainWindowNavigation(targetUrl)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on("did-finish-load", () => {
    loadRetryCount = 0;
    if (loadRetryTimer) {
      clearTimeout(loadRetryTimer);
      loadRetryTimer = null;
    }
    scheduleInitialNowPlayingPush();
  });

  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED
    console.warn(`[Jamming Desktop] Main frame load failed (${errorCode}): ${errorDescription} [${validatedUrl}]`);
    if (loadRetryCount >= MAX_LOAD_RETRIES || loadRetryTimer) return;
    loadRetryCount += 1;
    const attempt = loadRetryCount;
    console.log(
      `[Jamming Desktop] Retrying ${APP_CONFIG.url} in ${LOAD_RETRY_DELAY_MS}ms (attempt ${attempt}/${MAX_LOAD_RETRIES})...`
    );
    loadRetryTimer = setTimeout(() => {
      loadRetryTimer = null;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(APP_CONFIG.url);
      }
    }, LOAD_RETRY_DELAY_MS);
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error(`[Jamming Desktop] Renderer process exited (${details.reason}, exitCode=${details.exitCode})`);
  });

  // Inject Extension/video-hook.js into eligible subframes (including nested cross-origin iframes)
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
        resetFrameState();
        // Keep main-process isolation state aligned with frontend default on reload
        isolationEnabled = true;
        return;
      }
      const frameKey = `${frameProcessId}:${frameRoutingId}`;
      inFlightInjections.delete(frameKey);
      unregisterFrameByKey(frameKey);
    }
  );

  mainWindow.on("closed", () => {
    clearWindowTimers();
    loadRetryCount = 0;
    closeChildWindows();
    resetFrameState();
    stopMediaWatcher();
    mainWindow = null;
  });

  mainWindow.loadURL(APP_CONFIG.url);
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on("before-quit", () => {
    isQuitting = true;
    stopMediaWatcher();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.whenReady().then(async () => {
    if (process.platform === "win32") {
      app.setAppUserModelId(APP_USER_MODEL_ID);
    }

    app.once("gpu-info-update", () => {
      try {
        const gpuStatus = app.getGPUFeatureStatus();
        console.log(
          `[Jamming Desktop] GPU status — compositing: ${gpuStatus.gpu_compositing}, rasterization: ${gpuStatus.rasterization}`
        );
      } catch (err) {
        console.warn("[Jamming Desktop] Unable to query GPU feature status:", err.message);
      }
    });

    const ses = getOrCreateAppSession();
    await clearCacheIfVersionChanged(ses);

    configureSession(ses);
    registerIpcHandlers();
    createMainWindow();
    startMediaWatcher();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
        startMediaWatcher();
      }
    });
  });
}
