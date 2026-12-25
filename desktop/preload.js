const { contextBridge, ipcRenderer } = require("electron");

const HOOK_MESSAGE_SOURCE = "__JAMMING_DESKTOP_HOOK__";

if (process.isMainFrame && ipcRenderer.sendSync("jamming:is-allowed-origin") === true) {
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (
      !data ||
      typeof data !== "object" ||
      data.source !== HOOK_MESSAGE_SOURCE ||
      typeof data.token !== "string" ||
      !data.payload ||
      typeof data.payload !== "object"
    ) {
      return;
    }
    ipcRenderer.send("jamming:frame-event", {
      token: data.token,
      payload: data.payload,
    });
  });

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
