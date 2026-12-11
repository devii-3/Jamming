(() => {
  function postToApp(payload) {
    window.postMessage(
      {
        source: "JAMMING_SYNC_EXT",
        ...payload,
      },
      window.location.origin
    );
  }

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
    }
  });

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    if (event.data?.source === "JAMMING_APP_PING") {
      postToApp({ action: "pong", extensionActive: true });
      return;
    }
    if (event.data?.source === "JAMMING_RESET_SYNC_TAB") {
      chrome.runtime.sendMessage({ type: "JAMMING_RESET_SYNC_TARGET" }).catch(() => {});
      return;
    }
    if (event.data?.source === "JAMMING_APP_SYNC") {
      chrome.runtime
        .sendMessage({
          type: "JAMMING_REMOTE_COMMAND",
          action: event.data.action,
          currentTime: event.data.currentTime,
        })
        .catch(() => {});
      return;
    }
    if (event.data?.source === "JAMMING_OPEN_TAB") {
      const url = typeof event.data.url === "string" ? event.data.url.trim() : "";
      if (!url) return;
      postToApp({ action: "tab-opening", externalTabOpen: true, pageUrl: url });
      try {
        Promise.resolve(
          chrome.runtime.sendMessage({
            type: "JAMMING_OPEN_EXTERNAL_TAB",
            url,
          })
        )
          .then((resp) => {
            if (resp?.ok) {
              postToApp({ action: "tab-opened", externalTabOpen: true, pageUrl: url });
            }
          })
          .catch(() => {});
      } catch (_) {}
    }
  });

  postToApp({ action: "pong", extensionActive: true });

  window.addEventListener("message", (event) => {
    if (event.origin === window.location.origin && event.data?.source === "JAMMING_EXT_PING") {
      postToApp({ action: "pong", extensionActive: true });
    }
  });
})();