const { contextBridge, ipcRenderer } = require("electron");

const HOOK_MESSAGE_SOURCE = "__JAMMING_DESKTOP_HOOK__";

if (process.isMainFrame && ipcRenderer.sendSync("jamming:is-allowed-origin") === true) {
  const requestNowPlaying = () => {
    ipcRenderer.send("jamming:request-now-playing");
  };

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;

    if (
      data.source === HOOK_MESSAGE_SOURCE &&
      typeof data.token === "string" &&
      data.payload &&
      typeof data.payload === "object"
    ) {
      ipcRenderer.send("jamming:frame-event", {
        token: data.token,
        payload: data.payload,
      });
      return;
    }

    if (event.source !== window) return;

    if (data.type === "JAMMING_MEDIA_CONTROL" && data.internal !== true) {
      if (data.source && data.source !== "desktop-gsmtc") return;
      ipcRenderer.send("jamming:media-control", {
        action: data.action,
        value: data.value,
        app: data.app,
        sourceId: data.sourceId,
        source: data.source || "desktop-gsmtc",
      });
      return;
    }

    if (data.type === "JAMMING_REQUEST_NOW_PLAYING") {
      requestNowPlaying();
    }
  });

  ipcRenderer.on("jamming:now-playing", (_event, payload) => {
    try {
      window.postMessage(
        {
          type: "JAMMING_NOW_PLAYING",
          source: "desktop-gsmtc",
          payload: payload ?? null,
        },
        window.location.origin
      );
    } catch (_) {}
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", requestNowPlaying, { once: true });
  } else {
    requestNowPlaying();
  }
  window.addEventListener("load", requestNowPlaying, { once: true });

  const videoEventListeners = new Set();

  ipcRenderer.on("jamming:video-event", (_event, payload) => {
    if (!payload || typeof payload !== "object") return;
    for (const listener of videoEventListeners) {
      try {
        listener(payload);
      } catch (_) {}
    }
  });

  contextBridge.exposeInMainWorld("JammingNativeBridge", {
    isDesktopApp: true,
    sendSyncCommand: (command) => {
      if (!command || typeof command !== "object") return;
      ipcRenderer.send("jamming:sync-command", {
        action: command.action,
        currentTime: command.currentTime,
      });
    },
    resetSyncTarget: () => {
      ipcRenderer.send("jamming:reset-sync-target");
    },
    setIsolation: (isolated) => {
      ipcRenderer.send("jamming:set-isolation", Boolean(isolated));
    },
    onVideoEvent: (callback) => {
      if (typeof callback !== "function") return () => {};
      videoEventListeners.add(callback);
      return () => {
        videoEventListeners.delete(callback);
      };
    },
  });
}
