(() => {
  if (window.self !== window.top) return;
  if (window.__jammingMediaDetectorLoaded) return;

  function isJammingPage() {
    const host = (window.location.hostname || "").toLowerCase();
    const origin = window.location.origin || "";
    if (
      origin === "http://localhost:3000" ||
      origin === "http://127.0.0.1:3000" ||
      host === "cliko.cc" ||
      host === "www.cliko.cc" ||
      host === "jamming-lsy7.onrender.com"
    ) {
      return true;
    }
    if (document.getElementById("hub-now-playing-pill")) return true;
    return false;
  }

  if (isJammingPage()) return;
  window.__jammingMediaDetectorLoaded = true;

  let browserLabel = "Chrome";
  if (/Edg\//.test(navigator.userAgent)) browserLabel = "Edge";
  else if (/Firefox\//.test(navigator.userAgent)) browserLabel = "Firefox";
  else if (/OPR\//.test(navigator.userAgent)) browserLabel = "Opera";
  if (navigator.brave && typeof navigator.brave.isBrave === "function") {
    navigator.brave
      .isBrave()
      .then((res) => {
        if (res) browserLabel = "Brave";
      })
      .catch(() => {});
  }

  const HOST_APP_MAP = [
    { test: /(^|\.)music\.youtube\.com$/i, app: "YouTube Music", key: "youtube-music" },
    { test: /(^|\.)youtube\.com$|(^|\.)youtu\.be$/i, app: "YouTube", key: "youtube" },
    { test: /(^|\.)spotify\.com$/i, app: "Spotify", key: "spotify" },
    { test: /(^|\.)soundcloud\.com$/i, app: "SoundCloud", key: "soundcloud" },
    { test: /(^|\.)twitch\.tv$/i, app: "Twitch", key: "twitch" },
    { test: /(^|\.)netflix\.com$/i, app: "Netflix", key: "netflix" },
    { test: /(^|\.)instagram\.com$/i, app: "Instagram", key: "instagram" },
    { test: /(^|\.)music\.apple\.com$/i, app: "Apple Music", key: "apple-music" },
    { test: /(^|\.)jiosaavn\.com$/i, app: "JioSaavn", key: "jiosaavn" },
    { test: /(^|\.)gaana\.com$/i, app: "Gaana", key: "gaana" },
    { test: /(^|\.)music\.amazon\./i, app: "Amazon Music", key: "amazon-music" },
    { test: /(^|\.)primevideo\.com$/i, app: "Prime Video", key: "prime-video" },
    { test: /(^|\.)hotstar\.com$/i, app: "Hotstar", key: "hotstar" },
    { test: /(^|\.)tidal\.com$/i, app: "Tidal", key: "tidal" },
    { test: /(^|\.)bandcamp\.com$/i, app: "Bandcamp", key: "bandcamp" },
    { test: /(^|\.)vimeo\.com$/i, app: "Vimeo", key: "vimeo" },
  ];

  function detectAppInfo() {
    const host = (window.location.hostname || "").toLowerCase();
    for (const entry of HOST_APP_MAP) {
      if (entry.test.test(host)) {
        return { app: entry.app, key: entry.key };
      }
    }
    return { app: browserLabel, key: browserLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "other" };
  }

  function isKnownMusicSite() {
    const host = (window.location.hostname || "").toLowerCase();
    return HOST_APP_MAP.some((entry) => entry.test.test(host));
  }

  const discoveredShadowRoots = new Set();

  function discoverShadowRootsInSubtree(node) {
    if (!node || typeof node.querySelectorAll !== "function") {
      if (node && node.shadowRoot && !discoveredShadowRoots.has(node.shadowRoot)) {
        discoveredShadowRoots.add(node.shadowRoot);
        observeShadowRoot(node.shadowRoot);
        discoverShadowRootsInSubtree(node.shadowRoot);
      }
      return;
    }
    if (node.shadowRoot && !discoveredShadowRoots.has(node.shadowRoot)) {
      discoveredShadowRoots.add(node.shadowRoot);
      observeShadowRoot(node.shadowRoot);
      discoverShadowRootsInSubtree(node.shadowRoot);
    }
    node.querySelectorAll("*").forEach((el) => {
      if (el.shadowRoot && !discoveredShadowRoots.has(el.shadowRoot)) {
        discoveredShadowRoots.add(el.shadowRoot);
        observeShadowRoot(el.shadowRoot);
        discoverShadowRootsInSubtree(el.shadowRoot);
      }
    });
  }

  function collectMediaElements(root = document, out = []) {
    if (!root || typeof root.querySelectorAll !== "function") return out;
    root.querySelectorAll("audio, video").forEach((el) => out.push(el));
    if (root === document) {
      for (const sr of Array.from(discoveredShadowRoots)) {
        if (!sr?.host?.isConnected) {
          discoveredShadowRoots.delete(sr);
          continue;
        }
        sr.querySelectorAll("audio, video").forEach((el) => out.push(el));
      }
    }
    return out;
  }

  const hookedElements = new WeakSet();
  const observedRoots = new WeakSet();
  let lastActiveElement = null;
  let lastTrackSignature = "";
  let lastSentAt = 0;
  let lastIsPlaying = false;
  let syncInterval = null;
  let hasEverPlayedHere = false;

  function isAdVideoElement(el) {
    if (!el || typeof el.closest !== "function") return false;
    const player = el.closest(".html5-video-player");
    if (player && (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting"))) {
      return true;
    }
    return false;
  }

  function isVisibleMediaElement(el) {
    if (!el || el.tagName === "AUDIO") return true;
    if (isKnownMusicSite() && !el.muted) return true;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width >= 80 && rect.height >= 50;
    } catch (_) {
      return true;
    }
  }

  function getMediaArea(el) {
    if (!el || el.tagName === "AUDIO") return 0;
    try {
      const rect = el.getBoundingClientRect();
      return Math.max(0, rect.width) * Math.max(0, rect.height);
    } catch (_) {
      return 0;
    }
  }

  function pickBestMediaElement() {
    const all = collectMediaElements(document);
    if (!all.length) return null;

    const playing = all.filter(
      (el) =>
        !el.paused &&
        !el.ended &&
        el.readyState >= 2 &&
        (!el.muted || el.tagName === "AUDIO") &&
        !isAdVideoElement(el) &&
        isVisibleMediaElement(el)
    );
    if (playing.length) {
      playing.sort((a, b) => {
        if (a.tagName !== b.tagName) {
          if (a.tagName === "AUDIO") return -1;
          if (b.tagName === "AUDIO") return 1;
        }
        const areaDiff = getMediaArea(b) - getMediaArea(a);
        if (Math.abs(areaDiff) > 400) return areaDiff;
        const durA = Number.isFinite(a.duration) ? a.duration : 0;
        const durB = Number.isFinite(b.duration) ? b.duration : 0;
        return durB - durA;
      });
      return playing[0];
    }

    if (
      lastActiveElement &&
      lastActiveElement.isConnected &&
      !lastActiveElement.ended &&
      !isAdVideoElement(lastActiveElement)
    ) {
      return lastActiveElement;
    }

    const withDuration = all.filter(
      (el) =>
        !isAdVideoElement(el) &&
        isVisibleMediaElement(el) &&
        (el.readyState >= 1 || el.currentSrc || el.src) &&
        Number.isFinite(el.duration) &&
        el.duration > 10
    );
    if (withDuration.length) {
      withDuration.sort((a, b) => {
        const areaDiff = getMediaArea(b) - getMediaArea(a);
        if (Math.abs(areaDiff) > 400) return areaDiff;
        return (b.duration || 0) - (a.duration || 0);
      });
      return withDuration[0];
    }

    return all.find((el) => !isAdVideoElement(el) && (el.currentSrc || el.src)) || null;
  }

  function pickLargestArtwork(artworks) {
    if (!Array.isArray(artworks) || !artworks.length) return "";
    let bestSrc = "";
    let bestArea = -1;
    for (const item of artworks) {
      const src = typeof item?.src === "string" ? item.src.trim() : "";
      if (!src) continue;
      const sizes = typeof item?.sizes === "string" ? item.sizes : "";
      const match = sizes.match(/(\d+)\s*x\s*(\d+)/i);
      const area = match ? Number(match[1]) * Number(match[2]) : 0;
      if (area >= bestArea) {
        bestArea = area;
        bestSrc = src;
      }
    }
    return bestSrc;
  }

  function cleanText(raw) {
    return String(raw || "").replace(/\s+/g, " ").trim();
  }

  function extractCssBgUrl(el) {
    if (!el) return "";
    const style = el.getAttribute?.("style") || "";
    const m = style.match(/url\(["']?([^"')]+)["']?\)/i);
    return m ? m[1].trim() : "";
  }

  function cleanDocTitle(rawTitle, appName) {
    let t = cleanText(rawTitle);
    if (!t) return "";
    t = t.replace(/^\(\d+\)\s*/, "");
    t = t.replace(/\s*[-|•·]\s*(YouTube Music|YouTube|Spotify|SoundCloud|Apple Music|JioSaavn|Gaana|Amazon Music|Prime Video|Hotstar|Twitch|Netflix|Instagram|Tidal|Bandcamp|Vimeo)$/i, "");
    if (appName && t.toLowerCase() === appName.toLowerCase()) return "";
    return t.trim();
  }

  function parseDomFallback(appName) {
    const host = (window.location.hostname || "").toLowerCase();
    let title = "";
    let artist = "";
    let album = "";
    let cover = "";

    if (host.includes("music.youtube.com")) {
      title = cleanText(document.querySelector("ytmusic-player-bar .title")?.textContent);
      const byline = cleanText(document.querySelector("ytmusic-player-bar .byline")?.textContent);
      if (byline) {
        const parts = byline.split("•").map((p) => p.trim()).filter(Boolean);
        artist = parts[0] || "";
        album = parts[1] && !/views|likes|plays/i.test(parts[1]) ? parts[1] : "";
      }
      cover =
        document.querySelector("ytmusic-player-bar img.image")?.src ||
        document.querySelector("#song-image img")?.src ||
        "";
    } else if (host.includes("youtube.com")) {
      title = cleanText(
        document.querySelector("ytd-watch-metadata h1 yt-formatted-string, #title h1 yt-formatted-string")?.textContent
      );
      artist = cleanText(
        document.querySelector("ytd-watch-metadata ytd-channel-name #text, #owner #channel-name #text")?.textContent
      );
      try {
        const vid = new URLSearchParams(window.location.search).get("v");
        if (vid) cover = `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      } catch (_) {}
    } else if (host.includes("spotify.com")) {
      title = cleanText(
        document.querySelector('[data-testid="context-item-info-title"], [data-testid="now-playing-widget"] a[data-testid="context-item-link"]')?.textContent
      );
      artist = cleanText(
        document.querySelector('[data-testid="context-item-info-subtitles"], [data-testid="context-item-info-artist"]')?.textContent
      );
      cover = document.querySelector('[data-testid="cover-art-image"]')?.src || "";
    } else if (host.includes("soundcloud.com")) {
      title = cleanText(document.querySelector(".playbackSoundBadge__titleLink")?.getAttribute("title") || document.querySelector(".playbackSoundBadge__titleLink")?.textContent);
      artist = cleanText(document.querySelector(".playbackSoundBadge__lightLink")?.textContent);
      cover = extractCssBgUrl(document.querySelector(".playbackSoundBadge__avatar span[style]"));
      if (cover) cover = cover.replace(/t50x50|t120x120|small|badge/i, "t500x500");
    } else if (host.includes("jiosaavn.com")) {
      title = cleanText(document.querySelector("#player-track-name, .player-track-name")?.textContent);
      artist = cleanText(document.querySelector("#player-artist-name, .player-artist-name")?.textContent);
      cover = document.querySelector(".player-image img, #player-image img")?.src || "";
    } else if (host.includes("music.apple.com")) {
      title = cleanText(document.querySelector(".lcd-meta__primary, .chrome-player .song-name")?.textContent);
      const secondary = cleanText(document.querySelector(".lcd-meta__secondary")?.textContent);
      if (secondary) {
        const parts = secondary.split("—").map((p) => p.trim()).filter(Boolean);
        artist = parts[0] || secondary;
        album = parts[1] || "";
      }
      cover = document.querySelector(".lcd-artwork img, .chrome-player img")?.src || "";
    } else if (host.includes("twitch.tv")) {
      title = cleanText(
        document.querySelector('h2[data-a-target="stream-title"], [data-a-target="stream-title"]')?.textContent
      );
      artist = cleanText(document.querySelector('h1.tw-title, [data-a-target="user-channel-header-item"] a')?.textContent);
      cover = document.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
    } else if (host.includes("netflix.com")) {
      title = cleanText(
        document.querySelector('[data-uia="video-title"] h4, .video-title h4, .ellipsize-text')?.textContent
      );
      artist = cleanText(document.querySelector('[data-uia="video-title"] span, .video-title span')?.textContent);
    } else if (host.includes("instagram.com")) {
      title = cleanText(
        document.querySelector('meta[property="og:title"]')?.getAttribute("content")
      ) || cleanDocTitle(document.title, appName);
      cover = document.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
    }

    if (!title) title = cleanDocTitle(document.title, appName);
    if (!cover) {
      cover =
        document.querySelector('meta[property="og:image"]')?.getAttribute("content") ||
        document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href") ||
        "";
    }
    return { title, artist, album, cover };
  }

  function parseSpotifyDomTime() {
    if (!(window.location.hostname || "").toLowerCase().includes("spotify.com")) return null;
    const parseClock = (txt) => {
      const m = cleanText(txt).match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
      if (!m) return null;
      if (m[3]) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      return Number(m[1]) * 60 + Number(m[2]);
    };
    const pos = parseClock(document.querySelector('[data-testid="playback-position"]')?.textContent);
    const dur = parseClock(document.querySelector('[data-testid="playback-duration"]')?.textContent);
    if (pos === null && dur === null) return null;
    return { position: pos ?? 0, duration: dur ?? 0 };
  }

  function readCurrentMediaPayload() {
    const appInfo = detectAppInfo();
    const app = appInfo.app;
    const platformKey = appInfo.key;
    const mediaEl = pickBestMediaElement();
    const msMeta = navigator.mediaSession?.metadata || null;
    const msState = navigator.mediaSession?.playbackState || "";
    const fallback = parseDomFallback(app);

    const hasMediaEl = Boolean(mediaEl);
    const elPlaying = hasMediaEl && !mediaEl.paused && !mediaEl.ended && mediaEl.readyState >= 2;
    const spotifyPlaying =
      (window.location.hostname || "").toLowerCase().includes("spotify.com") &&
      Boolean(
        document.querySelector('[data-testid="control-button-playpause"][aria-label*="Pause" i]')
      );
    const isPlaying = elPlaying || spotifyPlaying || msState === "playing";

    if (!isPlaying && !hasEverPlayedHere && !msMeta?.title) {
      return null;
    }
    if (!isPlaying && !isKnownMusicSite() && !hasEverPlayedHere) {
      return null;
    }

    const title = cleanText(msMeta?.title) || fallback.title;
    if (!title) return null;

    const artist = cleanText(msMeta?.artist) || fallback.artist;
    const album = cleanText(msMeta?.album) || fallback.album;
    let cover = pickLargestArtwork(msMeta?.artwork) || fallback.cover || "";
    if (cover) {
      try {
        cover = new URL(cover, window.location.href).href;
      } catch (_) {}
    }

    let position = 0;
    let duration = 0;
    if (mediaEl) {
      position = Number.isFinite(mediaEl.currentTime) && mediaEl.currentTime >= 0 ? mediaEl.currentTime : 0;
      duration = Number.isFinite(mediaEl.duration) && mediaEl.duration > 0 ? mediaEl.duration : 0;
    }
    if (duration <= 0) {
      const spTime = parseSpotifyDomTime();
      if (spTime) {
        position = spTime.position;
        duration = spTime.duration;
      }
    }

    return {
      title,
      artist,
      album,
      cover,
      app,
      platform: app,
      platformKey,
      url: window.location.href,
      isPlaying,
      position,
      duration,
      tabUrl: window.location.href,
    };
  }

  function emitUpdate(force = false, opts = {}) {
    if (isJammingPage()) return;
    const payload = readCurrentMediaPayload();
    if (!payload) return;

    if (payload.isPlaying) {
      hasEverPlayedHere = true;
    }

    const sig = `${payload.title}|${payload.artist}|${payload.album}|${payload.cover}|${payload.isPlaying}`;
    const wallNow = Date.now();
    const isUserSeek = Boolean(opts && opts.userSeek);
    const bypassThrottle = Boolean(opts && opts.bypassThrottle);
    if (!bypassThrottle && !isUserSeek && sig === lastTrackSignature) {
      if (!force && payload.isPlaying && wallNow - lastSentAt < 2000) return;
      if (!force && !payload.isPlaying && wallNow - lastSentAt < 5000) return;
      if (force && wallNow - lastSentAt < 600) return;
    }

    const sentAt = wallNow > lastSentAt ? wallNow : lastSentAt + 1;
    payload.sentAt = sentAt;
    if (isUserSeek) {
      payload.userSeek = true;
    }

    lastTrackSignature = sig;
    lastIsPlaying = payload.isPlaying;
    lastSentAt = sentAt;

    try {
      if (!chrome?.runtime?.id) return;
      Promise.resolve(chrome.runtime.sendMessage({ type: "EXT_MEDIA_UPDATE", payload })).catch(() => {});
    } catch (_) {}
  }

  function ensureSyncLoop() {
    if (syncInterval) return;
    syncInterval = setInterval(() => {
      if (!chrome?.runtime?.id) {
        clearInterval(syncInterval);
        syncInterval = null;
        return;
      }
      if (document.hidden && !lastIsPlaying && !hasEverPlayedHere) return;
      scanMediaElements(document);
      const mediaEl = pickBestMediaElement();
      const shouldPoll =
        lastIsPlaying ||
        (mediaEl && !mediaEl.paused && !mediaEl.ended) ||
        navigator.mediaSession?.playbackState === "playing" ||
        isKnownMusicSite();
      if (shouldPoll) {
        emitUpdate(false);
      }
    }, 2000);
  }

  function hookMediaElement(el) {
    if (!el || hookedElements.has(el)) return;
    hookedElements.add(el);

    el.addEventListener("play", () => {
      if (isAdVideoElement(el) || !isVisibleMediaElement(el)) return;
      if (el.tagName === "VIDEO" && el.muted) return;
      lastActiveElement = el;
      hasEverPlayedHere = true;
      emitUpdate(true);
    });
    el.addEventListener("playing", () => {
      if (isAdVideoElement(el) || !isVisibleMediaElement(el)) return;
      if (el.tagName === "VIDEO" && el.muted) return;
      lastActiveElement = el;
      hasEverPlayedHere = true;
      emitUpdate(true);
    });
    el.addEventListener("pause", () => {
      if (el.seeking || el !== lastActiveElement) return;
      emitUpdate(true);
    });
    el.addEventListener("seeked", () => {
      if (isAdVideoElement(el) || !isVisibleMediaElement(el)) return;
      if (el.tagName === "VIDEO" && el.muted) return;
      if (lastActiveElement === el || !el.paused) emitUpdate(true, { userSeek: true });
    });
    el.addEventListener("ended", () => {
      emitUpdate(true);
    });
    el.addEventListener("loadedmetadata", () => {
      if (lastActiveElement === el || !el.paused) emitUpdate(true);
    });
    el.addEventListener("durationchange", () => {
      if (lastActiveElement === el || !el.paused) emitUpdate(true);
    });

    if (!el.paused && !el.ended && el.readyState >= 2) {
      lastActiveElement = el;
      hasEverPlayedHere = true;
      emitUpdate(true);
    }
  }

  function observeShadowRoot(root) {
    if (!root || observedRoots.has(root)) return;
    observedRoots.add(root);
    let timer = null;
    try {
      new MutationObserver((mutations) => {
        let added = false;
        for (const m of mutations) {
          if (!m.addedNodes?.length) continue;
          added = true;
          for (const node of m.addedNodes) {
            if (node.nodeType === 1) {
              discoverShadowRootsInSubtree(node);
            }
          }
        }
        if (!added || timer) return;
        timer = setTimeout(() => {
          timer = null;
          scanMediaElements(root);
        }, 250);
      }).observe(root, { childList: true, subtree: true });
    } catch (_) {}
  }

  function scanMediaElements(root = document) {
    collectMediaElements(root).forEach(hookMediaElement);
  }

  function clickFirst(selectors) {
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && typeof btn.click === "function" && !btn.disabled) {
        btn.click();
        return true;
      }
    }
    return false;
  }

  function handleRemoteControl(action, value) {
    const host = (window.location.hostname || "").toLowerCase();
    const mediaEl = pickBestMediaElement();

    if (action === "toggle" || action === "play" || action === "pause") {
      const wantsPlay = action === "play";
      const wantsPause = action === "pause";

      const isCurrentlyPlaying = (() => {
        if (host.includes("spotify.com")) {
          const spBtn = document.querySelector('[data-testid="control-button-playpause"]');
          if (spBtn) return /pause/i.test(spBtn.getAttribute("aria-label") || "");
        }
        if (mediaEl) return !mediaEl.paused && !mediaEl.ended;
        return navigator.mediaSession?.playbackState === "playing";
      })();

      if (wantsPlay && isCurrentlyPlaying) return;
      if (wantsPause && !isCurrentlyPlaying) return;

      let handled = false;
      if (host.includes("spotify.com")) {
        handled = clickFirst(['[data-testid="control-button-playpause"]']);
      } else if (host.includes("music.youtube.com")) {
        handled = clickFirst(["#play-pause-button", "ytmusic-player-bar .play-pause-button"]);
      } else if (host.includes("youtube.com")) {
        handled = clickFirst([".ytp-play-button"]);
      } else if (host.includes("soundcloud.com")) {
        handled = clickFirst([".playControl"]);
      } else if (host.includes("jiosaavn.com")) {
        handled = clickFirst(["#player_play_pause", ".play-pause-btn"]);
      } else if (host.includes("music.apple.com")) {
        handled = clickFirst(['button[aria-label="Play"], button[aria-label="Pause"]']);
      }

      if (!handled && mediaEl) {
        if (wantsPlay || (action === "toggle" && mediaEl.paused)) {
          Promise.resolve(mediaEl.play()).catch(() => {});
        } else {
          mediaEl.pause();
        }
      }
      setTimeout(() => emitUpdate(true), 180);
      return;
    }

    if (action === "next") {
      const clicked = clickFirst([
        '[data-testid="control-button-skip-forward"]',
        "ytmusic-player-bar .next-button",
        ".ytp-next-button",
        ".skipControl__next",
        "#player_next",
        'button[aria-label="Next" i]',
      ]);
      if (!clicked && mediaEl && Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
        mediaEl.currentTime = Math.max(0, mediaEl.duration - 0.5);
      }
      setTimeout(() => emitUpdate(true), 350);
      return;
    }

    if (action === "prev") {
      if (mediaEl && mediaEl.currentTime > 4) {
        try {
          mediaEl.currentTime = 0;
          setTimeout(() => emitUpdate(true), 200);
          return;
        } catch (_) {}
      }
      const clicked = clickFirst([
        '[data-testid="control-button-skip-back"]',
        "ytmusic-player-bar .previous-button",
        ".ytp-prev-button",
        ".skipControl__previous",
        "#player_prev",
        'button[aria-label="Previous" i]',
      ]);
      if (!clicked && mediaEl) {
        try {
          mediaEl.currentTime = 0;
        } catch (_) {}
      }
      setTimeout(() => emitUpdate(true), 350);
      return;
    }

    if (action === "seek") {
      const target = Number(value);
      if (!Number.isFinite(target) || target < 0) return;
      if (mediaEl && Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
        try {
          mediaEl.currentTime = Math.min(mediaEl.duration, Math.max(0, target));
          setTimeout(() => emitUpdate(true, { userSeek: true }), 160);
          return;
        } catch (_) {}
      }
      if (host.includes("spotify.com")) {
        const spTime = parseSpotifyDomTime();
        const bar = document.querySelector('[data-testid="playback-progressbar"] [data-testid="progress-bar"]');
        if (spTime?.duration > 0 && bar) {
          const rect = bar.getBoundingClientRect();
          const ratio = Math.min(1, Math.max(0, target / spTime.duration));
          const clientX = rect.left + rect.width * ratio;
          const clientY = rect.top + rect.height / 2;
          bar.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX, clientY }));
          setTimeout(() => emitUpdate(true, { userSeek: true }), 200);
        }
      }
    }
  }

  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "EXT_MEDIA_CONTROL") {
        handleRemoteControl(msg.action, msg.value);
      } else if (msg.type === "EXT_MEDIA_PING") {
        emitUpdate(true, { bypassThrottle: true });
      }
    });
  }

  if (document.documentElement) observeShadowRoot(document.documentElement);
  const titleEl = document.querySelector("title");
  if (titleEl) {
    try {
      new MutationObserver(() => {
        if (hasEverPlayedHere || isKnownMusicSite()) {
          setTimeout(() => emitUpdate(true), 250);
        }
      }).observe(titleEl, { childList: true });
    } catch (_) {}
  }

  window.addEventListener("yt-navigate-finish", () => setTimeout(() => emitUpdate(true), 400));
  window.addEventListener("popstate", () => setTimeout(() => emitUpdate(true), 300));
  window.addEventListener("pagehide", () => {
    if (hasEverPlayedHere) {
      try {
        if (!chrome?.runtime?.id) return;
        Promise.resolve(chrome.runtime.sendMessage({ type: "EXT_MEDIA_CLEARED" })).catch(() => {});
      } catch (_) {}
    }
  });

  discoverShadowRootsInSubtree(document);
  scanMediaElements(document);
  ensureSyncLoop();
  if (isKnownMusicSite()) {
    setTimeout(() => emitUpdate(true), 900);
  }
})();
