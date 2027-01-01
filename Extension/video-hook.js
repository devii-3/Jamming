(() => {
  const isJammingOrigin =
    window.location.origin === "http://localhost:3000" ||
    window.location.origin === "http://127.0.0.1:3000" ||
    window.location.origin === "https://cliko.cc" ||
    window.location.origin === "https://www.cliko.cc" ||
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

  const discoveredShadowRoots = new Set();

  function discoverShadowRootsInSubtree(node) {
    if (!node || typeof node.querySelectorAll !== "function") {
      if (node && node.shadowRoot && !discoveredShadowRoots.has(node.shadowRoot)) {
        discoveredShadowRoots.add(node.shadowRoot);
        observeRoot(node.shadowRoot);
        discoverShadowRootsInSubtree(node.shadowRoot);
      }
      return;
    }
    if (node.shadowRoot && !discoveredShadowRoots.has(node.shadowRoot)) {
      discoveredShadowRoots.add(node.shadowRoot);
      observeRoot(node.shadowRoot);
      discoverShadowRootsInSubtree(node.shadowRoot);
    }
    node.querySelectorAll("*").forEach((el) => {
      if (el.shadowRoot && !discoveredShadowRoots.has(el.shadowRoot)) {
        discoveredShadowRoots.add(el.shadowRoot);
        observeRoot(el.shadowRoot);
        discoverShadowRootsInSubtree(el.shadowRoot);
      }
    });
  }

  function observeRoot(root) {
    if (!root || observedRoots.has(root)) return;
    observedRoots.add(root);
    let scanTimer = null;
    try {
      new MutationObserver((mutations) => {
        let added = false;
        for (const m of mutations) {
          if (!m.addedNodes || m.addedNodes.length === 0) continue;
          added = true;
          for (const node of m.addedNodes) {
            if (node.nodeType === 1) {
              discoverShadowRootsInSubtree(node);
            }
          }
        }
        if (!added || scanTimer) return;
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
    if (root === document) {
      for (const sr of Array.from(discoveredShadowRoots)) {
        if (!sr?.host?.isConnected) {
          discoveredShadowRoots.delete(sr);
          continue;
        }
        sr.querySelectorAll("video").forEach((v) => result.push(v));
      }
    }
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

    try {
      if (!chrome?.runtime?.id) return;
      Promise.resolve(
        chrome.runtime.sendMessage({
          type: "EXT_VIDEO_EVENT",
          action,
          currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          paused: Boolean(video.paused),
          pageUrl: window.location.href,
          ...(userInitiated ? { userInitiated: true } : {}),
        })
      ).catch(() => {});
    } catch (_) {}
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
    scheduleIsolationUpdate();
  }

  // =========================================================================
  // EDGE-TO-EDGE VIDEO / PLAYER IFRAME ISOLATION (Embedded frames only)
  // =========================================================================
  const ISOLATE_STYLE_ID = "jamming-isolate-style";
  const ISOLATED_ATTR = "data-jamming-isolated";
  const ISOLATED_ANCESTOR_ATTR = "data-jamming-isolated-ancestor";
  const SKIP_ISOLATION_HOST_RE =
    /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|vimeo\.com|soundcloud\.com|spotify\.com)$/i;
  const IGNORED_IFRAME_SRC_RE =
    /(?:googletagmanager|googlesyndication|doubleclick|recaptcha|hcaptcha|challenges\.cloudflare|facebook\.com\/plugins|platform\.twitter\.com|disqus\.com)/i;
  const PLAYER_CONTAINER_SELECTOR = [
    ".jwplayer",
    ".plyr",
    ".video-js",
    ".dplayer",
    ".artplayer-app",
    ".clappr-player",
    ".flowplayer",
    ".shaka-video-container",
    "[data-player]",
    ".player-container",
    ".player-wrapper",
    "#player",
  ].join(", ");
  const PAGE_CHROME_SELECTOR = "header, nav, footer, input[type='search'], form[role='search']";
  const VIDEO_IFRAME_HINT_RE = /(?:embed|player|video|stream|play|hdplay|watch|hls|m3u8|vid)/i;

  const isEmbeddedSubframe = (() => {
    try {
      return window.self !== window.top;
    } catch (_) {
      return true;
    }
  })();

  const shouldRunIsolationHere = (() => {
    if (!isEmbeddedSubframe || isJammingOrigin) return false;
    try {
      return !SKIP_ISOLATION_HOST_RE.test(window.location.hostname || "");
    } catch (_) {
      return true;
    }
  })();

  let isolationEnabled = true;
  let currentIsolatedTarget = null;
  let isolationTimer = null;

  function ensureIsolationStyle() {
    if (document.getElementById(ISOLATE_STYLE_ID)) return;
    const parent = document.head || document.documentElement;
    if (!parent) return;
    const style = document.createElement("style");
    style.id = ISOLATE_STYLE_ID;
    style.textContent = `
html, body {
  overflow: hidden !important;
  background: #000 !important;
  margin: 0 !important;
  padding: 0 !important;
}
[${ISOLATED_ANCESTOR_ATTR}="true"] {
  transform: none !important;
  filter: none !important;
  perspective: none !important;
  backdrop-filter: none !important;
  contain: none !important;
  will-change: auto !important;
  overflow: visible !important;
  clip-path: none !important;
  z-index: auto !important;
}
[${ISOLATED_ATTR}="true"] {
  position: fixed !important;
  inset: 0 !important;
  top: 0 !important;
  left: 0 !important;
  right: 0 !important;
  bottom: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  max-width: 100vw !important;
  max-height: 100vh !important;
  min-width: 0 !important;
  min-height: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  transform: none !important;
  z-index: 2147483647 !important;
  background: #000 !important;
  border: none !important;
  visibility: visible !important;
  opacity: 1 !important;
  pointer-events: auto !important;
}
video[${ISOLATED_ATTR}="true"] {
  object-fit: contain !important;
}
`.trim();
    parent.appendChild(style);
  }

  function clearIsolation() {
    currentIsolatedTarget = null;
    try {
      document.getElementById(ISOLATE_STYLE_ID)?.remove();
      document.querySelectorAll(`[${ISOLATED_ATTR}="true"]`).forEach((el) => {
        el.removeAttribute(ISOLATED_ATTR);
      });
      document.querySelectorAll(`[${ISOLATED_ANCESTOR_ATTR}="true"]`).forEach((el) => {
        el.removeAttribute(ISOLATED_ANCESTOR_ATTR);
      });
    } catch (_) {}
  }

  function isElementDisplayed(el) {
    if (!el || !el.isConnected) return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
    } catch (_) {}
    return true;
  }

  function collectAllIframes(root, result = []) {
    if (!root || typeof root.querySelectorAll !== "function") return result;
    root.querySelectorAll("iframe").forEach((f) => result.push(f));
    if (root === document) {
      for (const sr of Array.from(discoveredShadowRoots)) {
        if (!sr?.host?.isConnected) {
          discoveredShadowRoots.delete(sr);
          continue;
        }
        sr.querySelectorAll("iframe").forEach((f) => result.push(f));
      }
    }
    return result;
  }

  function isSafePlayerWrapper(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "main" || tag === "body" || tag === "html") return false;
    try {
      if (el.querySelector(PAGE_CHROME_SELECTOR)) return false;
    } catch (_) {}
    return true;
  }

  function resolvePlayerContainer(video) {
    if (!video || !video.isConnected) return video;
    try {
      const known = video.closest?.(PLAYER_CONTAINER_SELECTOR);
      if (known && isSafePlayerWrapper(known)) {
        return known;
      }
    } catch (_) {}

    const videoRect =
      typeof video.getBoundingClientRect === "function" ? video.getBoundingClientRect() : null;
    if (!videoRect || videoRect.width <= 0 || videoRect.height <= 0) return video;

    let best = video;
    let node = video.parentElement;
    let depth = 0;
    while (node && depth < 4 && isSafePlayerWrapper(node)) {
      const r =
        typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null;
      if (
        !r ||
        r.width > videoRect.width * 1.25 + 48 ||
        r.height > videoRect.height * 1.25 + 96
      ) {
        break;
      }
      best = node;
      node = node.parentElement;
      depth++;
    }
    return best;
  }

  function findBestVideoForIsolation() {
    const videos = collectAllVideos(document).filter((v) => {
      if (!isElementDisplayed(v)) return false;
      if (v === currentIsolatedTarget || currentIsolatedTarget?.contains?.(v)) return true;
      return isEligibleVideo(v);
    });
    if (!videos.length) return null;

    return videos
      .map((v) => {
        const rect =
          typeof v.getBoundingClientRect === "function" ? v.getBoundingClientRect() : null;
        const area = rect ? Math.max(0, rect.width) * Math.max(0, rect.height) : 0;
        const readyBonus = v.readyState > 0 ? 1e9 : 0;
        const durationBonus = Number.isFinite(v.duration) && v.duration > 0 ? 5e8 : 0;
        const sourceBonus = hasMediaSource(v) ? 2e8 : 0;
        return { el: v, score: readyBonus + durationBonus + sourceBonus + area };
      })
      .sort((a, b) => b.score - a.score)[0].el;
  }

  function findBestIframeForIsolation() {
    const iframes = collectAllIframes(document).filter((frame) => {
      if (!isElementDisplayed(frame)) return false;
      const src = frame.getAttribute("src") || frame.src || "";
      if (src && IGNORED_IFRAME_SRC_RE.test(src)) return false;
      if (frame === currentIsolatedTarget) return true;
      const rect =
        typeof frame.getBoundingClientRect === "function" ? frame.getBoundingClientRect() : null;
      return Boolean(rect && rect.width >= 250 && rect.height >= 150);
    });
    if (!iframes.length) return null;

    return iframes
      .map((frame) => {
        const rect =
          typeof frame.getBoundingClientRect === "function" ? frame.getBoundingClientRect() : null;
        const area = rect ? Math.max(0, rect.width) * Math.max(0, rect.height) : 0;
        const meta = `${frame.getAttribute("src") || ""} ${frame.id || ""} ${frame.className || ""}`;
        const hintBonus =
          VIDEO_IFRAME_HINT_RE.test(meta) || frame.hasAttribute("allowfullscreen") ? 2e5 : 0;
        return { el: frame, score: hintBonus + area };
      })
      .sort((a, b) => b.score - a.score)[0].el;
  }

  function applyIsolationTarget(target) {
    if (!target || !target.isConnected) return;
    ensureIsolationStyle();
    if (currentIsolatedTarget === target && target.getAttribute(ISOLATED_ATTR) === "true") {
      return;
    }
    document.querySelectorAll(`[${ISOLATED_ATTR}="true"]`).forEach((el) => {
      if (el !== target) el.removeAttribute(ISOLATED_ATTR);
    });
    document.querySelectorAll(`[${ISOLATED_ANCESTOR_ATTR}="true"]`).forEach((el) => {
      el.removeAttribute(ISOLATED_ANCESTOR_ATTR);
    });

    currentIsolatedTarget = target;
    target.setAttribute(ISOLATED_ATTR, "true");

    let parent = target.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      parent.setAttribute(ISOLATED_ANCESTOR_ATTR, "true");
      parent = parent.parentElement;
    }
  }

  function updateIsolation() {
    if (!shouldRunIsolationHere) return;
    if (!isolationEnabled) {
      clearIsolation();
      return;
    }

    const bestVideo = findBestVideoForIsolation();
    if (bestVideo) {
      const container =
        currentIsolatedTarget && currentIsolatedTarget.contains(bestVideo)
          ? currentIsolatedTarget
          : resolvePlayerContainer(bestVideo);
      applyIsolationTarget(container);
      return;
    }

    if (
      currentIsolatedTarget &&
      currentIsolatedTarget.isConnected &&
      currentIsolatedTarget.tagName === "IFRAME"
    ) {
      applyIsolationTarget(currentIsolatedTarget);
      return;
    }

    const bestIframe = findBestIframeForIsolation();
    if (bestIframe) {
      applyIsolationTarget(bestIframe);
    }
  }

  function scheduleIsolationUpdate(delayMs = 150) {
    if (!shouldRunIsolationHere || !isolationEnabled) return;
    clearTimeout(isolationTimer);
    isolationTimer = setTimeout(() => {
      isolationTimer = null;
      updateIsolation();
    }, delayMs);
  }

  if (document.documentElement) {
    observeRoot(document.documentElement);
  }
  discoverShadowRootsInSubtree(document);
  scanVideos(document);
  if (shouldRunIsolationHere) {
    updateIsolation();
    window.addEventListener("load", () => scheduleIsolationUpdate(100), { once: true });
    setTimeout(() => scheduleIsolationUpdate(0), 600);
    setTimeout(() => scheduleIsolationUpdate(0), 1800);
  }

  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "JAMMING_SET_ISOLATION") {
      isolationEnabled = msg.isolated !== false;
      if (!shouldRunIsolationHere) {
        sendResponse?.({ isolated: false });
        return;
      }
      if (isolationEnabled) {
        updateIsolation();
      } else {
        clearIsolation();
      }
      sendResponse?.({ isolated: isolationEnabled });
      return;
    }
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
  }
})();

