(() => {
  if (window.__jammingBridgeLoaded) return;
  const host = (window.location.hostname || "").toLowerCase();
  if (
    host !== "cliko.cc" &&
    host !== "www.cliko.cc" &&
    host !== "jamming-lsy7.onrender.com" &&
    host !== "localhost" &&
    host !== "127.0.0.1" &&
    !document.getElementById("hub-now-playing-pill")
  ) {
    return;
  }
  window.__jammingBridgeLoaded = true;

  const targetOrigin =
    window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : "*";

  function safeSendMessage(message, onResponse) {
    try {
      if (!chrome?.runtime?.id) return;
      Promise.resolve(chrome.runtime.sendMessage(message))
        .then((resp) => {
          if (typeof onResponse === "function") onResponse(resp);
        })
        .catch(() => {});
    } catch (_) {
      // Extension context was reloaded or invalidated; ignore cleanly
    }
  }

  function postToApp(payload) {
    try {
      window.postMessage(
        {
          source: "JAMMING_SYNC_EXT",
          ...payload,
        },
        targetOrigin
      );
    } catch (_) {}
  }

  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.type === "EXT_VIDEO_EVENT") {
        postToApp({
          action: msg.action,
          currentTime: msg.currentTime,
          duration: msg.duration,
          paused: msg.paused,
          pageUrl: msg.pageUrl,
          externalTabOpen: msg.externalTabOpen,
          inPageIframe: msg.inPageIframe,
          userInitiated: msg.userInitiated,
        });
        return;
      }
      if (msg?.type === "JAMMING_NOW_PLAYING") {
        try {
          window.postMessage(
            {
              type: "JAMMING_NOW_PLAYING",
              payload: msg.payload ?? null,
            },
            targetOrigin
          );
        } catch (_) {}
        return;
      }
      if (msg?.type === "JAMMING_ACTIVITY_UPDATE") {
        try {
          window.postMessage(
            {
              type: "JAMMING_ACTIVITY_UPDATE",
              payload: msg.payload ?? null,
            },
            targetOrigin
          );
        } catch (_) {}
      }
    });
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;

    if (event.source === window && event.data?.type === "JAMMING_MEDIA_CONTROL") {
      if (event.data.internal === true) return;
      safeSendMessage({
        type: "JAMMING_MEDIA_CONTROL",
        action: event.data.action,
        value: event.data.value,
        sourceId: event.data.sourceId,
        app: event.data.app,
      });
      return;
    }

    if (event.source === window && event.data?.type === "JAMMING_REQUEST_NOW_PLAYING") {
      safeSendMessage({ type: "JAMMING_REQUEST_NOW_PLAYING" });
      return;
    }

    if (
      event.data?.source === "JAMMING_APP_PING" ||
      event.data?.source === "JAMMING_EXT_PING"
    ) {
      postToApp({ action: "pong", extensionActive: true });
      return;
    }

    if (event.data?.source === "JAMMING_RESET_SYNC_TAB") {
      safeSendMessage({ type: "JAMMING_RESET_SYNC_TARGET" });
      return;
    }

    if (event.data?.source === "JAMMING_SET_ISOLATION") {
      safeSendMessage({
        type: "JAMMING_SET_ISOLATION",
        isolated: event.data.isolated !== false,
      });
      return;
    }

    if (event.data?.source === "JAMMING_APP_SYNC") {
      safeSendMessage({
        type: "JAMMING_REMOTE_COMMAND",
        action: event.data.action,
        currentTime: event.data.currentTime,
      });
      return;
    }

    if (event.data?.source === "JAMMING_OPEN_TAB") {
      const url = typeof event.data.url === "string" ? event.data.url.trim() : "";
      if (!url) return;
      postToApp({ action: "tab-opening", externalTabOpen: true, pageUrl: url });
      safeSendMessage({ type: "JAMMING_OPEN_EXTERNAL_TAB", url });
    }
  });

  postToApp({ action: "pong", extensionActive: true });
  safeSendMessage({ type: "JAMMING_REQUEST_NOW_PLAYING" });
})();