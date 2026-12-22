const JAMMING_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://jamming-lsy7.onrender.com",
];

const JAMMING_TAB_PATTERNS = JAMMING_ORIGINS.map((origin) => `${origin}/*`);
const SYNCED_TAB_KEY = "syncedTabId";
const SYNCED_FRAME_KEY = "syncedFrameId";

function isJammingTabUrl(url) {
  if (typeof url !== "string" || !url) return false;
  try {
    return JAMMING_ORIGINS.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

async function isFrameStillActive(tabId, frameId) {
  if (typeof tabId !== "number" || typeof frameId !== "number") return false;
  try {
    const resp = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: "JAMMING_PING_FRAME" }, { frameId }),
      new Promise((resolve) => setTimeout(() => resolve(null), 250)),
    ]);
    return Boolean(resp?.hasVideo);
  } catch {
    return false;
  }
}

function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function getSyncedTarget() {
  try {
    const data = await chrome.storage.session.get([SYNCED_TAB_KEY, SYNCED_FRAME_KEY]);
    const tabId = data?.[SYNCED_TAB_KEY];
    const frameId = data?.[SYNCED_FRAME_KEY];
    return {
      tabId: typeof tabId === "number" ? tabId : null,
      frameId: typeof frameId === "number" ? frameId : null,
    };
  } catch {
    return { tabId: null, frameId: null };
  }
}

async function setSyncedTarget(tabId, frameId = null) {
  try {
    if (typeof tabId === "number") {
      await chrome.storage.session.set({
        [SYNCED_TAB_KEY]: tabId,
        [SYNCED_FRAME_KEY]: typeof frameId === "number" ? frameId : null,
      });
    } else {
      await chrome.storage.session.remove([SYNCED_TAB_KEY, SYNCED_FRAME_KEY]);
    }
  } catch {}
}

function queryTabs(queryInfo) {
  return new Promise((resolve) => {
    try {
      const maybePromise = chrome.tabs.query(queryInfo, (tabs) => resolve(Array.isArray(tabs) ? tabs : []));
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then((tabs) => resolve(Array.isArray(tabs) ? tabs : [])).catch(() => resolve([]));
      }
    } catch {
      resolve([]);
    }
  });
}

function createTab(createProps) {
  return new Promise((resolve) => {
    try {
      const maybePromise = chrome.tabs.create(createProps, (tab) => resolve(tab || null));
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then((tab) => resolve(tab || null)).catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

async function notifyJammingTabs(msg, targetJammingTabId = null) {
  if (typeof targetJammingTabId === "number") {
    try {
      await chrome.tabs.sendMessage(targetJammingTabId, msg, { frameId: 0 });
    } catch {}
    return;
  }
  const tabs = await queryTabs({ url: JAMMING_TAB_PATTERNS });
  await Promise.all(
    tabs.map((tab) =>
      tab?.id ? chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => {}) : Promise.resolve()
    )
  );
}

let eventQueue = Promise.resolve();
function enqueueSyncTask(task) {
  const next = eventQueue.catch(() => {}).then(task);
  eventQueue = next;
  return next;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueueSyncTask(async () => {
    const target = await getSyncedTarget();
    if (target.tabId !== tabId) return;
    await setSyncedTarget(null, null);
    await notifyJammingTabs({
      type: "EXT_VIDEO_EVENT",
      action: "tab-closed",
      externalTabOpen: false,
    });
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "JAMMING_RESET_SYNC_TARGET") {
    if (!isJammingTabUrl(sender?.tab?.url)) return;
    enqueueSyncTask(async () => {
      await setSyncedTarget(null, null);
    });
    return;
  }

  if (msg.type === "JAMMING_OPEN_EXTERNAL_TAB") {
    if (!isJammingTabUrl(sender?.tab?.url)) {
      sendResponse?.({ ok: false });
      return;
    }
    const rawUrl = typeof msg.url === "string" ? msg.url.trim() : "";
    if (!isSafeHttpUrl(rawUrl)) {
      sendResponse?.({ ok: false });
      return;
    }
    enqueueSyncTask(async () => {
      const tab = await createTab({ url: rawUrl, active: true });
      if (tab?.id) {
        await setSyncedTarget(tab.id, null);
        await notifyJammingTabs({
          type: "EXT_VIDEO_EVENT",
          action: "tab-opened",
          externalTabOpen: true,
          pageUrl: tab.pendingUrl || tab.url || rawUrl,
        });
        sendResponse?.({ ok: true, tabId: tab.id });
      } else {
        sendResponse?.({ ok: false });
      }
    });
    return true;
  }

  if (msg.type === "EXT_VIDEO_EVENT") {
    const senderTabId = sender?.tab?.id;
    const senderFrameId = typeof sender?.frameId === "number" ? sender.frameId : 0;
    if (typeof senderTabId !== "number") return;

    enqueueSyncTask(async () => {
      const isSenderJammingTab = isJammingTabUrl(sender.tab?.url);
      const isJammingSubframe = isSenderJammingTab && senderFrameId > 0;
      if (isSenderJammingTab && !isJammingSubframe) {
        return;
      }

      let target = await getSyncedTarget();
      const isPassiveEvent =
        msg.action === "timeupdate" || msg.action === "ext-ready" || msg.action === "ready";

      if (msg.userInitiated === true) {
        if (target.tabId !== senderTabId || target.frameId !== senderFrameId) {
          target = { tabId: senderTabId, frameId: senderFrameId };
          await setSyncedTarget(senderTabId, senderFrameId);
        }
      } else if (target.tabId === null) {
        if (isPassiveEvent && !isJammingSubframe) {
          return;
        }
        target = { tabId: senderTabId, frameId: senderFrameId };
        await setSyncedTarget(senderTabId, senderFrameId);
      } else if (senderTabId !== target.tabId) {
        return;
      } else if (target.frameId === null) {
        target = { tabId: senderTabId, frameId: senderFrameId };
        await setSyncedTarget(senderTabId, senderFrameId);
      } else if (senderFrameId !== target.frameId) {
        if (
          (isJammingSubframe || msg.action === "ext-ready" || msg.action === "play") &&
          !(await isFrameStillActive(senderTabId, target.frameId))
        ) {
          target = { tabId: senderTabId, frameId: senderFrameId };
          await setSyncedTarget(senderTabId, senderFrameId);
        } else {
          return;
        }
      }

      const payload = {
        ...msg,
        type: "EXT_VIDEO_EVENT",
        inPageIframe: isJammingSubframe,
      };
      if (!isSenderJammingTab) {
        payload.externalTabOpen = true;
      }
      await notifyJammingTabs(payload, isSenderJammingTab ? senderTabId : null);
    });
    return;
  }

  if (msg.type === "JAMMING_REMOTE_COMMAND") {
    if (!isJammingTabUrl(sender?.tab?.url)) return;
    enqueueSyncTask(async () => {
      const senderJammingTabId =
        sender?.tab?.id && isJammingTabUrl(sender.tab?.url) ? sender.tab.id : null;
      const target = await getSyncedTarget();
      const targetTabId =
        typeof target.tabId === "number" ? target.tabId : senderJammingTabId;
      if (typeof targetTabId !== "number") return;

      if (typeof target.frameId === "number") {
        try {
          const resp = await chrome.tabs.sendMessage(targetTabId, msg, { frameId: target.frameId });
          if (resp?.handled) return;
        } catch {}
        await setSyncedTarget(targetTabId, null);
      }

      try {
        await chrome.tabs.sendMessage(targetTabId, msg);
        return;
      } catch {}

      if (typeof senderJammingTabId === "number" && senderJammingTabId !== targetTabId) {
        await setSyncedTarget(null, null);
        try {
          await chrome.tabs.sendMessage(senderJammingTabId, msg);
        } catch {}
      }
    });
  }
});