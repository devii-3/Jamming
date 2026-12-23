(() => {
  const isJammingOrigin =
    window.location.origin === "http://localhost:3000" ||
    window.location.origin === "http://127.0.0.1:3000" ||
    window.location.origin === "https://jamming-lsy7.onrender.com";
  if (window.self === window.top && isJammingOrigin) return;

  let suppressUntil = 0;
  let pendingRemoteSeek = null;
  let lastUserGestureAt = -Infinity;
  const hookedVideos = new WeakSet();
  const readySentVideos = new WeakSet();
  const observedRoots = new WeakSet();

  const markUserGesture = (e) => {
    if (e && e.isTrusted === false) return;
    lastUserGestureAt = performance.now();
  };
  window.addEventListener("pointerdown", markUserGesture, true);
  window.addEventListener("pointerup", markUserGesture, true);
  window.addEventListener("keydown", markUserGesture, true);

  function isEligibleVideo(video) {
    if (!video) return false;
    if (typeof video.getBoundingClientRect === "function") {
      const rect = video.getBoundingClientRect();
      if (rect && (rect.width < 150 || rect.height < 100)) {
        return false;
      }
    }
    return true;
  }

  function observeRoot(root) {
    if (!root || observedRoots.has(root)) return;
    observedRoots.add(root);
    let scanTimer = null;
    try {
      new MutationObserver((mutations) => {
        if (!mutations.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
        if (scanTimer) return;
        scanTimer = setTimeout(() => {
          scanTimer = null;
          scanVideos(root);
        }, 80);
      }).observe(root, {
        childList: true,
        subtree: true,
      });
    } catch (_) {}
  }

  function collectAllVideos(root, result = []) {
    if (!root || typeof root.querySelectorAll !== "function") return result;
    root.querySelectorAll("video").forEach((v) => result.push(v));
    root.querySelectorAll("*").forEach((el) => {
      if (el.shadowRoot) {
        observeRoot(el.shadowRoot);
        collectAllVideos(el.shadowRoot, result);
      }
    });
    return result;
  }

  function hasMediaSource(video) {
    return Boolean(
      video &&
        (video.readyState >= 1 ||
          video.currentSrc ||
          video.src ||
          video.srcObject ||
          video.querySelector?.("source[src]"))
    );
  }

  function getPrimaryVideo() {
    const videos = collectAllVideos(document).filter(
      (v) => hasMediaSource(v) && isEligibleVideo(v)
    );
    if (!videos.length) return null;
    return videos.sort((a, b) => {
      const ra = typeof a.getBoundingClientRect === "function" ? a.getBoundingClientRect() : null;
      const rb = typeof b.getBoundingClientRect === "function" ? b.getBoundingClientRect() : null;
      const areaA = ra ? ra.width * ra.height : (a.clientWidth || 0) * (a.clientHeight || 0);
      const areaB = rb ? rb.width * rb.height : (b.clientWidth || 0) * (b.clientHeight || 0);
      return areaB - areaA;
    })[0];
  }

  function isPrimaryOrSingleVideo(video) {
    if (!isEligibleVideo(video)) return false;
    const allEligible = collectAllVideos(document).filter(isEligibleVideo);
    if (allEligible.length <= 1) return true;
    const primary = getPrimaryVideo();
    return !primary || primary === video;
  }

  function sendEvent(action, video, bypassSuppress = false) {
    if (!isPrimaryOrSingleVideo(video)) return;
    const now = performance.now();
    if (!bypassSuppress) {
      if (now < suppressUntil) return;
      if (
        action === "seek" &&
        pendingRemoteSeek &&
        now < pendingRemoteSeek.expiresAt &&
        Math.abs((video.currentTime || 0) - pendingRemoteSeek.target) <= 1.2
      ) {
        pendingRemoteSeek = null;
        return;
      }
    }
    const userInitiated =
      !bypassSuppress &&
      (action === "play" || action === "pause" || action === "seek") &&
      now - lastUserGestureAt <= 2500;

    chrome.runtime
      .sendMessage({
        type: "EXT_VIDEO_EVENT",
        action,
        currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        paused: Boolean(video.paused),
        pageUrl: window.location.href,
        ...(userInitiated ? { userInitiated: true } : {}),
      })
      .catch(() => {});
  }

  function emitReadyOnce(video) {
    if (!video || readySentVideos.has(video) || !isEligibleVideo(video)) return;
    if (!hasMediaSource(video)) return;
    readySentVideos.add(video);
    sendEvent("ext-ready", video, true);
  }

  function attachToVideo(video) {
    if (!video || hookedVideos.has(video)) return;
    hookedVideos.add(video);

    let lastTimeUpdateAt = 0;
    let seekDebounceTimer = null;
    video.addEventListener("loadedmetadata", () => emitReadyOnce(video));
    video.addEventListener("play", () => {
      emitReadyOnce(video);
      sendEvent("play", video);
    });
    video.addEventListener("pause", () => {
      if (video.seeking || video.ended || video.readyState < 3) return;
      emitReadyOnce(video);
      sendEvent("pause", video);
    });
    video.addEventListener("seeked", () => {
      clearTimeout(seekDebounceTimer);
      seekDebounceTimer = setTimeout(() => {
        emitReadyOnce(video);
        sendEvent("seek", video);
      }, 150);
    });
    video.addEventListener("timeupdate", () => {
      emitReadyOnce(video);
      const now = performance.now();
      if (now - lastTimeUpdateAt < 1000) return;
      lastTimeUpdateAt = now;
      sendEvent("timeupdate", video, true);
    });

    emitReadyOnce(video);
  }

  function scanVideos(root = document) {
    collectAllVideos(root).forEach(attachToVideo);
  }

  if (document.documentElement) {
    observeRoot(document.documentElement);
  }
  scanVideos(document);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "JAMMING_PING_FRAME") {
      sendResponse?.({ hasVideo: Boolean(getPrimaryVideo()) });
      return;
    }
    if (msg?.type !== "JAMMING_REMOTE_COMMAND") return;
    const video = getPrimaryVideo();
    if (!video) {
      sendResponse?.({ handled: false });
      return;
    }

    suppressUntil = performance.now() + 2200;
    const seekThreshold = msg.action === "seek" ? 0.35 : 0.6;
    if (typeof msg.currentTime === "number" && Number.isFinite(msg.currentTime)) {
      if (Math.abs(video.currentTime - msg.currentTime) > seekThreshold) {
        pendingRemoteSeek = {
          target: msg.currentTime,
          expiresAt: performance.now() + 4000,
        };
        try {
          video.currentTime = msg.currentTime;
        } catch (_) {}
      }
    }
    if (msg.action === "play") {
      Promise.resolve(video.play()).catch((err) => {
        if (err?.name === "NotAllowedError" && !video.muted) {
          video.muted = true;
          Promise.resolve(video.play()).catch(() => {});
        }
      });
    } else if (msg.action === "pause") {
      video.pause();
    }
    sendResponse?.({ handled: true });
  });
})();

