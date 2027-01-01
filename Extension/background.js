const JAMMING_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://cliko.cc",
  "https://www.cliko.cc",
  "https://jamming-lsy7.onrender.com",
];

const JAMMING_TAB_PATTERNS = JAMMING_ORIGINS.map((origin) => `${origin}/*`);
const SYNCED_TAB_KEY = "syncedTabId";
const SYNCED_FRAME_KEY = "syncedFrameId";

const MEDIA_TABS_KEY = "activeMediaTabs";
const ACTIVE_MEDIA_TAB_KEY = "activeMediaTabId";
const MEDIA_PAUSED_GRACE_MS = 20000;

function isJammingAppUrl(url) {
  if (typeof url !== "string" || !url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "cliko.cc" ||
      host === "www.cliko.cc" ||
      host === "jamming-lsy7.onrender.com"
    ) {
      return true;
    }
    if (host === "localhost" || host === "127.0.0.1") return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

function isLanJammingUrl(url) {
  if (typeof url !== "string" || !url) return false;
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function isJammingTabUrl(url) {
  if (typeof url !== "string" || !url) return false;
  try {
    return JAMMING_ORIGINS.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

// =========================================================================
// BACKGROUND MEDIA DETECTION, CORS-SAFE ARTWORK COLOR & RELAY
// =========================================================================
const mediaTabs = new Map();
const artworkCache = new Map();
const artworkInFlight = new Set();
let activeMediaTabId = null;
let lastRelayedPayloadKey = "";
let mediaSilenceTimer = null;
let mediaStateRestored = false;
let mediaStateRestorePromise = null;

const KNOWN_MEDIA_HOST_RE =
  /(?:^|\.)(?:music\.youtube\.com|youtube\.com|youtu\.be|spotify\.com|soundcloud\.com|twitch\.tv|netflix\.com|instagram\.com|music\.apple\.com|jiosaavn\.com|gaana\.com|music\.amazon\.[a-z.]+|primevideo\.com|hotstar\.com|tidal\.com|bandcamp\.com|vimeo\.com)$/i;

async function ensureMediaTabsRestored() {
  if (mediaStateRestored) return;
  if (mediaStateRestorePromise) return mediaStateRestorePromise;
  mediaStateRestorePromise = (async () => {
    try {
      const data = await chrome.storage.session.get([MEDIA_TABS_KEY, ACTIVE_MEDIA_TAB_KEY]);
      const savedMap = data?.[MEDIA_TABS_KEY];
      if (savedMap && typeof savedMap === "object") {
        Object.entries(savedMap).forEach(([k, v]) => {
          const id = Number(k);
          if (Number.isInteger(id) && v?.payload?.title && !mediaTabs.has(id)) {
            mediaTabs.set(id, {
              payload: v.payload,
              lastUpdated: Number(v.lastUpdated) || Date.now(),
            });
          }
        });
      }
      if (activeMediaTabId === null && typeof data?.[ACTIVE_MEDIA_TAB_KEY] === "number") {
        activeMediaTabId = data[ACTIVE_MEDIA_TAB_KEY];
      }
    } catch {} finally {
      mediaStateRestored = true;
      mediaStateRestorePromise = null;
    }
  })();
  return mediaStateRestorePromise;
}

async function probeOpenMediaTabs() {
  const tabs = await queryTabs({});
  const targets = tabs.filter((tab) => {
    if (!tab?.id || !isSafeHttpUrl(tab.url) || isJammingAppUrl(tab.url)) return false;
    if (tab.audible === true) return true;
    try {
      return KNOWN_MEDIA_HOST_RE.test(new URL(tab.url).hostname);
    } catch {
      return false;
    }
  });
  await Promise.all(
    targets.map(async (tab) => {
      try {
        await chrome.tabs.sendMessage(tab.id, { type: "EXT_MEDIA_PING" });
      } catch {
        try {
          await chrome.scripting?.executeScript?.({
            target: { tabId: tab.id },
            files: ["media-detector.js"],
          });
        } catch {}
      }
    })
  );
}

function clampNum(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  return { h, s, l };
}

function hslToRgbTuple(h, s, l) {
  const hue2rgb = (p, q, t) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  let r;
  let g;
  let b;
  if (s === 0) {
    r = l;
    g = l;
    b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function toHex(r, g, b) {
  const h = (n) => clampNum(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

async function blobToDataUrl(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return `data:${blob.type || "image/jpeg"};base64,${btoa(binary)}`;
}

async function extractArtworkMeta(coverUrl) {
  if (!isSafeHttpUrl(coverUrl)) return null;
  if (artworkCache.has(coverUrl)) return artworkCache.get(coverUrl);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(coverUrl, { signal: controller.signal });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob || !blob.type.startsWith("image/") || blob.size > 5 * 1024 * 1024) {
      return null;
    }

    let accentColor = null;
    let tintRgb = null;
    let coverDataUrl = "";

    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas === "function") {
      let bitmap = null;
      try {
        bitmap = await createImageBitmap(blob);
        // 32x32 dominant vibrant color sampling
        const sampleCanvas = new OffscreenCanvas(32, 32);
        const sCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
        if (sCtx) {
          sCtx.drawImage(bitmap, 0, 0, 32, 32);
          const pixels = sCtx.getImageData(0, 0, 32, 32).data;
          const bucketCount = 12;
          const buckets = Array.from({ length: bucketCount }, () => ({
            weight: 0,
            satSum: 0,
            sinSum: 0,
            cosSum: 0,
          }));
          let totalChromaticWeight = 0;

          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i + 3] < 180) continue;
            const { h, s, l } = rgbToHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
            if (l < 0.14 || l > 0.88 || s < 0.16) continue;
            const midWeight = Math.max(0.2, 1 - Math.abs(l - 0.52) * 1.45);
            const w = (s * s * 2.4 + 0.18) * midWeight;
            const idx = Math.min(bucketCount - 1, Math.floor(h * bucketCount));
            const angle = h * Math.PI * 2;
            buckets[idx].weight += w;
            buckets[idx].satSum += s * w;
            buckets[idx].sinSum += Math.sin(angle) * w;
            buckets[idx].cosSum += Math.cos(angle) * w;
            totalChromaticWeight += w;
          }

          if (totalChromaticWeight <= 0.8) {
            accentColor = "#d6dcf0";
            tintRgb = "40, 44, 60";
          } else {
            let best = buckets[0];
            for (let i = 1; i < buckets.length; i += 1) {
              if (buckets[i].weight > best.weight) best = buckets[i];
            }
            if (best && best.weight > 0) {
              let hue = Math.atan2(best.sinSum, best.cosSum) / (Math.PI * 2);
              if (hue < 0) hue += 1;
              const avgSat = best.satSum / best.weight;
              const accentSat = clampNum(avgSat * 1.18, 0.56, 0.88);
              const accentLight = clampNum(0.66 + (0.5 - accentSat) * 0.14, 0.64, 0.74);
              const [ar, ag, ab] = hslToRgbTuple(hue, accentSat, accentLight);
              accentColor = toHex(ar, ag, ab);
              const tintSat = clampNum(avgSat * 0.82, 0.28, 0.52);
              const [tr, tg, tb] = hslToRgbTuple(hue, tintSat, 0.24);
              tintRgb = `${tr}, ${tg}, ${tb}`;
            }
          }
        }

        // Compact CORS-safe cover thumbnail data URL (<= 128px)
        const maxSide = 128;
        const scale = Math.min(1, maxSide / Math.max(bitmap.width || 1, bitmap.height || 1));
        const tw = Math.max(1, Math.round((bitmap.width || 128) * scale));
        const th = Math.max(1, Math.round((bitmap.height || 128) * scale));
        const thumbCanvas = new OffscreenCanvas(tw, th);
        const tCtx = thumbCanvas.getContext("2d");
        if (tCtx && typeof thumbCanvas.convertToBlob === "function") {
          tCtx.drawImage(bitmap, 0, 0, tw, th);
          const thumbBlob = await thumbCanvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
          if (thumbBlob && thumbBlob.size <= 160000) {
            coverDataUrl = await blobToDataUrl(thumbBlob);
          }
        }
      } finally {
        try {
          bitmap?.close?.();
        } catch {}
      }
    }

    if (!coverDataUrl && blob.size <= 180000) {
      coverDataUrl = await blobToDataUrl(blob);
    }

    const result = {
      accentColor,
      tintRgb,
      coverDataUrl,
    };
    if (artworkCache.size >= 40) {
      const oldest = artworkCache.keys().next().value;
      if (oldest) artworkCache.delete(oldest);
    }
    artworkCache.set(coverUrl, result);
    return result;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function persistMediaTabsState() {
  try {
    const obj = {};
    mediaTabs.forEach((entry, tabId) => {
      obj[String(tabId)] = {
        payload: { ...entry.payload, coverDataUrl: undefined },
        lastUpdated: entry.lastUpdated,
      };
    });
    await chrome.storage.session.set({
      [MEDIA_TABS_KEY]: obj,
      [ACTIVE_MEDIA_TAB_KEY]: activeMediaTabId,
    });
  } catch {}
}

async function relayNowPlayingToJammingTabs(payload, targetJammingTabId = null) {
  if (typeof targetJammingTabId === "number") {
    try {
      await chrome.tabs.sendMessage(targetJammingTabId, { type: "JAMMING_NOW_PLAYING", payload }, { frameId: 0 });
    } catch {}
    return;
  }
  const tabs = await queryTabs({});
  const jammingTabs = tabs.filter((t) => t?.id && isJammingAppUrl(t.url));
  await Promise.all(
    jammingTabs.map((t) =>
      chrome.tabs
        .sendMessage(t.id, { type: "JAMMING_NOW_PLAYING", payload }, { frameId: 0 })
        .catch(() => {})
    )
  );
}

function getTabSafe(tabId) {
  return new Promise((resolve) => {
    try {
      const maybePromise = chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime?.lastError) resolve(null);
        else resolve(tab || null);
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then((tab) => resolve(tab || null)).catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

async function selectActiveMediaEntry() {
  await ensureMediaTabsRestored();
  const now = Date.now();
  const candidates = [];

  for (const [tabId, entry] of Array.from(mediaTabs.entries())) {
    const tab = await getTabSafe(tabId);
    if (!tab || isJammingAppUrl(tab.url)) {
      mediaTabs.delete(tabId);
      continue;
    }
    const isPlaying = Boolean(entry.payload?.isPlaying);
    const isAudible = Boolean(tab.audible);
    if (!isPlaying && now - entry.lastUpdated > MEDIA_PAUSED_GRACE_MS) {
      mediaTabs.delete(tabId);
      continue;
    }
    candidates.push({ tabId, entry, isPlaying, isAudible });
  }

  if (!candidates.length) {
    activeMediaTabId = null;
    return null;
  }

  candidates.sort((a, b) => {
    if (a.isPlaying !== b.isPlaying) return a.isPlaying ? -1 : 1;
    if (a.isPlaying && a.isAudible !== b.isAudible) return a.isAudible ? -1 : 1;
    if (a.isPlaying && b.isPlaying) {
      if (a.tabId === activeMediaTabId) return -1;
      if (b.tabId === activeMediaTabId) return 1;
      return a.tabId - b.tabId;
    }
    return b.entry.lastUpdated - a.entry.lastUpdated;
  });

  const winner = candidates[0];
  activeMediaTabId = winner.tabId;
  return winner;
}

function scheduleSilenceSweep() {
  if (mediaSilenceTimer) {
    clearTimeout(mediaSilenceTimer);
    mediaSilenceTimer = null;
  }
  const hasPaused = Array.from(mediaTabs.values()).some((e) => !e.payload?.isPlaying);
  if (!hasPaused) return;
  mediaSilenceTimer = setTimeout(() => {
    mediaSilenceTimer = null;
    enqueueSyncTask(async () => {
      await broadcastBestMediaState(false);
    });
  }, MEDIA_PAUSED_GRACE_MS + 400);
}

async function relayActivityToJammingTabs(activity, targetJammingTabId = null) {
  const msg = { type: "JAMMING_ACTIVITY_UPDATE", payload: activity ?? null };
  if (typeof targetJammingTabId === "number") {
    try {
      await chrome.tabs.sendMessage(targetJammingTabId, msg, { frameId: 0 });
    } catch {}
    return;
  }
  const tabs = await queryTabs({});
  const jammingTabs = tabs.filter((t) => t?.id && isJammingAppUrl(t.url));
  await Promise.all(
    jammingTabs.map((t) =>
      chrome.tabs.sendMessage(t.id, msg, { frameId: 0 }).catch(() => {})
    )
  );
}

let lastRelayedActivityKey = "";
function buildActivityPayload(mediaPayload) {
  if (!mediaPayload || !mediaPayload.isPlaying || !mediaPayload.title) return null;
  return {
    platform: String(mediaPayload.platform || mediaPayload.app || "Media").trim().slice(0, 32),
    platformKey: String(mediaPayload.platformKey || "other")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "")
      .slice(0, 24) || "other",
    title: String(mediaPayload.title || "").trim().slice(0, 120),
    url: String(mediaPayload.url || mediaPayload.tabUrl || "").trim().slice(0, 300),
    isPlaying: true,
  };
}

async function broadcastBestMediaState(force = false, targetJammingTabId = null) {
  const winner = await selectActiveMediaEntry();
  await persistMediaTabsState();
  scheduleSilenceSweep();

  const isGlobalBroadcast = targetJammingTabId === null;

  if (!winner) {
    if (force || lastRelayedPayloadKey !== "null") {
      if (isGlobalBroadcast) lastRelayedPayloadKey = "null";
      await relayNowPlayingToJammingTabs(null, targetJammingTabId);
    }
    if (force || lastRelayedActivityKey !== "null") {
      if (isGlobalBroadcast) lastRelayedActivityKey = "null";
      await relayActivityToJammingTabs(null, targetJammingTabId);
    }
    return;
  }

  const p = {
    ...winner.entry.payload,
    sourceId: `ext-tab-${winner.tabId}`,
    tabId: winner.tabId,
    sourceTabId: winner.tabId,
    sentAt: Number(winner.entry.payload?.sentAt) || Date.now(),
    ...(winner.entry.payload?.userSeek ? { userSeek: true } : {}),
  };
  const key = JSON.stringify([
    p.sourceId,
    p.title,
    p.artist,
    p.album,
    p.cover,
    p.accentColor || "",
    Boolean(p.coverDataUrl),
    p.isPlaying,
    Math.floor(Number(p.position) || 0),
    Math.floor(Number(p.duration) || 0),
  ]);
  if (force || targetJammingTabId || p.userSeek || key !== lastRelayedPayloadKey) {
    if (isGlobalBroadcast) {
      lastRelayedPayloadKey = key;
      if (winner.entry.payload?.userSeek) {
        winner.entry.payload.userSeek = false;
      }
    }
    await relayNowPlayingToJammingTabs(p, targetJammingTabId);
  }

  const activity = buildActivityPayload(p);
  const actKey = activity ? JSON.stringify([activity.platformKey, activity.title, activity.isPlaying]) : "null";
  if (force || targetJammingTabId || actKey !== lastRelayedActivityKey) {
    if (isGlobalBroadcast) {
      lastRelayedActivityKey = actKey;
    }
    await relayActivityToJammingTabs(activity, targetJammingTabId);
  }
}

function hydrateArtworkAsync(tabId, coverUrl) {
  if (!isSafeHttpUrl(coverUrl) || artworkCache.has(coverUrl) || artworkInFlight.has(coverUrl)) {
    return;
  }
  artworkInFlight.add(coverUrl);
  extractArtworkMeta(coverUrl)
    .then((meta) => {
      artworkInFlight.delete(coverUrl);
      if (!meta) return;
      enqueueSyncTask(async () => {
        const entry = mediaTabs.get(tabId);
        if (!entry || entry.payload?.cover !== coverUrl) return;
        entry.payload = {
          ...entry.payload,
          ...(meta.accentColor ? { accentColor: meta.accentColor } : {}),
          ...(meta.tintRgb ? { tintRgb: meta.tintRgb } : {}),
          ...(meta.coverDataUrl ? { coverDataUrl: meta.coverDataUrl } : {}),
        };
        await broadcastBestMediaState(true);
      });
    })
    .catch(() => {
      artworkInFlight.delete(coverUrl);
    });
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
  const tabs = await queryTabs({});
  const jammingTabs = tabs.filter((tab) => tab?.id && isJammingAppUrl(tab.url));
  await Promise.all(
    jammingTabs.map((tab) =>
      chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => {})
    )
  );
}

let eventQueue = Promise.resolve();
function enqueueSyncTask(task) {
  const next = eventQueue.catch(() => {}).then(task);
  eventQueue = next;
  return next;
}

chrome.runtime.onInstalled?.addListener(() => {
  probeOpenMediaTabs().catch(() => {});
});

chrome.runtime.onStartup?.addListener(() => {
  probeOpenMediaTabs().catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueueSyncTask(async () => {
    await ensureMediaTabsRestored();
    if (mediaTabs.has(tabId)) {
      mediaTabs.delete(tabId);
      await broadcastBestMediaState(true);
    }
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

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab?.url && isLanJammingUrl(tab.url)) {
    chrome.scripting
      ?.executeScript?.({
        target: { tabId },
        files: ["jamming-bridge.js"],
      })
      ?.catch?.(() => {});
  }
  if (changeInfo.audible !== undefined) {
    enqueueSyncTask(async () => {
      await ensureMediaTabsRestored();
      if (mediaTabs.has(tabId)) {
        await broadcastBestMediaState(false);
      }
    });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "JAMMING_REQUEST_NOW_PLAYING") {
    const senderTabId = sender?.tab?.id;
    if (typeof senderTabId !== "number" || !isJammingAppUrl(sender?.tab?.url)) return;
    enqueueSyncTask(async () => {
      await ensureMediaTabsRestored();
      if (mediaTabs.size === 0) {
        await probeOpenMediaTabs();
      }
      await broadcastBestMediaState(true, senderTabId);
    });
    return;
  }

  if (msg.type === "EXT_MEDIA_UPDATE") {
    const senderTabId = sender?.tab?.id;
    if (typeof senderTabId !== "number" || isJammingAppUrl(sender?.tab?.url)) return;
    const raw = msg.payload;
    if (!raw || typeof raw !== "object") return;
    const title = String(raw.title || "").trim();
    if (!title) return;

    enqueueSyncTask(async () => {
      await ensureMediaTabsRestored();
      const existing = mediaTabs.get(senderTabId);
      const rawSentAt = Number(raw.sentAt);
      const sentAt = Number.isFinite(rawSentAt) && rawSentAt > 0 ? rawSentAt : Date.now();
      const userSeek = Boolean(raw.userSeek);
      if (
        existing?.payload &&
        !userSeek &&
        existing.payload.title === title &&
        Number.isFinite(Number(existing.payload.sentAt)) &&
        sentAt < Number(existing.payload.sentAt)
      ) {
        return;
      }

      const cover = isSafeHttpUrl(raw.cover) ? raw.cover.trim() : "";
      const cachedArt = cover ? artworkCache.get(cover) : null;
      const payload = {
        sourceId: `ext-tab-${senderTabId}`,
        tabId: senderTabId,
        sourceTabId: senderTabId,
        sentAt,
        ...(userSeek ? { userSeek: true } : {}),
        title,
        artist: String(raw.artist || "").trim(),
        album: String(raw.album || "").trim(),
        cover,
        ...(cachedArt?.coverDataUrl ? { coverDataUrl: cachedArt.coverDataUrl } : {}),
        ...(cachedArt?.accentColor ? { accentColor: cachedArt.accentColor } : {}),
        ...(cachedArt?.tintRgb ? { tintRgb: cachedArt.tintRgb } : {}),
        app: String(raw.app || "").trim() || "Chrome",
        platform: String(raw.platform || raw.app || "").trim() || "Chrome",
        platformKey: String(raw.platformKey || "").toLowerCase().replace(/[^a-z0-9-]+/g, "").slice(0, 24) || "other",
        url: isSafeHttpUrl(raw.url || raw.tabUrl) ? String(raw.url || raw.tabUrl).trim() : "",
        isPlaying: Boolean(raw.isPlaying),
        position: Number.isFinite(Number(raw.position)) ? Math.max(0, Number(raw.position)) : 0,
        duration: Number.isFinite(Number(raw.duration)) ? Math.max(0, Number(raw.duration)) : 0,
      };
      mediaTabs.set(senderTabId, { payload, lastUpdated: Date.now() });
      await broadcastBestMediaState(false);
      if (cover && !cachedArt) {
        hydrateArtworkAsync(senderTabId, cover);
      }
    });
    return;
  }

  if (msg.type === "EXT_MEDIA_CLEARED") {
    const senderTabId = sender?.tab?.id;
    if (typeof senderTabId !== "number") return;
    enqueueSyncTask(async () => {
      await ensureMediaTabsRestored();
      if (!mediaTabs.has(senderTabId)) return;
      mediaTabs.delete(senderTabId);
      await broadcastBestMediaState(true);
    });
    return;
  }

  if (msg.type === "JAMMING_MEDIA_CONTROL") {
    if (!isJammingAppUrl(sender?.tab?.url)) return;
    if (msg.internal === true) return;
    const action = typeof msg.action === "string" ? msg.action.trim().toLowerCase() : "";
    if (!action) return;
    enqueueSyncTask(async () => {
      await ensureMediaTabsRestored();
      let targetTabId = null;
      if (typeof msg.sourceId === "string" && msg.sourceId.startsWith("ext-tab-")) {
        const parsedId = Number(msg.sourceId.slice("ext-tab-".length));
        if (Number.isInteger(parsedId) && mediaTabs.has(parsedId)) {
          targetTabId = parsedId;
        }
      }
      if (targetTabId === null) {
        const winner = await selectActiveMediaEntry();
        targetTabId = winner?.tabId ?? activeMediaTabId;
      }
      if (typeof targetTabId !== "number") return;
      try {
        await chrome.tabs.sendMessage(targetTabId, {
          type: "EXT_MEDIA_CONTROL",
          action,
          value: msg.value,
        });
      } catch {
        mediaTabs.delete(targetTabId);
        await broadcastBestMediaState(true);
      }
    });
    return;
  }

  if (msg.type === "JAMMING_SET_ISOLATION") {
    const senderTabId = sender?.tab?.id;
    if (typeof senderTabId !== "number" || !isJammingAppUrl(sender?.tab?.url)) return;
    const isolated = msg.isolated !== false;
    enqueueSyncTask(async () => {
      try {
        await chrome.tabs.sendMessage(senderTabId, {
          type: "JAMMING_SET_ISOLATION",
          isolated,
        });
      } catch {}
    });
    return;
  }

  if (msg.type === "JAMMING_RESET_SYNC_TARGET") {
    if (!isJammingAppUrl(sender?.tab?.url)) return;
    enqueueSyncTask(async () => {
      await setSyncedTarget(null, null);
    });
    return;
  }

  if (msg.type === "JAMMING_OPEN_EXTERNAL_TAB") {
    if (!isJammingAppUrl(sender?.tab?.url)) {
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
      const isSenderJammingTab = isJammingAppUrl(sender.tab?.url);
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
    if (!isJammingAppUrl(sender?.tab?.url)) return;
    enqueueSyncTask(async () => {
      const senderJammingTabId =
        sender?.tab?.id && isJammingAppUrl(sender.tab?.url) ? sender.tab.id : null;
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