        import dotenv from "dotenv";
        import crypto from "crypto";
        import dns from "dns/promises";
        import { Readable } from "stream";
        import express from "express";
        import http from "http";
        import path from "path";
        import fs from "fs";
        import os from "os";
        import { fileURLToPath } from "url";
        import cors from "cors";
        import compression from "compression";
        import { Server } from "socket.io";
        import ImageKit from "@imagekit/nodejs";
        import passport from "passport";
        import { Strategy as GoogleStrategy } from "passport-google-oauth20";
        import { Strategy as GitHubStrategy } from "passport-github2";
        import AppleStrategy from "passport-apple";
        import nodemailer from "nodemailer";
        import mongoose from "mongoose";

        import { connectDB } from "./lib/db.js";
        import User from "./models/user.model.js";
        import Room from "./models/room.model.js";
        import Message from "./models/message.model.js";
        import DirectMessage from "./models/directMessage.model.js";
        import StudyLog from "./models/studyLog.model.js";

        const __filename = fileURLToPath(import.meta.url);
        const __dirname = path.dirname(__filename);

        dotenv.config({ path: path.resolve(__dirname, "../.env") });

        const app = express();
        app.set("trust proxy", 1);
        const server = http.createServer(app);
        const PORT = process.env.PORT || 3000;
        const SERVER_PORT = String(PORT);
        const ALLOWED_CORS_ORIGINS = new Set(
        [
            process.env.RENDER_EXTERNAL_URL || "",
            process.env.BASE_URL || "",
            process.env.CLIENT_URL || "",
            process.env.APP_URL || "",
            "https://cliko.cc",
            "https://www.cliko.cc",
            "https://jamming-lsy7.onrender.com",
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            `http://localhost:${SERVER_PORT}`,
            `http://127.0.0.1:${SERVER_PORT}`,
        ]
            .map((raw) => {
            try {
                return raw ? new URL(raw.trim()).origin : "";
            } catch {
                return "";
            }
            })
            .filter(Boolean)
        );

        function extractHostnameFromHostHeader(rawHost) {
        const clean = String(rawHost || "").trim().toLowerCase();
        if (!clean) return "";
        if (clean.startsWith("[")) {
            const endIdx = clean.indexOf("]");
            return endIdx !== -1 ? clean.slice(1, endIdx) : clean.slice(1);
        }
        return clean.split(":")[0];
        }

        function isLocalOrLanHostname(hostname) {
        const host = String(hostname || "")
            .toLowerCase()
            .trim()
            .replace(/^\[|\]$/g, "");
        if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
            return true;
        }
        const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (!ipv4) return false;
        const [, a, b, c, d] = ipv4.map(Number);
        if ([a, b, c, d].some((n) => n > 255)) return false;
        return (
            a === 10 ||
            a === 127 ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168)
        );
        }

        function isAllowedCorsOrigin(origin, callback) {
        if (!origin) return callback(null, true);
        try {
            const parsed = new URL(origin);
            if (ALLOWED_CORS_ORIGINS.has(parsed.origin)) {
            return callback(null, true);
            }
            const effectivePort =
            parsed.port || (parsed.protocol === "https:" ? "443" : "80");
            if (
            (parsed.protocol === "http:" || parsed.protocol === "https:") &&
            isLocalOrLanHostname(parsed.hostname) &&
            effectivePort === SERVER_PORT
            ) {
            return callback(null, true);
            }
        } catch {}
        return callback(null, false);
        }

        const io = new Server(server, {
        cors: {
            origin: isAllowedCorsOrigin,
            methods: ["GET", "POST"],
            credentials: true,
        },
        transports: ["websocket", "polling"],
        pingTimeout: 60000,
        pingInterval: 25000,
        connectionStateRecovery: {
            maxDisconnectionDuration: 2 * 60 * 1000,
        },
        });

        const imagekit = new ImageKit({
        privateKey: process.env.IMAGEKIT_PRIVATE_KEY || "placeholder_key",
        });

        const mailTransporter = nodemailer.createTransport(
        process.env.SMTP_HOST
            ? {
                host: process.env.SMTP_HOST,
                port: Number(process.env.SMTP_PORT || 587),
                secure: false,
                auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS,
                },
            }
            : {
                service: "gmail",
                auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS,
                },
            }
        );

        function escapeHtml(str) {
        return String(str || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
        }

        function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
        const hash = crypto.scryptSync(password, salt, 64).toString("hex");
        return { salt, hash };
        }

        function hashResetCode(code) {
        return crypto.createHash("sha256").update(String(code)).digest("hex");
        }

        function buildIdentifierQuery(cleanId) {
        const isEmail = cleanId.includes("@");
        const normalizedPhone = cleanId.replace(/\s+/g, "");
        return {
            isEmail,
            normalizedPhone,
            query: isEmail ? { email: cleanId.toLowerCase() } : { phone: normalizedPhone },
        };
        }

        const VALID_PRESENCE_VALUES = new Set(["online", "benching", "dnd", "ghosted"]);
        const LEGACY_PRESENCE_MAP = {
            idle: "benching",
            invisible: "ghosted",
        };
        const userLiveState = new Map();

        function normalizePresenceValue(raw) {
            const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
            if (LEGACY_PRESENCE_MAP[clean]) return LEGACY_PRESENCE_MAP[clean];
            return VALID_PRESENCE_VALUES.has(clean) ? clean : "online";
        }

        function parseStrictPresenceInput(raw) {
            const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
            if (LEGACY_PRESENCE_MAP[clean]) return LEGACY_PRESENCE_MAP[clean];
            return VALID_PRESENCE_VALUES.has(clean) ? clean : "";
        }

        function getUserShowActivity(user) {
            return user?.privacy?.showActivity !== false;
        }

        function getUserSpotifyPrefs(user) {
            return {
                displayOnProfile: user?.spotify?.displayOnProfile !== false,
                displayAsStatus: user?.spotify?.displayAsStatus !== false,
            };
        }

        function formatRoomActivityFromDoc(room, startedAt) {
            if (!room?.roomCode) return null;
            const ownerPart = Array.isArray(room.participants)
                ? room.participants.find((p) => p?.userId === room.ownerId)
                : null;
            const hostName = ownerPart?.fullName || "Jammer";
            const roomName = String(room.roomName || "").trim() || `${hostName}'s Room`.slice(0, 60);
            const mediaType = room.mediaType || (room.mediaUrl ? inferMediaTypeFromUrl(room.mediaUrl) : "");
            const hasMedia = Boolean(room.mediaUrl || room.localFileName);
            const meta = hasMedia
                ? normalizeRoomMediaMeta(
                    room.mediaMeta,
                    room.mediaUrl || "",
                    mediaType,
                    room.localFileName || "",
                    room.mediaTitle || "",
                    room.mediaThumbnail || ""
                )
                : null;
            return {
                type: "room",
                roomCode: String(room.roomCode),
                roomName,
                mediaTitle: hasMedia ? (meta?.title || String(room.mediaTitle || "").trim()) : "",
                mediaPoster: hasMedia ? sanitizeOptionalHttpThumbnail(meta?.poster || room.mediaThumbnail || "") : "",
                mediaType: hasMedia ? String(meta?.mediaType || mediaType || "") : "",
                label: `In a Room — ${roomName}`,
                startedAt: startedAt || Date.now(),
            };
        }

        async function buildUserLiveActivity(userId, fallbackRoom = null, existingSockets = null) {
            if (!userId) return null;
            const sockets = existingSockets || (await io.in(`user:${userId}`).fetchSockets());
            if (!Array.isArray(sockets) || sockets.length === 0) {
                userLiveState.delete(userId);
                return null;
            }
            const prev = userLiveState.get(userId)?.activity || null;

            let activeRoomCode = "";
            for (const s of sockets) {
                const rc = typeof s.data?.roomCode === "string" ? s.data.roomCode.trim() : "";
                if (rc) {
                    activeRoomCode = rc;
                    if (fallbackRoom?.roomCode === rc) break;
                }
            }

            if (activeRoomCode) {
                const roomDoc =
                    fallbackRoom?.roomCode === activeRoomCode
                        ? fallbackRoom
                        : await Room.findOne({ roomCode: activeRoomCode }).lean().catch(() => null);
                if (roomDoc) {
                    const startedAt =
                        prev?.type === "room" && prev?.roomCode === activeRoomCode && prev?.startedAt
                            ? prev.startedAt
                            : Date.now();
                    return formatRoomActivityFromDoc(roomDoc, startedAt);
                }
            }

            const startedAt =
                prev?.type === "browsing" && prev?.startedAt ? prev.startedAt : Date.now();
            return {
                type: "browsing",
                label: "Browsing Jamming",
                startedAt,
            };
        }

        async function decorateActivityForViewer(activity, viewerId = "") {
            if (!activity) return null;
            if (activity.type !== "room" || !activity.roomCode) {
                return { ...activity };
            }
            let isMember = false;
            if (viewerId) {
                const roomDoc = await Room.findOne({ roomCode: activity.roomCode })
                    .select("ownerId participants.userId")
                    .lean()
                    .catch(() => null);
                if (roomDoc) {
                    isMember =
                        roomDoc.ownerId === viewerId ||
                        (Array.isArray(roomDoc.participants) &&
                            roomDoc.participants.some((p) => p?.userId === viewerId));
                }
            }
            return { ...activity, isMember };
        }

        async function buildEnrichedProfilePayload(user, { viewerId = "", onlineSet = null, isSelf = false } = {}) {
            const base = isSelf ? formatUserResponse(user) : formatPublicProfileResponse(user);
            const userId = user.userId;
            const userSockets = onlineSet ? null : await io.in(`user:${userId}`).fetchSockets();
            const isSocketOnline = onlineSet ? onlineSet.has(userId) : userSockets.length > 0;
            const realPresence = normalizePresenceValue(user.presence);
            const showActivity = getUserShowActivity(user);
            const visibleOnline = Boolean(isSocketOnline && realPresence !== "ghosted");
            const publicPresence = isSelf ? realPresence : (visibleOnline ? realPresence : "offline");

            let activity = null;
            if (isSocketOnline && realPresence !== "ghosted" && showActivity) {
                const rawActivity = await buildUserLiveActivity(userId, null, userSockets);
                activity = rawActivity ? await decorateActivityForViewer(rawActivity, viewerId) : null;
            }

            return {
                ...base,
                isOnline: isSelf ? Boolean(isSocketOnline) : visibleOnline,
                presence: publicPresence,
                activity,
            };
        }
        const MAX_SOCIAL_LINKS = 8;
        const SOCIAL_LINK_META_TIMEOUT_MS = 3000;
        const LEGACY_WEBSITE_LINK_ID = "legacy-website";
        const DISALLOWED_LINK_SCHEMES = new Set([
            "javascript",
            "data",
            "vbscript",
            "file",
            "ftp",
            "blob",
            "about",
            "mailto",
            "tel",
        ]);

        function svgToDataUri(svg) {
            return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
        }

        const KNOWN_SOCIAL_PLATFORMS = [
            {
                key: "pinterest",
                label: "Pinterest",
                domain: "pinterest.com",
                match: (host) =>
                    host === "pin.it" ||
                    host.endsWith(".pin.it") ||
                    host === "pinterest.com" ||
                    host.endsWith(".pinterest.com") ||
                    /^(?:[a-z0-9-]+\.)*pinterest\.(?:com|co\.[a-z]{2}|[a-z]{2,3})(?:\.[a-z]{2})?$/.test(host),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#E60023"/><path fill="#fff" d="M12.1 5.6c-3.9 0-5.9 2.6-5.9 5.3 0 1.3.7 2.9 1.9 3.4.2.1.3 0 .4-.2l.3-1.1c0-.1 0-.2-.1-.4-.4-.5-.7-1.2-.7-2 0-1.9 1.5-3.8 3.9-3.8 2.1 0 3.5 1.4 3.5 3.3 0 2.3-1.2 4.1-2.8 4.1-.9 0-1.5-.7-1.3-1.6.2-1 .7-2.1.7-2.8 0-.6-.4-1.2-1.1-1.2-.8 0-1.5.8-1.5 1.9 0 .7.2 1.2.2 1.2l-.9 3.9c-.2 1-.1 2.4 0 2.6 0 .1.1.1.2 0 .1-.1 1.1-1.4 1.4-2.5l.6-2.2c.3.6 1.2 1 2.1 1 2.7 0 4.6-2.5 4.6-5.7 0-2.9-2.4-5.2-5.5-5.2z"/></svg>'
                ),
            },
            {
                key: "instagram",
                label: "Instagram",
                domain: "instagram.com",
                match: (host) =>
                    host === "instagram.com" ||
                    host.endsWith(".instagram.com") ||
                    host === "instagr.am" ||
                    host.endsWith(".instagr.am"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="ig" x1="0" y1="1" x2="1" y2="0"><stop offset="0%" stop-color="#FEDA75"/><stop offset="28%" stop-color="#FA7E1E"/><stop offset="56%" stop-color="#D62976"/><stop offset="82%" stop-color="#962FBF"/><stop offset="100%" stop-color="#4F5BD5"/></linearGradient></defs><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="url(#ig)"/><rect x="5.5" y="5.5" width="13" height="13" rx="3.8" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="12" cy="12" r="3.1" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="15.9" cy="8.1" r="1.05" fill="#fff"/></svg>'
                ),
            },
            {
                key: "youtube",
                label: "YouTube",
                domain: "youtube.com",
                match: (host) =>
                    host === "youtube.com" ||
                    host.endsWith(".youtube.com") ||
                    host === "youtu.be" ||
                    host.endsWith(".youtu.be"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="4.5" width="21" height="15" rx="4.5" fill="#FF0000"/><path fill="#fff" d="M10 8.8l6 3.2-6 3.2V8.8z"/></svg>'
                ),
            },
            {
                key: "github",
                label: "GitHub",
                domain: "github.com",
                match: (host) => host === "github.com" || host.endsWith(".github.com"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#181717" stroke="rgba(255,255,255,0.22)" stroke-width="0.8"/><path fill="#fff" fill-rule="evenodd" d="M12 4.8a7.2 7.2 0 0 0-2.28 14.03c.36.07.49-.16.49-.35v-1.22c-2 .44-2.42-.97-2.42-.97-.33-.83-.8-1.05-.8-1.05-.65-.45.05-.44.05-.44.72.05 1.1.74 1.1.74.64 1.1 1.68.78 2.09.6.06-.47.25-.78.46-.96-1.6-.18-3.28-.8-3.28-3.56 0-.79.28-1.43.74-1.93-.08-.18-.32-.91.07-1.9 0 0 .6-.19 1.98.74a6.8 6.8 0 0 1 3.6 0c1.38-.93 1.98-.74 1.98-.74.39.99.15 1.72.07 1.9.46.5.74 1.14.74 1.93 0 2.77-1.68 3.38-3.29 3.56.26.22.49.66.49 1.33v1.97c0 .19.13.42.5.35A7.2 7.2 0 0 0 12 4.8z"/></svg>'
                ),
            },
            {
                key: "x",
                label: "X",
                domain: "x.com",
                match: (host) =>
                    host === "x.com" ||
                    host.endsWith(".x.com") ||
                    host === "twitter.com" ||
                    host.endsWith(".twitter.com"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#0B0B0F" stroke="rgba(255,255,255,0.24)" stroke-width="0.9"/><path fill="#fff" d="M16.9 6h2.2l-4.8 5.5 5.65 7.5h-4.42l-3.46-4.53L8.1 19H5.9l5.14-5.88L5.62 6h4.53l3.13 4.14L16.9 6zm-.77 11.7h1.22L9.5 7.23H8.19l7.94 10.47z"/></svg>'
                ),
            },
            {
                key: "discord",
                label: "Discord",
                domain: "discord.com",
                match: (host) =>
                    host === "discord.gg" ||
                    host.endsWith(".discord.gg") ||
                    host === "discord.com" ||
                    host.endsWith(".discord.com") ||
                    host === "discordapp.com" ||
                    host.endsWith(".discordapp.com"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#5865F2"/><path fill="#fff" d="M16.8 8.3a11.3 11.3 0 0 0-2.8-.87l-.35.72a10.4 10.4 0 0 0-3.3 0l-.35-.72a11.3 11.3 0 0 0-2.8.87C5.42 10.95 4.94 13.53 5.18 16.07a11.4 11.4 0 0 0 3.43 1.73l.74-1.2a7.4 7.4 0 0 1-1.15-.55l.28-.22a8.2 8.2 0 0 0 7.04 0l.28.22c-.37.22-.76.4-1.15.55l.74 1.2a11.4 11.4 0 0 0 3.43-1.73c.29-2.95-.49-5.51-2.02-7.77zM9.8 14.53c-.68 0-1.23-.62-1.23-1.38 0-.77.54-1.39 1.23-1.39.69 0 1.24.62 1.23 1.39 0 .76-.54 1.38-1.23 1.38zm4.4 0c-.68 0-1.23-.62-1.23-1.38 0-.77.54-1.39 1.23-1.39.69 0 1.24.62 1.23 1.39 0 .76-.54 1.38-1.23 1.38z"/></svg>'
                ),
            },
            {
                key: "linkedin",
                label: "LinkedIn",
                domain: "linkedin.com",
                match: (host) => host === "linkedin.com" || host.endsWith(".linkedin.com"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="1.5" width="21" height="21" rx="4.5" fill="#0A66C2"/><path fill="#fff" d="M7.6 9.9H5.2v7.9h2.4V9.9zM6.4 6.1a1.42 1.42 0 1 0 0 2.84 1.42 1.42 0 0 0 0-2.84zM18.8 13.3c0-2.34-1.25-3.43-2.91-3.43-1.34 0-1.94.74-2.28 1.26V9.9h-2.4c.03.68 0 7.9 0 7.9h2.4v-4.41c0-.24.02-.47.09-.64.19-.47.62-.96 1.34-.96.95 0 1.33.72 1.33 1.78v4.23h2.4v-4.5z"/></svg>'
                ),
            },
            {
                key: "tiktok",
                label: "TikTok",
                domain: "tiktok.com",
                match: (host) => host === "tiktok.com" || host.endsWith(".tiktok.com"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#0B0B0F" stroke="rgba(255,255,255,0.22)" stroke-width="0.9"/><path fill="#25F4EE" d="M14.3 5.6h-2.1v8.7a1.85 1.85 0 1 1-1.3-1.77V10.4a3.95 3.95 0 1 0 3.4 3.9V9.6a5.1 5.1 0 0 0 2.9.9V8.4a3 3 0 0 1-2.9-2.8z" transform="translate(-0.45,-0.3)"/><path fill="#FE2C55" d="M14.3 5.6h-2.1v8.7a1.85 1.85 0 1 1-1.3-1.77V10.4a3.95 3.95 0 1 0 3.4 3.9V9.6a5.1 5.1 0 0 0 2.9.9V8.4a3 3 0 0 1-2.9-2.8z" transform="translate(0.45,0.3)"/><path fill="#fff" d="M14.3 5.6h-2.1v8.7a1.85 1.85 0 1 1-1.3-1.77V10.4a3.95 3.95 0 1 0 3.4 3.9V9.6a5.1 5.1 0 0 0 2.9.9V8.4a3 3 0 0 1-2.9-2.8z"/></svg>'
                ),
            },
            {
                key: "twitch",
                label: "Twitch",
                domain: "twitch.tv",
                match: (host) => host === "twitch.tv" || host.endsWith(".twitch.tv"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#9146FF"/><path fill="#fff" d="M7.3 5.5L5.8 8.3v8.4h3v2.3l2.3-2.3h2.3l4.8-4.8V5.5H7.3zm9.4 5.9l-2.1 2.1h-2.5l-1.9 1.9v-1.9H7.6V7h9.1v4.4zM14 8.7h1.4v3.4H14V8.7zm-3.1 0h1.4v3.4h-1.4V8.7z"/></svg>'
                ),
            },
            {
                key: "reddit",
                label: "Reddit",
                domain: "reddit.com",
                match: (host) => host === "reddit.com" || host.endsWith(".reddit.com"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FF4500"/><path fill="#fff" d="M18.4 11.7a1.5 1.5 0 0 0-2.54-1.06 7.3 7.3 0 0 0-3.5-.98l.6-2.8 1.95.42a1.1 1.1 0 1 0 .16-.75l-2.25-.48a.38.38 0 0 0-.45.29l-.67 3.16a7.3 7.3 0 0 0-3.55.98 1.5 1.5 0 1 0-1.64 2.46c-.03.2-.05.4-.05.6 0 2.75 3.18 4.98 7.1 4.98s7.1-2.23 7.1-4.98c0-.2-.02-.4-.05-.6a1.5 1.5 0 0 0 .84-1.24zM9.4 13.7a1.1 1.1 0 1 1 2.2 0 1.1 1.1 0 0 1-2.2 0zm5.2 2.9c-.74.74-2.16.8-2.6.8s-1.86-.06-2.6-.8a.38.38 0 0 1 .54-.54c.47.47 1.48.59 2.06.59s1.59-.12 2.06-.59a.38.38 0 0 1 .54.54zm-.2-1.8a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2z"/></svg>'
                ),
            },
            {
                key: "snapchat",
                label: "Snapchat",
                domain: "snapchat.com",
                match: (host) => host === "snapchat.com" || host.endsWith(".snapchat.com"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#FFFC00"/><path fill="#fff" stroke="#000" stroke-width="1.25" stroke-linejoin="round" d="M12 5.4c2.4 0 3.9 1.68 3.9 4.2v1.25l1.05-.33a.62.62 0 0 1 .4 1.17l-1.35.62c.12.76.82 2.13 2.35 2.52.27.07.3.42.06.55-.52.28-1.15.42-1.84.51-.12.34-.18.7-.42.84-.27.15-.74.05-1.35.14-.62.08-1.26.78-2.8.78s-2.18-.7-2.8-.78c-.61-.09-1.08.01-1.35-.14-.24-.14-.3-.5-.42-.84-.69-.09-1.32-.23-1.84-.51-.24-.13-.21-.48.06-.55 1.53-.39 2.23-1.76 2.35-2.52l-1.35-.62a.62.62 0 0 1 .4-1.17l1.05.33V9.6c0-2.52 1.5-4.2 3.9-4.2z"/></svg>'
                ),
            },
            {
                key: "soundcloud",
                label: "SoundCloud",
                domain: "soundcloud.com",
                match: (host) => host === "soundcloud.com" || host.endsWith(".soundcloud.com"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#FF5500"/><path fill="#fff" d="M16.9 11.4a2.4 2.4 0 0 0-.62.08 3.6 3.6 0 0 0-6.83-.68v4.85h7.45a2.12 2.12 0 0 0 0-4.25zM8.2 11.3h-.95v4.35h.95V11.3zm-1.85.95H5.4v3.4h.95v-3.4zm-1.85 1.1H3.7v2.3h.8v-2.3z"/></svg>'
                ),
            },
            {
                key: "spotify",
                label: "Spotify",
                domain: "open.spotify.com",
                match: (host) =>
                    host === "open.spotify.com" ||
                    host === "spotify.com" ||
                    host.endsWith(".spotify.com") ||
                    host === "spoti.fi" ||
                    host.endsWith(".spoti.fi"),
                iconUrl: svgToDataUri(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#1DB954"/><path fill="#fff" d="M16.59 14.42c-.18.3-.56.39-.86.21-2.35-1.44-5.3-1.76-8.79-.96-.33.07-.67-.14-.74-.47-.08-.34.13-.67.47-.75 3.81-.87 7.07-.5 9.71 1.12.29.18.39.56.21.85zm1.22-2.72c-.23.37-.71.48-1.07.26-2.69-1.65-6.79-2.13-9.97-1.17-.41.13-.85-.1-.97-.52-.13-.41.11-.85.52-.97 3.63-1.1 8.15-.57 11.23 1.33.37.23.48.71.26 1.07zm.11-2.84c-3.23-1.91-8.54-2.09-11.62-1.15-.49.15-1.02-.13-1.17-.62-.15-.49.13-1.02.62-1.17 3.53-1.07 9.4-.86 13.12 1.34.44.26.59.84.33 1.28-.27.44-.84.59-1.28.32z"/></svg>'
                ),
            },
        ];

        function stripCommonSubdomain(hostname) {
            return String(hostname || "").toLowerCase().trim().replace(/^(?:www|m|mobile)\./, "");
        }

        function matchKnownSocialPlatform(rawUrl) {
            try {
                const host = stripCommonSubdomain(new URL(rawUrl).hostname);
                return KNOWN_SOCIAL_PLATFORMS.find((p) => p.match(host)) || null;
            } catch {
                return null;
            }
        }

        function capitalizeDomainLabel(domain) {
            const clean = stripCommonSubdomain(domain);
            if (!clean) return "Website";
            const parts = clean.split(".").filter(Boolean);
            let stem = parts[0] || clean;
            if (parts.length >= 3 && parts[parts.length - 1].length === 2 && ["co", "com", "org", "net", "gov", "edu", "ac"].includes(parts[parts.length - 2])) {
                stem = parts[parts.length - 3] || stem;
            } else if (parts.length >= 2) {
                stem = parts[parts.length - 2] || stem;
            }
            const words = stem.split(/[-_]+/).filter(Boolean);
            if (!words.length) return "Website";
            return words
                .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
                .join(" ")
                .slice(0, 48);
        }

        function buildGoogleFaviconUrl(domain) {
            const clean = stripCommonSubdomain(domain);
            if (!clean) return "";
            return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(clean)}&sz=64`;
        }

        function isSafeSocialIconUrl(raw) {
            const clean = typeof raw === "string" ? raw.trim() : "";
            if (!clean || clean.length > 4000) return false;
            if (clean.startsWith("data:image/svg+xml;charset=utf-8,")) return true;
            return isValidSafeHttpUrl(clean);
        }

        function normalizeSocialLinkInputUrl(raw) {
            if (typeof raw !== "string") {
                return { ok: false, error: "Please enter a valid http/https website URL." };
            }
            const trimmed = raw.trim();
            if (!trimmed) {
                return { ok: false, error: "Please paste a profile or website link." };
            }
            if (trimmed.length > 500 || /\s/.test(trimmed) || trimmed.startsWith("//")) {
                return { ok: false, error: "Please enter a valid http/https website URL." };
            }

            const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
            let candidate = trimmed;
            if (schemeMatch) {
                const scheme = schemeMatch[1].toLowerCase();
                if (scheme === "http" || scheme === "https") {
                    if (!/^https?:\/\/[^/]/i.test(trimmed)) {
                        return { ok: false, error: "Please enter a valid http/https website URL." };
                    }
                    candidate = trimmed;
                } else if (DISALLOWED_LINK_SCHEMES.has(scheme) || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
                    return { ok: false, error: "Only http:// and https:// links are allowed." };
                } else {
                    const afterColon = trimmed.slice(schemeMatch[0].length);
                    if (!/^\d{1,5}(?:[/?#]|$)/.test(afterColon)) {
                        return { ok: false, error: "Only http:// and https:// links are allowed." };
                    }
                    candidate = `https://${trimmed}`;
                }
            } else {
                candidate = `https://${trimmed}`;
            }

            try {
                const parsed = new URL(candidate);
                if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
                    return { ok: false, error: "Only http:// and https:// links are allowed." };
                }
                if (parsed.username || parsed.password) {
                    return { ok: false, error: "Please remove credentials from the link URL." };
                }
                const host = parsed.hostname.toLowerCase();
                if (!host || !host.includes(".")) {
                    return { ok: false, error: "Please enter a valid website URL (e.g. https://example.com)." };
                }
                return { ok: true, url: candidate, domain: stripCommonSubdomain(host) };
            } catch {
                return { ok: false, error: "Please enter a valid http/https website URL." };
            }
        }

        function buildSyncSocialLinkFallback(rawUrl, id = LEGACY_WEBSITE_LINK_ID) {
            const normalized = normalizeSocialLinkInputUrl(rawUrl);
            if (!normalized.ok) return null;
            const known = matchKnownSocialPlatform(normalized.url);
            if (known) {
                return {
                    id,
                    url: normalized.url,
                    label: known.label,
                    iconUrl: known.iconUrl,
                    domain: known.domain,
                };
            }
            return {
                id,
                url: normalized.url,
                label: capitalizeDomainLabel(normalized.domain),
                iconUrl: buildGoogleFaviconUrl(normalized.domain),
                domain: normalized.domain,
            };
        }

        function cleanCustomSiteName(rawName, domain) {
            let s = String(rawName || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
            if (!s || isGenericBlockedPageTitle(s) || looksLikeRawUrlOrId(s)) {
                return capitalizeDomainLabel(domain);
            }
            const parts = s.split(/\s*(?:\||—|–|·|•|\s-\s)\s*/).map((p) => p.trim()).filter(Boolean);
            if (parts.length > 1) {
                const picked = parts.find((p) => !isGenericBlockedPageTitle(p) && !looksLikeRawUrlOrId(p) && p.length >= 2) || parts[0];
                s = picked;
            }
            if (!s || isGenericBlockedPageTitle(s)) {
                return capitalizeDomainLabel(domain);
            }
            return s.slice(0, 48);
        }

        function extractHtmlFaviconUrl(html, baseUrl) {
            const linkTags = html.match(/<link\b[^>]*>/gi) || [];
            const candidates = [];
            for (const tag of linkTags) {
                const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
                const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
                if (!relMatch || !hrefMatch) continue;
                const rel = decodeHtmlEntitiesBasic(relMatch[1] ?? relMatch[2] ?? relMatch[3] ?? "").toLowerCase().trim();
                const rawHref = decodeHtmlEntitiesBasic(hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "").trim();
                if (!rawHref) continue;

                const tokens = rel.split(/\s+/);
                let score = 0;
                if (tokens.includes("apple-touch-icon") || tokens.includes("apple-touch-icon-precomposed")) {
                    score = 300;
                } else if (tokens.includes("icon")) {
                    score = 200;
                } else {
                    continue;
                }

                const sizesMatch = tag.match(/\bsizes\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
                const sizes = (sizesMatch?.[1] ?? sizesMatch?.[2] ?? sizesMatch?.[3] ?? "").toLowerCase();
                if (sizes === "any") {
                    score += 80;
                } else {
                    const sizeNumMatch = sizes.match(/(\d{2,4})x\1/);
                    if (sizeNumMatch) {
                        const px = Math.min(Number(sizeNumMatch[1]) || 0, 256);
                        score += Math.round(px / 4);
                    }
                }
                const typeMatch = tag.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
                const mime = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? "").toLowerCase();
                if (mime.includes("svg")) score += 40;
                else if (mime.includes("png")) score += 20;

                try {
                    const resolved = new URL(rawHref, baseUrl).href;
                    const safe = sanitizeOptionalHttpThumbnail(resolved);
                    if (safe) candidates.push({ url: safe, score });
                } catch {}
            }
            candidates.sort((a, b) => b.score - a.score);
            return candidates[0]?.url || "";
        }

        async function resolveSocialLinkMetadata(rawUrl) {
            const fallback = buildSyncSocialLinkFallback(rawUrl, "");
            if (!fallback) return null;

            const pastedUrl = fallback.url;
            const totalController = new AbortController();
            const totalTimer = setTimeout(() => totalController.abort(), SOCIAL_LINK_META_TIMEOUT_MS);
            let resolvedUrl = pastedUrl;
            let resolvedDomain = fallback.domain;

            try {
                const { response, finalUrl } = await fetchWithSafeRedirects(
                    pastedUrl,
                    {
                        headers: {
                            "User-Agent": MEDIA_BROWSER_USER_AGENT,
                            Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
                            "Accept-Language": "en-US,en;q=0.9",
                        },
                        timeoutMs: SOCIAL_LINK_META_TIMEOUT_MS,
                        signal: totalController.signal,
                    },
                    5
                );
                if (finalUrl && isValidSafeHttpUrl(finalUrl)) {
                    resolvedUrl = finalUrl;
                    try {
                        resolvedDomain = stripCommonSubdomain(new URL(finalUrl).hostname) || fallback.domain;
                    } catch {}
                }

                const knownAfterRedirect = matchKnownSocialPlatform(resolvedUrl);
                if (knownAfterRedirect) {
                    try { await response.body?.cancel?.(); } catch {}
                    return {
                        url: pastedUrl,
                        label: knownAfterRedirect.label,
                        iconUrl: knownAfterRedirect.iconUrl,
                        domain: knownAfterRedirect.domain,
                    };
                }

                const knownOriginal = matchKnownSocialPlatform(pastedUrl);
                if (knownOriginal) {
                    try { await response.body?.cancel?.(); } catch {}
                    return {
                        url: pastedUrl,
                        label: knownOriginal.label,
                        iconUrl: knownOriginal.iconUrl,
                        domain: knownOriginal.domain,
                    };
                }

                const ct = String(response.headers.get("content-type") || "").toLowerCase();
                if (response.ok && (ct.includes("text/html") || ct.includes("application/xhtml"))) {
                    let html = "";
                    const maxBytes = 102400;
                    if (response.body?.getReader) {
                        const reader = response.body.getReader();
                        const chunks = [];
                        let bytes = 0;
                        while (bytes < maxBytes) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            if (value && value.byteLength > 0) {
                                chunks.push(value);
                                bytes += value.byteLength;
                            }
                        }
                        try { await reader.cancel(); } catch {}
                        html = Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8");
                    } else {
                        html = (await response.text()).slice(0, maxBytes);
                    }

                    const ogSiteName = extractHtmlMetaContent(html, "property", "og:site_name");
                    const titleTagMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
                    const rawTitle = titleTagMatch?.[1] ? decodeHtmlEntitiesBasic(titleTagMatch[1]).trim() : "";
                    const label = ogSiteName
                        ? cleanCustomSiteName(ogSiteName, resolvedDomain)
                        : rawTitle
                        ? cleanCustomSiteName(rawTitle, resolvedDomain)
                        : capitalizeDomainLabel(resolvedDomain);
                    const faviconUrl = extractHtmlFaviconUrl(html, resolvedUrl) || buildGoogleFaviconUrl(resolvedDomain);

                    return {
                        url: pastedUrl,
                        label,
                        iconUrl: faviconUrl,
                        domain: resolvedDomain,
                    };
                }
                try { await response.body?.cancel?.(); } catch {}
            } catch {} finally {
                clearTimeout(totalTimer);
            }

            const knownFallback = matchKnownSocialPlatform(resolvedUrl) || matchKnownSocialPlatform(pastedUrl);
            if (knownFallback) {
                return {
                    url: pastedUrl,
                    label: knownFallback.label,
                    iconUrl: knownFallback.iconUrl,
                    domain: knownFallback.domain,
                };
            }

            return {
                url: pastedUrl,
                label: capitalizeDomainLabel(resolvedDomain),
                iconUrl: buildGoogleFaviconUrl(resolvedDomain),
                domain: resolvedDomain,
            };
        }

        function formatSocialLinksForUser(user) {
            const rawList = Array.isArray(user?.socialLinks) ? user.socialLinks : [];
            const sanitized = [];
            for (const entry of rawList) {
                if (!entry || typeof entry !== "object") continue;
                const normalized = normalizeSocialLinkInputUrl(entry.url);
                if (!normalized.ok) continue;
                const id = typeof entry.id === "string" && entry.id.trim()
                    ? entry.id.trim().slice(0, 64)
                    : crypto.randomUUID();
                const known = matchKnownSocialPlatform(normalized.url) ||
                    (entry.domain ? KNOWN_SOCIAL_PLATFORMS.find((p) => p.match(stripCommonSubdomain(entry.domain))) : null);
                const domain = stripCommonSubdomain(entry.domain || known?.domain || normalized.domain) || normalized.domain;
                const label = known
                    ? known.label
                    : (typeof entry.label === "string" && entry.label.trim()
                        ? entry.label.trim().slice(0, 48)
                        : capitalizeDomainLabel(domain));
                const iconUrl = known
                    ? known.iconUrl
                    : (isSafeSocialIconUrl(entry.iconUrl)
                        ? entry.iconUrl.trim()
                        : buildGoogleFaviconUrl(domain));
                sanitized.push({ id, url: normalized.url, label, iconUrl, domain });
                if (sanitized.length >= MAX_SOCIAL_LINKS) break;
            }
            if (sanitized.length > 0) return sanitized;

            const legacyRaw =
                (typeof user?.website === "string" && user.website.trim()) ||
                (typeof user?.socialLink === "string" && user.socialLink.trim()) ||
                "";
            if (legacyRaw) {
                const legacyEntry = buildSyncSocialLinkFallback(legacyRaw, LEGACY_WEBSITE_LINK_ID);
                if (legacyEntry) return [legacyEntry];
            }
            return [];
        }

        function ensureUserSocialLinksArray(user) {
            if (!Array.isArray(user.socialLinks)) {
                user.socialLinks = [];
            }
            if (user.socialLinks.length === 0) {
                const legacyRaw =
                    (typeof user.website === "string" && user.website.trim()) ||
                    (typeof user.socialLink === "string" && user.socialLink.trim()) ||
                    "";
                if (legacyRaw) {
                    const legacyEntry = buildSyncSocialLinkFallback(legacyRaw, LEGACY_WEBSITE_LINK_ID);
                    if (legacyEntry) {
                        user.socialLinks.push(legacyEntry);
                    }
                }
            }
        }

        function formatPublicProfileResponse(user) {
        const socialLinks = formatSocialLinksForUser(user);
        const hasSpotifyToken = Boolean(user.spotifyRefreshToken || user.spotifyAccessToken);
        const spotifyPrefs = getUserSpotifyPrefs(user);
        return {
            userId: user.userId,
            fullName: user.fullName || "Jammer",
            profilePic: user.profilePic || "img/dev.jpg",
            bannerUrl: user.bannerUrl || "",
            username: user.username || "",
            pronouns: user.pronouns || "",
            country: user.country || "",
            status: user.status || "",
            presence: normalizePresenceValue(user.presence),
            website: socialLinks[0]?.url || "",
            socialLinks,
            favoriteGenre: user.favoriteGenre || "",
            bio: user.bio || "",
            spotifyConnected: Boolean(hasSpotifyToken && spotifyPrefs.displayOnProfile),
            spotifyDisplayOnProfile: spotifyPrefs.displayOnProfile,
            spotifyDisplayAsStatus: spotifyPrefs.displayAsStatus,
            createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
        };
        }

        function formatUserResponse(user) {
        const spotifyPrefs = getUserSpotifyPrefs(user);
        return {
            ...formatPublicProfileResponse(user),
            spotifyConnected: Boolean(user.spotifyRefreshToken || user.spotifyAccessToken),
            spotifyDisplayName: user.spotifyDisplayName || "",
            spotify: {
                displayOnProfile: spotifyPrefs.displayOnProfile,
                displayAsStatus: spotifyPrefs.displayAsStatus,
            },
            privacy: {
                showActivity: getUserShowActivity(user),
            },
            email: user.email || "",
            phone: user.phone || "",
            provider: user.provider,
            mfaEnabled: Boolean(user.mfaEnabled),
            hasPassword: Boolean(user.passwordHash && user.salt),
            friends: Array.isArray(user.friends) ? user.friends : [],
            blockedUsers: Array.isArray(user.blockedUsers) ? user.blockedUsers : [],
            sentFriendRequests: Array.isArray(user.sentFriendRequests) ? user.sentFriendRequests : [],
            friendRequests: Array.isArray(user.friendRequests)
            ? user.friendRequests.map((reqItem) => ({
                fromUserId: reqItem.fromUserId,
                fullName: reqItem.fullName || "Jammer",
                username: reqItem.username || "",
                profilePic: reqItem.profilePic || "img/dev.jpg",
                createdAt: reqItem.createdAt
                    ? new Date(reqItem.createdAt).toISOString()
                    : new Date().toISOString(),
                }))
            : [],
        };
        }

        const APP_URL = (
        process.env.RENDER_EXTERNAL_URL ||
        process.env.BASE_URL ||
        process.env.CLIENT_URL ||
        process.env.APP_URL ||
        ""
        ).replace(/\/$/, "");

        function isValidSafeHttpUrl(raw) {
        if (typeof raw !== "string") return false;
        try {
            const u = new URL(raw.trim());
            return u.protocol === "http:" || u.protocol === "https:";
        } catch {
            return false;
        }
        }

        function isBlockedHost(hostname) {
        const host = (hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
        if (
            host === "localhost" ||
            host === "0.0.0.0" ||
            host === "::1" ||
            host.endsWith(".local") ||
            host.endsWith(".internal")
        ) {
            return true;
        }
        const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (ipv4) {
            const [, a, b] = ipv4.map(Number);
            if (
            a === 10 ||
            a === 127 ||
            a === 0 ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168)
            ) {
            return true;
            }
        }
        if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")) {
            return true;
        }
        return false;
        }

        const JAMMING_SESSION_COOKIE = "jamming_session";
        const MEDIA_BROWSER_USER_AGENT =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

        const DEV_FALLBACK_SESSION_SECRET = crypto
            .createHash("sha256")
            .update(`${os.hostname()}:${os.homedir()}:${process.cwd()}:jamming-dev-session-v1`)
            .digest("hex");
        const DEV_FALLBACK_SPOTIFY_SECRET = crypto
            .createHash("sha256")
            .update(`${os.hostname()}:${os.homedir()}:${process.cwd()}:jamming-dev-spotify-v1`)
            .digest("hex");
        let warnedMissingSessionSecret = false;
        let warnedMissingSpotifySecret = false;

        function getSessionSecret() {
        const configured =
            process.env.SESSION_SECRET?.trim() ||
            process.env.SPOTIFY_STATE_SECRET?.trim();
        if (configured) return configured;
        if (process.env.NODE_ENV === "production") {
            throw new Error("SESSION_SECRET environment variable is required in production.");
        }
        if (!warnedMissingSessionSecret) {
            warnedMissingSessionSecret = true;
            console.warn(
                "[security] SESSION_SECRET is not set; using a stable local dev secret."
            );
        }
        return DEV_FALLBACK_SESSION_SECRET;
        }

        if (process.env.NODE_ENV === "production" && !process.env.SESSION_SECRET?.trim()) {
        console.error(
            "[FATAL] SESSION_SECRET is missing while NODE_ENV=production. Set SESSION_SECRET in your environment before starting."
        );
        throw new Error("SESSION_SECRET environment variable is required in production.");
        }

        function signSessionCookieToken(userId) {
        const cleanId = String(userId || "").trim();
        if (!cleanId) return "";
        const payload = Buffer.from(
            JSON.stringify({
            userId: cleanId,
            ts: Date.now(),
            })
        ).toString("base64url");
        const sig = crypto
            .createHmac("sha256", getSessionSecret())
            .update(payload)
            .digest("base64url");
        return `${payload}.${sig}`;
        }

        function verifySessionCookieToken(rawToken) {
        if (typeof rawToken !== "string" || !rawToken.includes(".")) return "";
        const parts = rawToken.split(".");
        if (parts.length !== 2) return "";
        const [payload, sig] = parts;
        if (!payload || !sig) return "";
        const expected = crypto
            .createHmac("sha256", getSessionSecret())
            .update(payload)
            .digest("base64url");
        const sigBuf = Buffer.from(sig);
        const expBuf = Buffer.from(expected);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            return "";
        }
        try {
            const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
            const ts = Number(parsed?.ts);
            if (!parsed?.userId || !Number.isFinite(ts) || ts <= 0) return "";
            if (Date.now() - ts > 30 * 24 * 60 * 60 * 1000) return "";
            return String(parsed.userId).trim();
        } catch {
            return "";
        }
        }

        function parseCookieValue(cookieHeader, targetName) {
        if (typeof cookieHeader !== "string" || !cookieHeader) return "";
        const pairs = cookieHeader.split(";");
        for (const pair of pairs) {
            const eqIdx = pair.indexOf("=");
            if (eqIdx === -1) continue;
            const key = pair.slice(0, eqIdx).trim();
            if (key === targetName) {
            try {
                return decodeURIComponent(pair.slice(eqIdx + 1).trim());
            } catch {
                return pair.slice(eqIdx + 1).trim();
            }
            }
        }
        return "";
        }

        function getSessionCookieOptions(req) {
        const forwardedProto = String(req?.headers?.["x-forwarded-proto"] || "")
            .split(",")[0]
            .trim()
            .toLowerCase();
        const hostWithoutPort = extractHostnameFromHostHeader(req?.headers?.host || req?.hostname);
        const isLocalHost = isLocalOrLanHostname(hostWithoutPort);
        const isHttps = Boolean(req?.secure || req?.protocol === "https" || forwardedProto === "https");
        const isSecureCookie = !isLocalHost && isHttps;
        return {
            httpOnly: true,
            sameSite: "lax",
            secure: isSecureCookie,
            path: "/",
        };
        }

        function setJammingSessionCookie(req, res, userId) {
        const token = signSessionCookieToken(userId);
        if (!token || !res?.cookie) return;
        res.cookie(JAMMING_SESSION_COOKIE, token, {
            ...getSessionCookieOptions(req),
            maxAge: 30 * 24 * 60 * 60 * 1000,
        });
        }

        function clearJammingSessionCookie(req, res) {
        if (!res?.clearCookie) return;
        res.clearCookie("connect.sid");
        res.clearCookie("token");
        res.clearCookie(JAMMING_SESSION_COOKIE, getSessionCookieOptions(req));
        }

        async function getAuthenticatedProxyUserId(req) {
        const cookieToken = parseCookieValue(req.headers?.cookie, JAMMING_SESSION_COOKIE);
        const cookieUserId = verifySessionCookieToken(cookieToken);
        if (!cookieUserId) return "";
        const userExists = await User.exists({ userId: cookieUserId });
        return userExists ? cookieUserId : "";
        }

        async function requireSessionUser(req, res, next) {
        try {
            const cookieToken = parseCookieValue(req.headers?.cookie, JAMMING_SESSION_COOKIE);
            const cookieUserId = verifySessionCookieToken(cookieToken);
            if (!cookieUserId) {
            return res.status(401).json({ error: "Authentication required." });
            }
            const userExists = await User.exists({ userId: cookieUserId });
            if (!userExists) {
            return res.status(401).json({ error: "Authentication required." });
            }
            req.authUserId = cookieUserId;
            return next();
        } catch (err) {
            return res.status(500).json({ error: err.message });
        }
        }

        const authRateLimitBuckets = new Map();
        const resetOtpFailedAttempts = new Map();
        const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
        const AUTH_RATE_LIMIT_MAX = 10;
        const MAX_RESET_OTP_ATTEMPTS = 5;

        function createAuthRateLimiter(
        bucketName,
        maxAttempts = AUTH_RATE_LIMIT_MAX,
        windowMs = AUTH_RATE_LIMIT_WINDOW_MS
        ) {
        return (req, res, next) => {
            const now = Date.now();
            const ip = req.ip || req.socket?.remoteAddress || "unknown";
            const key = `${bucketName}:${ip}`;
            const entry = authRateLimitBuckets.get(key);
            if (!entry || now >= entry.resetAt) {
            authRateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
            if (authRateLimitBuckets.size > 5000) {
                for (const [k, v] of authRateLimitBuckets) {
                if (now >= v.resetAt) authRateLimitBuckets.delete(k);
                }
            }
            return next();
            }
            if (entry.count >= maxAttempts) {
            const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            res.setHeader("Retry-After", String(retryAfterSec));
            return res.status(429).json({
                error: "Too many attempts. Please try again later.",
            });
            }
            entry.count += 1;
            return next();
        };
        }

        const loginRateLimiter = createAuthRateLimiter("login");
        const registerRateLimiter = createAuthRateLimiter("register", 15, 15 * 60 * 1000);
        const forgotPasswordRateLimiter = createAuthRateLimiter("forgot-password");
        const resetPasswordRateLimiter = createAuthRateLimiter("reset-password");
        const roomCreateRateLimiter = createAuthRateLimiter("room-create", 20, 15 * 60 * 1000);
        const roomJoinRateLimiter = createAuthRateLimiter("room-join", 40, 15 * 60 * 1000);
        const mediaResolveRateLimiter = createAuthRateLimiter("media-resolve", 30, 60 * 1000);
        const mediaProxyRateLimiter = createAuthRateLimiter("media-proxy", 240, 60 * 1000);
        const appsBrowseRateLimiter = createAuthRateLimiter("apps-browse", 60, 60 * 1000);
        const gifsRateLimiter = createAuthRateLimiter("gifs", 60, 60 * 1000);

        function ipv4FromMappedIpv6(host) {
        const mappedDotted = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
        if (mappedDotted) return mappedDotted[1];
        const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
        if (mappedHex) {
            const hi = parseInt(mappedHex[1], 16);
            const lo = parseInt(mappedHex[2], 16);
            return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
        return "";
        }

        function isBlockedMediaHostOrIp(hostname) {
        const host = String(hostname || "")
            .toLowerCase()
            .trim()
            .replace(/^\[|\]$/g, "")
            .split("%")[0];
        if (!host) return true;
        if (
            host === "localhost" ||
            host.endsWith(".localhost") ||
            host === "0.0.0.0" ||
            host === "::" ||
            host === "::1" ||
            host === "0:0:0:0:0:0:0:1" ||
            host.endsWith(".local") ||
            host.endsWith(".internal")
        ) {
            return true;
        }
        if (isBlockedHost(host)) return true;

        const mappedV4 = ipv4FromMappedIpv6(host);
        const v4Candidate = mappedV4 || host;
        const ipv4 = v4Candidate.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (ipv4) {
            const parts = ipv4.slice(1).map(Number);
            if (parts.some((n) => n < 0 || n > 255)) return true;
            const [a, b] = parts;
            if (
            a === 0 ||
            a === 10 ||
            a === 127 ||
            (a === 100 && b >= 64 && b <= 127) ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            a >= 224
            ) {
            return true;
            }
            return false;
        }

        if (host.includes(":")) {
            if (
            host.startsWith("fc") ||
            host.startsWith("fd") ||
            host.startsWith("fe8") ||
            host.startsWith("fe9") ||
            host.startsWith("fea") ||
            host.startsWith("feb") ||
            host.startsWith("ff")
            ) {
            return true;
            }
        }
        return false;
        }

        async function validateSafeExternalUrl(rawUrl) {
        if (!isValidSafeHttpUrl(rawUrl)) {
            return { ok: false, error: "Valid http:// or https:// URL is required." };
        }
        let parsed;
        try {
            parsed = new URL(rawUrl.trim());
        } catch {
            return { ok: false, error: "Invalid URL format." };
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return { ok: false, error: "Only http:// and https:// URLs are supported." };
        }
        if (isBlockedMediaHostOrIp(parsed.hostname)) {
            return { ok: false, error: "URL host is not allowed." };
        }
        try {
            const records = await dns.lookup(parsed.hostname, { all: true });
            if (!Array.isArray(records) || records.length === 0) {
            return { ok: false, error: "Could not resolve host." };
            }
            if (records.some((rec) => isBlockedMediaHostOrIp(rec?.address))) {
            return { ok: false, error: "Resolved host IP is not allowed." };
            }
        } catch {
            return { ok: false, error: "Could not resolve host." };
        }
        return { ok: true, parsed };
        }

        async function fetchWithSafeRedirects(
        targetUrl,
        { headers = {}, method = "GET", timeoutMs = 12000, signal } = {},
        maxRedirects = 5
        ) {
        let currentUrl = targetUrl;
        for (let hop = 0; hop <= maxRedirects; hop += 1) {
            const check = await validateSafeExternalUrl(currentUrl);
            if (!check.ok) {
            const err = new Error(check.error);
            err.statusCode = 400;
            throw err;
            }

            const hopController = new AbortController();
            const timer = timeoutMs > 0 ? setTimeout(() => hopController.abort(), timeoutMs) : null;
            const onOuterAbort = () => hopController.abort();
            if (signal) {
            if (signal.aborted) hopController.abort();
            else signal.addEventListener("abort", onOuterAbort, { once: true });
            }

            let response;
            try {
            response = await fetch(check.parsed.href, {
                method,
                headers,
                redirect: "manual",
                signal: hopController.signal,
            });
            } finally {
            if (timer) clearTimeout(timer);
            if (signal) signal.removeEventListener("abort", onOuterAbort);
            }

            if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("location");
            try { await response.body?.cancel?.(); } catch {}
            if (!location) {
                return { response, finalUrl: check.parsed.href };
            }
            currentUrl = new URL(location, check.parsed.href).href;
            continue;
            }

            return { response, finalUrl: check.parsed.href };
        }
        const err = new Error("Too many redirects.");
        err.statusCode = 502;
        throw err;
        }

        function getDirectStreamKindFromUrl(rawUrl) {
        try {
            const pathname = new URL(rawUrl).pathname.toLowerCase();
            if (/\.m3u8(?:$|\/)/i.test(pathname)) return "hls";
            if (/\.(mp4|webm)$/i.test(pathname)) return "video";
        } catch {}
        return "";
        }

        function decodeEscapedUrlText(str) {
        return String(str || "")
            .replace(/\\u002[fF]/g, "/")
            .replace(/\\x2[fF]/gi, "/")
            .replace(/\\u0026/gi, "&")
            .replace(/\\x26/gi, "&")
            .replace(/\\u003[dD]/g, "=")
            .replace(/\\+\//g, "/")
            .replace(/&amp;/gi, "&")
            .replace(/&#x2[fF];/gi, "/")
            .replace(/&#47;/g, "/");
        }

        function resolveSafeStreamCandidate(rawCandidate, baseUrl, allowExtensionlessType = "") {
        if (!rawCandidate || typeof rawCandidate !== "string") return null;
        const cleaned = decodeEscapedUrlText(rawCandidate)
            .trim()
            .replace(/^["'`]+|["'`,;)\]}\\]+$/g, "");
        if (!cleaned || /^(?:javascript|data|blob|mailto|about):/i.test(cleaned)) return null;
        if (/[\s<>]/.test(cleaned)) return null;

        let resolved;
        try {
            resolved = new URL(cleaned, baseUrl);
        } catch {
            return null;
        }
        if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
        if (isBlockedMediaHostOrIp(resolved.hostname)) return null;

        const lowerPath = resolved.pathname.toLowerCase();
        if (/\.(js|css|jpg|jpeg|png|gif|webp|svg|ico|woff2?|ttf|eot|vtt|srt|xml|json)$/i.test(lowerPath)) {
            return null;
        }

        if (/\.m3u8(?:$|\/)/i.test(lowerPath)) {
            return { type: "hls", url: resolved.href };
        }
        if (/\.(mp4|webm)$/i.test(lowerPath)) {
            return { type: "video", url: resolved.href };
        }
        if (allowExtensionlessType === "hls" || allowExtensionlessType === "video") {
            return { type: allowExtensionlessType, url: resolved.href };
        }
        return null;
        }

        function extractAttrFromTag(tag, attrName) {
        const match = tag.match(new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
        return match ? (match[1] ?? match[2] ?? match[3] ?? "") : "";
        }

        function scoreStreamCandidate(candidate, weightBonus) {
        let score = weightBonus;
        score += candidate.type === "hls" ? 1000 : 400;
        if (/\.mp4(?:$|[?#])/i.test(candidate.url)) score += 60;
        if (/(?:master|playlist|index|manifest|hls)/i.test(candidate.url)) score += 80;
        if (/(?:preview|teaser|sample|thumb|trailer)/i.test(candidate.url)) score -= 120;
        return score;
        }

        function tryDecodeBase64ToPrintableText(rawB64) {
        const compact = String(rawB64 || "")
            .replace(/\s+/g, "")
            .replace(/-/g, "+")
            .replace(/_/g, "/");
        if (compact.length < 16 || compact.length > 8192 || /[^A-Za-z0-9+/=]/.test(compact)) {
            return "";
        }
        const padLen = compact.length % 4;
        const padded = padLen === 0 ? compact : compact + "=".repeat(4 - padLen);
        let decoded;
        try {
            decoded = Buffer.from(padded, "base64").toString("utf8");
        } catch {
            return "";
        }
        if (!decoded || decoded.length < 8) return "";
        let printable = 0;
        for (let i = 0; i < decoded.length; i += 1) {
            const code = decoded.charCodeAt(i);
            if ((code >= 32 && code <= 126) || code === 9 || code === 10 || code === 13) {
            printable += 1;
            }
        }
        if (printable / decoded.length < 0.9) return "";
        return decoded;
        }

        function extractJwPlayerSources(scanText, pageUrl, addCandidate) {
        const sourcesArrayRegex = /\bsources\s*[:=]\s*(\[[\s\S]{1,4000}?\])/gi;
        let arrMatch;
        while ((arrMatch = sourcesArrayRegex.exec(scanText)) !== null) {
            const block = arrMatch[1];
            const objRegex = /\{([^}]{1,1500})\}/g;
            let objMatch;
            let foundObject = false;
            while ((objMatch = objRegex.exec(block)) !== null) {
            foundObject = true;
            const objText = objMatch[1];
            const urlMatch = objText.match(
                /(?:["']?(?:file|src|source|url)["']?\s*:\s*)(["'`])([^"'`\s<>]+)\1/i
            );
            if (!urlMatch?.[2]) continue;
            const typeMatch = objText.match(/(?:["']?type["']?\s*:\s*)(["'`])([^"'`]+)\1/i);
            const rawType = (typeMatch?.[2] || "").toLowerCase();
            const inferredType = /(?:hls|m3u8|mpegurl)/.test(rawType)
                ? "hls"
                : /(?:mp4|webm|video\/)/.test(rawType)
                ? "video"
                : "";
            const isDefault = /(?:["']?default["']?\s*:\s*true)/i.test(objText);
            addCandidate(urlMatch[2], 280 + (isDefault ? 40 : 0), inferredType);
            }
            if (!foundObject) {
            const strInArrayRegex = /(["'`])([^"'`\s<>]+)\1/g;
            let sMatch;
            while ((sMatch = strInArrayRegex.exec(block)) !== null) {
                addCandidate(sMatch[2], 240);
            }
            }
        }
        }

        function readJsStringLiteral(str, startIdx) {
        const quote = str[startIdx];
        if (quote !== "'" && quote !== '"') return null;
        let out = "";
        let i = startIdx + 1;
        while (i < str.length) {
            const ch = str[i];
            if (ch === "\\") {
            const next = str[i + 1];
            if (next === undefined) break;
            if (next === "n") { out += "\n"; i += 2; continue; }
            if (next === "r") { out += "\r"; i += 2; continue; }
            if (next === "t") { out += "\t"; i += 2; continue; }
            if (next === "x" && /^[0-9a-fA-F]{2}$/.test(str.slice(i + 2, i + 4))) {
                out += String.fromCharCode(parseInt(str.slice(i + 2, i + 4), 16));
                i += 4;
                continue;
            }
            if (next === "u" && /^[0-9a-fA-F]{4}$/.test(str.slice(i + 2, i + 6))) {
                out += String.fromCharCode(parseInt(str.slice(i + 2, i + 6), 16));
                i += 6;
                continue;
            }
            out += next;
            i += 2;
            continue;
            }
            if (ch === quote) {
            return { value: out, endIdx: i + 1 };
            }
            out += ch;
            i += 1;
        }
        return null;
        }

        function unpackDeanEdwardsPackerBlocks(sourceText, maxBlocks = 16) {
        const results = [];
        const text = String(sourceText || "");
        const headerRe = /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{/gi;
        let match;
        while ((match = headerRe.exec(text)) !== null && results.length < maxBlocks) {
            let braceDepth = 1;
            let idx = match.index + match[0].length;
            const limit = Math.min(text.length, idx + 4000);
            while (idx < limit && braceDepth > 0) {
            const ch = text[idx];
            if (ch === "'" || ch === '"') {
                const lit = readJsStringLiteral(text, idx);
                if (!lit) break;
                idx = lit.endIdx;
                continue;
            }
            if (ch === "{") braceDepth += 1;
            else if (ch === "}") braceDepth -= 1;
            idx += 1;
            }
            if (braceDepth !== 0) continue;

            while (idx < text.length && /\s/.test(text[idx])) idx += 1;
            if (text[idx] !== "(") continue;
            idx += 1;
            while (idx < text.length && /\s/.test(text[idx])) idx += 1;

            const payloadLit = readJsStringLiteral(text, idx);
            if (!payloadLit || !payloadLit.value || payloadLit.value.length > 300000) continue;
            idx = payloadLit.endIdx;

            const argsTail = text.slice(idx, Math.min(text.length, idx + 64));
            const radixCountMatch = argsTail.match(/^\s*,\s*(\d{1,3})\s*,\s*(\d{1,5})\s*,\s*/);
            if (!radixCountMatch) continue;
            const radix = Number(radixCountMatch[1]);
            const count = Number(radixCountMatch[2]);
            if (!Number.isInteger(radix) || radix < 2 || radix > 62) continue;
            if (!Number.isInteger(count) || count < 0 || count > 20000) continue;
            idx += radixCountMatch[0].length;

            const keywordsLit = readJsStringLiteral(text, idx);
            if (!keywordsLit || keywordsLit.value.length > 300000) continue;
            idx = keywordsLit.endIdx;

            const splitTail = text.slice(idx, idx + 32);
            if (!/^\s*\.split\s*\(\s*["']\|["']\s*\)/.test(splitTail)) continue;

            const keywords = keywordsLit.value.split("|");
            const encodeToken = (num) => {
            const prefix = num < radix ? "" : encodeToken(Math.floor(num / radix));
            const rem = num % radix;
            const digit = rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36);
            return prefix + digit;
            };

            const dict = new Map();
            const upper = Math.min(count, keywords.length);
            for (let i = upper - 1; i >= 0; i -= 1) {
            if (keywords[i]) {
                dict.set(encodeToken(i), keywords[i]);
            }
            }

            const unpacked = payloadLit.value.replace(/\b\w+\b/g, (tok) =>
            dict.has(tok) ? dict.get(tok) : tok
            );
            if (unpacked && unpacked.length <= 500000) {
            results.push(unpacked);
            }
            headerRe.lastIndex = Math.max(headerRe.lastIndex, idx);
        }
        return results;
        }

        function collectJsonLdVideoNodes(node, outNodes, depth = 0) {
        if (!node || depth > 8) return;
        if (Array.isArray(node)) {
            for (const item of node) collectJsonLdVideoNodes(item, outNodes, depth + 1);
            return;
        }
        if (typeof node !== "object") return;
        const rawType = node["@type"];
        const types = Array.isArray(rawType) ? rawType : rawType ? [rawType] : [];
        const isVideoObject = types.some((t) => String(t || "").toLowerCase() === "videoobject");
        if (isVideoObject || node.contentUrl || node.embedUrl) {
            outNodes.push(node);
        }
        if (node["@graph"]) {
            collectJsonLdVideoNodes(node["@graph"], outNodes, depth + 1);
        }
        for (const key of ["video", "mainEntity", "hasPart"]) {
            if (node[key]) collectJsonLdVideoNodes(node[key], outNodes, depth + 1);
        }
        }

        function extractJsonLdVideoCandidates(html, addCandidate, addIframeUrl) {
        const ldRegex = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
        let match;
        let parsedCount = 0;
        while ((match = ldRegex.exec(html)) !== null && parsedCount < 20) {
            const rawJson = String(match[1] || "").trim();
            if (!rawJson || rawJson.length > 300000) continue;
            parsedCount += 1;
            let parsed;
            try {
            parsed = JSON.parse(rawJson);
            } catch {
            continue;
            }
            const nodes = [];
            collectJsonLdVideoNodes(parsed, nodes, 0);
            for (const node of nodes) {
            const encFmt = String(node.encodingFormat || "").toLowerCase();
            const inferredType = /(?:mpegurl|m3u8|hls)/.test(encFmt)
                ? "hls"
                : /(?:video\/|mp4|webm)/.test(encFmt)
                ? "video"
                : "";
            if (typeof node.contentUrl === "string" && node.contentUrl.trim()) {
                addCandidate(node.contentUrl.trim(), 300, inferredType);
            }
            if (typeof node.embedUrl === "string" && node.embedUrl.trim()) {
                addCandidate(node.embedUrl.trim(), 240);
                if (typeof addIframeUrl === "function") {
                addIframeUrl(node.embedUrl.trim(), 80);
                }
            }
            }
        }
        }

        function collectStreamCandidatesFromText(rawText, pageUrl, addCandidate, baseBonus = 0, b64Depth = 0, packerDepth = 0) {
        const rawSlice = String(rawText || "").slice(0, 1500000);
        const scanText = decodeEscapedUrlText(rawSlice);

        // Safe pure-string unpack for Dean Edwards eval(function(p,a,c,k,e,d)...) blocks (never executes code)
        if (packerDepth < 2 && /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)/i.test(rawSlice)) {
            const unpackedBlocks = unpackDeanEdwardsPackerBlocks(rawSlice);
            for (const block of unpackedBlocks) {
            collectStreamCandidatesFromText(
                block,
                pageUrl,
                addCandidate,
                baseBonus + 140,
                b64Depth,
                packerDepth + 1
            );
            }
        }

        // JW Player sources: [...] blocks
        extractJwPlayerSources(scanText, pageUrl, addCandidate);

        // JW Player / player config file:, source:, src:, hls:, stream:, playlist:, manifest:
        const configRegex =
            /(?:["']?(?:file|source|src|hls|hlsUrl|hls_url|stream|streamUrl|stream_url|videoUrl|video_url|playlist|manifest)["']?\s*[:=]\s*)(["'`])([^"'`\s<>]+)\1/gi;
        let match;
        while ((match = configRegex.exec(scanText)) !== null) {
            addCandidate(match[2], 220 + baseBonus);
        }

        // Standard and escaped .m3u8 / .mp4 / .webm URLs
        const urlRegex =
            /(?:https?:)?\/\/[^\s"'`<>\\()]+\.(?:m3u8|mp4|webm)(?:[^\s"'`<>\\)}\]]*)?/gi;
        while ((match = urlRegex.exec(scanText)) !== null) {
            addCandidate(match[0], 110 + baseBonus);
        }

        // Quoted relative stream paths (e.g. "/hls/abc/master.m3u8")
        const quotedRelativeRegex =
            /(["'`])(\/[^\s"'`<>\\]+\.(?:m3u8|mp4|webm)(?:\?[^\s"'`<>\\]*)?)\1/gi;
        while ((match = quotedRelativeRegex.exec(scanText)) !== null) {
            addCandidate(match[2], 95 + baseBonus);
        }

        // Base64-encoded strings: atob(...) calls and long base64 literals
        if (b64Depth < 2) {
            const seenB64 = new Set();
            let decodedCount = 0;
            const processDecoded = (decodedText, bonusOffset) => {
            if (!decodedText) return;
            if (/(?:\.m3u8|\.mp4|\.webm|https?:\/\/|\/\/|sources|["']file["'])/i.test(decodedText)) {
                collectStreamCandidatesFromText(
                decodedText,
                pageUrl,
                addCandidate,
                baseBonus + bonusOffset,
                b64Depth + 1,
                packerDepth
                );
            } else if (/aHR0c|[A-Za-z0-9+/]{32,}/.test(decodedText) && b64Depth === 0) {
                collectStreamCandidatesFromText(
                decodedText,
                pageUrl,
                addCandidate,
                baseBonus + bonusOffset,
                b64Depth + 1,
                packerDepth
                );
            }
            };

            const atobRegex =
            /atob\s*\(\s*((?:["'`][A-Za-z0-9+/=_\s-]+["'`]\s*(?:\+\s*)?)+)\)/gi;
            while ((match = atobRegex.exec(scanText)) !== null && decodedCount < 250) {
            const rawParts = match[1];
            let joined = "";
            const partRegex = /(["'`])([A-Za-z0-9+/=_\s-]+)\1/g;
            let pMatch;
            while ((pMatch = partRegex.exec(rawParts)) !== null) {
                joined += pMatch[2];
            }
            if (!joined || seenB64.has(joined)) continue;
            seenB64.add(joined);
            decodedCount += 1;
            processDecoded(tryDecodeBase64ToPrintableText(joined), 120);
            }

            const b64LiteralRegex = /(["'`])([A-Za-z0-9+/=_-]{24,8192})\1/g;
            while ((match = b64LiteralRegex.exec(scanText)) !== null && decodedCount < 400) {
            const rawLit = match[2];
            if (seenB64.has(rawLit)) continue;
            seenB64.add(rawLit);
            decodedCount += 1;
            processDecoded(tryDecodeBase64ToPrintableText(rawLit), 90);
            }
        }
        }

        function extractStreamCandidatesFromHtml(html, pageUrl, limit = 5) {
        if (!html || typeof html !== "string") return { candidates: [], jsonLdIframes: [] };
        const bestByUrl = new Map();
        const jsonLdIframes = [];
        const addCandidate = (rawVal, bonus, extType = "") => {
            const candidate = resolveSafeStreamCandidate(rawVal, pageUrl, extType);
            if (!candidate) return;
            const score = scoreStreamCandidate(candidate, bonus);
            const prev = bestByUrl.get(candidate.url);
            if (!prev || score > prev.score) {
            bestByUrl.set(candidate.url, { ...candidate, score });
            }
        };
        const addJsonLdIframe = (rawVal, bonus) => {
            jsonLdIframes.push({ url: rawVal, bonus });
        };

        // 1. <video> / <source> tags
        const mediaTags = html.match(/<(?:video|source)\b[^>]*>/gi) || [];
        for (const tag of mediaTags) {
            const mimeAttr = extractAttrFromTag(tag, "type").toLowerCase();
            const inferredMime = mimeAttr.includes("mpegurl")
            ? "hls"
            : mimeAttr.startsWith("video/")
            ? "video"
            : "";
            for (const attr of ["src", "data-src", "data-hls", "data-stream", "data-file", "data-video", "data-url"]) {
            const val = extractAttrFromTag(tag, attr);
            if (val) addCandidate(val, 250, inferredMime);
            }
        }

        // 2. Player container & element data-embed / data-video / data-player / data-src / data-url attributes
        const dataAttrTags =
            html.match(/<[a-z][a-z0-9-]*\b[^>]*\bdata-(?:embed|video|player|src|url)\s*=[^>]*>/gi) || [];
        for (const tag of dataAttrTags.slice(0, 400)) {
            for (const attr of ["data-embed", "data-video", "data-player", "data-src", "data-url"]) {
            const val = extractAttrFromTag(tag, attr);
            if (val) addCandidate(val, 210);
            }
        }

        // 3. <script type="application/ld+json"> VideoObject entries
        extractJsonLdVideoCandidates(html, addCandidate, addJsonLdIframe);

        // 4. OpenGraph video meta tags
        for (const metaKey of ["og:video:secure_url", "og:video:url", "og:video"]) {
            const metaVal = extractMetaContent(html, "property", metaKey);
            if (metaVal) addCandidate(metaVal, 220);
        }

        // 5. Inline scripts, Dean Edwards packed scripts, JW Player configs, escaped URLs, Base64 payloads
        collectStreamCandidatesFromText(html, pageUrl, addCandidate, 0, 0, 0);

        const candidates = Array.from(bestByUrl.values())
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map((entry) => ({ type: entry.type, streamUrl: entry.url, score: entry.score }));
        return { candidates, jsonLdIframes };
        }

        function extractBestStreamFromHtml(html, pageUrl) {
        const { candidates } = extractStreamCandidatesFromHtml(html, pageUrl, 1);
        const best = candidates[0];
        return best ? { type: best.type, streamUrl: best.streamUrl } : null;
        }

        function extractNestedIframeCandidates(html, pageUrl, extraCandidates = []) {
        if (!html || typeof html !== "string") return [];
        const scored = new Map();
        const addIframeUrl = (rawSrc, baseScore = 0) => {
            if (!rawSrc || typeof rawSrc !== "string") return;
            const cleaned = decodeEscapedUrlText(rawSrc)
            .trim()
            .replace(/^["'`]+|["'`\\]+$/g, "");
            if (!cleaned || cleaned === "about:blank" || /^(?:javascript|data|blob|mailto):/i.test(cleaned)) return;
            let resolved;
            try {
            resolved = new URL(cleaned, pageUrl);
            } catch {
            return;
            }
            if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
            if (resolved.href === pageUrl || isBlockedMediaHostOrIp(resolved.hostname)) return;
            if (
            /\.(?:js|css|jpg|jpeg|png|gif|webp|svg|ico|woff2?|ttf|eot|vtt|srt|xml|json)$/i.test(
                resolved.pathname
            )
            ) {
            return;
            }
            if (
            /(?:googletagmanager|googlesyndication|doubleclick|recaptcha|hcaptcha|challenges\.cloudflare|facebook\.com\/plugins|platform\.twitter\.com|disqus\.com)/i.test(
                resolved.href
            )
            ) {
            return;
            }
            let score = baseScore;
            if (/(?:player|embed|video|stream|watch|turbo|hls|vid)/i.test(resolved.href)) {
            score += 50;
            }
            const prev = scored.get(resolved.href);
            if (prev === undefined || score > prev) {
            scored.set(resolved.href, score);
            }
        };

        for (const extra of extraCandidates) {
            if (extra?.url) addIframeUrl(extra.url, extra.bonus || 60);
        }

        for (const searchHtml of [html, decodeEscapedUrlText(html)]) {
            const iframeTags = searchHtml.match(/<iframe\b[^>]*>/gi) || [];
            for (const tag of iframeTags) {
            const rawSrc =
                extractAttrFromTag(tag, "src") ||
                extractAttrFromTag(tag, "data-src") ||
                extractAttrFromTag(tag, "data-embed") ||
                extractAttrFromTag(tag, "data-player") ||
                extractAttrFromTag(tag, "data-url");
            if (!rawSrc) continue;
            let bonus = 20;
            if (/allowfullscreen/i.test(tag)) bonus += 20;
            if (/(?:player|embed|video|stream|watch)/i.test(tag)) bonus += 30;
            addIframeUrl(rawSrc, bonus);
            }

            const dataPlayerTags =
            searchHtml.match(/<[a-z][a-z0-9-]*\b[^>]*\bdata-(?:embed|player|video)\s*=[^>]*>/gi) || [];
            for (const tag of dataPlayerTags.slice(0, 120)) {
            for (const attr of ["data-embed", "data-player", "data-video"]) {
                const rawVal = extractAttrFromTag(tag, attr);
                if (rawVal && /(?:embed|player|iframe|video|watch|stream)/i.test(rawVal)) {
                addIframeUrl(rawVal, 25);
                }
            }
            }
        }

        const twitterPlayer = extractMetaContent(html, "name", "twitter:player");
        if (twitterPlayer) addIframeUrl(twitterPlayer, 40);

        return Array.from(scored.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 4)
            .map(([url]) => url);
        }

        function buildMediaProxyPath(targetUrl, refererUrl = "", queryUserId = "", isHlsSegment = false) {
        const refPart = refererUrl ? `&referer=${encodeURIComponent(refererUrl)}` : "";
        const uidPart = queryUserId ? `&userId=${encodeURIComponent(queryUserId)}` : "";
        const segPart = isHlsSegment ? "&hlsSegment=1" : "";
        return `/api/media/proxy?url=${encodeURIComponent(targetUrl)}${refPart}${uidPart}${segPart}`;
        }

        function rewriteM3u8Manifest(manifestText, baseUrl, refererUrl = "", queryUserId = "") {
        const lines = String(manifestText || "").split(/\r?\n/);
        return lines
            .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return "";
            if (trimmed.startsWith("#")) {
                return line.replace(/URI=(?:(["'])([^"']+)\1|([^,\s]+))/gi, (fullMatch, quote, quotedUri, unquotedUri) => {
                const rawUri = (quotedUri ?? unquotedUri ?? "").trim();
                if (!rawUri) return fullMatch;
                try {
                    const abs = new URL(rawUri, baseUrl);
                    if (!isValidSafeHttpUrl(abs.href) || isBlockedMediaHostOrIp(abs.hostname)) return fullMatch;
                    const outQuote = quote || '"';
                    return `URI=${outQuote}${buildMediaProxyPath(abs.href, refererUrl, queryUserId, true)}${outQuote}`;
                } catch {
                    return fullMatch;
                }
                });
            }
            try {
                const abs = new URL(trimmed, baseUrl);
                if (!isValidSafeHttpUrl(abs.href) || isBlockedMediaHostOrIp(abs.hostname)) return line;
                return buildMediaProxyPath(abs.href, refererUrl, queryUserId, true);
            } catch {
                return line;
            }
            })
            .join("\n");
        }

        function looksLikeHtmlErrorChunk(chunk) {
        if (!chunk || chunk.length === 0) return false;
        // Skip UTF-8 BOM if present
        let offset = 0;
        if (chunk.length >= 3 && chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf) {
            offset = 3;
        }
        const preview = Buffer.from(chunk.subarray(offset, Math.min(chunk.length, offset + 512)))
            .toString("utf8")
            .trimStart()
            .toLowerCase();
        if (!preview) return false;
        return (
            preview.startsWith("<!doctype") ||
            preview.startsWith("<html") ||
            preview.startsWith("<head") ||
            preview.startsWith("<body") ||
            preview.startsWith("<title") ||
            preview.startsWith("<script") ||
            preview.startsWith("<meta") ||
            preview.startsWith("<style") ||
            preview.startsWith("<h1") ||
            preview.startsWith("<?xml")
        );
        }

        function looksLikeBinaryMediaChunk(chunk) {
        if (!chunk || chunk.length === 0) return false;
        // MPEG-TS sync byte 0x47 at byte 0 and packet stride 188, or ISO BMFF ftyp/moof/styp, or ID3
        if (chunk[0] === 0x47 && (chunk.length < 189 || chunk[188] === 0x47)) {
            return true;
        }
        if (
            chunk.length >= 8 &&
            ((chunk[4] === 0x66 && chunk[5] === 0x74 && chunk[6] === 0x79 && chunk[7] === 0x70) ||
            (chunk[4] === 0x6d && chunk[5] === 0x6f && chunk[6] === 0x6f && chunk[7] === 0x66) ||
            (chunk[4] === 0x73 && chunk[5] === 0x74 && chunk[6] === 0x79 && chunk[7] === 0x70))
        ) {
            return true;
        }
        if (chunk.length >= 3 && chunk[0] === 0x49 && chunk[1] === 0x44 && chunk[2] === 0x33) {
            return true;
        }
        let nonTextBytes = 0;
        const limit = Math.min(chunk.length, 512);
        for (let i = 0; i < limit; i += 1) {
            const b = chunk[i];
            if (b === 0 || (b < 32 && b !== 9 && b !== 10 && b !== 13)) {
            nonTextBytes += 1;
            }
        }
        return nonTextBytes >= 4;
        }

        function startsWithM3u8Magic(chunk) {
        if (!chunk || chunk.length < 7) return false;
        let offset = 0;
        if (chunk.length >= 3 && chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf) {
            offset = 3;
        }
        const preview = Buffer.from(chunk.subarray(offset, Math.min(chunk.length, offset + 64)))
            .toString("utf8")
            .trimStart();
        return preview.startsWith("#EXTM3U");
        }

        async function resolveArchiveItemStream(targetUrl) {
        const match = String(targetUrl || "").match(/^https?:\/\/(?:www\.)?archive\.org\/details\/([^/?#]+)/i);
        if (!match?.[1]) return null;
        const identifier = decodeURIComponent(match[1]);
        if (!/^[a-zA-Z0-9._-]+$/.test(identifier)) return null;
        try {
            const metaUrl = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
            const { response } = await fetchWithSafeRedirects(metaUrl, {
            headers: { "User-Agent": MEDIA_BROWSER_USER_AGENT, Accept: "application/json" },
            timeoutMs: 9000,
            });
            if (!response.ok) return null;
            const data = await response.json().catch(() => null);
            const files = Array.isArray(data?.files) ? data.files : [];
            const mp4Files = files
            .filter((f) => f && typeof f.name === "string" && /\.mp4$/i.test(f.name) && !/thumbs/i.test(f.name))
            .map((f) => {
                const name = f.name;
                const format = String(f.format || "").toLowerCase();
                const is512 = /_512kb\.mp4$/i.test(name) || format.includes("512kb");
                const isH264 = format.includes("h.264") || format.includes("mpeg4");
                const size = Number(f.size) || 0;
                const score = (isH264 ? 200 : 100) + (is512 ? -80 : 40) + (size > 0 && size < 2_500_000_000 ? 20 : 0);
                const encodedPath = name.split("/").map(encodeURIComponent).join("/");
                return {
                type: "video",
                streamUrl: `https://archive.org/download/${encodeURIComponent(identifier)}/${encodedPath}`,
                referer: "https://archive.org/",
                score,
                };
            })
            .sort((a, b) => b.score - a.score)
            .slice(0, 5);
            if (mp4Files.length === 0) return null;
            const ordered = mp4Files.map(({ type, streamUrl, referer }) => ({ type, streamUrl, referer }));
            return {
            type: ordered[0].type,
            streamUrl: ordered[0].streamUrl,
            referer: ordered[0].referer,
            candidates: ordered,
            fallbackEmbedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`,
            };
        } catch {
            return null;
        }
        }

        async function resolveExternalMediaStream(targetUrl) {
        const archiveResolved = await resolveArchiveItemStream(targetUrl);
        if (archiveResolved) return archiveResolved;

        const directKind = getDirectStreamKindFromUrl(targetUrl);
        if (directKind) {
            return {
            type: directKind,
            streamUrl: targetUrl,
            referer: "",
            headers: {},
            candidates: [{ type: directKind, streamUrl: targetUrl, referer: "" }],
            fallbackEmbedUrl: targetUrl,
            };
        }

        const basePageHeaders = {
            "User-Agent": MEDIA_BROWSER_USER_AGENT,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        };

        const resolveController = new AbortController();
        const resolveTimer = setTimeout(() => resolveController.abort(), 20000);
        const visitedUrls = new Set();
        const discoveredCandidates = new Map();
        let fallbackEmbedUrl = "";
        let iframeFetches = 0;
        const MAX_IFRAME_DEPTH = 2;
        const MAX_IFRAME_FETCHES = 6;

        const recordCandidate = (entry, referer, depthBonus = 0) => {
            if (!entry?.streamUrl) return;
            const totalScore = (Number.isFinite(entry.score) ? entry.score : 500) + depthBonus;
            const prev = discoveredCandidates.get(entry.streamUrl);
            if (!prev || totalScore > prev.score) {
            discoveredCandidates.set(entry.streamUrl, {
                type: entry.type,
                streamUrl: entry.streamUrl,
                referer: referer || "",
                score: totalScore,
            });
            }
        };

        async function scanPageAndNestedIframes(pageUrl, refererUrl, depth) {
            if (visitedUrls.has(pageUrl)) return;
            visitedUrls.add(pageUrl);

            const { response, finalUrl } = await fetchWithSafeRedirects(pageUrl, {
            headers: {
                ...basePageHeaders,
                Referer: refererUrl,
            },
            timeoutMs: depth === 0 ? 10000 : 7500,
            signal: resolveController.signal,
            });
            visitedUrls.add(finalUrl);

            const redirectedDirectKind = getDirectStreamKindFromUrl(finalUrl);
            if (redirectedDirectKind) {
            recordCandidate(
                { type: redirectedDirectKind, streamUrl: finalUrl, score: 1200 },
                depth === 0 ? "" : refererUrl,
                depth > 0 ? 50 : 0
            );
            return;
            }

            const contentType = (response.headers.get("content-type") || "").toLowerCase();
            if (contentType.includes("mpegurl")) {
            recordCandidate({ type: "hls", streamUrl: finalUrl, score: 1200 }, refererUrl, depth > 0 ? 50 : 0);
            return;
            }
            if (contentType.startsWith("video/")) {
            recordCandidate({ type: "video", streamUrl: finalUrl, score: 650 }, refererUrl, depth > 0 ? 50 : 0);
            return;
            }
            if (!response.ok) {
            return;
            }

            const html = await response.text();
            const { candidates, jsonLdIframes } = extractStreamCandidatesFromHtml(html, finalUrl, 5);
            const pageReferer = finalUrl || pageUrl;
            for (const c of candidates) {
            recordCandidate(c, pageReferer, depth > 0 ? 20 : 0);
            }

            const nestedIframes = extractNestedIframeCandidates(html, finalUrl, jsonLdIframes);
            if (!fallbackEmbedUrl && nestedIframes.length > 0) {
            fallbackEmbedUrl = nestedIframes[0];
            }

            // Stop scanning nested iframes if we already have a strong non-preview candidate
            const hasStrongCandidate = Array.from(discoveredCandidates.values()).some(
            (c) => c.score >= 500 && !/(?:preview|teaser|sample|thumb|trailer)/i.test(c.streamUrl)
            );
            if (hasStrongCandidate || depth >= MAX_IFRAME_DEPTH) return;

            for (const iframeUrl of nestedIframes) {
            if (iframeFetches >= MAX_IFRAME_FETCHES) break;
            if (visitedUrls.has(iframeUrl)) continue;
            iframeFetches += 1;
            try {
                await scanPageAndNestedIframes(iframeUrl, pageReferer, depth + 1);
                if (discoveredCandidates.size >= 5) break;
            } catch {
                // Skip failing nested iframe and try remaining candidates
            }
            }
        }

        try {
            const originReferer = `${new URL(targetUrl).origin}/`;
            await scanPageAndNestedIframes(targetUrl, originReferer, 0);

            const orderedCandidates = Array.from(discoveredCandidates.values())
            .sort((a, b) => b.score - a.score)
            .slice(0, 5)
            .map(({ type, streamUrl, referer }) => ({ type, streamUrl, referer }));

            const resolvedFallbackEmbed = fallbackEmbedUrl || targetUrl;
            if (orderedCandidates.length > 0) {
            const primary = orderedCandidates[0];
            return {
                type: primary.type,
                streamUrl: primary.streamUrl,
                referer: primary.referer,
                candidates: orderedCandidates,
                fallbackEmbedUrl: resolvedFallbackEmbed,
            };
            }
            return {
            type: "iframe",
            embedUrl: resolvedFallbackEmbed,
            fallbackEmbedUrl: resolvedFallbackEmbed,
            candidates: [],
            };
        } finally {
            clearTimeout(resolveTimer);
        }
        }

        function extractMetaContent(html, attrName, attrValue) {
        const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
        for (const tag of metaTags) {
            const nameMatch = tag.match(
            new RegExp(`${attrName}\\s*=\\s*["']${attrValue}["']`, "i")
            );
            if (!nameMatch) continue;
            const contentMatch = tag.match(/content\s*=\s*["']([^"']+)["']/i);
            if (contentMatch?.[1]) return contentMatch[1];
        }
        return "";
        }

        function decodeJwtPayload(token) {
        if (!token) return {};
        if (typeof token === "object") return token;
        if (typeof token !== "string") return {};
        try {
            const parts = token.split(".");
            if (parts.length < 2) return {};
            const json = Buffer.from(parts[1], "base64url").toString("utf8");
            return JSON.parse(json);
        } catch {
            return {};
        }
        }

        // Helper to save or find OAuth users in MongoDB
        async function upsertOAuthUser({ provider, providerId, fullName, email, profilePic }) {
        const cleanProviderId = String(providerId || "").trim();
        if (!cleanProviderId) {
            throw new Error(`Missing providerId from ${provider} OAuth response.`);
        }

        const normalizedEmail = typeof email === "string" && email.trim()
            ? email.toLowerCase().trim()
            : undefined;

        let user = await User.findOne({
            $or: [
            { provider, providerId: cleanProviderId },
            ...(normalizedEmail ? [{ email: normalizedEmail }] : []),
            ],
        });

        if (!user) {
            user = await User.create({
            userId: `usr_${crypto.randomBytes(6).toString("hex")}`,
            fullName: fullName || "Jammer",
            email: normalizedEmail,
            provider,
            providerId: cleanProviderId,
            profilePic: profilePic || "img/dev.jpg",
            });
        } else {
            user.provider = provider;
            user.providerId = cleanProviderId;
            if (profilePic && user.profilePic === "img/dev.jpg") {
            user.profilePic = profilePic;
            }
            await user.save();
        }
        return user;
        }

        const googleEnabled = Boolean(
        process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
        );
        const githubEnabled = Boolean(
        process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
        );
        const appleEnabled = Boolean(
        process.env.APPLE_CLIENT_ID &&
            process.env.APPLE_TEAM_ID &&
            process.env.APPLE_KEY_ID &&
            (process.env.APPLE_PRIVATE_KEY_LOCATION || process.env.APPLE_PRIVATE_KEY_STRING)
        );

        // --- PASSPORT OAUTH STRATEGIES (Activated when .env keys are present) ---
        if (googleEnabled) {
        passport.use(
            new GoogleStrategy(
            {
                clientID: process.env.GOOGLE_CLIENT_ID,
                clientSecret: process.env.GOOGLE_CLIENT_SECRET,
                callbackURL: APP_URL
                ? `${APP_URL}/api/auth/google/callback`
                : "/api/auth/google/callback",
                proxy: true,
            },
            async (_accessToken, _refreshToken, profile, done) => {
                try {
                const user = await upsertOAuthUser({
                    provider: "google",
                    providerId: profile.id,
                    fullName: profile.displayName,
                    email: profile.emails?.[0]?.value,
                    profilePic: profile.photos?.[0]?.value,
                });
                done(null, user);
                } catch (err) {
                done(err, null);
                }
            }
            )
        );
        }

        if (githubEnabled) {
        passport.use(
            new GitHubStrategy(
            {
                clientID: process.env.GITHUB_CLIENT_ID,
                clientSecret: process.env.GITHUB_CLIENT_SECRET,
                callbackURL: APP_URL
                ? `${APP_URL}/api/auth/github/callback`
                : "/api/auth/github/callback",
                proxy: true,
                scope: ["user:email"],
            },
            async (_accessToken, _refreshToken, profile, done) => {
                try {
                const user = await upsertOAuthUser({
                    provider: "github",
                    providerId: profile.id,
                    fullName: profile.displayName || profile.username,
                    email: profile.emails?.[0]?.value,
                    profilePic: profile.photos?.[0]?.value,
                });
                done(null, user);
                } catch (err) {
                done(err, null);
                }
            }
            )
        );
        }

        if (appleEnabled) {
        passport.use(
            new AppleStrategy(
            {
                clientID: process.env.APPLE_CLIENT_ID,
                teamID: process.env.APPLE_TEAM_ID,
                keyID: process.env.APPLE_KEY_ID,
                privateKeyLocation: process.env.APPLE_PRIVATE_KEY_LOCATION,
                privateKeyString: process.env.APPLE_PRIVATE_KEY_STRING,
                callbackURL: APP_URL
                ? `${APP_URL}/api/auth/apple/callback`
                : "/api/auth/apple/callback",
                proxy: true,
                passReqToCallback: true,
            },
            async (req, _accessToken, _refreshToken, idToken, profile, done) => {
                try {
                const claims = decodeJwtPayload(idToken);
                const appleUser = req?.appleProfile || profile;
                const firstName = appleUser?.name?.firstName || "";
                const lastName = appleUser?.name?.lastName || "";
                const fullName = `${firstName} ${lastName}`.trim() || "Apple User";

                const user = await upsertOAuthUser({
                    provider: "apple",
                    providerId: claims.sub,
                    fullName,
                    email: claims.email,
                });
                done(null, user);
                } catch (err) {
                done(err, null);
                }
            }
            )
        );
        }

        app.use(
        compression({
            filter: (req, res) => {
            if (req.headers["x-no-compression"]) return false;
            const reqPath = req.path || "";
            if (reqPath === "/api/media/proxy" || reqPath.startsWith("/socket.io")) {
                return false;
            }
            return compression.filter(req, res);
            },
        })
        );
        app.use(
        cors({
            origin: isAllowedCorsOrigin,
            credentials: true,
        })
        );
        app.use(express.json({ limit: "2mb" }));
        app.use(express.urlencoded({ extended: true, limit: "2mb" }));
        app.use(passport.initialize());

        // Strictly serve the dedicated frontend/ directory (never expose repo root, backend/, .env, or node_modules/)
        const nestedFrontend = path.join(__dirname, "../../frontend");
        if (
        !fs.existsSync(path.join(nestedFrontend, "index.html")) &&
        !fs.existsSync(path.join(nestedFrontend, "jamming.html"))
        ) {
        throw new Error(`Frontend directory not found at ${nestedFrontend}`);
        }
        const frontendPath = nestedFrontend;

        const spaEntryPath = fs.existsSync(path.join(frontendPath, "index.html"))
        ? path.join(frontendPath, "index.html")
        : path.join(frontendPath, "jamming.html");

        const noCacheStaticOptions = {
        maxAge: 0,
        etag: true,
        lastModified: true,
        setHeaders: (res) => res.setHeader("Cache-Control", "no-cache"),
        };
        app.use("/css", express.static(path.join(frontendPath, "css"), noCacheStaticOptions));
        app.use("/js", express.static(path.join(frontendPath, "js"), noCacheStaticOptions));
        app.use("/img", express.static(path.join(frontendPath, "img"), { maxAge: "7d", etag: true }));
        app.use("/fonts", express.static(path.join(frontendPath, "fonts"), { maxAge: "7d", etag: true }));
        app.use("/assets", express.static(path.join(frontendPath, "assets")));
        app.use(
        "/downloads",
        express.static(path.join(frontendPath, "downloads"), {
            setHeaders: (res, filePath) => {
            if (filePath.toLowerCase().endsWith(".apk")) {
                res.setHeader("Content-Type", "application/vnd.android.package-archive");
                res.setHeader("Content-Disposition", 'attachment; filename="Jamming.apk"');
            }
            },
        })
        );
        app.get("/.well-known/assetlinks.json", (_req, res) => {
        const assetLinksPath = path.join(frontendPath, ".well-known", "assetlinks.json");
        if (!fs.existsSync(assetLinksPath)) {
            return res.status(404).json({ error: "assetlinks.json not found." });
        }
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-cache");
        return res.sendFile(assetLinksPath, { dotfiles: "allow" });
        });
        app.use(
        "/.well-known",
        express.static(path.join(frontendPath, ".well-known"), { dotfiles: "allow" })
        );
        for (const publicFile of ["manifest.webmanifest", "sw.js", "favicon.ico", "jamming.html", "index.html"]) {
        const fullPublicPath = path.join(frontendPath, publicFile);
        app.get(`/${publicFile}`, (_req, res) => {
            if (!fs.existsSync(fullPublicPath)) {
            return res.status(404).send("File not found.");
            }
            if (publicFile === "manifest.webmanifest") {
            res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
            }
            if (publicFile === "sw.js" || publicFile === "jamming.html" || publicFile === "index.html") {
            res.setHeader("Cache-Control", "no-cache");
            }
            return res.sendFile(fullPublicPath);
        });
        }

        // --- CUSTOM JAMMING AUTH ROUTES (SAVED IN MONGODB) ---

        // 1. Register via Email OR Phone Number
        app.post("/api/auth/register", registerRateLimiter, async (req, res) => {
        try {
            const { fullName, identifier, password, profilePic } = req.body || {};
            if (
            typeof fullName !== "string" ||
            typeof identifier !== "string" ||
            typeof password !== "string"
            ) {
            return res.status(400).json({ error: "Name, email/phone, and password are required." });
            }

            const cleanName = fullName.trim().slice(0, 60);
            const cleanId = identifier.trim();
            if (!cleanName || !cleanId || !password) {
            return res.status(400).json({ error: "Name, email/phone, and password are required." });
            }
            if (password.length < 4) {
            return res.status(400).json({ error: "Password must be at least 4 characters." });
            }

            let safeProfilePic = "img/dev.jpg";
            if (profilePic !== undefined && profilePic !== "") {
            const validatedPic = sanitizeProfilePicInput(profilePic);
            if (!validatedPic) {
                return res.status(400).json({ error: "Invalid profile picture format or size." });
            }
            safeProfilePic = validatedPic;
            }

            const isEmail = cleanId.includes("@");
            const normalizedPhone = cleanId.replace(/\s+/g, "");
            if (!isEmail && !normalizedPhone) {
            return res.status(400).json({ error: "Valid email or phone number is required." });
            }

            const query = isEmail
            ? { email: cleanId.toLowerCase() }
            : { phone: normalizedPhone };

            const existing = await User.findOne(query);
            if (existing) {
            return res.status(409).json({
                error: `An account with this ${isEmail ? "email" : "phone number"} already exists.`,
            });
            }

            const { salt, hash } = hashPassword(password);
            const user = await User.create({
            userId: `usr_${crypto.randomBytes(6).toString("hex")}`,
            fullName: cleanName,
            ...(isEmail
                ? { email: cleanId.toLowerCase() }
                : { phone: normalizedPhone }),
            provider: "local",
            passwordHash: hash,
            salt,
            profilePic: safeProfilePic,
            });

            setJammingSessionCookie(req, res, user.userId);
            res.status(201).json(formatUserResponse(user));
        } catch (err) {
            if (err?.code === 11000) {
            return res.status(409).json({ error: "An account with these credentials already exists." });
            }
            res.status(500).json({ error: err.message });
        }
        });

        // 2. Sign in via Email OR Phone Number
        app.post("/api/auth/login", loginRateLimiter, async (req, res) => {
        try {
            const { identifier, password } = req.body || {};
            if (typeof identifier !== "string" || typeof password !== "string") {
            return res.status(400).json({ error: "Email/phone and password are required." });
            }

            const cleanId = identifier.trim();
            if (!cleanId || !password) {
            return res.status(400).json({ error: "Email/phone and password are required." });
            }

            const isEmail = cleanId.includes("@");
            const query = isEmail
            ? { email: cleanId.toLowerCase() }
            : { phone: cleanId.replace(/\s+/g, "") };

            const user = await User.findOne(query);
            if (!user || !user.passwordHash || !user.salt) {
            return res.status(401).json({ error: "Invalid credentials or social login account." });
            }

            const { hash } = hashPassword(password, user.salt);
            const expectedBuf = Buffer.from(user.passwordHash, "hex");
            const actualBuf = Buffer.from(hash, "hex");
            if (
            expectedBuf.length !== actualBuf.length ||
            !crypto.timingSafeEqual(expectedBuf, actualBuf)
            ) {
            return res.status(401).json({ error: "Invalid credentials." });
            }

            setJammingSessionCookie(req, res, user.userId);
            res.json(formatUserResponse(user));
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // 2b. Forgot Password — Generate OTP hash (expires in 10 minutes) & send via email
        app.post("/api/auth/forgot-password", forgotPasswordRateLimiter, async (req, res) => {
        try {
            const { identifier } = req.body || {};
            if (typeof identifier !== "string" || !identifier.trim()) {
            return res.status(400).json({ error: "Email or phone number is required." });
            }

            const cleanId = identifier.trim();
            const { isEmail, normalizedPhone, query } = buildIdentifierQuery(cleanId);
            if (!isEmail && !normalizedPhone) {
            return res.status(400).json({ error: "Valid email or phone number is required." });
            }

            const user = await User.findOne(query);
            if (!user) {
            return res.status(404).json({ error: "No account found with that email or phone number." });
            }
            if (!user.email) {
            return res.status(400).json({
                error: "This account has no email address on file. Use an email account to reset your password.",
            });
            }
            if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
            return res.status(500).json({
                error: "Email service is not configured on the server. Set EMAIL_USER and EMAIL_PASS in backend/.env.",
            });
            }

            const code = crypto.randomInt(100000, 1000000).toString();
            const resetCodeHash = hashResetCode(code);
            const resetCodeExpires = new Date(Date.now() + 10 * 60 * 1000);
            const safeName = escapeHtml(user.fullName || "there");

            await mailTransporter.sendMail({
            from: `"Jamming" <${process.env.EMAIL_USER}>`,
            to: user.email,
            subject: "Your Jamming Password Reset Code",
            text: `Hi ${user.fullName || "there"},\n\nYour 6-digit Jamming password reset code is: ${code}\n\nThis code expires in 10 minutes. If you did not request a password reset, you can safely ignore this email.`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #10162f; color: #ffffff; border-radius: 12px;">
                <h2 style="margin: 0 0 12px; color: #ffd300;">Jamming Password Reset</h2>
                <p style="margin: 0 0 16px; color: #e2e8f0; line-height: 1.5;">Hi ${safeName},</p>
                <p style="margin: 0 0 16px; color: #e2e8f0; line-height: 1.5;">Use the following 6-digit verification code to reset your password:</p>
                <div style="font-size: 30px; font-weight: 700; letter-spacing: 6px; text-align: center; padding: 14px 18px; background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 211, 0, 0.45); border-radius: 10px; color: #ffd300; margin-bottom: 18px;">
                    ${code}
                </div>
                <p style="margin: 0; font-size: 12px; color: #94a3b8;">This code expires in 10 minutes. If you didn't request this, you can safely ignore this email.</p>
                </div>
            `,
            });

            user.resetCodeHash = resetCodeHash;
            user.resetCodeExpires = resetCodeExpires;
            resetOtpFailedAttempts.delete(user.userId);
            await user.save();

            res.json({ message: "A 6-digit reset code has been sent to your email." });
        } catch (err) {
            console.error("Forgot password email error:", err?.message || err);
            res.status(500).json({ error: "Failed to send reset code email. Please try again later." });
        }
        });

        // 2c. Reset Password — Verify 6-digit OTP & update password
        app.post("/api/auth/reset-password", resetPasswordRateLimiter, async (req, res) => {
        try {
            const { identifier, code, newPassword } = req.body || {};
            if (
            typeof identifier !== "string" ||
            typeof code !== "string" ||
            typeof newPassword !== "string"
            ) {
            return res.status(400).json({ error: "Identifier, reset code, and new password are required." });
            }

            const cleanId = identifier.trim();
            const cleanCode = code.trim();
            if (!cleanId || !cleanCode || !newPassword) {
            return res.status(400).json({ error: "Identifier, reset code, and new password are required." });
            }
            if (newPassword.length < 4) {
            return res.status(400).json({ error: "Password must be at least 4 characters." });
            }

            const { isEmail, normalizedPhone, query } = buildIdentifierQuery(cleanId);
            if (!isEmail && !normalizedPhone) {
            return res.status(400).json({ error: "Valid email or phone number is required." });
            }

            const user = await User.findOne(query);
            if (!user) {
            return res.status(404).json({ error: "No account found with that email or phone number." });
            }

            if (!user.resetCodeHash || !user.resetCodeExpires) {
            return res.status(400).json({ error: "No active reset code. Please request a new one." });
            }
            if (new Date(user.resetCodeExpires).getTime() <= Date.now()) {
            user.resetCodeHash = "";
            user.resetCodeExpires = null;
            resetOtpFailedAttempts.delete(user.userId);
            await user.save();
            return res.status(400).json({ error: "Reset code has expired. Please request a new one." });
            }

            const expectedBuf = Buffer.from(user.resetCodeHash, "hex");
            const actualBuf = Buffer.from(hashResetCode(cleanCode), "hex");
            if (
            expectedBuf.length !== actualBuf.length ||
            !crypto.timingSafeEqual(expectedBuf, actualBuf)
            ) {
            const attempts = (resetOtpFailedAttempts.get(user.userId) || 0) + 1;
            if (attempts >= MAX_RESET_OTP_ATTEMPTS) {
                resetOtpFailedAttempts.delete(user.userId);
                user.resetCodeHash = "";
                user.resetCodeExpires = null;
                await user.save();
                return res.status(429).json({
                error: "Too many invalid reset code attempts. Please request a new one.",
                });
            }
            resetOtpFailedAttempts.set(user.userId, attempts);
            return res.status(400).json({ error: "Invalid reset code." });
            }

            const { salt, hash } = hashPassword(newPassword);
            user.passwordHash = hash;
            user.salt = salt;
            user.resetCodeHash = "";
            user.resetCodeExpires = null;
            resetOtpFailedAttempts.delete(user.userId);
            await user.save();

            setJammingSessionCookie(req, res, user.userId);
            res.json({
            message: "Password updated! You are now signed in.",
            user: formatUserResponse(user),
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        function sanitizeProfilePicInput(raw) {
        if (typeof raw !== "string") return null;
        const clean = raw.trim();
        if (!clean) return "img/dev.jpg";
        if (clean === "img/dev.jpg" || clean === "img/profile.jpg" || clean === "img/yuss.jpg") {
            return clean;
        }
        if (
            /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(clean) &&
            clean.length <= 1500000
        ) {
            return clean;
        }
        if (isValidSafeHttpUrl(clean) && clean.length <= 1024) {
            return clean;
        }
        return null;
        }

        function sanitizeBannerUrlInput(raw) {
        if (typeof raw !== "string") return null;
        const clean = raw.trim();
        if (!clean) return "";
        if (
            /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(clean) &&
            clean.length <= 1500000
        ) {
            return clean;
        }
        if (isValidSafeHttpUrl(clean) && clean.length <= 1024) {
            return clean;
        }
        return null;
        }

        // 2c-0. Verify active session cookie and restore current user
        app.get("/api/auth/me", async (req, res) => {
        try {
            const cookieToken = parseCookieValue(req.headers?.cookie, JAMMING_SESSION_COOKIE);
            const cookieUserId = verifySessionCookieToken(cookieToken);
            if (!cookieUserId) {
            return res.status(401).json({ error: "Authentication required." });
            }
            const user = await User.findOne({ userId: cookieUserId })
            .select(
                "userId fullName profilePic bannerUrl username pronouns country status presence website socialLinks favoriteGenre bio spotifyRefreshToken spotifyAccessToken spotifyDisplayName spotify privacy email phone provider mfaEnabled passwordHash salt friends blockedUsers sentFriendRequests friendRequests createdAt"
            )
            .lean();
            if (!user) {
            return res.status(401).json({ error: "Authentication required." });
            }
            setJammingSessionCookie(req, res, user.userId);
            res.setHeader("Cache-Control", "no-store");
            const enriched = await buildEnrichedProfilePayload(user, {
                viewerId: user.userId,
                isSelf: true,
            });
            return res.json({ user: enriched });
        } catch (err) {
            return res.status(500).json({ error: err.message });
        }
        });

        // 2c-bis. Fetch User Account / Profile Details (for Member Since, sync & viewing others)
        app.get("/api/auth/profile", async (req, res) => {
        try {
            const userId = typeof req.query?.userId === "string" ? req.query.userId.trim() : "";
            const viewerId = typeof req.query?.viewerId === "string" ? req.query.viewerId.trim() : "";
            if (!userId) {
            return res.status(400).json({ error: "User ID is required." });
            }
            const user = await User.findOne({ userId }).lean();
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }
            const cookieToken = parseCookieValue(req.headers?.cookie, JAMMING_SESSION_COOKIE);
            const authenticatedUserId = verifySessionCookieToken(cookieToken);
            const isViewingOther = Boolean(
            (viewerId && viewerId !== userId) ||
            (authenticatedUserId && authenticatedUserId !== userId)
            );
            if (authenticatedUserId === userId && !viewerId) {
            setJammingSessionCookie(req, res, user.userId);
            }
            const isSelf = !isViewingOther && authenticatedUserId === userId;
            const viewerForPrivacy = isSelf ? userId : (authenticatedUserId || viewerId || "");
            const enriched = await buildEnrichedProfilePayload(user, {
                viewerId: viewerForPrivacy,
                isSelf,
            });
            res.json({ user: enriched });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // 2d. Update User Account / Profile Settings
        app.put("/api/auth/profile", requireSessionUser, async (req, res) => {
        try {
            const {
            fullName,
            username,
            pronouns,
            email,
            phone,
            country,
            status,
            presence,
            website,
            favoriteGenre,
            bio,
            profilePic,
            bannerUrl,
            mfaEnabled,
            privacy,
            showActivity,
            spotify,
            } = req.body || {};

            if (fullName !== undefined && (typeof fullName !== "string" || !fullName.trim())) {
            return res.status(400).json({ error: "Display name is required." });
            }

            const user = await User.findOne({ userId: req.authUserId });
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }

            if (typeof fullName === "string") {
            user.fullName = fullName.trim().slice(0, 60);
            }

            if (typeof username === "string") {
            user.username = username.trim().replace(/^@+/, "").replace(/\s+/g, "").slice(0, 32);
            }
            if (typeof pronouns === "string") {
            user.pronouns = pronouns.trim().slice(0, 40);
            }

            const nextEmailProvided = typeof email === "string";
            const nextPhoneProvided = typeof phone === "string";
            const cleanNextEmail = nextEmailProvided ? email.trim().toLowerCase() : user.email || "";
            const cleanNextPhone = nextPhoneProvided ? phone.trim().replace(/\s+/g, "").slice(0, 32) : user.phone || "";

            if (nextEmailProvided || nextPhoneProvided) {
            if (!cleanNextEmail && !cleanNextPhone && user.provider === "local") {
                return res.status(400).json({ error: "Keep at least an email or phone number on your account." });
            }
            }

            if (nextEmailProvided) {
            if (!cleanNextEmail) {
                user.email = undefined;
            } else {
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanNextEmail)) {
                return res.status(400).json({ error: "Please enter a valid email address." });
                }
                const existingEmailUser = await User.findOne({
                email: cleanNextEmail,
                userId: { $ne: user.userId },
                });
                if (existingEmailUser) {
                return res.status(409).json({ error: "That email address is already in use." });
                }
                user.email = cleanNextEmail;
            }
            }

            if (nextPhoneProvided) {
            if (!cleanNextPhone) {
                user.phone = undefined;
            } else {
                if (cleanNextPhone.length < 4) {
                return res.status(400).json({ error: "Please enter a valid phone number." });
                }
                const existingPhoneUser = await User.findOne({
                phone: cleanNextPhone,
                userId: { $ne: user.userId },
                });
                if (existingPhoneUser) {
                return res.status(409).json({ error: "That phone number is already in use." });
                }
                user.phone = cleanNextPhone;
            }
            }

            if (typeof country === "string") {
            user.country = country.trim().slice(0, 80);
            }
            if (typeof status === "string") {
            user.status = status.trim().slice(0, 40);
            }
            let presenceChanged = false;
            let showActivityChanged = false;
            if (presence !== undefined) {
            const cleanPresence = parseStrictPresenceInput(presence);
            if (!cleanPresence) {
                return res.status(400).json({ error: "Invalid presence status value." });
            }
            user.presence = cleanPresence;
            presenceChanged = true;
            }
            const nextShowActivity =
                typeof privacy?.showActivity === "boolean"
                    ? privacy.showActivity
                    : typeof showActivity === "boolean"
                    ? showActivity
                    : undefined;
            if (nextShowActivity !== undefined) {
                const prevShow = getUserShowActivity(user);
                user.privacy = { showActivity: nextShowActivity };
                showActivityChanged = prevShow !== nextShowActivity;
            }
            if (spotify && typeof spotify === "object") {
                const prevSpotify = getUserSpotifyPrefs(user);
                user.spotify = {
                    displayOnProfile:
                        typeof spotify.displayOnProfile === "boolean"
                            ? spotify.displayOnProfile
                            : prevSpotify.displayOnProfile,
                    displayAsStatus:
                        typeof spotify.displayAsStatus === "boolean"
                            ? spotify.displayAsStatus
                            : prevSpotify.displayAsStatus,
                };
            }
            if (typeof website === "string") {
            const rawSite = website.trim();
            if (!rawSite) {
                if ((user.website || "").trim()) {
                user.website = "";
                if (Array.isArray(user.socialLinks) && user.socialLinks.length === 1 && user.socialLinks[0]?.id === LEGACY_WEBSITE_LINK_ID) {
                    user.socialLinks = [];
                }
                }
            } else {
                const candidate = /^https?:\/\//i.test(rawSite) ? rawSite : `https://${rawSite}`;
                if (!isValidSafeHttpUrl(candidate)) {
                return res.status(400).json({ error: "Please enter a valid http/https website URL." });
                }
                const nextSite = candidate.slice(0, 200);
                if (nextSite !== (user.website || "").trim()) {
                user.website = nextSite;
                if (!Array.isArray(user.socialLinks) || user.socialLinks.length === 0) {
                    const resolved = await resolveSocialLinkMetadata(nextSite);
                    if (resolved) {
                    user.socialLinks = [{ id: crypto.randomUUID(), ...resolved }];
                    }
                }
                }
            }
            }
            if (typeof favoriteGenre === "string") {
            user.favoriteGenre = favoriteGenre.trim().slice(0, 80);
            }
            if (typeof bio === "string") {
            user.bio = bio.trim().slice(0, 160);
            }
            if (typeof mfaEnabled === "boolean") {
            user.mfaEnabled = mfaEnabled;
            }
            if (profilePic !== undefined) {
            const safePic = sanitizeProfilePicInput(profilePic);
            if (!safePic) {
                return res.status(400).json({ error: "Invalid profile picture format or size." });
            }
            user.profilePic = safePic;
            }
            if (bannerUrl !== undefined) {
            const safeBanner = sanitizeBannerUrlInput(bannerUrl);
            if (safeBanner === null) {
                return res.status(400).json({ error: "Invalid profile banner format or size." });
            }
            user.bannerUrl = safeBanner;
            }

            await user.save();
            if (presenceChanged || showActivityChanged) {
            const activeSockets = await io.in(`user:${user.userId}`).fetchSockets();
            await broadcastUserPresence(user.userId, activeSockets.length > 0);
            }
            const enrichedSelf = await buildEnrichedProfilePayload(user, {
                viewerId: user.userId,
                isSelf: true,
            });
            res.json({ message: "Saved!", user: enrichedSelf });
        } catch (err) {
            if (err?.code === 11000) {
            return res.status(409).json({ error: "That email or phone number is already in use." });
            }
            res.status(500).json({ error: err.message });
        }
        });

        // 2d-ter. Social / Website Connection Links CRUD
        app.get("/api/user/links", requireSessionUser, async (req, res) => {
        try {
            const user = await User.findOne({ userId: req.authUserId }).lean();
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }
            res.json({
            socialLinks: formatSocialLinksForUser(user),
            maxLinks: MAX_SOCIAL_LINKS,
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.post("/api/user/links", requireSessionUser, async (req, res) => {
        try {
            const rawUrl = typeof req.body?.url === "string" ? req.body.url : "";
            const check = normalizeSocialLinkInputUrl(rawUrl);
            if (!check.ok) {
            return res.status(400).json({ error: check.error });
            }

            const user = await User.findOne({ userId: req.authUserId });
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }

            ensureUserSocialLinksArray(user);
            if (user.socialLinks.length >= MAX_SOCIAL_LINKS) {
            return res.status(400).json({ error: `You can add up to ${MAX_SOCIAL_LINKS} links.` });
            }

            const meta = await resolveSocialLinkMetadata(check.url);
            if (!meta) {
            return res.status(400).json({ error: "Please enter a valid http/https website URL." });
            }

            const newLink = {
            id: crypto.randomUUID(),
            url: meta.url,
            label: meta.label,
            iconUrl: meta.iconUrl,
            domain: meta.domain,
            };
            user.socialLinks.push(newLink);
            user.website = user.socialLinks[0]?.url || "";
            await user.save();

            const socialLinks = formatSocialLinksForUser(user);
            res.status(201).json({
            link: newLink,
            socialLinks,
            user: formatUserResponse(user),
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.put("/api/user/links/:id", requireSessionUser, async (req, res) => {
        try {
            const linkId = typeof req.params?.id === "string" ? req.params.id.trim() : "";
            if (!linkId) {
            return res.status(400).json({ error: "Link ID is required." });
            }
            const rawUrl = typeof req.body?.url === "string" ? req.body.url : "";
            const check = normalizeSocialLinkInputUrl(rawUrl);
            if (!check.ok) {
            return res.status(400).json({ error: check.error });
            }

            const user = await User.findOne({ userId: req.authUserId });
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }

            ensureUserSocialLinksArray(user);
            const idx = user.socialLinks.findIndex((item) => item && item.id === linkId);
            if (idx === -1) {
            return res.status(404).json({ error: "Link not found." });
            }

            const meta = await resolveSocialLinkMetadata(check.url);
            if (!meta) {
            return res.status(400).json({ error: "Please enter a valid http/https website URL." });
            }

            const updatedLink = {
            id: linkId,
            url: meta.url,
            label: meta.label,
            iconUrl: meta.iconUrl,
            domain: meta.domain,
            };
            user.socialLinks.splice(idx, 1, updatedLink);
            user.website = user.socialLinks[0]?.url || "";
            await user.save();

            const socialLinks = formatSocialLinksForUser(user);
            res.json({
            link: updatedLink,
            socialLinks,
            user: formatUserResponse(user),
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.delete("/api/user/links/:id", requireSessionUser, async (req, res) => {
        try {
            const linkId = typeof req.params?.id === "string" ? req.params.id.trim() : "";
            if (!linkId) {
            return res.status(400).json({ error: "Link ID is required." });
            }

            const user = await User.findOne({ userId: req.authUserId });
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }

            ensureUserSocialLinksArray(user);
            const prevLen = user.socialLinks.length;
            user.socialLinks = user.socialLinks.filter((item) => item && item.id !== linkId);
            if (user.socialLinks.length === prevLen) {
            return res.status(404).json({ error: "Link not found." });
            }

            user.website = user.socialLinks[0]?.url || "";
            await user.save();

            const socialLinks = formatSocialLinksForUser(user);
            res.json({
            socialLinks,
            user: formatUserResponse(user),
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // 2d-bis. Change Password from Settings -> Password & Security
        app.put("/api/auth/password", requireSessionUser, async (req, res) => {
        try {
            const { currentPassword, newPassword } = req.body || {};
            if (typeof newPassword !== "string" || newPassword.length < 4) {
            return res.status(400).json({ error: "New password must be at least 4 characters." });
            }

            const user = await User.findOne({ userId: req.authUserId });
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }

            if (user.passwordHash && user.salt) {
            if (typeof currentPassword !== "string" || !currentPassword) {
                return res.status(400).json({ error: "Current password is required." });
            }
            const { hash } = hashPassword(currentPassword, user.salt);
            const expectedBuf = Buffer.from(user.passwordHash, "hex");
            const actualBuf = Buffer.from(hash, "hex");
            if (
                expectedBuf.length !== actualBuf.length ||
                !crypto.timingSafeEqual(expectedBuf, actualBuf)
            ) {
                return res.status(401).json({ error: "Current password is incorrect." });
            }
            }

            const { salt, hash } = hashPassword(newPassword);
            user.passwordHash = hash;
            user.salt = salt;
            await user.save();

            res.json({ message: "Password updated!", user: formatUserResponse(user) });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // 2e. Permanently Delete User Account & Associated Rooms/Messages
        app.delete("/api/account/delete", requireSessionUser, async (req, res) => {
        try {
            const rawEmail = req.body?.email || req.query?.email || "";
            const cleanEmail = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";

            const user = await User.findOne({ userId: req.authUserId });
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }
            if (user.email && (!cleanEmail || user.email.toLowerCase() !== cleanEmail)) {
            return res.status(403).json({ error: "Account verification failed." });
            }

            const ownedRooms = await Room.find({ ownerId: user.userId }).lean();
            const ownedRoomCodes = ownedRooms.map((r) => r.roomCode).filter(Boolean);

            await Room.deleteMany({ ownerId: user.userId });
            await Message.deleteMany({
            $or: [
                { senderId: user.userId },
                ...(ownedRoomCodes.length ? [{ roomCode: { $in: ownedRoomCodes } }] : []),
            ],
            });
            await DirectMessage.deleteMany({
            $or: [{ senderId: user.userId }, { receiverId: user.userId }],
            });
            await StudyLog.deleteMany({ userId: user.userId });
            await Room.updateMany(
            { $or: [{ "participants.userId": user.userId }, { controllers: user.userId }] },
            {
                $pull: {
                participants: { userId: user.userId },
                controllers: user.userId,
                },
            }
            );
            await User.updateMany(
            {
                $or: [
                { friends: user.userId },
                { blockedUsers: user.userId },
                { sentFriendRequests: user.userId },
                { "friendRequests.fromUserId": user.userId },
                ],
            },
            {
                $pull: {
                friends: user.userId,
                blockedUsers: user.userId,
                sentFriendRequests: user.userId,
                friendRequests: { fromUserId: user.userId },
                },
            }
            );
            await User.deleteOne({ _id: user._id });

            ownedRoomCodes.forEach((roomCode) => {
            clearPendingRoomJoinRequestsForRoom(roomCode);
            roomStudyStates.delete(roomCode);
            cleanupBookSharesForRoom(roomCode, "room-closed");
            io.to(roomCode).emit("room-closed", { roomCode });
            });

            clearJammingSessionCookie(req, res);
            res.json({ success: true });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.post("/api/auth/logout", (req, res) => {
        clearJammingSessionCookie(req, res);
        res.json({ success: true });
        });

        // --- SPOTIFY OAUTH 2.0 & CURRENTLY PLAYING ---
        const SPOTIFY_SCOPES = "user-read-currently-playing user-read-playback-state";

        function getRequestAllowedOrigin(req) {
        const host = req?.get?.("host");
        if (!host) return "";
        const proto = String(req.headers?.["x-forwarded-proto"] || req.protocol || "https")
            .split(",")[0]
            .trim()
            .toLowerCase();
        try {
            const normalized = new URL(`${proto}://${host}`).origin;
            if (
            ALLOWED_CORS_ORIGINS.has(normalized) ||
            isLocalOrLanHostname(extractHostnameFromHostHeader(host))
            ) {
            return normalized.replace(/\/$/, "");
            }
        } catch {}
        return "";
        }

        function getOAuthCallbackUrl(req, callbackPath) {
        const allowedOrigin = getRequestAllowedOrigin(req);
        if (allowedOrigin) {
            return `${allowedOrigin}${callbackPath}`;
        }
        const fallbackOrigin = (
            process.env.BASE_URL ||
            process.env.APP_URL ||
            process.env.CLIENT_URL ||
            process.env.RENDER_EXTERNAL_URL ||
            (req ? `${req.protocol}://${req.get("host")}` : "")
        ).replace(/\/$/, "");
        return fallbackOrigin ? `${fallbackOrigin}${callbackPath}` : callbackPath;
        }

        function getSpotifyConfig(req) {
        const clientId = (process.env.SPOTIFY_CLIENT_ID || "").trim();
        const clientSecret = (process.env.SPOTIFY_CLIENT_SECRET || "").trim();
        const allowedReqOrigin = getRequestAllowedOrigin(req);
        const fallbackOrigin = (
            APP_URL ||
            (req ? `${req.protocol}://${req.get("host")}` : "")
        ).replace(/\/$/, "");
        const redirectUri = allowedReqOrigin
            ? `${allowedReqOrigin}/auth/spotify/callback`
            : (process.env.SPOTIFY_REDIRECT_URI || process.env.SPOTIFY_REDIRECT_URL || "").trim() ||
            (fallbackOrigin ? `${fallbackOrigin}/auth/spotify/callback` : "");
        return { clientId, clientSecret, redirectUri };
        }

        function getSpotifyStateSecret() {
        const configured =
            process.env.SPOTIFY_STATE_SECRET?.trim() ||
            process.env.SESSION_SECRET?.trim();
        if (configured) return configured;
        if (process.env.NODE_ENV === "production") {
            throw new Error("SESSION_SECRET or SPOTIFY_STATE_SECRET is required in production.");
        }
        if (!warnedMissingSpotifySecret) {
            warnedMissingSpotifySecret = true;
            console.warn(
                "[security] SPOTIFY_STATE_SECRET/SESSION_SECRET is not set; using a stable local dev secret."
            );
        }
        return DEV_FALLBACK_SPOTIFY_SECRET;
        }

        function signSpotifyState(userId) {
        const payload = Buffer.from(
            JSON.stringify({
            userId: String(userId),
            nonce: crypto.randomBytes(8).toString("hex"),
            ts: Date.now(),
            })
        ).toString("base64url");
        const sig = crypto
            .createHmac("sha256", getSpotifyStateSecret())
            .update(payload)
            .digest("base64url");
        return `${payload}.${sig}`;
        }

        function verifySpotifyState(state) {
        if (typeof state !== "string" || !state.includes(".")) return null;
        const [payload, sig] = state.split(".");
        if (!payload || !sig) return null;
        const expected = crypto
            .createHmac("sha256", getSpotifyStateSecret())
            .update(payload)
            .digest("base64url");
        const sigBuf = Buffer.from(sig);
        const expBuf = Buffer.from(expected);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            return null;
        }
        try {
            const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
            if (!parsed?.userId || !parsed?.ts || Date.now() - parsed.ts > 15 * 60 * 1000) {
            return null;
            }
            return String(parsed.userId);
        } catch {
            return null;
        }
        }

        async function refreshSpotifyAccessToken(user, cfg) {
        if (!user?.spotifyRefreshToken || !cfg.clientId || !cfg.clientSecret) {
            return null;
        }
        const basicAuth = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
        const body = new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: user.spotifyRefreshToken,
        });
        const tokenRes = await fetch("https://accounts.spotify.com/api/token", {
            method: "POST",
            headers: {
            Authorization: `Basic ${basicAuth}`,
            "Content-Type": "application/x-www-form-urlencoded",
            },
            body: body.toString(),
            signal: AbortSignal.timeout(8000),
        });
        const tokenData = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || !tokenData.access_token) {
            if (tokenRes.status === 400 && tokenData.error === "invalid_grant") {
            user.spotifyAccessToken = "";
            user.spotifyRefreshToken = "";
            user.spotifyTokenExpiresAt = null;
            await user.save();
            }
            return null;
        }
        user.spotifyAccessToken = tokenData.access_token;
        if (tokenData.refresh_token) {
            user.spotifyRefreshToken = tokenData.refresh_token;
        }
        const expiresInSec = Number(tokenData.expires_in) || 3600;
        user.spotifyTokenExpiresAt = new Date(Date.now() + expiresInSec * 1000);
        await user.save();
        return user.spotifyAccessToken;
        }

        app.get("/auth/spotify", async (req, res) => {
        try {
            const cfg = getSpotifyConfig(req);
            if (!cfg.clientId || !cfg.clientSecret || !cfg.redirectUri) {
            return res.redirect("/?spotify_error=not_configured");
            }
            const authUserId = await getAuthenticatedProxyUserId(req);
            const queryUserId = String(req.query.userId || "").trim();
            if (!authUserId || (queryUserId && queryUserId !== authUserId)) {
            return res.redirect("/?spotify_error=auth_required");
            }
            const user = await User.findOne({ userId: authUserId });
            if (!user) {
            return res.redirect("/?spotify_error=user_not_found");
            }

            const params = new URLSearchParams({
            response_type: "code",
            client_id: cfg.clientId,
            scope: SPOTIFY_SCOPES,
            redirect_uri: cfg.redirectUri,
            state: signSpotifyState(user.userId),
            show_dialog: "true",
            });
            res.redirect(`https://accounts.spotify.com/authorize?${params.toString()}`);
        } catch (err) {
            console.error("Spotify auth start error:", err.message);
            res.redirect("/?spotify_error=auth_failed");
        }
        });

        app.get("/auth/spotify/callback", async (req, res) => {
        try {
            if (req.query.error) {
            return res.redirect(`/?spotify_error=${encodeURIComponent(String(req.query.error))}`);
            }
            const code = String(req.query.code || "").trim();
            const userId = verifySpotifyState(String(req.query.state || ""));
            if (!code || !userId) {
            return res.redirect("/?spotify_error=invalid_state");
            }

            const cfg = getSpotifyConfig(req);
            if (!cfg.clientId || !cfg.clientSecret || !cfg.redirectUri) {
            return res.redirect("/?spotify_error=not_configured");
            }

            const basicAuth = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
            const body = new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: cfg.redirectUri,
            });
            const tokenRes = await fetch("https://accounts.spotify.com/api/token", {
            method: "POST",
            headers: {
                Authorization: `Basic ${basicAuth}`,
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: body.toString(),
            signal: AbortSignal.timeout(8000),
            });
            const tokenData = await tokenRes.json().catch(() => ({}));
            if (!tokenRes.ok || !tokenData.access_token) {
            return res.redirect("/?spotify_error=token_exchange_failed");
            }

            const expiresInSec = Number(tokenData.expires_in) || 3600;
            const update = {
            spotifyAccessToken: tokenData.access_token,
            spotifyTokenExpiresAt: new Date(Date.now() + expiresInSec * 1000),
            };
            if (tokenData.refresh_token) {
            update.spotifyRefreshToken = tokenData.refresh_token;
            }
            try {
                const meRes = await fetch("https://api.spotify.com/v1/me", {
                    headers: { Authorization: `Bearer ${tokenData.access_token}` },
                    signal: AbortSignal.timeout(3000),
                });
                if (meRes.ok) {
                    const meData = await meRes.json().catch(() => null);
                    const rawDisplay =
                        typeof meData?.display_name === "string" && meData.display_name.trim()
                            ? meData.display_name.trim()
                            : typeof meData?.id === "string"
                            ? meData.id.trim()
                            : "";
                    if (rawDisplay) {
                        update.spotifyDisplayName = rawDisplay.slice(0, 80);
                    }
                }
            } catch {}

            const user = await User.findOneAndUpdate({ userId }, { $set: update }, { returnDocument: "after" });
            if (!user) {
            return res.redirect("/?spotify_error=user_not_found");
            }
            res.redirect("/?spotify=connected");
        } catch (err) {
            console.error("Spotify callback error:", err.message);
            res.redirect("/?spotify_error=callback_failed");
        }
        });

        app.get("/api/spotify/now-playing", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;

            const user = await User.findOne({ userId });
            if (!user || (!user.spotifyAccessToken && !user.spotifyRefreshToken)) {
            return res.json({
                connected: false,
                isPlaying: false,
                title: "",
                artist: "",
                albumArt: "",
                songUrl: "",
            });
            }

            const cfg = getSpotifyConfig(req);
            let accessToken = user.spotifyAccessToken;
            const expiresAtMs = user.spotifyTokenExpiresAt
            ? new Date(user.spotifyTokenExpiresAt).getTime()
            : 0;
            if (!accessToken || !expiresAtMs || expiresAtMs <= Date.now() + 30000) {
            const refreshed = await refreshSpotifyAccessToken(user, cfg);
            if (refreshed) accessToken = refreshed;
            }

            if (!accessToken) {
            return res.json({
                connected: false,
                isPlaying: false,
                title: "",
                artist: "",
                albumArt: "",
                songUrl: "",
            });
            }

            const fetchCurrentlyPlaying = (token) =>
            fetch("https://api.spotify.com/v1/me/player/currently-playing", {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(8000),
            });

            let spotifyRes = await fetchCurrentlyPlaying(accessToken);
            if (spotifyRes.status === 401 && user.spotifyRefreshToken) {
            const refreshed = await refreshSpotifyAccessToken(user, cfg);
            if (refreshed) {
                accessToken = refreshed;
                spotifyRes = await fetchCurrentlyPlaying(accessToken);
            }
            }

            if (spotifyRes.status === 401) {
            return res.json({
                connected: false,
                isPlaying: false,
                title: "",
                artist: "",
                albumArt: "",
                songUrl: "",
            });
            }

            if (spotifyRes.status === 204 || !spotifyRes.ok) {
            return res.json({
                connected: true,
                isPlaying: false,
                title: "",
                artist: "",
                albumArt: "",
                songUrl: "",
            });
            }

            const data = await spotifyRes.json().catch(() => null);
            const item = data?.item;
            if (!item || !data?.is_playing) {
            return res.json({
                connected: true,
                isPlaying: false,
                title: "",
                artist: "",
                albumArt: "",
                songUrl: "",
            });
            }

            const artist = Array.isArray(item.artists)
            ? item.artists.map((a) => a?.name).filter(Boolean).join(", ")
            : item.show?.publisher || "";
            const albumArt =
            item.album?.images?.[0]?.url ||
            item.images?.[0]?.url ||
            "";
            const rawSongUrl = item.external_urls?.spotify || "";

            res.json({
            connected: true,
            isPlaying: true,
            title: item.name || "",
            artist,
            albumArt: isValidSafeHttpUrl(albumArt) ? albumArt : "",
            songUrl: isValidSafeHttpUrl(rawSongUrl) ? rawSongUrl : "",
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.post("/api/spotify/disconnect", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;

            const user = await User.findOneAndUpdate(
            { userId },
            {
                $set: {
                spotifyAccessToken: "",
                spotifyRefreshToken: "",
                spotifyTokenExpiresAt: null,
                spotifyDisplayName: "",
                },
            },
            { returnDocument: "after" }
            );
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }

            res.json({ success: true, user: formatUserResponse(user) });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });
        const getGoogleRedirectUri = (req) => getOAuthCallbackUrl(req, "/api/auth/google/callback");
        const getGitHubRedirectUri = (req) => getOAuthCallbackUrl(req, "/api/auth/github/callback");
        const getAppleRedirectUri = (req) => getOAuthCallbackUrl(req, "/api/auth/apple/callback");

        function sendOAuthPopupResult(req, res, user) {
        setJammingSessionCookie(req, res, user.userId);
        const payload = JSON.stringify(formatUserResponse(user)).replace(/</g, "\\u003c");
        res.send(`
            <!doctype html>
            <html><body>
            <script>
            (function () {
              var user = ${payload};
              if (window.opener && !window.opener.closed) {
                window.opener.postMessage({ type: "JAMMING_OAUTH_SUCCESS", user: user }, window.location.origin);
                window.close();
              } else {
                try {
                  localStorage.setItem("jamming_user", JSON.stringify(user));
                } catch (_) {}
                window.location.replace("/");
              }
            })();
            </script>
            </body></html>
        `);
        }

        const MOBILE_AUTH_TOKEN_TTL_MS = 2 * 60 * 1000;
        const ANDROID_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
        const usedMobileAuthTokenJtis = new Map();

        function pruneExpiredTokenJtis(now = Date.now()) {
        for (const [jti, expiresAt] of usedMobileAuthTokenJtis) {
            if (expiresAt <= now) {
            usedMobileAuthTokenJtis.delete(jti);
            }
        }
        }

        function signAndroidOAuthState() {
        const payload = Buffer.from(
            JSON.stringify({
            platform: "android",
            purpose: "android-oauth-state",
            nonce: crypto.randomBytes(8).toString("hex"),
            ts: Date.now(),
            })
        ).toString("base64url");
        const sig = crypto
            .createHmac("sha256", getSessionSecret())
            .update(payload)
            .digest("base64url");
        return `${payload}.${sig}`;
        }

        function verifyAndroidOAuthState(rawState) {
        if (typeof rawState !== "string" || !rawState.includes(".")) return false;
        const parts = rawState.split(".");
        if (parts.length !== 2) return false;
        const [payload, sig] = parts;
        if (!payload || !sig) return false;
        const expected = crypto
            .createHmac("sha256", getSessionSecret())
            .update(payload)
            .digest("base64url");
        const sigBuf = Buffer.from(sig);
        const expBuf = Buffer.from(expected);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            return false;
        }
        try {
            const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
            if (parsed?.platform !== "android" || parsed?.purpose !== "android-oauth-state") {
            return false;
            }
            const age = Date.now() - Number(parsed.ts);
            return Number.isFinite(age) && age >= -30_000 && age <= ANDROID_OAUTH_STATE_TTL_MS;
        } catch {
            return false;
        }
        }

        function signMobileAuthToken(userId) {
        const cleanId = String(userId || "").trim();
        if (!cleanId) return "";
        const payload = Buffer.from(
            JSON.stringify({
            userId: cleanId,
            purpose: "mobile-oauth-handoff",
            jti: crypto.randomBytes(16).toString("hex"),
            ts: Date.now(),
            })
        ).toString("base64url");
        const sig = crypto
            .createHmac("sha256", getSessionSecret())
            .update(payload)
            .digest("base64url");
        return `${payload}.${sig}`;
        }

        function verifyMobileAuthToken(rawToken) {
        if (typeof rawToken !== "string" || !rawToken.includes(".")) return "";
        const parts = rawToken.split(".");
        if (parts.length !== 2) return "";
        const [payload, sig] = parts;
        if (!payload || !sig) return "";
        const expected = crypto
            .createHmac("sha256", getSessionSecret())
            .update(payload)
            .digest("base64url");
        const sigBuf = Buffer.from(sig);
        const expBuf = Buffer.from(expected);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            return "";
        }
        try {
            const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
            if (
            parsed?.purpose !== "mobile-oauth-handoff" ||
            !parsed?.userId ||
            typeof parsed?.jti !== "string" ||
            !parsed.jti ||
            !parsed?.ts
            ) {
            return "";
            }
            const now = Date.now();
            const age = now - Number(parsed.ts);
            if (!Number.isFinite(age) || age < -30_000 || age > MOBILE_AUTH_TOKEN_TTL_MS) {
            return "";
            }
            pruneExpiredTokenJtis(now);
            if (usedMobileAuthTokenJtis.has(parsed.jti)) {
            return "";
            }
            usedMobileAuthTokenJtis.set(parsed.jti, Number(parsed.ts) + MOBILE_AUTH_TOKEN_TTL_MS);
            return String(parsed.userId).trim();
        } catch {
            return "";
        }
        }

        function handleOAuthCallback(strategy, enabled, label, getCallbackUrl) {
        return (req, res, next) => {
            if (!enabled) {
            return res.status(501).send(`${label} OAuth is not configured.`);
            }
            const authOptions = { session: false, failureRedirect: "/" };
            if (typeof getCallbackUrl === "function") {
            authOptions.callbackURL = getCallbackUrl(req);
            }
            passport.authenticate(strategy, authOptions)(req, res, (err) => {
            if (err) return next(err);
            if (!req.user) return res.redirect("/");
            const isAndroid =
                strategy === "google" && verifyAndroidOAuthState(req.query?.state);
            if (isAndroid) {
                const handoffToken = signMobileAuthToken(req.user.userId);
                if (!handoffToken) return res.redirect("/");
                res.setHeader("Cache-Control", "no-store");
                res.setHeader("Referrer-Policy", "no-referrer");
                return res.redirect(
                `jamming://auth?token=${encodeURIComponent(handoffToken)}`
                );
            }
            sendOAuthPopupResult(req, res, req.user);
            });
        };
        }

        app.get("/api/auth/google", (req, res, next) => {
        if (!googleEnabled) {
            return res.status(501).send("Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend/.env");
        }
        const isAndroid =
            String(req.query?.platform || "").trim().toLowerCase() === "android";
        const authOptions = {
            scope: ["profile", "email"],
            session: false,
            callbackURL: getGoogleRedirectUri(req),
        };
        if (isAndroid) {
            authOptions.state = signAndroidOAuthState();
        }
        passport.authenticate("google", authOptions)(req, res, next);
        });

        app.get(
        "/api/auth/google/callback",
        handleOAuthCallback("google", googleEnabled, "Google", getGoogleRedirectUri)
        );

        app.get("/auth/mobile-login", async (req, res) => {
        const rawToken =
            typeof req.query?.token === "string" ? req.query.token.trim() : "";
        const userId = verifyMobileAuthToken(rawToken);
        if (!userId) {
            return res.redirect("/");
        }
        try {
            const user = await User.findOne({ userId });
            if (!user) {
            return res.redirect("/");
            }
            setJammingSessionCookie(req, res, user.userId);
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("Referrer-Policy", "no-referrer");
            const payload = JSON.stringify(formatUserResponse(user))
            .replace(/</g, "\\u003c")
            .replace(/\u2028/g, "\\u2028")
            .replace(/\u2029/g, "\\u2029");
            return res.send(`<!doctype html>
<html><head><meta charset="utf-8" /><title>Signing in...</title></head><body>
<script>
(function () {
  try {
    var user = ${payload};
    localStorage.setItem("jamming_user", JSON.stringify(user));
  } catch (_) {}
  window.location.replace("/");
})();
</script>
</body></html>`);
        } catch (err) {
            console.error("Mobile login error:", err.message);
            return res.redirect("/");
        }
        });

        app.get("/api/auth/github", (req, res, next) => {
        if (!githubEnabled) {
            return res.status(501).send("Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in backend/.env");
        }
        passport.authenticate("github", {
            scope: ["user:email"],
            session: false,
            callbackURL: getGitHubRedirectUri(req),
        })(req, res, next);
        });

        app.get(
        "/api/auth/github/callback",
        handleOAuthCallback("github", githubEnabled, "GitHub", getGitHubRedirectUri)
        );

        app.get("/api/auth/apple", (req, res, next) => {
        if (!appleEnabled) {
            return res.status(501).send("Add Apple OAuth credentials in backend/.env");
        }
        passport.authenticate("apple", {
            session: false,
            callbackURL: getAppleRedirectUri(req),
        })(req, res, next);
        });

        app.post(
        "/api/auth/apple/callback",
        handleOAuthCallback("apple", appleEnabled, "Apple", getAppleRedirectUri)
        );

        // --- ROOM & MESSAGING ROUTES ---

        // Get existing room(s) created by this user
        app.get("/api/rooms/mine/:userId", requireSessionUser, async (req, res) => {
        try {
            const userId = String(req.params.userId || "").trim();
            if (!userId) return res.status(400).json({ error: "User ID is required." });
            if (req.authUserId !== userId) {
            return res.status(403).json({ error: "Not authorized to view these rooms." });
            }
            const rooms = await Room.find({ ownerId: req.authUserId }).sort({ updatedAt: -1 });
            res.json(rooms);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Create a new Temporary or Permanent Room
        app.post("/api/rooms", roomCreateRateLimiter, requireSessionUser, async (req, res) => {
        try {
            const { roomType = "temporary", roomName = "" } = req.body || {};
            const authUser = await User.findOne({ userId: req.authUserId }).lean();
            if (!authUser) {
            return res.status(401).json({ error: "Authentication required." });
            }

            let roomCode;
            let exists = true;
            while (exists) {
            roomCode = crypto.randomInt(100000, 1000000).toString();
            exists = await Room.findOne({ roomCode });
            }

            const defaultName = `${authUser.fullName || "Jammer"}'s Room`.slice(0, 60);
            const cleanRoomName = sanitizeRoomNameInput(roomName, defaultName);

            const room = await Room.create({
            publicId: crypto.randomUUID(),
            roomCode,
            roomName: cleanRoomName,
            ownerId: authUser.userId,
            roomType: roomType === "permanent" ? "permanent" : "temporary",
            participants: [
                {
                userId: authUser.userId,
                fullName: authUser.fullName || "Jammer",
                profilePic: sanitizeProfilePicInput(authUser.profilePic) || "img/dev.jpg",
                },
            ],
            });
            grantRoomAuthorization(room.roomCode, authUser.userId);

            res.status(201).json(room);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Shared live Study Focus states across all sockets (in-memory, never leaks room codes)
        const roomStudyStates = new Map();

        // Temporary in-memory shared PDF books & request/session signaling (auto-cleaned on stop/leave/disconnect/TTL)
        const SHARED_BOOK_TTL_MS = 2 * 60 * 60 * 1000;
        const SHARED_BOOK_REQ_TTL_MS = 5 * 60 * 1000;
        const SHARED_BOOK_MAX_BYTES = 25 * 1024 * 1024;
        const MAX_SHARED_BOOK_STROKE_POINTS = 1000;
        const MAX_SHARED_BOOK_STROKES_PER_PAGE = 400;
        const sharedRoomBooks = new Map();
        const roomBookShareSessions = new Map();

        function getOrCreateRoomBookShareState(roomCode) {
            let state = roomBookShareSessions.get(roomCode);
            if (!state) {
                state = { requests: new Map(), sessions: new Map() };
                roomBookShareSessions.set(roomCode, state);
            }
            return state;
        }

        function serializeBookMarkersByPage(markersByPage) {
            const out = {};
            if (!markersByPage) return out;
            for (const [page, list] of markersByPage.entries()) {
                if (Array.isArray(list) && list.length > 0) {
                    out[String(page)] = list;
                }
            }
            return out;
        }

        function sanitizeSharedBookFileName(rawName) {
            let clean = String(rawName || "document.pdf")
                .replace(/[\u0000-\u001F\u007F]/g, " ")
                .replace(/[\\/]+/g, "_")
                .trim();
            if (!clean) clean = "document.pdf";
            return clean.slice(0, 120);
        }

        function sanitizeSharedBookStroke(rawStroke, authorUserId) {
            if (!rawStroke || typeof rawStroke !== "object") return null;
            const rawPoints = Array.isArray(rawStroke.points) ? rawStroke.points : [];
            if (rawPoints.length < 1 || rawPoints.length > MAX_SHARED_BOOK_STROKE_POINTS) return null;
            const points = [];
            for (const pt of rawPoints) {
                const x = Number(pt?.x);
                const y = Number(pt?.y);
                if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
                    return null;
                }
                points.push({ x, y });
            }
            const widthRatio = Number(rawStroke.widthRatio);
            if (!Number.isFinite(widthRatio) || widthRatio <= 0 || widthRatio > 0.2) return null;
            const rawColor = typeof rawStroke.color === "string" ? rawStroke.color.trim() : "";
            const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toLowerCase() : "#facc15";
            const strokeId =
                typeof rawStroke.strokeId === "string" && rawStroke.strokeId.trim()
                    ? rawStroke.strokeId.trim().slice(0, 64)
                    : `stk_${crypto.randomUUID().slice(0, 12)}`;
            return {
                strokeId,
                userId: authorUserId,
                color,
                widthRatio,
                points,
            };
        }

        async function emitBookEventToUserInRoom(roomCode, userId, eventName, payload) {
            if (!roomCode || !userId) return;
            try {
                const roomSockets = await io.in(roomCode).fetchSockets();
                for (const s of roomSockets) {
                    if (s.data?.user?.userId === userId) {
                        s.emit(eventName, payload);
                    }
                }
            } catch (_) {}
        }

        function deleteSharedBookRecord(shareId) {
            if (!shareId) return;
            const book = sharedRoomBooks.get(shareId);
            if (book) {
                book.buffer = null;
                if (book.markersByPage) book.markersByPage.clear();
                if (book.acceptedUserIds) book.acceptedUserIds.clear();
                sharedRoomBooks.delete(shareId);
            }
        }

        function maybePruneRoomBookShareState(roomCode) {
            const state = roomBookShareSessions.get(roomCode);
            if (!state) return;
            if (state.requests.size === 0 && state.sessions.size === 0) {
                roomBookShareSessions.delete(roomCode);
            }
        }

        function stopBookShareSession(roomCode, shareId, reason = "stopped", notifyUsers = true) {
            if (!roomCode || !shareId) return;
            const state = roomBookShareSessions.get(roomCode);
            const session = state?.sessions?.get(shareId) || null;
            const book = sharedRoomBooks.get(shareId) || null;
            if (state) state.sessions.delete(shareId);
            deleteSharedBookRecord(shareId);
            maybePruneRoomBookShareState(roomCode);

            if (notifyUsers) {
                const ownerId = session?.ownerId || book?.ownerId || "";
                const partnerId = session?.partnerId || book?.targetUserId || "";
                const payload = { roomCode, shareId, reason };
                if (ownerId) io.to(`user:${ownerId}`).emit("book-share-stopped", payload);
                if (partnerId && partnerId !== ownerId) {
                    io.to(`user:${partnerId}`).emit("book-share-stopped", payload);
                }
            }
        }

        function cancelBookShareRequest(roomCode, requestId, reason = "cancelled") {
            if (!roomCode || !requestId) return;
            const state = roomBookShareSessions.get(roomCode);
            const reqEntry = state?.requests?.get(requestId);
            if (!reqEntry) return;
            state.requests.delete(requestId);
            if (reqEntry.shareId) {
                stopBookShareSession(roomCode, reqEntry.shareId, reason, true);
            } else if (reqEntry.targetUserId) {
                io.to(`user:${reqEntry.targetUserId}`).emit("book-share-request-cancelled", {
                    roomCode,
                    requestId,
                    reason,
                });
            }
            maybePruneRoomBookShareState(roomCode);
        }

        function cleanupBookSharesForUser(roomCode, userId, reason = "user-left") {
            if (!roomCode || !userId) return;
            const state = roomBookShareSessions.get(roomCode);
            if (state) {
                for (const [requestId, reqEntry] of Array.from(state.requests.entries())) {
                    if (reqEntry.fromUserId === userId || reqEntry.targetUserId === userId) {
                        state.requests.delete(requestId);
                        if (reqEntry.shareId) {
                            stopBookShareSession(roomCode, reqEntry.shareId, reason, true);
                        } else if (reqEntry.fromUserId === userId && reqEntry.targetUserId) {
                            io.to(`user:${reqEntry.targetUserId}`).emit("book-share-request-cancelled", {
                                roomCode,
                                requestId,
                                reason,
                            });
                        } else if (reqEntry.targetUserId === userId && reqEntry.fromUserId) {
                            io.to(`user:${reqEntry.fromUserId}`).emit("book-share-declined", {
                                roomCode,
                                requestId,
                                byUserId: userId,
                                reason,
                            });
                        }
                    }
                }
                for (const [shareId, session] of Array.from(state.sessions.entries())) {
                    if (session.ownerId === userId || session.partnerId === userId) {
                        stopBookShareSession(roomCode, shareId, reason, true);
                    }
                }
                maybePruneRoomBookShareState(roomCode);
            }
            for (const [shareId, book] of Array.from(sharedRoomBooks.entries())) {
                if (
                    book.roomCode === roomCode &&
                    (book.ownerId === userId || book.targetUserId === userId)
                ) {
                    deleteSharedBookRecord(shareId);
                }
            }
        }

        function cleanupBookSharesForRoom(roomCode, reason = "room-closed") {
            if (!roomCode) return;
            const state = roomBookShareSessions.get(roomCode);
            if (state) {
                for (const [requestId, reqEntry] of Array.from(state.requests.entries())) {
                    state.requests.delete(requestId);
                    if (reqEntry.targetUserId) {
                        io.to(`user:${reqEntry.targetUserId}`).emit("book-share-request-cancelled", {
                            roomCode,
                            requestId,
                            reason,
                        });
                    }
                }
                for (const shareId of Array.from(state.sessions.keys())) {
                    stopBookShareSession(roomCode, shareId, reason, true);
                }
                roomBookShareSessions.delete(roomCode);
            }
            for (const [shareId, book] of Array.from(sharedRoomBooks.entries())) {
                if (book.roomCode === roomCode) {
                    deleteSharedBookRecord(shareId);
                }
            }
        }

        const sharedBookCleanupInterval = setInterval(() => {
            const now = Date.now();
            for (const [roomCode, state] of Array.from(roomBookShareSessions.entries())) {
                for (const [requestId, reqEntry] of Array.from(state.requests.entries())) {
                    if (now - reqEntry.createdAt > SHARED_BOOK_REQ_TTL_MS) {
                        cancelBookShareRequest(roomCode, requestId, "expired");
                    }
                }
                for (const [shareId, session] of Array.from(state.sessions.entries())) {
                    if (now - session.createdAt > SHARED_BOOK_TTL_MS) {
                        stopBookShareSession(roomCode, shareId, "expired", true);
                    }
                }
                maybePruneRoomBookShareState(roomCode);
            }
            for (const [shareId, book] of Array.from(sharedRoomBooks.entries())) {
                if (now - book.createdAt > SHARED_BOOK_TTL_MS) {
                    deleteSharedBookRecord(shareId);
                }
            }
        }, 10 * 60 * 1000);
        if (typeof sharedBookCleanupInterval.unref === "function") {
            sharedBookCleanupInterval.unref();
        }

        function removeUserFromRoomStudyStates(roomCode, userId) {
        if (!roomCode || !userId) return;
        const stateMap = roomStudyStates.get(roomCode);
        if (!stateMap || !stateMap.has(userId)) return;
        stateMap.delete(userId);
        if (stateMap.size === 0) {
            roomStudyStates.delete(roomCode);
        }
        io.to(roomCode).emit("study-timer-state", {
            roomId: roomCode,
            states: serializeRoomStudyStates(roomCode),
        });
        }

        function serializeRoomStudyStates(roomCode) {
            const stateMap = roomStudyStates.get(roomCode);
            if (!stateMap) return [];
            const list = [];
            for (const [uid, entry] of stateMap.entries()) {
                list.push({
                    userId: uid,
                    subject: entry.subject || "",
                    isStudying: Boolean(entry.isStudying),
                    totalDailySeconds: Math.max(0, Math.floor(Number(entry.totalDailySeconds) || 0)),
                    sessionStartedAt: entry.isStudying ? entry.sessionStartedAt : null,
                    camOn: Boolean(entry.camOn),
                    micOn: Boolean(entry.micOn),
                    currentActivity: entry.currentActivity || null,
                    updatedAt: entry.updatedAt || Date.now(),
                });
            }
            return list;
        }

        function getRoomStudySummary(roomCode, liveUserIds = null) {
            const stateMap = roomStudyStates.get(roomCode);
            if (!stateMap || stateMap.size === 0) {
                return { studyingCount: 0, isStudying: false, studyLabel: "" };
            }
            let studyingCount = 0;
            let firstSubject = "";
            for (const [uid, entry] of stateMap.entries()) {
                if (!entry?.isStudying) continue;
                if (liveUserIds && !liveUserIds.has(uid)) continue;
                studyingCount += 1;
                if (!firstSubject && typeof entry.subject === "string" && entry.subject.trim()) {
                    firstSubject = entry.subject.trim().slice(0, 40);
                }
            }
            if (studyingCount === 0) {
                return { studyingCount: 0, isStudying: false, studyLabel: "" };
            }
            return {
                studyingCount,
                isStudying: true,
                studyLabel: firstSubject || "Studying",
            };
        }

        // List currently active rooms (public discovery — NEVER expose roomCode/code)
        app.get("/api/rooms/active", requireSessionUser, async (req, res) => {
        try {
            const rawQuery = typeof req.query?.q === "string" ? req.query.q.trim().slice(0, 60) : "";
            const queryLower = rawQuery.toLowerCase();

            const allRooms = await Room.find({})
                .select(
                    "publicId roomCode roomName ownerId isLocked participants mediaUrl mediaType mediaTitle mediaThumbnail mediaMeta localFileName playback updatedAt"
                )
                .lean();
            const activeEntries = [];

            for (const room of allRooms) {
                if (!room?.roomCode) continue;
                const adapterRoom = io.sockets.adapter.rooms.get(room.roomCode);
                if (!adapterRoom || adapterRoom.size === 0) continue;
                activeEntries.push({ room, socketIds: adapterRoom });
            }

            if (activeEntries.length === 0) {
                return res.json([]);
            }

            const missingHostIds = [];
            for (const { room } of activeEntries) {
                const ownerPart = Array.isArray(room.participants)
                    ? room.participants.find((p) => p?.userId === room.ownerId)
                    : null;
                if (!ownerPart && room.ownerId && !missingHostIds.includes(room.ownerId)) {
                    missingHostIds.push(room.ownerId);
                }
            }

            const hostDocsMap = new Map();
            if (missingHostIds.length > 0) {
                const hostDocs = await User.find({ userId: { $in: missingHostIds } })
                    .select("userId fullName profilePic")
                    .lean();
                hostDocs.forEach((doc) => {
                    if (doc?.userId) hostDocsMap.set(doc.userId, doc);
                });
            }

            const results = await Promise.all(
                activeEntries.map(async ({ room }) => {
                    const roomSockets = await io.in(room.roomCode).fetchSockets();
                    if (roomSockets.length === 0) return null;

                    const ownerPart = Array.isArray(room.participants)
                        ? room.participants.find((p) => p?.userId === room.ownerId)
                        : null;
                    const hostDoc = hostDocsMap.get(room.ownerId);
                    const hostName = ownerPart?.fullName || hostDoc?.fullName || "Jammer";
                    const displayName =
                        String(room.roomName || "").trim() || `${hostName}'s Room`.slice(0, 60);

                    if (queryLower) {
                        const nameMatch = displayName.toLowerCase().includes(queryLower);
                        const hostMatch = hostName.toLowerCase().includes(queryLower);
                        if (!nameMatch && !hostMatch) return null;
                    }

                    const publicId = await ensureRoomPublicId(room);
                    if (!publicId) return null;

                    const liveUserIds = new Set();
                    for (const s of roomSockets) {
                        const uid = s.data?.user?.userId || s.data?.registeredUserId || s.id;
                        liveUserIds.add(uid);
                    }
                    const activeCount = Math.max(1, liveUserIds.size);

                    const hostSockets = room.ownerId
                        ? await io.in(`user:${room.ownerId}`).fetchSockets()
                        : [];
                    const isHostOnline =
                        hostSockets.length > 0 ||
                        roomSockets.some(
                            (s) => (s.data?.user?.userId || s.data?.registeredUserId) === room.ownerId
                        );

                    const hostAvatar = sanitizeProfilePicInput(
                        ownerPart?.profilePic || hostDoc?.profilePic || ""
                    ) || "img/dev.jpg";

                    const mediaType =
                        room.mediaType || (room.mediaUrl ? inferMediaTypeFromUrl(room.mediaUrl) : "");
                    const hasMedia = Boolean(room.mediaUrl || room.localFileName);
                    let mediaMeta = normalizeRoomMediaMeta(
                        room.mediaMeta,
                        room.mediaUrl || "",
                        mediaType,
                        room.localFileName || "",
                        room.mediaTitle || "",
                        room.mediaThumbnail || ""
                    );
                    if (hasMedia && (!mediaMeta.title || looksLikeRawUrlOrId(mediaMeta.title) || (!mediaMeta.poster && room.mediaUrl && !room.mediaUrl.startsWith("/api/media/proxy?")))) {
                        const cacheKey = getRoomMediaMetaCacheKey(room.mediaUrl || "", mediaType, room.localFileName || "");
                        const cachedMeta = roomMediaMetaCache.get(cacheKey);
                        if (cachedMeta && Date.now() - cachedMeta.at < ROOM_MEDIA_META_CACHE_TTL_MS) {
                            mediaMeta = cachedMeta.meta;
                        } else if (!room.mediaMeta?.title || looksLikeRawUrlOrId(room.mediaMeta.title)) {
                            refreshRoomMediaMetaInBackground(
                                room.roomCode,
                                room.mediaUrl || "",
                                mediaType,
                                room.localFileName || "",
                                room.mediaTitle || "",
                                room.mediaThumbnail || ""
                            );
                        }
                    }

                    const isMember =
                        room.ownerId === req.authUserId ||
                        (Array.isArray(room.participants) &&
                            room.participants.some((p) => p?.userId === req.authUserId));

                    const safePlatform =
                        mediaMeta.source ||
                        (mediaType === "local" ? "Local" : hasMedia ? "Stream" : "Idle");

                    const studySummary = getRoomStudySummary(room.roomCode, liveUserIds);

                    return {
                        publicId,
                        name: displayName,
                        host: {
                            name: hostName,
                            avatar: hostAvatar,
                            isOnline: isHostOnline,
                        },
                        activeCount,
                        maxUsers: 50,
                        studyingCount: studySummary.studyingCount,
                        isStudying: studySummary.isStudying,
                        studyLabel: studySummary.studyLabel,
                        mediaMeta: {
                            title: mediaMeta.title || "",
                            poster: mediaMeta.poster || "",
                            mediaType: mediaMeta.mediaType || mediaType || "",
                            source: safePlatform,
                            hasMedia,
                            isPlaying: Boolean(room.playback?.isPlaying && hasMedia),
                        },
                        isLocked: room.isLocked !== false,
                        isMember,
                        updatedAt: room.updatedAt ? new Date(room.updatedAt).getTime() : 0,
                    };
                })
            );

            const filtered = results.filter(Boolean);
            filtered.sort((a, b) => {
                if (a.mediaMeta.isPlaying !== b.mediaMeta.isPlaying) {
                    return a.mediaMeta.isPlaying ? -1 : 1;
                }
                if (a.mediaMeta.hasMedia !== b.mediaMeta.hasMedia) {
                    return a.mediaMeta.hasMedia ? -1 : 1;
                }
                if (a.activeCount !== b.activeCount) {
                    return b.activeCount - a.activeCount;
                }
                return b.updatedAt - a.updatedAt;
            });

            res.setHeader("Cache-Control", "no-store");
            res.json(filtered.map(({ updatedAt, ...rest }) => rest));
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Delete a room & its messages (used when replacing or deleting an existing room)
        app.delete("/api/rooms/:roomCode", requireSessionUser, async (req, res) => {
        try {
            const roomCode = String(req.params.roomCode || "").trim();
            const userId = req.authUserId;
            if (!roomCode) return res.status(400).json({ error: "Room code is required." });

            const room = await Room.findOne({ roomCode });
            if (!room) {
            return res.status(404).json({ error: "Room not found." });
            }
            if (room.ownerId !== userId) {
            return res.status(403).json({ error: "Only the room owner can delete this room." });
            }

            await Room.deleteOne({ roomCode });
            await Message.deleteMany({ roomCode });
            clearPendingRoomJoinRequestsForRoom(roomCode);
            roomStudyStates.delete(roomCode);
            cleanupBookSharesForRoom(roomCode, "room-closed");
            io.to(roomCode).emit("room-closed", { roomCode });
            res.json({ deleted: true });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Temporary PDF upload & download strictly for accepted room book-sharing sessions
        app.post(
            "/api/rooms/:roomCode/shared-book",
            requireSessionUser,
            express.raw({ type: "application/pdf", limit: "25mb" }),
            async (req, res) => {
                try {
                    const roomCode = String(req.params.roomCode || "").trim();
                    const userId = req.authUserId;
                    if (!roomCode) return res.status(400).json({ error: "Room code is required." });

                    const room = await Room.findOne({ roomCode })
                        .select("ownerId participants.userId")
                        .lean();
                    if (!room) return res.status(404).json({ error: "Room not found." });
                    const isMember =
                        room.ownerId === userId ||
                        (Array.isArray(room.participants) &&
                            room.participants.some((p) => p?.userId === userId));
                    if (!isMember) {
                        return res.status(403).json({ error: "Not a member of this room." });
                    }

                    const pdfBuffer = req.body;
                    if (
                        !Buffer.isBuffer(pdfBuffer) ||
                        pdfBuffer.length < 5 ||
                        pdfBuffer.length > SHARED_BOOK_MAX_BYTES
                    ) {
                        return res.status(400).json({ error: "Invalid PDF payload size." });
                    }
                    if (pdfBuffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
                        return res.status(400).json({ error: "Uploaded file is not a valid PDF." });
                    }

                    let rawName = String(req.headers["x-book-filename"] || "document.pdf");
                    try {
                        rawName = decodeURIComponent(rawName);
                    } catch (_) {}
                    const fileName = sanitizeSharedBookFileName(rawName);
                    const shareId = `bsh_${crypto.randomUUID()}`;
                    sharedRoomBooks.set(shareId, {
                        shareId,
                        roomCode,
                        ownerId: userId,
                        targetUserId: "",
                        acceptedUserIds: new Set(),
                        fileName,
                        buffer: pdfBuffer,
                        markersByPage: new Map(),
                        currentPage: 1,
                        createdAt: Date.now(),
                    });
                    return res.json({ ok: true, shareId });
                } catch (err) {
                    return res.status(500).json({ error: err.message });
                }
            }
        );

        app.get("/api/rooms/:roomCode/shared-book/:shareId", requireSessionUser, async (req, res) => {
            try {
                const roomCode = String(req.params.roomCode || "").trim();
                const shareId = String(req.params.shareId || "").trim();
                const userId = req.authUserId;
                if (!roomCode || !shareId) {
                    return res.status(400).json({ error: "Room code and shareId are required." });
                }

                const book = sharedRoomBooks.get(shareId);
                if (!book || book.roomCode !== roomCode || !book.buffer) {
                    return res.status(404).json({ error: "Shared PDF not found or expired." });
                }
                if (Date.now() - book.createdAt > SHARED_BOOK_TTL_MS) {
                    stopBookShareSession(roomCode, shareId, "expired", true);
                    return res.status(404).json({ error: "Shared PDF expired." });
                }

                const room = await Room.findOne({ roomCode })
                    .select("ownerId participants.userId")
                    .lean();
                if (!room) {
                    cleanupBookSharesForRoom(roomCode, "room-closed");
                    return res.status(404).json({ error: "Room not found." });
                }
                const isMember =
                    room.ownerId === userId ||
                    (Array.isArray(room.participants) &&
                        room.participants.some((p) => p?.userId === userId));
                const isAuthorizedViewer =
                    book.ownerId === userId || book.acceptedUserIds.has(userId);
                if (!isMember || !isAuthorizedViewer) {
                    return res.status(403).json({ error: "Not authorized to access this shared PDF." });
                }

                res.setHeader("Content-Type", "application/pdf");
                res.setHeader("Cache-Control", "no-store");
                res.setHeader("X-Content-Type-Options", "nosniff");
                return res.send(book.buffer);
            } catch (err) {
                return res.status(500).json({ error: err.message });
            }
        });

        // Direct join by secret 6-digit room code (rate limited against brute force)
        async function handleJoinRoomByCode(req, res, rawCode) {
        try {
            const authUserId = req.authUserId;
            const ip = req.ip || req.socket?.remoteAddress || "unknown";
            const rateCheck = checkRoomCodeRateLimit(authUserId, ip);
            if (!rateCheck.allowed) {
            res.setHeader("Retry-After", String(rateCheck.retryAfterSec));
            return res.status(429).json({
                error: "Too many attempts, try again shortly",
            });
            }

            if (typeof rawCode !== "string" || !rawCode.trim()) {
            const fail = recordRoomCodeFailure(authUserId, ip);
            if (fail.blocked) {
                res.setHeader("Retry-After", String(fail.retryAfterSec));
                return res.status(429).json({ error: "Too many attempts, try again shortly" });
            }
            return res.status(400).json({ error: "Please enter a valid 6-digit room code." });
            }

            const cleanCode = rawCode.trim();
            if (!/^\d{6}$/.test(cleanCode)) {
            const fail = recordRoomCodeFailure(authUserId, ip);
            if (fail.blocked) {
                res.setHeader("Retry-After", String(fail.retryAfterSec));
                return res.status(429).json({ error: "Too many attempts, try again shortly" });
            }
            return res.status(400).json({ error: "Invalid room code. Enter a 6-digit code." });
            }

            const authUser = await User.findOne({ userId: authUserId }).lean();
            if (!authUser) {
            return res.status(401).json({ error: "Authentication required." });
            }

            const cleanUserId = authUser.userId;
            const cleanName = authUser.fullName || "Jammer";
            const cleanPic = sanitizeProfilePicInput(authUser.profilePic) || "img/dev.jpg";

            let room = await Room.findOne({ roomCode: cleanCode });
            if (!room) {
            const fail = recordRoomCodeFailure(authUserId, ip);
            if (fail.blocked) {
                res.setHeader("Retry-After", String(fail.retryAfterSec));
                return res.status(429).json({ error: "Too many attempts, try again shortly" });
            }
            return res.status(404).json({ error: "Room not found. Check the 6-digit code." });
            }

            clearRoomCodeFailures(authUserId, ip);
            await ensureRoomPublicId(room);

            const alreadyInRoom = room.participants.some((p) => p.userId === cleanUserId);
            if (!alreadyInRoom) {
            // Atomically add participant only if fewer than 50 participants exist
            const updated = await Room.findOneAndUpdate(
                {
                roomCode: cleanCode,
                "participants.userId": { $ne: cleanUserId },
                "participants.49": { $exists: false },
                },
                {
                $push: {
                    participants: { userId: cleanUserId, fullName: cleanName, profilePic: cleanPic },
                },
                },
                { returnDocument: "after" }
            );
            if (!updated) {
                const recheck = await Room.findOne({ roomCode: cleanCode });
                if (!recheck) {
                return res.status(404).json({ error: "Room not found. Check the 6-digit code." });
                }
                if (!recheck.participants.some((p) => p.userId === cleanUserId)) {
                return res.status(403).json({ error: "Room is full (max 50 people allowed)." });
                }
                room = recheck;
            } else {
                room = updated;
            }
            }

            grantRoomAuthorization(cleanCode, cleanUserId);

            const roomObj = room.toObject ? room.toObject() : { ...room };
            roomObj.mediaType = roomObj.mediaType || inferMediaTypeFromUrl(roomObj.mediaUrl);
            roomObj.playback = getEffectivePlayback(roomObj);
            roomObj.queue = formatRoomQueue(roomObj.queue);
            res.setHeader("Cache-Control", "no-store");
            return res.json(roomObj);
        } catch (err) {
            return res.status(500).json({ error: err.message });
        }
        }

        app.post("/api/rooms/join-by-code", requireSessionUser, async (req, res) => {
        const { code, roomCode } = req.body || {};
        return handleJoinRoomByCode(req, res, typeof code === "string" ? code : roomCode);
        });

        // Join an existing 6-digit Room (capped at 50 people, same brute-force protection)
        app.post("/api/rooms/join", requireSessionUser, async (req, res) => {
        const { roomCode, code } = req.body || {};
        return handleJoinRoomByCode(req, res, typeof roomCode === "string" ? roomCode : code);
        });

        // Get unified saved message history for a room (last 200 messages)
        app.get("/api/rooms/:roomCode/messages", requireSessionUser, async (req, res) => {
        try {
            const roomCode = String(req.params.roomCode || "").trim();
            if (!roomCode) return res.status(400).json({ error: "Room code is required." });
            const room = await Room.findOne({ roomCode }).lean();
            if (!room) {
            return res.status(404).json({ error: "Room not found." });
            }
            const isMember =
            room.ownerId === req.authUserId ||
            (Array.isArray(room.participants) &&
                room.participants.some((p) => p.userId === req.authUserId));
            if (!isMember) {
            return res.status(403).json({ error: "Not authorized to view this room's messages." });
            }
            const recentDesc = await Message.find({ roomCode })
            .sort({ createdAt: -1 })
            .limit(200)
            .lean();
            res.json(recentDesc.reverse());
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // --- STUDY LOGS & ROOM REPORTS HELPERS / REST ROUTES ---
        const STUDY_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

        function formatUtcDateKey(dateObj = new Date()) {
        const y = dateObj.getUTCFullYear();
        const m = String(dateObj.getUTCMonth() + 1).padStart(2, "0");
        const d = String(dateObj.getUTCDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
        }

        function sanitizeStudyDateKey(raw) {
        const clean = typeof raw === "string" ? raw.trim() : "";
        return STUDY_DATE_KEY_RE.test(clean) ? clean : formatUtcDateKey();
        }

        function parseDateKeyUtc(dateKey) {
        const [y, m, d] = dateKey.split("-").map(Number);
        return new Date(Date.UTC(y, m - 1, d));
        }

        function shiftDateKey(dateKey, deltaDays) {
        const dt = parseDateKeyUtc(dateKey);
        dt.setUTCDate(dt.getUTCDate() + deltaDays);
        return formatUtcDateKey(dt);
        }

        function getStudyReportRange(mode, dateKey) {
        const dt = parseDateKeyUtc(dateKey);
        if (mode === "week") {
            const dow = dt.getUTCDay(); // 0=Sun..6=Sat
            const diffToMon = dow === 0 ? -6 : 1 - dow;
            const start = new Date(dt);
            start.setUTCDate(dt.getUTCDate() + diffToMon);
            const end = new Date(start);
            end.setUTCDate(start.getUTCDate() + 6);
            return { rangeStart: formatUtcDateKey(start), rangeEnd: formatUtcDateKey(end) };
        }
        if (mode === "month") {
            const start = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), 1));
            const end = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0));
            return { rangeStart: formatUtcDateKey(start), rangeEnd: formatUtcDateKey(end) };
        }
        return { rangeStart: dateKey, rangeEnd: dateKey };
        }

        function computeStudyStreak(dailyMap, todayKey) {
        let cursor = todayKey;
        if ((dailyMap[cursor] || 0) <= 0) {
            cursor = shiftDateKey(todayKey, -1);
        }
        let streak = 0;
        for (let i = 0; i < 400; i += 1) {
            if ((dailyMap[cursor] || 0) > 0) {
                streak += 1;
                cursor = shiftDateKey(cursor, -1);
            } else {
                break;
            }
        }
        return streak;
        }

        const MAX_DAILY_STUDY_SECONDS = 18 * 3600;

        async function upsertUserStudyLog(userId, rawDateKey, rawSeconds) {
        if (!userId) return null;
        const dateKey = sanitizeStudyDateKey(rawDateKey);
        const num = Number(rawSeconds);
        const safeSeconds = Number.isFinite(num)
            ? Math.max(0, Math.min(MAX_DAILY_STUDY_SECONDS, Math.floor(num)))
            : 0;
        const doc = await StudyLog.findOneAndUpdate(
            { userId, dateKey },
            {
                $max: { seconds: safeSeconds },
                $set: { updatedAt: new Date() },
            },
            { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
        ).lean();
        return doc;
        }

        app.post("/api/study/log", requireSessionUser, async (req, res) => {
        try {
            const authUserId = req.authUserId;
            const dateKey = sanitizeStudyDateKey(req.body?.dateKey);
            const doc = await upsertUserStudyLog(authUserId, dateKey, req.body?.totalDailySeconds);
            const yearAgo = shiftDateKey(dateKey, -370);
            const myLogs = await StudyLog.find({
                userId: authUserId,
                dateKey: { $gte: yearAgo, $lte: dateKey },
            }).lean();
            const dailyMap = {};
            myLogs.forEach((l) => {
                if (l?.dateKey) {
                    dailyMap[l.dateKey] = Math.max(0, Math.min(MAX_DAILY_STUDY_SECONDS, Math.floor(Number(l.seconds) || 0)));
                }
            });
            const streak = computeStudyStreak(dailyMap, dateKey);

            const roomCode = typeof req.body?.roomCode === "string" ? req.body.roomCode.trim() : "";
            if (roomCode) {
                const room = await Room.findOne({ roomCode }).lean();
                const isMember =
                    room &&
                    (room.ownerId === authUserId ||
                        (Array.isArray(room.participants) &&
                            room.participants.some((p) => p.userId === authUserId)));
                if (isMember) {
                    io.to(roomCode).emit("study-reports-updated", {
                        roomCode,
                        userId: authUserId,
                        dateKey,
                        seconds: doc?.seconds || 0,
                    });
                }
            }
            return res.json({
                ok: true,
                dateKey,
                seconds: doc?.seconds || 0,
                streak,
            });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
        });

        app.get("/api/rooms/:roomCode/events", requireSessionUser, async (req, res) => {
        try {
            const authUserId = req.authUserId;
            const roomCode = String(req.params.roomCode || "").trim();
            if (!roomCode) return res.status(400).json({ ok: false, error: "Room code is required." });
            const room = await Room.findOne({ roomCode }).select("ownerId participants events").lean();
            if (!room) return res.status(404).json({ ok: false, error: "Room not found." });
            const isMember =
                room.ownerId === authUserId ||
                (Array.isArray(room.participants) && room.participants.some((p) => p?.userId === authUserId));
            if (!isMember) {
                return res.status(403).json({ ok: false, error: "Not authorized for this room." });
            }
            return res.json({ ok: true, events: formatRoomEvents(room.events) });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
        });

        app.get("/api/rooms/:roomCode/study-reports", requireSessionUser, async (req, res) => {
        try {
            const authUserId = req.authUserId;
            const roomCode = String(req.params.roomCode || "").trim();
            if (!roomCode) return res.status(400).json({ ok: false, error: "Room code is required." });
            const room = await Room.findOne({ roomCode }).lean();
            if (!room) return res.status(404).json({ ok: false, error: "Room not found." });

            const participants = Array.isArray(room.participants) ? room.participants : [];
            const isMember =
                room.ownerId === authUserId || participants.some((p) => p.userId === authUserId);
            if (!isMember) {
                return res.status(403).json({ ok: false, error: "Not authorized for this room." });
            }

            const mode =
                req.query.mode === "week" || req.query.mode === "month" ? req.query.mode : "day";
            const dateKey = sanitizeStudyDateKey(req.query.date);
            const todayKey = sanitizeStudyDateKey(req.query.today || dateKey);
            const { rangeStart, rangeEnd } = getStudyReportRange(mode, dateKey);

            // Unique member map
            const memberMap = new Map();
            participants.forEach((p) => {
                if (p?.userId) {
                    memberMap.set(p.userId, {
                        userId: p.userId,
                        fullName: String(p.fullName || "Jammer").trim() || "Jammer",
                        profilePic: String(p.profilePic || "img/dev.jpg"),
                    });
                }
            });
            if (!memberMap.has(authUserId)) {
                const me = await User.findOne({ userId: authUserId }).select("userId fullName profilePic").lean();
                memberMap.set(authUserId, {
                    userId: authUserId,
                    fullName: String(me?.fullName || "You").trim() || "You",
                    profilePic: String(me?.profilePic || "img/dev.jpg"),
                });
            }
            const memberIds = Array.from(memberMap.keys());

            const rangeLogs = await StudyLog.find({
                userId: { $in: memberIds },
                dateKey: { $gte: rangeStart, $lte: rangeEnd },
            }).lean();

            const totalsByUser = new Map();
            const includesToday = todayKey >= rangeStart && todayKey <= rangeEnd;
            const liveStateMap = roomStudyStates.get(roomCode);

            rangeLogs.forEach((log) => {
                const uid = log.userId;
                totalsByUser.set(uid, (totalsByUser.get(uid) || 0) + Math.max(0, Math.floor(Number(log.seconds) || 0)));
            });

            // Fold live study seconds if today is inside selected range and live value exceeds stored today row
            if (includesToday && liveStateMap) {
                const storedTodayByUser = new Map();
                rangeLogs.forEach((log) => {
                    if (log.dateKey === todayKey) {
                        storedTodayByUser.set(log.userId, Math.max(0, Math.floor(Number(log.seconds) || 0)));
                    }
                });
                const now = Date.now();
                liveStateMap.forEach((entry, uid) => {
                    if (!memberMap.has(uid)) return;
                    const base = Math.max(0, Math.floor(Number(entry?.totalDailySeconds) || 0));
                    const liveSec =
                        entry?.isStudying && entry?.sessionStartedAt
                            ? base + Math.max(0, Math.floor((now - Number(entry.sessionStartedAt)) / 1000))
                            : base;
                    const storedToday = storedTodayByUser.get(uid) || 0;
                    if (liveSec > storedToday) {
                        totalsByUser.set(uid, (totalsByUser.get(uid) || 0) + (liveSec - storedToday));
                    }
                });
            }

            // Full history map for ALL room members (Day calendar, Week 5-bar, Month 12-bar, and streak)
            const calDt = parseDateKeyUtc(dateKey);
            const rawYear = Number(req.query.year);
            const targetYear =
                Number.isFinite(rawYear) && rawYear >= 2000 && rawYear <= 2100
                    ? Math.floor(rawYear)
                    : calDt.getUTCFullYear();
            const yearStart = `${targetYear}-01-01`;
            const yearEnd = `${targetYear}-12-31`;
            const monthStartRaw = formatUtcDateKey(new Date(Date.UTC(calDt.getUTCFullYear(), calDt.getUTCMonth(), 1)));
            const monthEndRaw = formatUtcDateKey(new Date(Date.UTC(calDt.getUTCFullYear(), calDt.getUTCMonth() + 1, 0)));
            const monthStartPadded = shiftDateKey(monthStartRaw, -6);
            const monthEndPadded = shiftDateKey(monthEndRaw, 6);
            const streakStart = shiftDateKey(todayKey, -370);
            let queryStart = monthStartPadded < streakStart ? monthStartPadded : streakStart;
            if (rangeStart < queryStart) queryStart = rangeStart;
            if (yearStart < queryStart) queryStart = yearStart;
            let queryEnd = monthEndPadded > todayKey ? monthEndPadded : todayKey;
            if (rangeEnd > queryEnd) queryEnd = rangeEnd;
            if (yearEnd > queryEnd) queryEnd = yearEnd;

            const allMemberLogs = await StudyLog.find({
                userId: { $in: memberIds },
                dateKey: { $gte: queryStart, $lte: queryEnd },
            }).lean();

            const dailyMapByUser = {};
            memberIds.forEach((uid) => {
                dailyMapByUser[uid] = {};
            });
            allMemberLogs.forEach((l) => {
                if (!l?.userId || !l?.dateKey) return;
                if (!dailyMapByUser[l.userId]) dailyMapByUser[l.userId] = {};
                dailyMapByUser[l.userId][l.dateKey] = Math.max(
                    dailyMapByUser[l.userId][l.dateKey] || 0,
                    Math.max(0, Math.floor(Number(l.seconds) || 0))
                );
            });

            // Fold live study seconds for today into every member's dailyMap
            if (liveStateMap) {
                const now = Date.now();
                liveStateMap.forEach((entry, uid) => {
                    if (!memberMap.has(uid)) return;
                    const base = Math.max(0, Math.floor(Number(entry?.totalDailySeconds) || 0));
                    const liveSec =
                        entry?.isStudying && entry?.sessionStartedAt
                            ? base + Math.max(0, Math.floor((now - Number(entry.sessionStartedAt)) / 1000))
                            : base;
                    if (!dailyMapByUser[uid]) dailyMapByUser[uid] = {};
                    if (liveSec > (dailyMapByUser[uid][todayKey] || 0)) {
                        dailyMapByUser[uid][todayKey] = liveSec;
                    }
                });
            }

            const yearPrefix = `${targetYear}-`;
            const buildMonthlyTotals = (map) => {
                const totals = new Array(12).fill(0);
                Object.entries(map || {}).forEach(([k, v]) => {
                    if (!k.startsWith(yearPrefix)) return;
                    const mIdx = Number(k.slice(5, 7)) - 1;
                    if (mIdx >= 0 && mIdx < 12) {
                        totals[mIdx] += Math.max(0, Math.floor(Number(v) || 0));
                    }
                });
                return totals;
            };

            const myDailyMap = dailyMapByUser[authUserId] || {};
            const myStreak = computeStudyStreak(myDailyMap, todayKey);

            const members = memberIds
                .map((uid) => {
                    const info = memberMap.get(uid);
                    const liveEntry = liveStateMap?.get(uid);
                    const userDailyMap = dailyMapByUser[uid] || {};
                    const userStreak = computeStudyStreak(userDailyMap, todayKey);
                    return {
                        userId: uid,
                        fullName: info.fullName,
                        profilePic: info.profilePic,
                        isSelf: uid === authUserId,
                        isStudying: Boolean(liveEntry?.isStudying),
                        seconds: totalsByUser.get(uid) || 0,
                        streak: userStreak,
                        dailyMap: userDailyMap,
                        monthlyTotals: buildMonthlyTotals(userDailyMap),
                    };
                })
                .sort((a, b) => {
                    if (b.seconds !== a.seconds) return b.seconds - a.seconds;
                    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
                    return a.fullName.localeCompare(b.fullName);
                });

            return res.json({
                ok: true,
                mode,
                year: targetYear,
                dateKey,
                todayKey,
                rangeStart,
                rangeEnd,
                myStreak,
                myDailyMap,
                members,
            });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
        });

        // --- DIRECT MESSAGING (DM) REST ROUTES ---
        function buildDmConversationKey(userA, userB) {
        return [String(userA || "").trim(), String(userB || "").trim()].sort().join(":");
        }

        function sanitizeDmMediaUrl(raw) {
        if (typeof raw !== "string") return "";
        const clean = raw.trim();
        if (!clean) return "";
        if (
            /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(clean) &&
            clean.length <= 1500000
        ) {
            return clean;
        }
        if (isValidSafeHttpUrl(clean) && clean.length <= 2048) {
            return clean;
        }
        return "";
        }

        function formatDmMessage(doc) {
        if (!doc) return null;
        return {
            _id: String(doc._id),
            senderId: doc.senderId,
            receiverId: doc.receiverId,
            conversationKey: doc.conversationKey,
            text: doc.text || "",
            replyTo:
            doc.replyTo && (doc.replyTo.text || doc.replyTo.senderName || doc.replyTo.messageId)
                ? {
                    messageId: String(doc.replyTo.messageId || ""),
                    senderName: String(doc.replyTo.senderName || ""),
                    text: String(doc.replyTo.text || ""),
                }
                : undefined,
            mediaUrl: doc.mediaUrl || "",
            read: Boolean(doc.read),
            reactions: Array.isArray(doc.reactions)
            ? doc.reactions
                .filter((r) => r && r.emoji && Array.isArray(r.userIds) && r.userIds.length > 0)
                .map((r) => ({
                    emoji: String(r.emoji),
                    userIds: r.userIds.map((id) => String(id)),
                }))
            : [],
            editedAt: doc.editedAt ? new Date(doc.editedAt).toISOString() : null,
            createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString(),
        };
        }

        function emitToDmUsers(senderId, receiverId, eventName, payload) {
        if (senderId) io.to(`user:${senderId}`).emit(eventName, payload);
        if (receiverId && receiverId !== senderId) {
            io.to(`user:${receiverId}`).emit(eventName, payload);
        }
        }

        const authorizedDmCallPairs = new Map();

        function getDmCallPairKey(userIdA, userIdB) {
        return [String(userIdA || "").trim(), String(userIdB || "").trim()].sort().join("::");
        }

        function clearAuthorizedDmCallPair(userIdA, userIdB) {
        const a = String(userIdA || "").trim();
        const b = String(userIdB || "").trim();
        if (!a || !b) return;
        authorizedDmCallPairs.delete(getDmCallPairKey(a, b));
        }

        function isEitherUserBlocked(userA, userB) {
        if (!userA || !userB) return false;
        const aBlocked = Array.isArray(userA.blockedUsers) ? userA.blockedUsers : [];
        const bBlocked = Array.isArray(userB.blockedUsers) ? userB.blockedUsers : [];
        return aBlocked.includes(userB.userId) || bBlocked.includes(userA.userId);
        }

        async function resolveDmFriendForUser(currentUser, rawParam) {
        const cleanParam = String(rawParam || "").trim().replace(/^@+/, "");
        const isSavedParam = cleanParam.toLowerCase() === "saved" || rawParam === currentUser.userId;
        if (isSavedParam) {
            return { isSaved: true, friendUser: null, status: 200 };
        }
        let friendUser = await User.findOne({ userId: rawParam }).lean();
        if (!friendUser) {
            const friendIds = Array.isArray(currentUser.friends) ? currentUser.friends : [];
            if (friendIds.length && cleanParam) {
            const escaped = cleanParam.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            friendUser = await User.findOne({
                userId: { $in: friendIds },
                username: new RegExp(`^@?${escaped}$`, "i"),
            }).lean();
            }
        }
        if (!friendUser) {
            return { isSaved: false, friendUser: null, status: 404, error: "Friend account not found." };
        }
        if (isEitherUserBlocked(currentUser, friendUser)) {
            return {
            isSaved: false,
            friendUser,
            status: 403,
            error: "This user is blocked.",
            };
        }
        const isFriend =
            Array.isArray(currentUser.friends) && currentUser.friends.includes(friendUser.userId);
        if (!isFriend) {
            return {
            isSaved: false,
            friendUser,
            status: 403,
            error: "You can only message accepted friends.",
            };
        }
        return { isSaved: false, friendUser, status: 200 };
        }

        async function getLiveSocketPresenceSnapshot() {
        const sockets = await io.fetchSockets();
        const onlineSet = new Set();
        const roomByUserId = new Map();
        for (const s of sockets) {
            const uid = String(s.data?.registeredUserId || s.data?.user?.userId || "").trim();
            if (!uid) continue;
            onlineSet.add(uid);
            const rc = typeof s.data?.roomCode === "string" ? s.data.roomCode.trim() : "";
            if (rc) roomByUserId.set(uid, rc);
        }
        return { onlineSet, roomByUserId };
        }

        async function getOnlineUserIdSet() {
        const { onlineSet } = await getLiveSocketPresenceSnapshot();
        return onlineSet;
        }

        app.get("/api/users/search", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;

            const cleanQuery = String(req.query?.q || "").trim().replace(/^@+/, "").trim();
            if (cleanQuery.length < 2) {
            return res.json({ users: [] });
            }

            const currentUser = await User.findOne({ userId }).lean();
            if (!currentUser) return res.status(404).json({ error: "User account not found." });

            const blockedIds = Array.isArray(currentUser.blockedUsers)
            ? currentUser.blockedUsers.filter((id) => typeof id === "string" && id.trim())
            : [];
            const excludedIds = Array.from(new Set([userId, ...blockedIds]));

            const escaped = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const usernameRegex = new RegExp(`^@?${escaped}`, "i");
            const fullNameRegex = new RegExp(escaped, "i");

            const docs = await User.find({
            userId: { $nin: excludedIds },
            blockedUsers: { $ne: userId },
            $or: [{ username: usernameRegex }, { fullName: fullNameRegex }],
            })
            .limit(15)
            .lean();

            const friendSet = new Set(
            Array.isArray(currentUser.friends) ? currentUser.friends : []
            );
            const sentSet = new Set(
            Array.isArray(currentUser.sentFriendRequests) ? currentUser.sentFriendRequests : []
            );
            const incomingSet = new Set(
            (Array.isArray(currentUser.friendRequests) ? currentUser.friendRequests : [])
                .map((r) => r?.fromUserId)
                .filter(Boolean)
            );

            const onlineSet = await getOnlineUserIdSet();
            const users = await Promise.all(
            docs.map(async (u) => {
                let relationship = "none";
                if (friendSet.has(u.userId)) relationship = "friend";
                else if (sentSet.has(u.userId)) relationship = "sent";
                else if (incomingSet.has(u.userId)) relationship = "incoming";
                const enriched = await buildEnrichedProfilePayload(u, {
                    viewerId: userId,
                    onlineSet,
                    isSelf: false,
                });
                return {
                    ...enriched,
                    relationship,
                };
            })
            );

            res.json({ users });
        } catch (err) {
            console.error("GET /api/users/search error:", err.message);
            res.status(500).json({ error: "Could not search users." });
        }
        });

        app.get("/api/dm/conversations", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;

            const currentUser = await User.findOne({ userId })
            .select("userId friends blockedUsers")
            .lean();
            if (!currentUser) return res.status(404).json({ error: "User account not found." });

            const blockedSet = new Set(
            Array.isArray(currentUser.blockedUsers) ? currentUser.blockedUsers : []
            );
            const friendIds = Array.isArray(currentUser.friends)
            ? currentUser.friends.filter(
                (id) => typeof id === "string" && id.trim() && id !== userId && !blockedSet.has(id)
                )
            : [];

            const savedKey = buildDmConversationKey(userId, userId);
            const allKeys = [savedKey, ...friendIds.map((fid) => buildDmConversationKey(userId, fid))];

            const [friendDocs, latestAgg, unreadAgg, presenceSnap] = await Promise.all([
            friendIds.length
                ? User.find({ userId: { $in: friendIds } })
                    .select("userId fullName username profilePic bannerUrl pronouns country status presence website socialLinks favoriteGenre bio spotifyRefreshToken spotifyAccessToken spotify privacy blockedUsers lastSeenAt createdAt")
                    .lean()
                : Promise.resolve([]),
            DirectMessage.aggregate([
                { $match: { conversationKey: { $in: allKeys } } },
                { $sort: { createdAt: -1 } },
                { $group: { _id: "$conversationKey", lastMessage: { $first: "$$ROOT" } } },
            ]),
            DirectMessage.aggregate([
                { $match: { receiverId: userId, senderId: { $ne: userId }, read: false } },
                { $group: { _id: "$senderId", count: { $sum: 1 } } },
            ]),
            getLiveSocketPresenceSnapshot(),
            ]);

            const { onlineSet, roomByUserId } = presenceSnap;
            const visibleFriends = friendDocs.filter((friend) => !isEitherUserBlocked(currentUser, friend));
            const roomCodesToFetch = Array.from(
                new Set(
                    visibleFriends
                        .filter((friend) => {
                            const realPresence = normalizePresenceValue(friend.presence);
                            return (
                                onlineSet.has(friend.userId) &&
                                realPresence !== "ghosted" &&
                                getUserShowActivity(friend) &&
                                roomByUserId.has(friend.userId)
                            );
                        })
                        .map((friend) => roomByUserId.get(friend.userId))
                        .filter(Boolean)
                )
            );
            const roomDocs = roomCodesToFetch.length
                ? await Room.find({ roomCode: { $in: roomCodesToFetch } })
                    .select("roomCode roomName ownerId participants mediaUrl mediaType mediaTitle mediaThumbnail mediaMeta localFileName")
                    .lean()
                : [];
            const roomByCode = new Map(roomDocs.map((r) => [String(r.roomCode), r]));

            const latestByKey = new Map(latestAgg.map((entry) => [entry._id, formatDmMessage(entry.lastMessage)]));
            const unreadBySender = new Map(unreadAgg.map((entry) => [entry._id, entry.count]));

            const savedMessages = {
            userId,
            friendId: "saved",
            isSavedMessages: true,
            fullName: "Saved messages",
            username: "",
            profilePic: "",
            presence: "online",
            isOnline: true,
            lastSeenAt: null,
            unreadCount: 0,
            lastMessage: latestByKey.get(savedKey) || null,
            };

            const conversations = visibleFriends
            .map((friend) => {
                const key = buildDmConversationKey(userId, friend.userId);
                const base = formatPublicProfileResponse(friend);
                const realPresence = normalizePresenceValue(friend.presence);
                const isSocketOnline = onlineSet.has(friend.userId);
                const visibleOnline = Boolean(isSocketOnline && realPresence !== "ghosted");
                const showActivity = getUserShowActivity(friend);
                let activity = null;
                if (visibleOnline && showActivity) {
                    const prev = userLiveState.get(friend.userId)?.activity || null;
                    const activeRoomCode = roomByUserId.get(friend.userId) || "";
                    const roomDoc = activeRoomCode ? roomByCode.get(activeRoomCode) : null;
                    if (roomDoc) {
                        const startedAt =
                            prev?.type === "room" && prev?.roomCode === activeRoomCode && prev?.startedAt
                                ? prev.startedAt
                                : Date.now();
                        const roomAct = formatRoomActivityFromDoc(roomDoc, startedAt);
                        if (roomAct) {
                            const isMember =
                                roomDoc.ownerId === userId ||
                                (Array.isArray(roomDoc.participants) &&
                                    roomDoc.participants.some((p) => p?.userId === userId));
                            activity = { ...roomAct, isMember };
                        }
                    } else {
                        const startedAt =
                            prev?.type === "browsing" && prev?.startedAt ? prev.startedAt : Date.now();
                        activity = { type: "browsing", label: "Browsing Jamming", startedAt };
                    }
                }
                return {
                    ...base,
                    isOnline: visibleOnline,
                    presence: visibleOnline ? realPresence : "offline",
                    activity,
                    friendId: friend.userId,
                    isSavedMessages: false,
                    lastSeenAt: friend.lastSeenAt ? new Date(friend.lastSeenAt).toISOString() : null,
                    unreadCount: unreadBySender.get(friend.userId) || 0,
                    lastMessage: latestByKey.get(key) || null,
                };
            })
            .sort((a, b) => {
                const timeA = a.lastMessage?.createdAt ? new Date(a.lastMessage.createdAt).getTime() : 0;
                const timeB = b.lastMessage?.createdAt ? new Date(b.lastMessage.createdAt).getTime() : 0;
                if (timeA !== timeB) return timeB - timeA;
                return (a.fullName || "").localeCompare(b.fullName || "");
            });

            res.json({ savedMessages, conversations });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.get("/api/dm/:friendId", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;

            const rawFriendId = String(req.params.friendId || "").trim();
            if (!rawFriendId) return res.status(400).json({ error: "Friend ID is required." });

            const currentUser = await User.findOne({ userId }).lean();
            if (!currentUser) return res.status(404).json({ error: "User account not found." });

            const resolved = await resolveDmFriendForUser(currentUser, rawFriendId);
            if (resolved.status !== 200) {
            return res.status(resolved.status).json({ error: resolved.error });
            }

            const isSaved = resolved.isSaved;
            const friendUser = resolved.friendUser;
            const targetFriendId = isSaved ? userId : friendUser.userId;
            const convKey = buildDmConversationKey(userId, targetFriendId);

            if (!isSaved) {
            const markRes = await DirectMessage.updateMany(
                { conversationKey: convKey, senderId: targetFriendId, receiverId: userId, read: false },
                { $set: { read: true } }
            );
            if (markRes.modifiedCount > 0) {
                io.to(`user:${targetFriendId}`).emit("dm-read", {
                byUserId: userId,
                friendId: userId,
                conversationKey: convKey,
                });
            }
            }

            const rawLimit = Number(req.query?.limit);
            const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 100) : 50;
            const beforeRaw = typeof req.query?.before === "string" ? req.query.before.trim() : "";
            const dmQuery = { conversationKey: convKey };
            if (beforeRaw) {
                const beforeDate = new Date(beforeRaw);
                if (!Number.isNaN(beforeDate.getTime())) {
                    dmQuery.createdAt = { $lt: beforeDate };
                }
            }

            const rawDesc = await DirectMessage.find(dmQuery)
                .sort({ createdAt: -1 })
                .limit(limit + 1)
                .lean();
            const hasMore = rawDesc.length > limit;
            const pageDesc = hasMore ? rawDesc.slice(0, limit) : rawDesc;
            const messages = pageDesc.reverse();

            const onlineSet = isSaved ? new Set([userId]) : await getOnlineUserIdSet();
            const friendPayload = isSaved
            ? {
                ...(await buildEnrichedProfilePayload(currentUser, {
                    viewerId: userId,
                    onlineSet,
                    isSelf: true,
                })),
                friendId: "saved",
                isSavedMessages: true,
                fullName: "Saved messages",
                isOnline: true,
                lastSeenAt: null,
                }
            : {
                ...(await buildEnrichedProfilePayload(friendUser, {
                    viewerId: userId,
                    onlineSet,
                    isSelf: false,
                })),
                friendId: friendUser.userId,
                isSavedMessages: false,
                lastSeenAt: friendUser.lastSeenAt ? new Date(friendUser.lastSeenAt).toISOString() : null,
                };

            const formattedMessages = messages.map(formatDmMessage);
            res.json({
            friend: friendPayload,
            messages: formattedMessages,
            hasMore,
            oldestAt: formattedMessages[0]?.createdAt || null,
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        async function clearDmConversationHandler(req, res) {
        try {
            const userId = req.authUserId;

            const rawFriendId = String(req.params.friendId || "").trim();
            if (!rawFriendId) return res.status(400).json({ error: "Friend ID is required." });

            const currentUser = await User.findOne({ userId }).lean();
            if (!currentUser) return res.status(404).json({ error: "User account not found." });

            const resolved = await resolveDmFriendForUser(currentUser, rawFriendId);
            if (resolved.status !== 200) {
            return res.status(resolved.status).json({ error: resolved.error });
            }

            const targetFriendId = resolved.isSaved ? userId : resolved.friendUser.userId;
            const convKey = buildDmConversationKey(userId, targetFriendId);

            await DirectMessage.deleteMany({ conversationKey: convKey });

            emitToDmUsers(userId, targetFriendId, "dm-cleared", {
            conversationKey: convKey,
            byUserId: userId,
            friendId: resolved.isSaved ? "saved" : targetFriendId,
            senderId: userId,
            receiverId: targetFriendId,
            isSaved: resolved.isSaved,
            });

            res.json({ cleared: true, friendId: resolved.isSaved ? "saved" : targetFriendId });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        }

        app.delete("/api/dm/:friendId", requireSessionUser, clearDmConversationHandler);
        app.post("/api/dm/:friendId/clear", requireSessionUser, clearDmConversationHandler);

        async function formatBlockedUsersList(blockedIds = []) {
        const cleanIds = Array.from(
            new Set(
            (Array.isArray(blockedIds) ? blockedIds : [])
                .map((id) => String(id || "").trim())
                .filter(Boolean)
            )
        );
        if (cleanIds.length === 0) return [];
        const docs = await User.find({ userId: { $in: cleanIds } }).lean();
        const byId = new Map(docs.map((u) => [u.userId, u]));
        return cleanIds
            .map((id) => byId.get(id))
            .filter(Boolean)
            .map((u) => ({
            id: u.userId,
            userId: u.userId,
            name: u.fullName || "Jammer",
            fullName: u.fullName || "Jammer",
            username: u.username || "",
            avatar: u.profilePic || "img/dev.jpg",
            profilePic: u.profilePic || "img/dev.jpg",
            }));
        }

        async function blockUserForAccount(userId, targetId) {
        const [currentUser, targetUser] = await Promise.all([
            User.findOne({ userId }),
            User.findOne({ userId: targetId }),
        ]);
        if (!currentUser || !targetUser) {
            return { status: 404, error: "User account not found." };
        }

        const wereFriends =
            (Array.isArray(currentUser.friends) && currentUser.friends.includes(targetId)) ||
            (Array.isArray(targetUser.friends) && targetUser.friends.includes(userId));

        await Promise.all([
            User.updateOne(
            { userId },
            {
                $addToSet: { blockedUsers: targetId },
                $pull: {
                friends: targetId,
                sentFriendRequests: targetId,
                friendRequests: { fromUserId: targetId },
                },
            }
            ),
            User.updateOne(
            { userId: targetId },
            {
                $pull: {
                friends: userId,
                sentFriendRequests: userId,
                friendRequests: { fromUserId: userId },
                },
            }
            ),
        ]);
        clearAuthorizedDmCallPair(userId, targetId);

        if (wereFriends) {
            io.to(`user:${userId}`).emit("friend-removed", { userId, friendId: targetId });
            io.to(`user:${targetId}`).emit("friend-removed", { userId: targetId, friendId: userId });
        }

        const updatedUser = await User.findOne({ userId }).lean();
        const blockedUsers = await formatBlockedUsersList(updatedUser?.blockedUsers);
        return {
            status: 200,
            payload: { blocked: true, friendId: targetId, targetId, blockedUsers },
        };
        }

        app.get("/api/users/blocked", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;
            const currentUser = await User.findOne({ userId }).lean();
            if (!currentUser) return res.status(404).json({ error: "User account not found." });
            const blockedUsers = await formatBlockedUsersList(currentUser.blockedUsers);
            res.json({ blockedUsers });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.get("/api/users/:id", async (req, res) => {
        try {
            const targetId = String(req.params?.id || "").trim();
            if (!targetId) {
                return res.status(400).json({ error: "User ID is required." });
            }
            const user = await User.findOne({ userId: targetId }).lean();
            if (!user) {
                return res.status(404).json({ error: "User account not found." });
            }
            const cookieToken = parseCookieValue(req.headers?.cookie, JAMMING_SESSION_COOKIE);
            const authenticatedUserId = verifySessionCookieToken(cookieToken);
            const isSelf = Boolean(authenticatedUserId && authenticatedUserId === targetId);
            const enriched = await buildEnrichedProfilePayload(user, {
                viewerId: authenticatedUserId || "",
                isSelf,
            });
            res.json({ user: enriched });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.post("/api/users/block/:targetId", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;
            const targetId = String(req.params.targetId || "").trim();
            if (!targetId || userId === targetId) {
            return res.status(400).json({ error: "Valid target ID is required." });
            }
            const result = await blockUserForAccount(userId, targetId);
            if (result.status !== 200) {
            return res.status(result.status).json({ error: result.error });
            }
            res.json(result.payload);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.post("/api/users/unblock/:targetId", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;
            const targetId = String(req.params.targetId || "").trim();
            if (!targetId) {
            return res.status(400).json({ error: "Valid target ID is required." });
            }
            const updatedUser = await User.findOneAndUpdate(
            { userId },
            { $pull: { blockedUsers: targetId } },
            { returnDocument: "after" }
            ).lean();
            if (!updatedUser) return res.status(404).json({ error: "User account not found." });
            const blockedUsers = await formatBlockedUsersList(updatedUser.blockedUsers);
            res.json({ unblocked: true, targetId, blockedUsers });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.post("/api/friends/block", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;
            const friendId = String(req.body?.friendId || "").trim();
            if (!friendId || userId === friendId) {
            return res.status(400).json({ error: "Valid friend ID is required." });
            }
            const result = await blockUserForAccount(userId, friendId);
            if (result.status !== 200) {
            return res.status(result.status).json({ error: result.error });
            }
            res.json(result.payload);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // --- REAL-TIME SOCKET.IO EVENTS ---
        const roomSyncQueues = new Map();
        const pendingDisconnectTimers = new Map();
        const pendingOfflinePresenceTimers = new Map();

        function clearPendingOfflinePresence(userId) {
        if (!userId) return;
        const timer = pendingOfflinePresenceTimers.get(userId);
        if (timer) {
            clearTimeout(timer);
            pendingOfflinePresenceTimers.delete(userId);
        }
        }

        function enqueueRoomSync(roomCode, task) {
        const prev = roomSyncQueues.get(roomCode) || Promise.resolve();
        const next = prev
            .catch(() => {})
            .then(task)
            .finally(() => {
            if (roomSyncQueues.get(roomCode) === next) {
                roomSyncQueues.delete(roomCode);
            }
            });
        roomSyncQueues.set(roomCode, next);
        return next;
        }

        const VALID_MEDIA_TYPES = new Set([
            "youtube",
            "vimeo",
            "dailymotion",
            "twitch",
            "soundcloud",
            "mixcloud",
            "audius",
            "drive",
            "direct",
            "video",
            "hls",
            "iframe",
            "local",
        ]);

        function sanitizeSyncMediaUrl(rawUrl) {
            if (typeof rawUrl !== "string") return "";
            let candidate = rawUrl.trim();
            if (!candidate) return "";
            const compact = candidate.replace(/[\u0000-\u0020]+/g, "");
            if (/^(?:javascript|data|vbscript|file|blob|about):/i.test(compact)) {
            return "";
            }
            if (candidate.startsWith("/api/media/proxy?")) {
            try {
                const parsedProxy = new URL(candidate, "http://localhost");
                if (parsedProxy.pathname !== "/api/media/proxy") return "";
                const target = parsedProxy.searchParams.get("url") || "";
                if (!isValidSafeHttpUrl(target)) return "";
                const targetHost = new URL(target).hostname;
                if (isBlockedMediaHostOrIp(targetHost)) return "";
                return `${parsedProxy.pathname}${parsedProxy.search}`;
            } catch {
                return "";
            }
            }
            const hadProtocol = /^https?:\/\//i.test(candidate);
            if (!hadProtocol) {
            if (/^[a-zA-Z][a-zA-Z\d+\-.]*:(?!\d+(?:[/?#]|$))/.test(compact)) {
                return "";
            }
            if (candidate.startsWith("/") && !candidate.startsWith("//")) {
                return "";
            }
            candidate = candidate.startsWith("//") ? `https:${candidate}` : `https://${candidate}`;
            }
            try {
            const parsed = new URL(candidate);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
            if (!parsed.hostname) return "";
            if (!hadProtocol && !parsed.hostname.includes(".") && parsed.hostname !== "localhost") {
                return "";
            }
            return parsed.href;
            } catch {
            return "";
            }
        }

        function inferMediaTypeFromUrl(rawUrl) {
            const safeUrl = sanitizeSyncMediaUrl(rawUrl);
            if (!safeUrl) return "";
            try {
            const parsed = safeUrl.startsWith("/api/media/proxy?")
                ? new URL(safeUrl, "http://localhost")
                : new URL(safeUrl);
            if (parsed.pathname === "/api/media/proxy") {
                const innerTarget = parsed.searchParams.get("url") || "";
                const kind = getDirectStreamKindFromUrl(innerTarget);
                if (kind === "hls") return "hls";
                return "video";
            }
            const url = parsed.href;
            if (/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/.test(url)) {
                return "youtube";
            }
            if (/vimeo\.com\/(?:.*\/)?(\d+)/.test(url)) return "vimeo";
            if (/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-zA-Z0-9]+)/.test(url)) return "dailymotion";
            if (/twitch\.tv\/(?:videos\/\d+|[a-zA-Z0-9_]+)/.test(url)) return "twitch";
            if (/(?:drive\.google\.com\/file\/d\/|drive\.google\.com\/open\?id=)([a-zA-Z0-9_-]+)/.test(url)) return "drive";
            if ((parsed.hostname === "soundcloud.com" || parsed.hostname.endsWith(".soundcloud.com")) && parsed.pathname.length > 1) {
                return "soundcloud";
            }
            if (parsed.hostname === "mixcloud.com" || parsed.hostname.endsWith(".mixcloud.com")) {
                const mcSegments = parsed.pathname.split("/").filter(Boolean);
                const mcReserved = new Set(["discover", "categories", "upload", "search", "pro", "live", "select"]);
                if (mcSegments.length >= 2 && !mcReserved.has(mcSegments[0].toLowerCase())) {
                    return "mixcloud";
                }
            }
            if (/^api\.audius\.co$/i.test(parsed.hostname) && /^\/v1\/tracks\/[^/]+\/stream/i.test(parsed.pathname)) {
                return "direct";
            }
            if (/\.m3u8$/i.test(parsed.pathname)) return "hls";
            if (/\.(mp4|webm|ogg|mp3|wav)$/i.test(parsed.pathname)) return "direct";
            return "iframe";
            } catch {
            return "";
            }
        }

        function normalizeMediaType(rawType, url) {
            if (typeof rawType === "string") {
            const clean = rawType.trim().toLowerCase();
            if (VALID_MEDIA_TYPES.has(clean)) return clean;
            }
            return inferMediaTypeFromUrl(url);
        }

        function getEffectivePlayback(room) {
        const raw = room?.playback || {};
        const now = Date.now();
        const baseTime =
            typeof raw.currentTime === "number" && Number.isFinite(raw.currentTime) && raw.currentTime >= 0
            ? raw.currentTime
            : 0;
        const isPlaying = Boolean(raw.isPlaying);
        const updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : now;
        const elapsed = isPlaying ? Math.max(0, (now - updatedAt) / 1000) : 0;
        return {
            isPlaying,
            currentTime: baseTime + elapsed,
            updatedAt: now,
            serverTime: now,
        };
        }

        function clearPendingDisconnect(roomCode, userId) {
        if (!roomCode || !userId) return;
        const key = `${roomCode}:${userId}`;
        const timer = pendingDisconnectTimers.get(key);
        if (timer) {
            clearTimeout(timer);
            pendingDisconnectTimers.delete(key);
        }
        }

        function canControlRoom(room, userId) {
        if (!room || !userId) return false;
        return (
            room.ownerId === userId ||
            (Array.isArray(room.controllers) && room.controllers.includes(userId))
        );
        }

        const MAX_ROOM_QUEUE_ITEMS = 100;

        function isRoomMember(room, userId) {
        if (!room || !userId) return false;
        return (
            room.ownerId === userId ||
            (Array.isArray(room.participants) &&
            room.participants.some((p) => p?.userId === userId))
        );
        }

        function deriveDefaultQueueTitle(rawUrl, mediaType = "") {
        try {
            const parsed = rawUrl.startsWith("/api/media/proxy?")
            ? new URL(new URL(rawUrl, "http://localhost").searchParams.get("url") || rawUrl)
            : new URL(rawUrl);
            const host = parsed.hostname.replace(/^www\./i, "");
            const pathPart = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
            const lastSeg = pathPart.split("/").filter(Boolean).pop() || "";
            if (mediaType === "youtube") {
            const v = parsed.searchParams.get("v");
            return v ? `YouTube (${v})` : "YouTube Video";
            }
            if (mediaType === "soundcloud" && lastSeg) {
            return decodeURIComponent(lastSeg).replace(/[-_]+/g, " ").slice(0, 90);
            }
            if (/\.(m3u8|mp4|webm|ogg|mp3|wav)$/i.test(lastSeg)) {
            return decodeURIComponent(lastSeg).slice(0, 90);
            }
            if (lastSeg && lastSeg.length <= 40) {
            return `${host}/${decodeURIComponent(lastSeg)}`.slice(0, 90);
            }
            return host.slice(0, 90) || "Queued Media";
        } catch {
            return "Queued Media";
        }
        }

        function formatRoomQueue(rawQueue) {
        if (!Array.isArray(rawQueue)) return [];
        return rawQueue
            .filter((item) => item && typeof item.id === "string" && typeof item.url === "string")
            .map((item) => ({
            id: item.id,
            url: item.url,
            title: String(item.title || "").slice(0, 120),
            mediaType: String(item.mediaType || ""),
            addedBy: String(item.addedBy || ""),
            addedByName: String(item.addedByName || "Jammer").slice(0, 60),
            addedAt: typeof item.addedAt === "number" ? item.addedAt : Date.now(),
            }));
        }

        const pendingRoomJoinRequests = new Map();

        function sanitizeRoomNameInput(raw, fallback = "") {
        const clean = typeof raw === "string"
            ? raw.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60)
            : "";
        return clean || fallback;
        }

        function sanitizeOptionalMediaTitle(raw) {
        if (typeof raw !== "string") return "";
        return raw.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
        }

        function sanitizeOptionalHttpThumbnail(raw) {
        const clean = typeof raw === "string" ? raw.trim() : "";
        if (!clean || clean.length > 600) return "";
        try {
            const parsed = new URL(clean);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
            if (isBlockedMediaHostOrIp(parsed.hostname)) return "";
            return parsed.href;
        } catch {
            return "";
        }
        }

        const ROOM_MEDIA_META_CACHE_TTL_MS = 30 * 60 * 1000;
        const ROOM_MEDIA_META_CACHE_MAX = 500;
        const ROOM_MEDIA_META_TIMEOUT_MS = 3500;
        const roomMediaMetaCache = new Map();

        function decodeHtmlEntitiesBasic(str) {
        return String(str || "")
            .replace(/&amp;/gi, "&")
            .replace(/&quot;/gi, '"')
            .replace(/&#39;|&apos;|&#x27;/gi, "'")
            .replace(/&lt;/gi, "<")
            .replace(/&gt;/gi, ">")
            .replace(/&nbsp;/gi, " ")
            .replace(/&#(\d+);/g, (_m, n) => {
                const code = Number(n);
                return Number.isFinite(code) && code >= 32 && code <= 1114111
                    ? String.fromCodePoint(code)
                    : " ";
            })
            .replace(/&#x([0-9a-f]+);/gi, (_m, h) => {
                const code = parseInt(h, 16);
                return Number.isFinite(code) && code >= 32 && code <= 1114111
                    ? String.fromCodePoint(code)
                    : " ";
            });
        }

        function looksLikeRawUrlOrId(text) {
        const s = String(text || "").trim();
        if (!s) return true;
        if (/^https?:\/\//i.test(s)) return true;
        if (/^\/api\/media\/proxy/i.test(s)) return true;
        if (/^[a-z0-9.-]+\.[a-z]{2,}(?:\/|\?)/i.test(s)) return true;
        if (/^[a-z0-9.-]+\.(?:vip|net|com|org|io|tv|me|to|cc|xyz|site|online|co|ru|ws|info|app|gg|pk|in|uk|de|fr)$/i.test(s)) {
            return true;
        }
        if (!/\s/.test(s) && /^[A-Za-z0-9_-]{10,}$/.test(s) && /[0-9]/.test(s) && /[A-Za-z]/.test(s)) {
            return true;
        }
        return false;
        }

        function isGenericBlockedPageTitle(title) {
        const t = String(title || "").trim().toLowerCase();
        if (!t || t.length < 2) return true;
        return /^(?:just a moment\.{0,3}|attention required!?|access denied|403 forbidden|404 not found|502 bad gateway|cloudflare|verify you are human|player|video player|embed|embed player|loading\.{0,3}|untitled|watch online|home|index)$/i.test(t);
        }

        function stripNoisyTitleSuffixes(rawTitle) {
        let s = sanitizeOptionalMediaTitle(decodeHtmlEntitiesBasic(rawTitle));
        if (!s) return "";
        const suffixPatterns = [
            /\s*[-|–—:]+\s*(?:watch\s+(?:free\s+)?(?:movies?\s+)?online(?:\s+free)?|full\s+movie\s+online(?:\s+free)?|free\s+(?:hd\s+)?streaming|stream\s+(?:online\s+)?free|123movies|fmovies|soap2day|hdplay4u(?:\.net)?|playdrive(?:\.vip)?|youtube|vimeo|soundcloud|dailymotion|twitch|mixcloud)\s*$/i,
            /\s*[-|–—]+\s*(?:hd|full\s*hd|4k|1080p|720p)\s*$/i,
        ];
        for (let pass = 0; pass < 2; pass++) {
            for (const re of suffixPatterns) {
                const next = s.replace(re, "").trim();
                if (next && next.length >= 2) s = next;
            }
        }
        return sanitizeOptionalMediaTitle(s);
        }

        function cleanReadableMediaFilename(rawName) {
        let s = String(rawName || "").trim();
        if (!s) return "";
        try {
            s = decodeURIComponent(s);
        } catch {}
        s = s.split(/[?#]/)[0].split(/[\\/]/).pop() || "";
        s = s.replace(/\.(?:mp4|mkv|webm|avi|mov|m4v|m3u8|mp3|wav|ogg|flac|aac|ts)$/i, "");
        s = s.replace(/[._]+/g, " ");
        s = s.replace(/\[[^\]]*\]|\((?:1080p|720p|480p|2160p|4k|hdr|web[- ]?dl|webrip|bluray|x264|x265|hevc|dual\s*audio)[^)]*\)/gi, " ");
        s = s.replace(
            /\b(?:2160p|1080p|720p|480p|360p|4k|uhd|hdr10?|web[- ]?dl|webrip|bluray|brrip|bdrip|hdrip|dvdrip|hdts|hdtv|remux|x264|x265|h\s?264|h\s?265|hevc|avc|aac|ac3|eac3|dts|ddp?\s?5\s?1|10bit|8bit|proper|repack|extended|unrated|dual\s*audio|esubs?|subbed|yify|rarbg|amzn|nf|dsnp|hmax)(?:\s*-\s*[A-Za-z0-9]+)?\b/gi,
            " "
        );
        s = s.replace(/[-–—]{2,}/g, " ").replace(/\s*-\s*$/g, "").replace(/\s+/g, " ").trim();
        if (!s || looksLikeRawUrlOrId(s)) return "";
        return s.slice(0, 160);
        }

        function getMediaSourceAndFallback(rawUrl, mediaType = "") {
        const cleanType = String(mediaType || "").trim().toLowerCase();
        const lowerUrl = String(rawUrl || "").toLowerCase();
        if (cleanType === "local") return { source: "Local", metaType: "video", fallbackTitle: "Local Video" };
        if (cleanType === "youtube" || /youtu\.?be/.test(lowerUrl)) {
            return { source: "YouTube", metaType: "video", fallbackTitle: "YouTube Video" };
        }
        if (lowerUrl.includes("open.spotify.com")) {
            return { source: "Spotify", metaType: "music", fallbackTitle: "Playing Music" };
        }
        if (cleanType === "soundcloud" || lowerUrl.includes("soundcloud.com")) {
            return { source: "SoundCloud", metaType: "music", fallbackTitle: "Playing Music" };
        }
        if (cleanType === "mixcloud" || lowerUrl.includes("mixcloud.com")) {
            return { source: "Mixcloud", metaType: "music", fallbackTitle: "Playing Music" };
        }
        if (cleanType === "audius" || lowerUrl.includes("audius.co")) {
            return { source: "Audius", metaType: "music", fallbackTitle: "Playing Music" };
        }
        if (cleanType === "vimeo" || lowerUrl.includes("vimeo.com")) {
            return { source: "Vimeo", metaType: "video", fallbackTitle: "Playing Video" };
        }
        if (cleanType === "dailymotion" || lowerUrl.includes("dailymotion.com") || lowerUrl.includes("dai.ly")) {
            return { source: "Dailymotion", metaType: "video", fallbackTitle: "Playing Video" };
        }
        if (cleanType === "twitch" || lowerUrl.includes("twitch.tv")) {
            return { source: "Twitch", metaType: "live", fallbackTitle: "Twitch Stream" };
        }
        if (cleanType === "drive" || lowerUrl.includes("drive.google.com")) {
            return { source: "Drive", metaType: "video", fallbackTitle: "Google Drive Video" };
        }
        if (/tt\d{7,9}|\/(?:movie|movies|film|watch|series|tv|show|anime)(?:\/|$)/i.test(lowerUrl)) {
            return { source: "Movie", metaType: "movie", fallbackTitle: "Watching Movie" };
        }
        return { source: "Video", metaType: "video", fallbackTitle: "Playing Video" };
        }

        function deriveRoomMediaTitle(rawUrl, mediaType = "", providedTitle = "") {
        const cleanProvided = stripNoisyTitleSuffixes(providedTitle);
        if (cleanProvided && !looksLikeRawUrlOrId(cleanProvided) && !isGenericBlockedPageTitle(cleanProvided)) {
            return cleanProvided;
        }
        const cleanType = String(mediaType || "").trim().toLowerCase();
        const { fallbackTitle } = getMediaSourceAndFallback(rawUrl, cleanType);
        if (cleanType === "local") return fallbackTitle;
        if (!rawUrl) return "";
        if (cleanType === "twitch") {
            try {
                const seg = new URL(rawUrl).pathname.split("/").filter(Boolean)[0] || "";
                if (seg && seg.length <= 25 && /^[a-z0-9_]+$/i.test(seg)) {
                    return `Twitch: ${seg}`.slice(0, 120);
                }
            } catch {}
        }
        if (cleanType === "hls" || cleanType === "video" || cleanType === "direct") {
            try {
                const target = rawUrl.startsWith("/api/media/proxy?")
                    ? new URL(rawUrl, "http://localhost").searchParams.get("url") || rawUrl
                    : rawUrl;
                const cleaned = cleanReadableMediaFilename(target);
                if (cleaned) return cleaned;
            } catch {}
        }
        return fallbackTitle;
        }

        function buildFallbackRoomMediaMeta(rawUrl, mediaType = "", localFileName = "", providedTitle = "", providedPoster = "") {
        const cleanType = String(mediaType || "").trim().toLowerCase();
        const base = getMediaSourceAndFallback(rawUrl, cleanType);
        const safePoster = sanitizeOptionalHttpThumbnail(providedPoster);
        if (cleanType === "local" || (!rawUrl && localFileName)) {
            const cleanedFile = cleanReadableMediaFilename(localFileName) || stripNoisyTitleSuffixes(providedTitle) || "Local Video";
            return {
                title: looksLikeRawUrlOrId(cleanedFile) ? "Local Video" : cleanedFile,
                poster: safePoster,
                mediaType: "video",
                source: "Local",
            };
        }
        if (!rawUrl) {
            return { title: "", poster: "", mediaType: "", source: "" };
        }
        return {
            title: deriveRoomMediaTitle(rawUrl, cleanType, providedTitle),
            poster: safePoster,
            mediaType: base.metaType,
            source: base.source,
        };
        }

        function normalizeRoomMediaMeta(rawMeta, mediaUrl, mediaType, localFileName, legacyTitle = "", legacyPoster = "") {
        const fallback = buildFallbackRoomMediaMeta(mediaUrl, mediaType, localFileName, legacyTitle, legacyPoster);
        if (!mediaUrl && !localFileName) {
            return { title: "", poster: "", mediaType: "", source: "" };
        }
        if (!rawMeta || typeof rawMeta !== "object") return fallback;
        const cleanTitle = stripNoisyTitleSuffixes(rawMeta.title || "");
        const title = cleanTitle && !looksLikeRawUrlOrId(cleanTitle) && !isGenericBlockedPageTitle(cleanTitle)
            ? cleanTitle
            : fallback.title;
        const poster = sanitizeOptionalHttpThumbnail(rawMeta.poster || "") || fallback.poster;
        return {
            title,
            poster,
            mediaType: String(rawMeta.mediaType || fallback.mediaType || "").slice(0, 32),
            source: String(rawMeta.source || fallback.source || "").slice(0, 32),
        };
        }

        function getRoomMediaMetaCacheKey(mediaUrl, mediaType, localFileName) {
        if (mediaType === "local" || (!mediaUrl && localFileName)) {
            return `local:${String(localFileName || "").trim()}`;
        }
        return String(mediaUrl || "").trim();
        }

        function setRoomMediaMetaCache(key, meta) {
        if (!key || !meta) return;
        if (roomMediaMetaCache.size >= ROOM_MEDIA_META_CACHE_MAX) {
            const oldestKey = roomMediaMetaCache.keys().next().value;
            if (oldestKey) roomMediaMetaCache.delete(oldestKey);
        }
        roomMediaMetaCache.set(key, { meta, at: Date.now() });
        }

        function extractHtmlMetaContent(html, attrName, attrValue) {
        const re1 = new RegExp(`<meta\\b[^>]*${attrName}\\s*=\\s*["']${attrValue}["'][^>]*content\\s*=\\s*["']([^"']+)["'][^>]*>`, "i");
        const re2 = new RegExp(`<meta\\b[^>]*content\\s*=\\s*["']([^"']+)["'][^>]*${attrName}\\s*=\\s*["']${attrValue}["'][^>]*>`, "i");
        const m = html.match(re1) || html.match(re2);
        return m?.[1] ? decodeHtmlEntitiesBasic(m[1]).trim() : "";
        }

        function extractImdbInfoFromUrl(rawUrl) {
        const str = String(rawUrl || "");
        const idMatch = str.match(/\b(tt\d{7,9})\b/i);
        if (!idMatch) return null;
        const imdbId = idMatch[1].toLowerCase();
        const sMatch = str.match(/(?:\/|[?&])s(?:eason)?[-_=]?(\d{1,2})(?:\/|&|$|[-_e])/i);
        const eMatch = str.match(/(?:\/|[?&]|[-_])e(?:p(?:isode)?)?[-_=]?(\d{1,3})(?:\/|&|$)/i);
        const season = sMatch ? Number(sMatch[1]) : 0;
        const episode = eMatch ? Number(eMatch[1]) : 0;
        return { imdbId, season, episode };
        }

        async function resolveRoomMediaMeta({ mediaUrl = "", mediaType = "", localFileName = "", providedTitle = "", providedPoster = "" } = {}) {
        const cleanUrl = String(mediaUrl || "").trim();
        const cleanType = String(mediaType || "").trim().toLowerCase();
        const fallback = buildFallbackRoomMediaMeta(cleanUrl, cleanType, localFileName, providedTitle, providedPoster);
        if (!cleanUrl || cleanType === "local") {
            return fallback;
        }

        const cacheKey = getRoomMediaMetaCacheKey(cleanUrl, cleanType, localFileName);
        const cached = roomMediaMetaCache.get(cacheKey);
        if (cached && Date.now() - cached.at < ROOM_MEDIA_META_CACHE_TTL_MS) {
            return {
                ...cached.meta,
                title: cached.meta.title || fallback.title,
                poster: cached.meta.poster || fallback.poster,
            };
        }

        let targetUrl = cleanUrl;
        if (targetUrl.startsWith("/api/media/proxy?")) {
            try {
                const parsedProxy = new URL(targetUrl, "http://localhost");
                const inner = parsedProxy.searchParams.get("url") || "";
                const ref = parsedProxy.searchParams.get("referer") || "";
                const cleanedInner = cleanReadableMediaFilename(inner);
                if (cleanedInner) {
                    const meta = {
                        title: cleanedInner,
                        poster: fallback.poster,
                        mediaType: fallback.mediaType || "video",
                        source: fallback.source === "Movie" ? "Movie" : "Stream",
                    };
                    setRoomMediaMetaCache(cacheKey, meta);
                    return meta;
                }
                if (ref && isValidSafeHttpUrl(ref)) {
                    targetUrl = ref;
                } else {
                    setRoomMediaMetaCache(cacheKey, fallback);
                    return fallback;
                }
            } catch {
                return fallback;
            }
        }

        if (/\.(?:mp4|mkv|webm|avi|mov|m4v|m3u8)(?:$|\?|#)/i.test(targetUrl)) {
            const cleaned = cleanReadableMediaFilename(targetUrl);
            if (cleaned) {
                const meta = {
                    title: cleaned,
                    poster: fallback.poster,
                    mediaType: "video",
                    source: fallback.source === "Video" ? "Stream" : fallback.source,
                };
                setRoomMediaMetaCache(cacheKey, meta);
                return meta;
            }
        }

        // 1. IMDb ID check (tt\d{7,9})
        const imdb = extractImdbInfoFromUrl(targetUrl);
        if (imdb) {
            try {
                const sugUrl = `https://v3.sg.media-imdb.com/suggestion/t/${encodeURIComponent(imdb.imdbId)}.json`;
                const { response } = await fetchWithSafeRedirects(sugUrl, {
                    headers: { "User-Agent": MEDIA_BROWSER_USER_AGENT, Accept: "application/json" },
                    timeoutMs: ROOM_MEDIA_META_TIMEOUT_MS,
                });
                if (response.ok) {
                    const data = await response.json().catch(() => null);
                    const list = Array.isArray(data?.d) ? data.d : [];
                    const entry = list.find((item) => String(item?.id || "").toLowerCase() === imdb.imdbId) || list[0];
                    if (entry?.l) {
                        const isSeries =
                            /series|tv/i.test(String(entry.qid || entry.q || "")) || imdb.season > 0;
                        let title = sanitizeOptionalMediaTitle(entry.l);
                        if (imdb.season > 0 && imdb.episode > 0) {
                            title = `${title} S${String(imdb.season).padStart(2, "0")}E${String(imdb.episode).padStart(2, "0")}`;
                        } else if (imdb.season > 0) {
                            title = `${title} S${String(imdb.season).padStart(2, "0")}`;
                        }
                        const poster = sanitizeOptionalHttpThumbnail(entry?.i?.imageUrl || "") || fallback.poster;
                        const meta = {
                            title: title.slice(0, 160),
                            poster,
                            mediaType: isSeries ? "series" : "movie",
                            source: isSeries ? "Series" : "Movie",
                        };
                        setRoomMediaMetaCache(cacheKey, meta);
                        return meta;
                    }
                }
            } catch {}
        }

        // 2. Public oEmbed endpoints (YouTube / Spotify / SoundCloud / Vimeo)
        let oembedUrl = "";
        let oembedSource = fallback.source;
        let oembedMediaType = fallback.mediaType;
        try {
            const parsed = new URL(targetUrl);
            const host = parsed.hostname.toLowerCase();
            if (host === "youtu.be" || host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
                oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`;
                oembedSource = "YouTube";
                oembedMediaType = "video";
            } else if (host === "open.spotify.com") {
                oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(targetUrl)}`;
                oembedSource = "Spotify";
                oembedMediaType = "music";
            } else if (host === "soundcloud.com" || host.endsWith(".soundcloud.com")) {
                oembedUrl = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(targetUrl)}`;
                oembedSource = "SoundCloud";
                oembedMediaType = "music";
            } else if (host === "vimeo.com" || host.endsWith(".vimeo.com")) {
                oembedUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(targetUrl)}`;
                oembedSource = "Vimeo";
                oembedMediaType = "video";
            }
        } catch {}

        if (oembedUrl) {
            try {
                const { response } = await fetchWithSafeRedirects(oembedUrl, {
                    headers: { "User-Agent": MEDIA_BROWSER_USER_AGENT, Accept: "application/json" },
                    timeoutMs: ROOM_MEDIA_META_TIMEOUT_MS,
                });
                if (response.ok) {
                    const data = await response.json().catch(() => null);
                    const rawTitle = stripNoisyTitleSuffixes(data?.title || "");
                    const poster = sanitizeOptionalHttpThumbnail(data?.thumbnail_url || "") || fallback.poster;
                    if (rawTitle && !looksLikeRawUrlOrId(rawTitle) && !isGenericBlockedPageTitle(rawTitle)) {
                        const meta = {
                            title: rawTitle,
                            poster,
                            mediaType: oembedMediaType,
                            source: oembedSource,
                        };
                        setRoomMediaMetaCache(cacheKey, meta);
                        return meta;
                    }
                    if (poster) {
                        const meta = { ...fallback, poster, mediaType: oembedMediaType, source: oembedSource };
                        setRoomMediaMetaCache(cacheKey, meta);
                        return meta;
                    }
                }
            } catch {}
        }

        // 3. General websites & embeds (capped ~100KB HTML read, SSRF-safe)
        try {
            const check = await validateSafeExternalUrl(targetUrl);
            if (check.ok) {
                const { response, finalUrl } = await fetchWithSafeRedirects(check.parsed.href, {
                    headers: {
                        "User-Agent": MEDIA_BROWSER_USER_AGENT,
                        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
                        "Accept-Language": "en-US,en;q=0.9",
                    },
                    timeoutMs: ROOM_MEDIA_META_TIMEOUT_MS,
                });
                const ct = String(response.headers.get("content-type") || "").toLowerCase();
                if (response.ok && (ct.includes("text/html") || ct.includes("application/xhtml"))) {
                    let html = "";
                    if (response.body?.getReader) {
                        const reader = response.body.getReader();
                        const chunks = [];
                        let bytes = 0;
                        const maxBytes = 102400;
                        while (bytes < maxBytes) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            if (value && value.byteLength > 0) {
                                chunks.push(value);
                                bytes += value.byteLength;
                            }
                        }
                        try { await reader.cancel(); } catch {}
                        html = Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8");
                    } else {
                        html = (await response.text()).slice(0, 102400);
                    }

                    const ogTitle =
                        extractHtmlMetaContent(html, "property", "og:title") ||
                        extractHtmlMetaContent(html, "name", "twitter:title");
                    const titleTagMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
                    const rawTitle = stripNoisyTitleSuffixes(ogTitle || (titleTagMatch?.[1] || ""));
                    const rawImg =
                        extractHtmlMetaContent(html, "property", "og:image") ||
                        extractHtmlMetaContent(html, "name", "twitter:image");
                    let poster = fallback.poster;
                    if (rawImg) {
                        try {
                            const resolvedImg = new URL(rawImg, finalUrl).href;
                            poster = sanitizeOptionalHttpThumbnail(resolvedImg) || fallback.poster;
                        } catch {}
                    }
                    const validTitle =
                        rawTitle && !looksLikeRawUrlOrId(rawTitle) && !isGenericBlockedPageTitle(rawTitle)
                            ? rawTitle
                            : fallback.title;
                    const meta = {
                        title: validTitle,
                        poster,
                        mediaType: fallback.mediaType,
                        source: fallback.source,
                    };
                    setRoomMediaMetaCache(cacheKey, meta);
                    return meta;
                }
                try { await response.body?.cancel?.(); } catch {}
            }
        } catch {}

        setRoomMediaMetaCache(cacheKey, fallback);
        return fallback;
        }

        function refreshRoomMediaMetaInBackground(roomCode, expectedMediaUrl, mediaType, localFileName = "", providedTitle = "", providedPoster = "") {
        if (!roomCode) return;
        resolveRoomMediaMeta({
            mediaUrl: expectedMediaUrl,
            mediaType,
            localFileName,
            providedTitle,
            providedPoster,
        })
            .then(async (meta) => {
                if (!meta || !meta.title) return;
                const matchFilter =
                    mediaType === "local"
                        ? { roomCode, mediaType: "local", localFileName }
                        : { roomCode, mediaUrl: expectedMediaUrl };
                await Room.updateOne(matchFilter, {
                    $set: {
                        mediaTitle: meta.title,
                        mediaThumbnail: meta.poster || "",
                        mediaMeta: meta,
                    },
                });
                broadcastRoomParticipantsActivity(roomCode);
            })
            .catch(() => {});
        }

        const authorizedRoomUsers = new Map();
        const roomCodeFailedAttempts = new Map();
        const ROOM_CODE_RATE_LIMIT_WINDOW_MS = 60 * 1000;
        const ROOM_CODE_MAX_FAILED_ATTEMPTS = 6;

        function grantRoomAuthorization(roomCode, userId) {
        const cleanCode = String(roomCode || "").trim();
        const cleanUserId = String(userId || "").trim();
        if (!cleanCode || !cleanUserId) return;
        let allowed = authorizedRoomUsers.get(cleanCode);
        if (!allowed) {
            allowed = new Set();
            authorizedRoomUsers.set(cleanCode, allowed);
        }
        allowed.add(cleanUserId);
        }

        function revokeRoomAuthorization(roomCode, userId) {
        const cleanCode = String(roomCode || "").trim();
        const cleanUserId = String(userId || "").trim();
        if (!cleanCode || !cleanUserId) return;
        const allowed = authorizedRoomUsers.get(cleanCode);
        if (!allowed) return;
        allowed.delete(cleanUserId);
        if (allowed.size === 0) authorizedRoomUsers.delete(cleanCode);
        }

        function isUserAuthorizedForRoom(roomCode, userId) {
        const cleanCode = String(roomCode || "").trim();
        const cleanUserId = String(userId || "").trim();
        if (!cleanCode || !cleanUserId) return false;
        return Boolean(authorizedRoomUsers.get(cleanCode)?.has(cleanUserId));
        }

        function getRoomCodeRateLimitKeys(userId, ip) {
        const keys = [];
        if (userId) keys.push(`user:${String(userId).trim()}`);
        if (ip) keys.push(`ip:${String(ip).trim()}`);
        return keys;
        }

        function pruneExpiredRoomCodeAttempts(now = Date.now()) {
        if (roomCodeFailedAttempts.size <= 5000) return;
        for (const [key, entry] of roomCodeFailedAttempts.entries()) {
            if (!entry || now >= entry.resetAt) {
            roomCodeFailedAttempts.delete(key);
            }
        }
        }

        function checkRoomCodeRateLimit(userId, ip) {
        const now = Date.now();
        let maxRetryAfterSec = 0;
        for (const key of getRoomCodeRateLimitKeys(userId, ip)) {
            const entry = roomCodeFailedAttempts.get(key);
            if (!entry) continue;
            if (now >= entry.resetAt) {
            roomCodeFailedAttempts.delete(key);
            continue;
            }
            if (entry.count >= ROOM_CODE_MAX_FAILED_ATTEMPTS) {
            const sec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            if (sec > maxRetryAfterSec) maxRetryAfterSec = sec;
            }
        }
        if (maxRetryAfterSec > 0) {
            return { allowed: false, retryAfterSec: maxRetryAfterSec };
        }
        return { allowed: true, retryAfterSec: 0 };
        }

        function recordRoomCodeFailure(userId, ip) {
        const now = Date.now();
        pruneExpiredRoomCodeAttempts(now);
        let blocked = false;
        let maxRetryAfterSec = 0;
        for (const key of getRoomCodeRateLimitKeys(userId, ip)) {
            let entry = roomCodeFailedAttempts.get(key);
            if (!entry || now >= entry.resetAt) {
            entry = { count: 1, resetAt: now + ROOM_CODE_RATE_LIMIT_WINDOW_MS };
            roomCodeFailedAttempts.set(key, entry);
            } else {
            entry.count += 1;
            }
            if (entry.count >= ROOM_CODE_MAX_FAILED_ATTEMPTS) {
            blocked = true;
            const sec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            if (sec > maxRetryAfterSec) maxRetryAfterSec = sec;
            }
        }
        return { blocked, retryAfterSec: maxRetryAfterSec };
        }

        function clearRoomCodeFailures(userId, ip) {
        for (const key of getRoomCodeRateLimitKeys(userId, ip)) {
            roomCodeFailedAttempts.delete(key);
        }
        }

        async function ensureRoomPublicId(room) {
        if (!room) return "";
        if (typeof room.publicId === "string" && room.publicId.trim()) {
            return room.publicId.trim();
        }
        const generated = crypto.randomUUID();
        const updated = await Room.findOneAndUpdate(
            {
            _id: room._id,
            $or: [
                { publicId: { $exists: false } },
                { publicId: null },
                { publicId: "" },
            ],
            },
            { $set: { publicId: generated } },
            { returnDocument: "after" }
        ).select("publicId").lean().catch(() => null);
        if (updated?.publicId) {
            room.publicId = updated.publicId;
            return String(updated.publicId).trim();
        }
        const latest = await Room.findById(room._id).select("publicId").lean().catch(() => null);
        const resolved = String(latest?.publicId || generated).trim();
        room.publicId = resolved;
        return resolved;
        }

        function clearPendingRoomJoinRequestsForRoom(roomCode) {
        if (!roomCode) return;
        pendingRoomJoinRequests.delete(roomCode);
        authorizedRoomUsers.delete(roomCode);
        }

        function clearPendingRoomJoinRequestsForUser(requesterUserId) {
        if (!requesterUserId) return;
        for (const [code, reqMap] of pendingRoomJoinRequests.entries()) {
            const entry = reqMap.get(requesterUserId);
            if (!entry) continue;
            reqMap.delete(requesterUserId);
            if (reqMap.size === 0) pendingRoomJoinRequests.delete(code);
            if (entry.ownerId) {
                io.to(`user:${entry.ownerId}`).emit("room-join-request-cancelled", {
                    roomCode: code,
                    requesterUserId,
                });
            }
        }
        }

        async function removeParticipantIfLastSocket(roomCode, user) {
        if (!roomCode || !user?.userId) return;
        const socketsInRoom = await io.in(roomCode).fetchSockets();
        const stillConnected = socketsInRoom.some((s) => s.data?.user?.userId === user.userId);
        if (stillConnected) return;

        const room = await Room.findOneAndUpdate(
            { roomCode },
            {
            $pull: {
                participants: { userId: user.userId },
                controllers: user.userId,
            },
            },
            { returnDocument: "after" }
        );
        if (room) {
            if (room.roomType === "temporary" && room.participants.length === 0) {
            await Room.deleteOne({ roomCode });
            await Message.deleteMany({ roomCode });
            clearPendingRoomJoinRequestsForRoom(roomCode);
            roomStudyStates.delete(roomCode);
            cleanupBookSharesForRoom(roomCode, "room-closed");
            } else {
            if (room.ownerId !== user.userId) {
                revokeRoomAuthorization(roomCode, user.userId);
            }
            cleanupBookSharesForUser(roomCode, user.userId, "user-left");
            removeUserFromRoomStudyStates(roomCode, user.userId);
            io.to(roomCode).emit("room-updated", room);
            }
        }
        }

        async function broadcastUserPresence(userId, isOnline, fallbackRoom = null) {
        try {
            const user = await User.findOne({ userId }).lean();
            if (!user) return;
            const realPresence = normalizePresenceValue(user.presence);
            const isGhosted = realPresence === "ghosted";
            const showActivity = getUserShowActivity(user);
            const visibleOnline = Boolean(isOnline && !isGhosted);
            const lastSeenAt = user.lastSeenAt ? new Date(user.lastSeenAt).toISOString() : new Date().toISOString();

            let rawActivity = null;
            if (isOnline) {
                rawActivity = await buildUserLiveActivity(userId, fallbackRoom);
                userLiveState.set(userId, { status: realPresence, activity: rawActivity });
            } else {
                userLiveState.delete(userId);
            }

            const payload = {
                userId,
                isOnline: visibleOnline,
                presence: visibleOnline ? realPresence : "offline",
                activity: visibleOnline && showActivity ? rawActivity : null,
                lastSeenAt,
            };

            const friends = Array.isArray(user.friends) ? user.friends : [];
            friends.forEach((fid) => {
            if (fid && fid !== userId) {
                io.to(`user:${fid}`).emit("user-status-updated", payload);
                io.to(`user:${fid}`).emit("user-presence-updated", payload);
            }
            });
        } catch (_) {}
        }

        async function broadcastRoomParticipantsActivity(roomCode, fallbackRoom = null) {
        if (!roomCode) return;
        try {
            const sockets = await io.in(roomCode).fetchSockets();
            const userIds = new Set();
            for (const s of sockets) {
                const uid = String(s.data?.user?.userId || s.data?.registeredUserId || "").trim();
                if (uid) userIds.add(uid);
            }
            if (!userIds.size) return;
            const roomDoc = fallbackRoom || (await Room.findOne({ roomCode }).lean().catch(() => null));
            if (!roomDoc) return;
            await Promise.all(
                Array.from(userIds).map((uid) => broadcastUserPresence(uid, true, roomDoc))
            );
        } catch (_) {}
        }

        async function registerSocketUser(socket, rawUserId) {
        const cleanId = typeof rawUserId === "string" ? rawUserId.trim() : "";
        if (!cleanId) return;
        clearPendingOfflinePresence(cleanId);
        const prevId = socket.data.registeredUserId;
        if (prevId && prevId !== cleanId) {
            socket.leave(`user:${prevId}`);
        }
        socket.data.registeredUserId = cleanId;
        socket.join(`user:${cleanId}`);
        await User.updateOne({ userId: cleanId }, { $set: { lastSeenAt: new Date() } }).catch(() => {});
        await broadcastUserPresence(cleanId, true);
        }

        async function unregisterSocketUser(socket) {
        const prevId = socket.data.registeredUserId;
        if (!prevId) return;
        socket.data.registeredUserId = null;
        await socket.leave(`user:${prevId}`);
        const remaining = await io.in(`user:${prevId}`).fetchSockets();
        if (remaining.length === 0) {
            // Brief grace period before broadcasting offline so page refreshes never flash friends offline
            clearPendingOfflinePresence(prevId);
            const timer = setTimeout(async () => {
                pendingOfflinePresenceTimers.delete(prevId);
                try {
                    const recheck = await io.in(`user:${prevId}`).fetchSockets();
                    if (recheck.length > 0) return;
                    const now = new Date();
                    clearPendingRoomJoinRequestsForUser(prevId);
                    await User.updateOne({ userId: prevId }, { $set: { lastSeenAt: now } }).catch(() => {});
                    await broadcastUserPresence(prevId, false);
                } catch (_) {}
            }, 3000);
            pendingOfflinePresenceTimers.set(prevId, timer);
        }
        }

        async function resolveAuthenticatedSocketUserId(socket) {
        const registered = String(socket.data?.registeredUserId || "").trim();
        if (registered) return registered;
        if (socket.data?.registerPromise) {
            return socket.data.registerPromise;
        }
        const cookieToken = parseCookieValue(socket.handshake?.headers?.cookie, JAMMING_SESSION_COOKIE);
        const cookieUserId = verifySessionCookieToken(cookieToken);
        if (!cookieUserId) return "";
        const promise = (async () => {
            try {
            const userExists = await User.exists({ userId: cookieUserId }).catch(() => null);
            if (!userExists || socket.disconnected) return "";
            await registerSocketUser(socket, cookieUserId);
            return cookieUserId;
            } finally {
            if (socket.data) socket.data.registerPromise = null;
            }
        })();
        socket.data.registerPromise = promise;
        return promise;
        }

        io.on("connection", (socket) => {
        resolveAuthenticatedSocketUserId(socket).catch(() => {});

        socket.on("register-user", async () => {
            try {
                await resolveAuthenticatedSocketUserId(socket);
            } catch (err) {
                console.error("register-user error:", err.message);
            }
        });

        socket.on("unregister-user", () => {
            unregisterSocketUser(socket);
        });

        socket.on("send-dm", async (payload = {}, ack) => {
            try {
            const senderId = await resolveAuthenticatedSocketUserId(socket);
            const rawReceiverId = typeof payload?.receiverId === "string" ? payload.receiverId.trim() : "";
            const receiverId = rawReceiverId === "saved" ? senderId : rawReceiverId;

            if (!senderId) {
                return ack?.({ ok: false, error: "Authentication required." });
            }
            if (!receiverId) {
                return ack?.({ ok: false, error: "Receiver is required." });
            }

            const isSaved = senderId === receiverId;
            const [sender, receiver] = await Promise.all([
                User.findOne({ userId: senderId }).lean(),
                isSaved ? Promise.resolve(null) : User.findOne({ userId: receiverId }).lean(),
            ]);
            if (!sender || (!isSaved && !receiver)) {
                return ack?.({ ok: false, error: "User account not found." });
            }
            if (!isSaved) {
                if (isEitherUserBlocked(sender, receiver)) {
                return ack?.({ ok: false, error: "You cannot message a blocked user." });
                }
                const isFriend = Array.isArray(sender.friends) && sender.friends.includes(receiverId);
                if (!isFriend) {
                return ack?.({ ok: false, error: "You can only message accepted friends." });
                }
            }

            const cleanText = typeof payload?.text === "string" ? payload.text.trim().slice(0, 4000) : "";
            const cleanMediaUrl = sanitizeDmMediaUrl(payload?.mediaUrl);
            if (!cleanText && !cleanMediaUrl) {
                return ack?.({ ok: false, error: "Message text or attachment is required." });
            }

            const rawReply = payload?.replyTo;
            const safeReply =
                rawReply && typeof rawReply === "object" && (rawReply.text || rawReply.senderName)
                ? {
                    messageId: String(rawReply.messageId || "").slice(0, 64),
                    senderName: String(rawReply.senderName || "").slice(0, 80),
                    text: String(rawReply.text || "").slice(0, 300),
                    }
                : undefined;

            const conversationKey = buildDmConversationKey(senderId, receiverId);
            const savedDm = await DirectMessage.create({
                senderId,
                receiverId,
                conversationKey,
                text: cleanText,
                replyTo: safeReply,
                mediaUrl: cleanMediaUrl,
                read: isSaved,
            });

            const wireMsg = formatDmMessage(savedDm);
            io.to(`user:${receiverId}`).emit("receive-dm", wireMsg);
            if (!isSaved) {
                io.to(`user:${senderId}`).emit("receive-dm", wireMsg);
            }
            return ack?.({ ok: true, message: wireMsg });
            } catch (err) {
            console.error("send-dm error:", err.message);
            return ack?.({ ok: false, error: "Could not send message." });
            }
        });

        socket.on("dm-mark-read", async (payload = {}, ack) => {
            try {
            const userId = String(socket.data?.registeredUserId || socket.data?.user?.userId || "").trim();
            const rawFriendId = typeof payload?.friendId === "string" ? payload.friendId.trim() : "";
            const friendId = rawFriendId === "saved" ? userId : rawFriendId;
            if (!userId || !friendId || userId === friendId) return ack?.({ ok: true });

            const convKey = buildDmConversationKey(userId, friendId);
            const resUpdate = await DirectMessage.updateMany(
                { conversationKey: convKey, senderId: friendId, receiverId: userId, read: false },
                { $set: { read: true } }
            );
            if (resUpdate.modifiedCount > 0) {
                io.to(`user:${friendId}`).emit("dm-read", {
                byUserId: userId,
                friendId: userId,
                conversationKey: convKey,
                });
                io.to(`user:${userId}`).emit("dm-read", {
                byUserId: userId,
                friendId,
                conversationKey: convKey,
                });
            }
            return ack?.({ ok: true, updated: resUpdate.modifiedCount });
            } catch (err) {
            return ack?.({ ok: false, error: err.message });
            }
        });

        socket.on("dm-react", async (payload = {}, ack) => {
            try {
            const userId = await resolveAuthenticatedSocketUserId(socket);
            if (!userId) {
                return ack?.({ ok: false, error: "Authentication required." });
            }
            const messageId = String(payload?.messageId || "").trim();
            const emoji = typeof payload?.emoji === "string" ? payload.emoji.trim().slice(0, 16) : "";
            if (!mongoose.isValidObjectId(messageId) || !emoji) {
                return ack?.({ ok: false, error: "Invalid reaction request." });
            }

            const dm = await DirectMessage.findById(messageId);
            if (!dm) return ack?.({ ok: false, error: "Message not found." });
            if (dm.senderId !== userId && dm.receiverId !== userId) {
                return ack?.({ ok: false, error: "Not authorized for this conversation." });
            }

            const nextReactions = Array.isArray(dm.reactions)
                ? dm.reactions.map((r) => ({ emoji: r.emoji, userIds: [...(r.userIds || [])] }))
                : [];
            let entry = nextReactions.find((r) => r.emoji === emoji);
            if (entry) {
                const idx = entry.userIds.indexOf(userId);
                if (idx >= 0) entry.userIds.splice(idx, 1);
                else entry.userIds.push(userId);
            } else {
                entry = { emoji, userIds: [userId] };
                nextReactions.push(entry);
            }
            dm.reactions = nextReactions.filter((r) => r.userIds.length > 0);
            await dm.save();

            const wireMsg = formatDmMessage(dm);
            emitToDmUsers(dm.senderId, dm.receiverId, "dm-reacted", {
                messageId: wireMsg._id,
                conversationKey: wireMsg.conversationKey,
                reactions: wireMsg.reactions,
            });
            return ack?.({ ok: true, reactions: wireMsg.reactions });
            } catch (err) {
            return ack?.({ ok: false, error: err.message });
            }
        });

        socket.on("dm-edit", async (payload = {}, ack) => {
            try {
            const userId = await resolveAuthenticatedSocketUserId(socket);
            if (!userId) {
                return ack?.({ ok: false, error: "Authentication required." });
            }
            const messageId = String(payload?.messageId || "").trim();
            const cleanText = typeof payload?.text === "string" ? payload.text.trim().slice(0, 4000) : "";
            if (!mongoose.isValidObjectId(messageId)) {
                return ack?.({ ok: false, error: "Invalid edit request." });
            }

            const dm = await DirectMessage.findById(messageId);
            if (!dm) return ack?.({ ok: false, error: "Message not found." });
            if (dm.senderId !== userId) {
                return ack?.({ ok: false, error: "You can only edit your own messages." });
            }
            if (!cleanText && !dm.mediaUrl) {
                return ack?.({ ok: false, error: "Message text cannot be empty." });
            }

            dm.text = cleanText;
            dm.editedAt = new Date();
            await dm.save();

            const wireMsg = formatDmMessage(dm);
            emitToDmUsers(dm.senderId, dm.receiverId, "dm-edited", {
                messageId: wireMsg._id,
                conversationKey: wireMsg.conversationKey,
                text: wireMsg.text,
                editedAt: wireMsg.editedAt,
                message: wireMsg,
            });
            return ack?.({ ok: true, message: wireMsg });
            } catch (err) {
            return ack?.({ ok: false, error: err.message });
            }
        });

        socket.on("dm-delete", async (payload = {}, ack) => {
            try {
            const userId = await resolveAuthenticatedSocketUserId(socket);
            if (!userId) {
                return ack?.({ ok: false, error: "Authentication required." });
            }
            const messageId = String(payload?.messageId || "").trim();
            if (!mongoose.isValidObjectId(messageId)) {
                return ack?.({ ok: false, error: "Invalid delete request." });
            }

            const dm = await DirectMessage.findById(messageId);
            if (!dm) return ack?.({ ok: false, error: "Message not found." });
            if (dm.senderId !== userId) {
                return ack?.({ ok: false, error: "You can only delete your own messages." });
            }

            const convKey = dm.conversationKey;
            const senderId = dm.senderId;
            const receiverId = dm.receiverId;
            await DirectMessage.deleteOne({ _id: dm._id });

            const latest = await DirectMessage.findOne({ conversationKey: convKey })
                .sort({ createdAt: -1 })
                .lean();

            emitToDmUsers(senderId, receiverId, "dm-deleted", {
                messageId: String(dm._id),
                conversationKey: convKey,
                lastMessage: latest ? formatDmMessage(latest) : null,
            });
            return ack?.({ ok: true, messageId: String(dm._id) });
            } catch (err) {
            return ack?.({ ok: false, error: err.message });
            }
        });

        socket.on("dm-typing", ({ receiverId } = {}) => {
            const senderId = String(socket.data?.registeredUserId || "").trim();
            const cleanReceiver = typeof receiverId === "string" ? receiverId.trim() : "";
            if (!senderId || !cleanReceiver || cleanReceiver === "saved" || cleanReceiver === senderId) return;
            io.to(`user:${cleanReceiver}`).emit("dm-user-typing", { senderId });
        });

        socket.on("dm-stop-typing", ({ receiverId } = {}) => {
            const senderId = String(socket.data?.registeredUserId || "").trim();
            const cleanReceiver = typeof receiverId === "string" ? receiverId.trim() : "";
            if (!senderId || !cleanReceiver || cleanReceiver === "saved" || cleanReceiver === senderId) return;
            io.to(`user:${cleanReceiver}`).emit("dm-user-stop-typing", { senderId });
        });

        const relayDmCallEvent = async (eventName, payload = {}) => {
            const fromUserId = await resolveAuthenticatedSocketUserId(socket);
            const toUserId = typeof payload?.toUserId === "string" ? payload.toUserId.trim() : "";
            if (!fromUserId || !toUserId || fromUserId === toUserId || toUserId === "saved") return;

            const pairKey = getDmCallPairKey(fromUserId, toUserId);
            const emitRelayed = (fromMeta) => {
            io.to(`user:${toUserId}`).emit(eventName, {
                ...payload,
                fromUserId,
                fromName: fromMeta?.fullName || "Friend",
                fromProfilePic: fromMeta?.profilePic || "img/dev.jpg",
            });
            };

            const verifyAndCachePair = async () => {
            const [sender, recipient] = await Promise.all([
                User.findOne({ userId: fromUserId })
                .select("userId fullName profilePic friends blockedUsers")
                .lean()
                .catch(() => null),
                User.findOne({ userId: toUserId })
                .select("userId fullName profilePic friends blockedUsers")
                .lean()
                .catch(() => null),
            ]);
            if (
                !sender ||
                !recipient ||
                isEitherUserBlocked(sender, recipient) ||
                !Array.isArray(sender.friends) ||
                !sender.friends.includes(toUserId)
            ) {
                authorizedDmCallPairs.delete(pairKey);
                return null;
            }
            const entry = {
                users: {
                [fromUserId]: {
                    fullName: sender.fullName || "Friend",
                    profilePic: sender.profilePic || "img/dev.jpg",
                },
                [toUserId]: {
                    fullName: recipient.fullName || "Friend",
                    profilePic: recipient.profilePic || "img/dev.jpg",
                },
                },
                authorizedAt: Date.now(),
            };
            authorizedDmCallPairs.set(pairKey, entry);
            return entry;
            };

            if (eventName === "dm-call-offer" || eventName === "dm-call-answer") {
            const entry = await verifyAndCachePair();
            if (!entry) return;
            emitRelayed(entry.users[fromUserId]);
            return;
            }

            if (eventName === "dm-call-end" || eventName === "dm-call-decline") {
            const cached = authorizedDmCallPairs.get(pairKey);
            authorizedDmCallPairs.delete(pairKey);
            if (cached) {
                emitRelayed(cached.users?.[fromUserId]);
                return;
            }
            const entry = await verifyAndCachePair();
            authorizedDmCallPairs.delete(pairKey);
            if (!entry) return;
            emitRelayed(entry.users[fromUserId]);
            return;
            }

            const cached = authorizedDmCallPairs.get(pairKey);
            if (cached) {
            emitRelayed(cached.users?.[fromUserId]);
            return;
            }
            const entry = await verifyAndCachePair();
            if (!entry) return;
            emitRelayed(entry.users[fromUserId]);
        };

        socket.on("dm-call-offer", (payload = {}) => relayDmCallEvent("dm-call-offer", payload));
        socket.on("dm-call-answer", (payload = {}) => relayDmCallEvent("dm-call-answer", payload));
        socket.on("dm-call-ice", (payload = {}) => relayDmCallEvent("dm-call-ice", payload));
        socket.on("dm-call-end", (payload = {}) => relayDmCallEvent("dm-call-end", payload));
        socket.on("dm-call-decline", (payload = {}) => relayDmCallEvent("dm-call-decline", payload));
        socket.on("dm-call-video-state", (payload = {}) => relayDmCallEvent("dm-call-video-state", payload));

        socket.on("friend-request-send", async (payload = {}, ack) => {
            try {
            const fromUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!fromUserId) {
                return ack?.({ ok: false, error: "Authentication required." });
            }
            const toUserId = typeof payload?.toUserId === "string" ? payload.toUserId.trim() : "";

            if (!toUserId || fromUserId === toUserId) {
                return ack?.({ ok: false, error: "Invalid user target." });
            }

            const [sender, recipient] = await Promise.all([
                User.findOne({ userId: fromUserId }),
                User.findOne({ userId: toUserId }),
            ]);
            if (!sender || !recipient) {
                return ack?.({ ok: false, error: "User account not found." });
            }
            if (isEitherUserBlocked(sender, recipient)) {
                return ack?.({ ok: false, error: "Cannot send friend request to this user." });
            }

            if (
                (Array.isArray(sender.friends) && sender.friends.includes(toUserId)) ||
                (Array.isArray(recipient.friends) && recipient.friends.includes(fromUserId))
            ) {
                await Promise.all([
                User.updateOne({ userId: fromUserId }, { $addToSet: { friends: toUserId } }),
                User.updateOne({ userId: toUserId }, { $addToSet: { friends: fromUserId } }),
                ]);
                return ack?.({ ok: true, status: "friends", toUserId });
            }

            const requestEntry = {
                fromUserId,
                fullName: sender.fullName || "Jammer",
                username: sender.username || "",
                profilePic: sender.profilePic || "img/dev.jpg",
                createdAt: new Date(),
            };

            await Promise.all([
                User.updateOne(
                { userId: fromUserId },
                { $addToSet: { sentFriendRequests: toUserId } }
                ),
                User.updateOne(
                { userId: toUserId },
                { $pull: { friendRequests: { fromUserId } } }
                ).then(() =>
                User.updateOne(
                    { userId: toUserId },
                    { $push: { friendRequests: requestEntry } }
                )
                ),
            ]);

            const wireRequest = {
                ...requestEntry,
                createdAt: requestEntry.createdAt.toISOString(),
            };
            io.to(`user:${toUserId}`).emit("friend-request-received", { request: wireRequest });
            io.to(`user:${fromUserId}`).emit("friend-request-sent", { toUserId });
            return ack?.({ ok: true, status: "sent", toUserId });
            } catch (err) {
            console.error("friend-request-send error:", err.message);
            return ack?.({ ok: false, error: "Could not send friend request." });
            }
        });

        socket.on("friend-request-respond", async (payload = {}, ack) => {
            try {
            const userId = await resolveAuthenticatedSocketUserId(socket);
            if (!userId) {
                return ack?.({ ok: false, error: "Authentication required." });
            }
            const fromUserId =
                typeof payload?.fromUserId === "string" ? payload.fromUserId.trim() : "";
            const action = payload?.action === "accept" ? "accept" : payload?.action === "decline" ? "decline" : "";

            if (!fromUserId || !action || userId === fromUserId) {
                return ack?.({ ok: false, error: "Invalid friend request action." });
            }

            const [recipient, sender] = await Promise.all([
                User.findOne({ userId }),
                User.findOne({ userId: fromUserId }),
            ]);
            if (!recipient) {
                return ack?.({ ok: false, error: "User account not found." });
            }
            if (!sender) {
                await User.updateOne(
                { userId },
                { $pull: { friendRequests: { fromUserId }, sentFriendRequests: fromUserId } }
                );
                return ack?.({ ok: false, error: "User account no longer exists." });
            }
            if (action === "accept" && isEitherUserBlocked(recipient, sender)) {
                return ack?.({ ok: false, error: "Cannot accept friend request while blocked." });
            }

            await Promise.all([
                User.updateOne(
                { userId },
                {
                    $pull: {
                    friendRequests: { fromUserId },
                    sentFriendRequests: fromUserId,
                    },
                }
                ),
                User.updateOne(
                { userId: fromUserId },
                {
                    $pull: {
                    sentFriendRequests: userId,
                    friendRequests: { fromUserId: userId },
                    },
                }
                ),
            ]);

            if (action === "accept") {
                await Promise.all([
                User.updateOne({ userId }, { $addToSet: { friends: fromUserId } }),
                User.updateOne({ userId: fromUserId }, { $addToSet: { friends: userId } }),
                ]);

                const eventPayload = {
                byUserId: userId,
                byName: recipient.fullName || "Jammer",
                byProfilePic: recipient.profilePic || "img/dev.jpg",
                fromUserId,
                fromName: sender.fullName || "Jammer",
                };
                io.to(`user:${fromUserId}`).emit("friend-request-accepted", eventPayload);
                io.to(`user:${userId}`).emit("friend-request-accepted", eventPayload);
            } else {
                const eventPayload = { byUserId: userId, fromUserId };
                io.to(`user:${fromUserId}`).emit("friend-request-declined", eventPayload);
                io.to(`user:${userId}`).emit("friend-request-declined", eventPayload);
            }

            const refreshedUser = await User.findOne({ userId });
            return ack?.({
                ok: true,
                action,
                friends: refreshedUser?.friends || [],
                sentFriendRequests: refreshedUser?.sentFriendRequests || [],
                friendRequests: formatUserResponse(refreshedUser).friendRequests,
            });
            } catch (err) {
            console.error("friend-request-respond error:", err.message);
            return ack?.({ ok: false, error: "Could not process friend request." });
            }
        });

        socket.on("join-room", async (payload = {}) => {
            try {
            const { roomCode, isMicMuted } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("room-join-error", {
                    roomCode: roomCode.trim(),
                    error: "Authentication required.",
                });
                return;
            }
            const authUserDoc = await User.findOne({ userId: authUserId }).lean();
            if (!authUserDoc) {
                socket.emit("room-join-error", {
                    roomCode: roomCode.trim(),
                    error: "Authentication required.",
                });
                return;
            }
            const verifiedUser = {
                userId: authUserDoc.userId,
                fullName: authUserDoc.fullName || "Jammer",
                profilePic: sanitizeProfilePicInput(authUserDoc.profilePic) || "img/dev.jpg",
            };
            const cleanCode = roomCode.trim();
            clearPendingDisconnect(cleanCode, verifiedUser.userId);

            let room = await Room.findOne({ roomCode: cleanCode });
            if (!room) {
                socket.emit("room-closed", { roomCode: cleanCode });
                return;
            }

            const isOwner = room.ownerId === verifiedUser.userId;
            const isParticipant =
                Array.isArray(room.participants) &&
                room.participants.some((p) => p.userId === verifiedUser.userId);
            const isApproved = isUserAuthorizedForRoom(cleanCode, verifiedUser.userId);

            if (!isOwner && !isParticipant && !isApproved) {
                socket.emit("room-join-error", {
                    error: "Not authorized to join this room. Request access or enter the room code.",
                });
                return;
            }

            // Ensure approved users/owner stay in participants (capped at 50)
            if (!isParticipant) {
                const updated = await Room.findOneAndUpdate(
                {
                    roomCode: cleanCode,
                    "participants.userId": { $ne: verifiedUser.userId },
                    "participants.49": { $exists: false },
                },
                {
                    $push: {
                    participants: verifiedUser,
                    },
                },
                { returnDocument: "after" }
                );
                if (!updated) {
                    const recheck = await Room.findOne({ roomCode: cleanCode });
                    if (!recheck) {
                        socket.emit("room-closed", { roomCode: cleanCode });
                        return;
                    }
                    if (!recheck.participants.some((p) => p.userId === verifiedUser.userId)) {
                        socket.emit("room-join-error", {
                            error: "Room is full (max 50 people allowed).",
                        });
                        return;
                    }
                    room = recheck;
                } else {
                    room = updated;
                }
            }
            grantRoomAuthorization(cleanCode, verifiedUser.userId);

            socket.join(cleanCode);
            socket.data.roomCode = cleanCode;
            socket.data.user = verifiedUser;
            const keepInCall = payload?.inCall === true;
            socket.data.inCall = keepInCall;
            if (!keepInCall) socket.data.callType = "";
            socket.data.isMicMuted = typeof isMicMuted === "boolean" ? isMicMuted : true;

            io.to(cleanCode).emit("room-updated", room);
            broadcastUserPresence(verifiedUser.userId, true, room);

            socket.to(cleanCode).emit("participant-mic-status", {
                userId: verifiedUser.userId,
                socketId: socket.id,
                isMicMuted: socket.data.isMicMuted,
            });
            if (keepInCall) {
                socket.to(cleanCode).emit("webrtc-call-start", {
                from: verifiedUser.userId,
                fromSocketId: socket.id,
                user: verifiedUser,
                callType: socket.data?.callType || "voice",
                });
            }

            const socketsInRoom = await io.in(cleanCode).fetchSockets();
            for (const s of socketsInRoom) {
                if (s.id === socket.id) continue;
                if (s.data?.user?.userId) {
                    socket.emit("participant-mic-status", {
                        userId: s.data.user.userId,
                        socketId: s.id,
                        isMicMuted: s.data?.isMicMuted !== false,
                    });
                }
            }
            for (const s of socketsInRoom) {
                if (s.id === socket.id || !s.data?.inCall) continue;
                const callerUserId = s.data?.user?.userId || s.data?.registeredUserId || "";
                if (!callerUserId || callerUserId === verifiedUser.userId) continue;
                socket.emit("webrtc-call-start", {
                from: callerUserId,
                fromSocketId: s.id,
                user: s.data?.user || null,
                callType: s.data?.callType || "voice",
                });
            }

            await enqueueRoomSync(cleanCode, async () => {
                const latestRoom = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!latestRoom) return;
                const effectiveMediaType =
                latestRoom.mediaType || inferMediaTypeFromUrl(latestRoom.mediaUrl);
                socket.emit("video-state", {
                roomCode: cleanCode,
                mediaUrl: latestRoom.mediaUrl || "",
                mediaType: effectiveMediaType,
                type: effectiveMediaType,
                localFileName: latestRoom.localFileName || "",
                localFileBy: latestRoom.localFileBy || "",
                playback: getEffectivePlayback(latestRoom),
                queue: formatRoomQueue(latestRoom.queue),
                });
            });
            } catch (err) {
            console.error("join-room error:", err.message);
            }
        });

        socket.on("send-message", async (payload = {}) => {
            try {
            const { roomCode, text, gif, replyTo } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) return;

            const cleanText = typeof text === "string" ? text.trim().slice(0, 4000) : "";
            const cleanGif = typeof gif === "string" && isValidSafeHttpUrl(gif) ? gif.trim() : "";
            if (!cleanText && !cleanGif) return;

            const senderName = socket.data?.user?.fullName || "Jammer";
            const safeReply =
                replyTo && typeof replyTo === "object" && (replyTo.text || replyTo.gif)
                ? {
                    messageId: String(replyTo.messageId || "").slice(0, 64),
                    senderName: String(replyTo.senderName || "").slice(0, 80),
                    text: String(replyTo.text || "").slice(0, 300),
                    gif: isValidSafeHttpUrl(replyTo.gif) ? replyTo.gif.trim() : "",
                    }
                : undefined;

            const savedMsg = await Message.create({
                roomCode: cleanCode,
                chatScope: "watch",
                senderId: authUserId,
                senderName: String(senderName).slice(0, 60),
                text: cleanText,
                gif: cleanGif,
                replyTo: safeReply,
            });

            io.to(cleanCode).emit("receive-message", savedMsg);
            } catch (err) {
            console.error("send-message error:", err.message);
            }
        });

        socket.on("typing", (payload = {}) => {
            const { roomCode } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const senderId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            if (!senderId) return;
            socket.to(cleanCode).emit("user-typing", {
                senderId,
                senderName: socket.data?.user?.fullName || "Jammer",
            });
        });

        socket.on("stop-typing", (payload = {}) => {
            const { roomCode } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const senderId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            if (!senderId) return;
            socket.to(cleanCode).emit("user-stop-typing", {
                senderId,
            });
        });

        socket.on("room-toggle-controller", async ({ roomCode, targetUserId } = {}) => {
            try {
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const requesterId = await resolveAuthenticatedSocketUserId(socket);
            const cleanTargetId = typeof targetUserId === "string" ? targetUserId.trim() : "";
            if (!requesterId || !cleanTargetId) return;

            const room = await Room.findOne({ roomCode: cleanCode });
            if (!room) return;
            if (room.ownerId !== requesterId) {
                socket.emit("control-denied", { roomCode: cleanCode, action: "toggle-controller" });
                return;
            }
            if (cleanTargetId === room.ownerId) return;
            if (!room.participants.some((p) => p.userId === cleanTargetId)) return;

            const currentControllers = Array.isArray(room.controllers) ? room.controllers : [];
            const hasControl = currentControllers.includes(cleanTargetId);
            const updatedRoom = await Room.findOneAndUpdate(
                { roomCode: cleanCode },
                hasControl
                    ? { $pull: { controllers: cleanTargetId } }
                    : { $addToSet: { controllers: cleanTargetId } },
                { returnDocument: "after" }
            );
            if (updatedRoom) {
                io.to(cleanCode).emit("room-updated", updatedRoom);
            }
            } catch (err) {
            console.error("room-toggle-controller error:", err.message);
            }
        });

        const ALLOWED_HUB_BG_PRESETS = new Set([
            "preset:midnight",
            "preset:nebula",
            "preset:aurora",
            "preset:ember",
            "preset:deep-sea",
            "preset:velvet",
        ]);

        function sanitizeHubBackgroundInput(raw) {
            if (typeof raw !== "string") return null;
            const clean = raw.trim();
            if (!clean) return "";
            if (clean === "/img/image_0aee1e.jpg" || clean === "img/image_0aee1e.jpg") {
                return "/img/image_0aee1e.jpg";
            }
            if (ALLOWED_HUB_BG_PRESETS.has(clean)) return clean;
            return sanitizeBannerUrlInput(clean);
        }

        function sanitizeRoomDescriptionInput(raw) {
            if (typeof raw !== "string") return "";
            return raw
                .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
                .trim()
                .slice(0, 280);
        }

        socket.on("room-hub-update", async (payload = {}, ack) => {
            const respond = typeof ack === "function" ? ack : () => {};
            try {
                const { roomCode, roomName, roomDescription, hubBackground, isLocked } = payload || {};
                if (typeof roomCode !== "string" || !roomCode.trim()) {
                    return respond({ ok: false, error: "Room code is required." });
                }
                const cleanCode = roomCode.trim();
                if (!socket.rooms.has(cleanCode)) {
                    return respond({ ok: false, error: "Not in this room." });
                }
                const requesterId = await resolveAuthenticatedSocketUserId(socket);
                if (!requesterId) {
                    return respond({ ok: false, error: "Authentication required." });
                }

                const room = await Room.findOne({ roomCode: cleanCode });
                if (!room) {
                    return respond({ ok: false, error: "Room not found." });
                }

                const isOwner = room.ownerId === requesterId;
                const isMember =
                    isOwner ||
                    (Array.isArray(room.participants) &&
                        room.participants.some((p) => p?.userId === requesterId));
                if (!isMember) {
                    return respond({ ok: false, error: "Not authorized for this room." });
                }

                const updates = {};
                if (roomName !== undefined) {
                    if (!isOwner) {
                        return respond({ ok: false, error: "Only the room host can rename this room." });
                    }
                    const nextName = sanitizeRoomNameInput(roomName, "");
                    if (!nextName) {
                        return respond({ ok: false, error: "Room name cannot be empty." });
                    }
                    updates.roomName = nextName;
                }
                if (isLocked !== undefined) {
                    if (!isOwner) {
                        return respond({ ok: false, error: "Only the room host can lock or unlock this room." });
                    }
                    updates.isLocked = Boolean(isLocked);
                }
                if (roomDescription !== undefined) {
                    updates.roomDescription = sanitizeRoomDescriptionInput(roomDescription);
                }
                if (hubBackground !== undefined) {
                    const safeBg = sanitizeHubBackgroundInput(hubBackground);
                    if (safeBg === null) {
                        return respond({ ok: false, error: "Invalid background image or preset." });
                    }
                    updates.hubBackground = safeBg;
                }

                if (Object.keys(updates).length === 0) {
                    return respond({ ok: true, room });
                }

                const updatedRoom = await Room.findOneAndUpdate(
                    { roomCode: cleanCode },
                    { $set: updates },
                    { returnDocument: "after" }
                );
                if (updatedRoom) {
                    io.to(cleanCode).emit("room-updated", updatedRoom);
                    if (updates.isLocked !== undefined) {
                        const pubId = await ensureRoomPublicId(updatedRoom);
                        io.emit("active-rooms-updated", {
                            publicId: pubId,
                            isLocked: updatedRoom.isLocked !== false,
                        });
                    }
                }
                return respond({ ok: true, room: updatedRoom });
            } catch (err) {
                console.error("room-hub-update error:", err.message);
                return respond({ ok: false, error: "Could not update room settings." });
            }
        });

        const ROOM_EVENT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
        const ROOM_EVENT_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
        const MAX_ROOM_EVENTS = 100;

        function formatRoomEvents(events) {
            if (!Array.isArray(events)) return [];
            return events
                .filter((ev) => ev && typeof ev.id === "string" && typeof ev.title === "string" && ROOM_EVENT_DATE_RE.test(ev.date || ""))
                .map((ev) => ({
                    id: String(ev.id),
                    title: String(ev.title).trim().slice(0, 100),
                    date: String(ev.date),
                    time: ROOM_EVENT_TIME_RE.test(String(ev.time || "")) ? String(ev.time) : "",
                    createdBy: String(ev.createdBy || ""),
                    createdByName: String(ev.createdByName || "Jammer").slice(0, 48),
                    createdAt: Number(ev.createdAt) || Date.now(),
                }))
                .sort((a, b) => {
                    const ka = `${a.date}T${a.time || "23:59"}`;
                    const kb = `${b.date}T${b.time || "23:59"}`;
                    return ka.localeCompare(kb) || (a.createdAt - b.createdAt);
                });
        }

        function sanitizeRoomEventInput(raw) {
            if (!raw || typeof raw !== "object") return null;
            const title = typeof raw.title === "string"
                ? raw.title.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 100)
                : "";
            const date = typeof raw.date === "string" ? raw.date.trim() : "";
            const rawTime = typeof raw.time === "string" ? raw.time.trim() : "";
            if (!title || !ROOM_EVENT_DATE_RE.test(date)) return null;
            const time = rawTime && ROOM_EVENT_TIME_RE.test(rawTime) ? rawTime : "";
            return { title, date, time };
        }

        socket.on("room-event-add", async (payload = {}, ack) => {
            const respond = typeof ack === "function" ? ack : () => {};
            try {
                const rawCode = typeof payload?.roomCode === "string" ? payload.roomCode.trim() : "";
                if (!rawCode || !socket.rooms.has(rawCode)) {
                    return respond({ ok: false, error: "Not in this room." });
                }
                const requesterId = await resolveAuthenticatedSocketUserId(socket);
                if (!requesterId) {
                    return respond({ ok: false, error: "Authentication required." });
                }
                const clean = sanitizeRoomEventInput(payload);
                if (!clean) {
                    return respond({ ok: false, error: "Please provide a valid title and date." });
                }
                const room = await Room.findOne({ roomCode: rawCode }).select("ownerId participants events").lean();
                if (!room) {
                    return respond({ ok: false, error: "Room not found." });
                }
                const isMember =
                    room.ownerId === requesterId ||
                    (Array.isArray(room.participants) && room.participants.some((p) => p?.userId === requesterId));
                if (!isMember) {
                    return respond({ ok: false, error: "Not authorized for this room." });
                }
                if (Array.isArray(room.events) && room.events.length >= MAX_ROOM_EVENTS) {
                    return respond({ ok: false, error: "Event limit reached for this room." });
                }
                const rawId = typeof payload?.id === "string" ? payload.id.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) : "";
                const eventObj = {
                    id: rawId || `evt_${crypto.randomUUID().slice(0, 12)}`,
                    title: clean.title,
                    date: clean.date,
                    time: clean.time,
                    createdBy: requesterId,
                    createdByName: String(socket.data?.user?.fullName || "Jammer").slice(0, 48),
                    createdAt: Date.now(),
                };
                const updated = await Room.findOneAndUpdate(
                    { roomCode: rawCode, "events.id": { $ne: eventObj.id } },
                    { $push: { events: eventObj } },
                    { returnDocument: "after", projection: { events: 1 } }
                ).lean();
                if (!updated) {
                    const current = await Room.findOne({ roomCode: rawCode }).select("events").lean();
                    return respond({ ok: true, events: formatRoomEvents(current?.events) });
                }
                const events = formatRoomEvents(updated.events);
                io.to(rawCode).emit("room-events-updated", { roomCode: rawCode, events });
                return respond({ ok: true, event: eventObj, events });
            } catch (err) {
                console.error("room-event-add error:", err.message);
                return respond({ ok: false, error: "Could not save event." });
            }
        });

        socket.on("room-event-delete", async (payload = {}, ack) => {
            const respond = typeof ack === "function" ? ack : () => {};
            try {
                const rawCode = typeof payload?.roomCode === "string" ? payload.roomCode.trim() : "";
                const eventId = typeof payload?.eventId === "string" ? payload.eventId.trim() : "";
                if (!rawCode || !eventId || !socket.rooms.has(rawCode)) {
                    return respond({ ok: false, error: "Not in this room." });
                }
                const requesterId = await resolveAuthenticatedSocketUserId(socket);
                if (!requesterId) {
                    return respond({ ok: false, error: "Authentication required." });
                }
                const room = await Room.findOne({ roomCode: rawCode }).select("ownerId participants").lean();
                if (!room) {
                    return respond({ ok: false, error: "Room not found." });
                }
                const isMember =
                    room.ownerId === requesterId ||
                    (Array.isArray(room.participants) && room.participants.some((p) => p?.userId === requesterId));
                if (!isMember) {
                    return respond({ ok: false, error: "Not authorized for this room." });
                }
                const updated = await Room.findOneAndUpdate(
                    { roomCode: rawCode },
                    { $pull: { events: { id: eventId } } },
                    { returnDocument: "after", projection: { events: 1 } }
                ).lean();
                const events = formatRoomEvents(updated?.events);
                io.to(rawCode).emit("room-events-updated", { roomCode: rawCode, events });
                return respond({ ok: true, events });
            } catch (err) {
                console.error("room-event-delete error:", err.message);
                return respond({ ok: false, error: "Could not delete event." });
            }
        });

        // --- REAL-TIME STUDY FOCUS TIMER SYNC (uses shared module-level roomStudyStates) ---

        function sanitizeStudyActivity(raw) {
            if (!raw || typeof raw !== "object" || raw.isPlaying !== true) return null;
            const strip = (s, max) =>
                typeof s === "string"
                    ? s.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, max)
                    : "";
            const platform = strip(raw.platform || raw.app, 32);
            const title = strip(raw.title, 120);
            if (!platform || !title) return null;
            const rawKey = typeof raw.platformKey === "string" ? raw.platformKey.toLowerCase() : "";
            const platformKey = rawKey.replace(/[^a-z0-9-]+/g, "").slice(0, 24) || "other";
            return {
                platform,
                platformKey,
                title,
                isPlaying: true,
            };
        }

        function sanitizeStudyTimerPayload(payload, authUserId, mode, prevEntry = null) {
            const subject = typeof payload?.subject === "string"
                ? payload.subject.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 60)
                : "";
            const rawTotal = Number(payload?.totalDailySeconds);
            const totalDailySeconds = Number.isFinite(rawTotal)
                ? Math.max(0, Math.min(MAX_DAILY_STUDY_SECONDS, Math.floor(rawTotal)))
                : 0;
            const now = Date.now();
            const isStudying = mode === "start";
            let sessionStartedAt = null;
            if (isStudying) {
                const rawStarted = Number(payload?.sessionStartedAt);
                sessionStartedAt =
                    Number.isFinite(rawStarted) && Math.abs(now - rawStarted) <= 15000
                        ? rawStarted
                        : now;
            }
            const currentActivity =
                payload && Object.prototype.hasOwnProperty.call(payload, "currentActivity")
                    ? sanitizeStudyActivity(payload.currentActivity)
                    : prevEntry?.currentActivity || null;
            const camOn = mode === "stop"
                ? false
                : typeof payload?.camOn === "boolean"
                ? payload.camOn
                : Boolean(prevEntry?.camOn);
            const micOn = mode === "stop"
                ? false
                : typeof payload?.micOn === "boolean"
                ? payload.micOn
                : Boolean(prevEntry?.micOn);
            return {
                userId: authUserId,
                subject,
                isStudying,
                totalDailySeconds,
                sessionStartedAt,
                camOn,
                micOn,
                currentActivity,
                updatedAt: now,
            };
        }

        async function handleStudyTimerEvent(socket, payload, mode) {
            try {
                const rawRoomId =
                    typeof payload?.roomId === "string" && payload.roomId.trim()
                        ? payload.roomId.trim()
                        : typeof payload?.roomCode === "string" && payload.roomCode.trim()
                        ? payload.roomCode.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                if (!rawRoomId || !socket.rooms.has(rawRoomId)) return;
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) return;

                let stateMap = roomStudyStates.get(rawRoomId);
                if (!stateMap) {
                    stateMap = new Map();
                    roomStudyStates.set(rawRoomId, stateMap);
                }

                const prevEntry = stateMap.get(authUserId) || null;
                const entry = sanitizeStudyTimerPayload(payload, authUserId, mode, prevEntry);
                stateMap.set(authUserId, entry);

                if (entry.totalDailySeconds > 0) {
                    const logDateKey = sanitizeStudyDateKey(payload?.dateKey);
                    upsertUserStudyLog(authUserId, logDateKey, entry.totalDailySeconds)
                        .then((doc) => {
                            io.to(rawRoomId).emit("study-reports-updated", {
                                roomCode: rawRoomId,
                                userId: authUserId,
                                dateKey: logDateKey,
                                seconds: doc?.seconds || entry.totalDailySeconds,
                            });
                        })
                        .catch(() => {});
                }

                io.to(rawRoomId).emit("study-timer-update", {
                    roomId: rawRoomId,
                    ...entry,
                });
                io.to(rawRoomId).emit("study-timer-state", {
                    roomId: rawRoomId,
                    states: serializeRoomStudyStates(rawRoomId),
                });
            } catch (err) {
                console.error(`study-timer-${mode} error:`, err.message);
            }
        }

        socket.on("study-timer-start", (payload = {}) => handleStudyTimerEvent(socket, payload, "start"));
        socket.on("study-timer-pause", (payload = {}) => handleStudyTimerEvent(socket, payload, "pause"));
        socket.on("study-timer-stop", (payload = {}) => handleStudyTimerEvent(socket, payload, "stop"));

        socket.on("study-activity-update", async (payload = {}) => {
            try {
                const rawRoomId =
                    typeof payload?.roomId === "string" && payload.roomId.trim()
                        ? payload.roomId.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                if (!rawRoomId || !socket.rooms.has(rawRoomId)) return;
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) return;

                let stateMap = roomStudyStates.get(rawRoomId);
                if (!stateMap) {
                    stateMap = new Map();
                    roomStudyStates.set(rawRoomId, stateMap);
                }
                const prev = stateMap.get(authUserId) || {
                    userId: authUserId,
                    subject: "",
                    isStudying: false,
                    totalDailySeconds: 0,
                    sessionStartedAt: null,
                    camOn: false,
                    micOn: false,
                };
                const entry = {
                    ...prev,
                    currentActivity: sanitizeStudyActivity(payload?.currentActivity),
                    updatedAt: Date.now(),
                };
                stateMap.set(authUserId, entry);
                io.to(rawRoomId).emit("study-timer-update", { roomId: rawRoomId, ...entry });
            } catch (err) {
                console.error("study-activity-update error:", err.message);
            }
        });

        socket.on("study-media-state", async (payload = {}) => {
            try {
                const rawRoomId =
                    typeof payload?.roomId === "string" && payload.roomId.trim()
                        ? payload.roomId.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                if (!rawRoomId || !socket.rooms.has(rawRoomId)) return;
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) return;

                let stateMap = roomStudyStates.get(rawRoomId);
                if (!stateMap) {
                    stateMap = new Map();
                    roomStudyStates.set(rawRoomId, stateMap);
                }
                const prev = stateMap.get(authUserId) || {
                    userId: authUserId,
                    subject: "",
                    isStudying: false,
                    totalDailySeconds: 0,
                    sessionStartedAt: null,
                    currentActivity: null,
                };
                const entry = {
                    ...prev,
                    camOn: Boolean(payload?.camOn),
                    micOn: Boolean(payload?.micOn),
                    updatedAt: Date.now(),
                };
                stateMap.set(authUserId, entry);
                socket.data.studyMediaActive = Boolean(entry.camOn || entry.micOn);
                io.to(rawRoomId).emit("study-timer-update", { roomId: rawRoomId, ...entry });
                io.to(rawRoomId).emit("study-media-state", {
                    roomId: rawRoomId,
                    userId: authUserId,
                    camOn: entry.camOn,
                    micOn: entry.micOn,
                    fromSocketId: socket.id,
                });
            } catch (err) {
                console.error("study-media-state error:", err.message);
            }
        });

        socket.on("study-log-sync", async (payload = {}) => {
            try {
                const rawRoomId =
                    typeof payload?.roomId === "string" && payload.roomId.trim()
                        ? payload.roomId.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                if (!rawRoomId || !socket.rooms.has(rawRoomId)) return;
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) return;
                const rawTotal = Number(payload?.totalDailySeconds);
                if (!Number.isFinite(rawTotal) || rawTotal <= 0) return;
                const clampedTotal = Math.min(MAX_DAILY_STUDY_SECONDS, Math.floor(rawTotal));
                const dateKey = sanitizeStudyDateKey(payload?.dateKey);
                const doc = await upsertUserStudyLog(authUserId, dateKey, clampedTotal);
                io.to(rawRoomId).emit("study-reports-updated", {
                    roomCode: rawRoomId,
                    userId: authUserId,
                    dateKey,
                    seconds: doc?.seconds || clampedTotal,
                });
            } catch (err) {
                console.error("study-log-sync error:", err.message);
            }
        });

        socket.on("study-timer-request-sync", async (payload = {}, ack) => {
            const respond = typeof ack === "function" ? ack : () => {};
            try {
                const rawRoomId =
                    typeof payload?.roomId === "string" && payload.roomId.trim()
                        ? payload.roomId.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                if (!rawRoomId || !socket.rooms.has(rawRoomId)) {
                    return respond({ ok: false, states: [] });
                }
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) {
                    return respond({ ok: false, states: [] });
                }
                const states = serializeRoomStudyStates(rawRoomId);
                socket.emit("study-timer-state", { roomId: rawRoomId, states });
                return respond({ ok: true, roomId: rawRoomId, states });
            } catch (err) {
                console.error("study-timer-request-sync error:", err.message);
                return respond({ ok: false, states: [] });
            }
        });

        socket.on("room-join-request", async (payload = {}, ack) => {
            const respond = typeof ack === "function" ? ack : () => {};
            try {
                const rawPublicId =
                    typeof payload?.publicId === "string" ? payload.publicId.trim() : "";
                const rawCode =
                    !rawPublicId && typeof payload?.roomCode === "string"
                        ? payload.roomCode.trim()
                        : "";
                if (!rawPublicId && !rawCode) {
                    respond({ ok: false, error: "Valid room identifier is required." });
                    return;
                }
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) {
                    respond({ ok: false, error: "Authentication required." });
                    return;
                }
                const roomQuery = rawPublicId ? { publicId: rawPublicId } : { roomCode: rawCode };
                const [requester, room] = await Promise.all([
                    User.findOne({ userId: authUserId }).select("userId fullName profilePic").lean(),
                    Room.findOne(roomQuery).lean(),
                ]);
                if (!requester) {
                    respond({ ok: false, error: "Authentication required." });
                    return;
                }
                if (!room) {
                    respond({ ok: false, error: "Room is no longer active." });
                    return;
                }

                const publicId = await ensureRoomPublicId(room);
                const targetRoomCode = String(room.roomCode);

                const alreadyMember =
                    room.ownerId === authUserId ||
                    (Array.isArray(room.participants) &&
                        room.participants.some((p) => p?.userId === authUserId));
                if (alreadyMember) {
                    grantRoomAuthorization(targetRoomCode, authUserId);
                    const roomObj = { ...room, publicId };
                    roomObj.mediaType = roomObj.mediaType || inferMediaTypeFromUrl(roomObj.mediaUrl);
                    roomObj.playback = getEffectivePlayback(roomObj);
                    roomObj.queue = formatRoomQueue(roomObj.queue);
                    respond({ ok: true, status: "approved", publicId, room: roomObj });
                    return;
                }

                if (Array.isArray(room.participants) && room.participants.length >= 50) {
                    respond({ ok: false, error: "Room is full (max 50 people allowed)." });
                    return;
                }

                // Instant join when room is unlocked (still never exposes roomCode in Active Rooms listing)
                if (room.isLocked === false) {
                    const requesterEntry = {
                        userId: requester.userId,
                        fullName: requester.fullName || "Jammer",
                        profilePic: sanitizeProfilePicInput(requester.profilePic) || "img/dev.jpg",
                    };
                    const updatedRoom = await Room.findOneAndUpdate(
                        {
                            roomCode: targetRoomCode,
                            "participants.userId": { $ne: requester.userId },
                            "participants.49": { $exists: false },
                        },
                        { $push: { participants: requesterEntry } },
                        { returnDocument: "after" }
                    );
                    let finalRoom = updatedRoom;
                    if (!finalRoom) {
                        const recheck = await Room.findOne({ roomCode: targetRoomCode }).lean();
                        if (!recheck) {
                            respond({ ok: false, error: "Room is no longer active." });
                            return;
                        }
                        if (!recheck.participants?.some((p) => p?.userId === requester.userId)) {
                            respond({ ok: false, error: "Room is full (max 50 people allowed)." });
                            return;
                        }
                        finalRoom = recheck;
                    }
                    grantRoomAuthorization(targetRoomCode, requester.userId);
                    const roomObj = finalRoom.toObject ? finalRoom.toObject() : { ...finalRoom };
                    roomObj.publicId = publicId;
                    roomObj.mediaType = roomObj.mediaType || inferMediaTypeFromUrl(roomObj.mediaUrl);
                    roomObj.playback = getEffectivePlayback(roomObj);
                    roomObj.queue = formatRoomQueue(roomObj.queue);
                    io.to(targetRoomCode).emit("room-updated", roomObj);
                    respond({ ok: true, status: "approved", publicId, room: roomObj });
                    return;
                }

                const hostSockets = await io.in(`user:${room.ownerId}`).fetchSockets();
                if (hostSockets.length === 0) {
                    respond({ ok: false, error: "Host is currently offline." });
                    return;
                }

                const requesterInfo = {
                    userId: requester.userId,
                    fullName: requester.fullName || "Jammer",
                    profilePic: sanitizeProfilePicInput(requester.profilePic) || "img/dev.jpg",
                };
                if (!pendingRoomJoinRequests.has(targetRoomCode)) {
                    pendingRoomJoinRequests.set(targetRoomCode, new Map());
                }
                pendingRoomJoinRequests.get(targetRoomCode).set(requester.userId, {
                    ...requesterInfo,
                    ownerId: room.ownerId,
                    publicId,
                    createdAt: Date.now(),
                });

                io.to(`user:${room.ownerId}`).emit("room-join-request-received", {
                    roomCode: targetRoomCode,
                    roomName: String(room.roomName || "").trim() || "Watch Room",
                    requester: requesterInfo,
                });

                respond({ ok: true, status: "pending", publicId });
            } catch (err) {
                console.error("room-join-request error:", err.message);
                respond({ ok: false, error: "Could not send join request." });
            }
        });

        socket.on("room-join-cancel", async (payload = {}, ack) => {
            const respond = typeof ack === "function" ? ack : () => {};
            try {
                const rawPublicId =
                    typeof payload?.publicId === "string" ? payload.publicId.trim() : "";
                const rawCode =
                    !rawPublicId && typeof payload?.roomCode === "string"
                        ? payload.roomCode.trim()
                        : "";
                if (!rawPublicId && !rawCode) {
                    respond({ ok: false });
                    return;
                }
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) {
                    respond({ ok: false });
                    return;
                }

                let targetCode = rawCode;
                let ownerId = "";
                if (rawPublicId) {
                    for (const [code, reqMap] of pendingRoomJoinRequests.entries()) {
                        const candidate = reqMap.get(authUserId);
                        if (candidate && candidate.publicId === rawPublicId) {
                            targetCode = code;
                            ownerId = candidate.ownerId || "";
                            break;
                        }
                    }
                    if (!targetCode) {
                        const room = await Room.findOne({ publicId: rawPublicId })
                            .select("roomCode ownerId")
                            .lean();
                        targetCode = room?.roomCode || "";
                        ownerId = room?.ownerId || "";
                    }
                }

                if (!targetCode) {
                    respond({ ok: true });
                    return;
                }

                const reqMap = pendingRoomJoinRequests.get(targetCode);
                const entry = reqMap?.get(authUserId);
                if (!ownerId) ownerId = entry?.ownerId || "";
                if (reqMap) {
                    reqMap.delete(authUserId);
                    if (reqMap.size === 0) pendingRoomJoinRequests.delete(targetCode);
                }
                if (!ownerId) {
                    const room = await Room.findOne({ roomCode: targetCode }).select("ownerId").lean();
                    ownerId = room?.ownerId || "";
                }
                if (ownerId) {
                    io.to(`user:${ownerId}`).emit("room-join-request-cancelled", {
                        roomCode: targetCode,
                        requesterUserId: authUserId,
                    });
                }
                respond({ ok: true });
            } catch (err) {
                console.error("room-join-cancel error:", err.message);
                respond({ ok: false });
            }
        });

        socket.on("room-join-respond", async (payload = {}, ack) => {
            const respond = typeof ack === "function" ? ack : () => {};
            try {
                const rawCode = typeof payload?.roomCode === "string" ? payload.roomCode.trim() : "";
                const requesterUserId =
                    typeof payload?.requesterUserId === "string" ? payload.requesterUserId.trim() : "";
                const action = payload?.action === "accept" ? "accept" : payload?.action === "decline" ? "decline" : "";
                if (!rawCode || !requesterUserId || !action) {
                    respond({ ok: false, error: "Invalid request payload." });
                    return;
                }
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) {
                    respond({ ok: false, error: "Authentication required." });
                    return;
                }
                const room = await Room.findOne({ roomCode: rawCode });
                if (!room) {
                    clearPendingRoomJoinRequestsForRoom(rawCode);
                    respond({ ok: false, error: "Room not found." });
                    return;
                }
                if (room.ownerId !== authUserId) {
                    respond({ ok: false, error: "Only the room host can respond to join requests." });
                    return;
                }

                const reqMap = pendingRoomJoinRequests.get(rawCode);
                const pendingEntry = reqMap?.get(requesterUserId) || null;
                if (reqMap) {
                    reqMap.delete(requesterUserId);
                    if (reqMap.size === 0) pendingRoomJoinRequests.delete(rawCode);
                }

                const publicId = pendingEntry?.publicId || (await ensureRoomPublicId(room));

                if (action === "decline") {
                    io.to(`user:${requesterUserId}`).emit("room-join-declined", {
                        publicId,
                        roomName: String(room.roomName || "").trim() || "Watch Room",
                        reason: "Host declined your request to join.",
                    });
                    respond({ ok: true, action: "decline" });
                    return;
                }

                const requesterDoc = await User.findOne({ userId: requesterUserId })
                    .select("userId fullName profilePic")
                    .lean();
                const participantRecord = {
                    userId: requesterUserId,
                    fullName: requesterDoc?.fullName || pendingEntry?.fullName || "Jammer",
                    profilePic:
                        sanitizeProfilePicInput(requesterDoc?.profilePic || pendingEntry?.profilePic) ||
                        "img/dev.jpg",
                };

                let updatedRoom = room;
                const alreadyIn = room.participants.some((p) => p?.userId === requesterUserId);
                if (!alreadyIn) {
                    const pushed = await Room.findOneAndUpdate(
                        {
                            roomCode: rawCode,
                            "participants.userId": { $ne: requesterUserId },
                            "participants.49": { $exists: false },
                        },
                        {
                            $push: { participants: participantRecord },
                        },
                        { returnDocument: "after" }
                    );
                    if (!pushed) {
                        const recheck = await Room.findOne({ roomCode: rawCode });
                        if (!recheck) {
                            respond({ ok: false, error: "Room not found." });
                            return;
                        }
                        if (!recheck.participants.some((p) => p?.userId === requesterUserId)) {
                            io.to(`user:${requesterUserId}`).emit("room-join-declined", {
                                publicId,
                                roomName: String(recheck.roomName || "").trim() || "Watch Room",
                                reason: "Room is full (max 50 people allowed).",
                            });
                            respond({ ok: false, error: "Room is full (max 50 people allowed)." });
                            return;
                        }
                        updatedRoom = recheck;
                    } else {
                        updatedRoom = pushed;
                    }
                }

                grantRoomAuthorization(rawCode, requesterUserId);

                const roomObj = updatedRoom.toObject ? updatedRoom.toObject() : { ...updatedRoom };
                roomObj.publicId = publicId;
                roomObj.mediaType = roomObj.mediaType || inferMediaTypeFromUrl(roomObj.mediaUrl);
                roomObj.playback = getEffectivePlayback(roomObj);
                roomObj.queue = formatRoomQueue(roomObj.queue);

                io.to(rawCode).emit("room-updated", updatedRoom);
                io.to(`user:${requesterUserId}`).emit("room-join-approved", {
                    publicId,
                    roomCode: rawCode,
                    room: roomObj,
                });
                respond({ ok: true, action: "accept" });
            } catch (err) {
                console.error("room-join-respond error:", err.message);
                respond({ ok: false, error: "Could not process join response." });
            }
        });

        socket.on("sync-video", async (payload = {}) => {
            const { roomCode, action, url, type, mediaType, currentTime, title, mediaTitle, thumbnail, mediaThumbnail } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("control-denied", { roomCode: cleanCode, action });
                return;
            }
            const validTime = typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime >= 0
                ? currentTime
                : undefined;

            enqueueRoomSync(cleanCode, async () => {
            try {
                const existingRoom = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!existingRoom) return;
                if (!canControlRoom(existingRoom, authUserId)) {
                    socket.emit("control-denied", { roomCode: cleanCode, action });
                    return;
                }

                const now = Date.now();
                const updateFields = { "playback.updatedAt": now };
                let nextIsPlaying;
                let cleanLoadedUrl = "";
                let resolvedType = "";

                if (action === "load") {
                cleanLoadedUrl = sanitizeSyncMediaUrl(url);
                if (!cleanLoadedUrl) return;
                resolvedType = normalizeMediaType(type ?? mediaType, cleanLoadedUrl);
                const initialMeta = buildFallbackRoomMediaMeta(
                    cleanLoadedUrl,
                    resolvedType,
                    "",
                    title ?? mediaTitle,
                    thumbnail ?? mediaThumbnail
                );
                updateFields.mediaUrl = cleanLoadedUrl;
                updateFields.mediaType = resolvedType;
                updateFields.mediaTitle = initialMeta.title;
                updateFields.mediaThumbnail = initialMeta.poster;
                updateFields.mediaMeta = initialMeta;
                updateFields.localFileName = "";
                updateFields.localFileBy = "";
                updateFields["playback.isPlaying"] = false;
                updateFields["playback.currentTime"] = 0;
                nextIsPlaying = false;
                } else if (action === "play") {
                updateFields["playback.isPlaying"] = true;
                if (validTime !== undefined) updateFields["playback.currentTime"] = validTime;
                nextIsPlaying = true;
                } else if (action === "pause") {
                updateFields["playback.isPlaying"] = false;
                if (validTime !== undefined) updateFields["playback.currentTime"] = validTime;
                nextIsPlaying = false;
                } else if (action === "seek" && validTime !== undefined) {
                updateFields["playback.currentTime"] = validTime;
                } else if (action === "heartbeat" && validTime !== undefined) {
                updateFields["playback.currentTime"] = validTime;
                await Room.updateOne({ roomCode: cleanCode }, { $set: updateFields });
                return;
                } else {
                return;
                }

                const updatedRoom = await Room.findOneAndUpdate(
                { roomCode: cleanCode },
                { $set: updateFields },
                { returnDocument: "after" }
                );
                if (!updatedRoom) return;

                if (action === "load" && cleanLoadedUrl) {
                refreshRoomMediaMetaInBackground(
                    cleanCode,
                    cleanLoadedUrl,
                    resolvedType,
                    "",
                    title ?? mediaTitle,
                    thumbnail ?? mediaThumbnail
                );
                broadcastRoomParticipantsActivity(cleanCode, updatedRoom);
                }

                const effectiveType =
                action === "load"
                    ? resolvedType
                    : updatedRoom.mediaType || inferMediaTypeFromUrl(updatedRoom.mediaUrl);

                socket.to(cleanCode).emit("video-synced", {
                action,
                url: action === "load" ? cleanLoadedUrl : typeof url === "string" ? url.trim() : url,
                type: effectiveType,
                mediaType: effectiveType,
                ...(action === "load" && updatedRoom.mediaMeta ? { mediaMeta: updatedRoom.mediaMeta } : {}),
                currentTime: action === "load" ? 0 : validTime,
                isPlaying: typeof nextIsPlaying === "boolean"
                    ? nextIsPlaying
                    : Boolean(updatedRoom.playback?.isPlaying),
                updatedAt: now,
                serverTime: now,
                });
            } catch (err) {
                console.error("sync-video error:", err.message);
            }
            });
        });

        socket.on("request-video-sync", (payload = {}) => {
            const rawCode = typeof payload?.roomCode === "string" ? payload.roomCode : socket.data?.roomCode;
            const cleanCode = typeof rawCode === "string" ? rawCode.trim() : "";
            if (!cleanCode || !socket.rooms.has(cleanCode)) return;

            enqueueRoomSync(cleanCode, async () => {
            try {
                const room = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!room) return;
                const effectiveMediaType =
                room.mediaType || inferMediaTypeFromUrl(room.mediaUrl);
                socket.emit("video-state", {
                roomCode: cleanCode,
                mediaUrl: room.mediaUrl || "",
                mediaType: effectiveMediaType,
                type: effectiveMediaType,
                localFileName: room.localFileName || "",
                localFileBy: room.localFileBy || "",
                playback: getEffectivePlayback(room),
                queue: formatRoomQueue(room.queue),
                forceSeek: !payload?.driftCheck,
                });
            } catch (err) {
                console.error("request-video-sync error:", err.message);
            }
            });
        });

        socket.on("queue-add", async (payload = {}) => {
            const { roomCode, url, title, type, mediaType } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("queue-error", { roomCode: cleanCode, error: "Authentication required." });
                return;
            }
            const cleanUrl = sanitizeSyncMediaUrl(url);
            if (!cleanUrl) {
                socket.emit("queue-error", { roomCode: cleanCode, error: "Please enter a valid http:// or https:// URL." });
                return;
            }
            const resolvedType = normalizeMediaType(type ?? mediaType, cleanUrl);
            if (!resolvedType || resolvedType === "local") {
                socket.emit("queue-error", { roomCode: cleanCode, error: "Local files cannot be added to the room queue." });
                return;
            }

            enqueueRoomSync(cleanCode, async () => {
            try {
                const room = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!room || !isRoomMember(room, authUserId)) {
                    socket.emit("queue-error", { roomCode: cleanCode, error: "Not authorized for this room." });
                    return;
                }
                const currentQueue = Array.isArray(room.queue) ? room.queue : [];
                if (currentQueue.length >= MAX_ROOM_QUEUE_ITEMS) {
                    socket.emit("queue-error", {
                        roomCode: cleanCode,
                        error: `Queue is full (max ${MAX_ROOM_QUEUE_ITEMS} items).`,
                    });
                    return;
                }
                const member = Array.isArray(room.participants)
                    ? room.participants.find((p) => p?.userId === authUserId)
                    : null;
                const cleanTitle =
                    typeof title === "string" && title.trim()
                        ? title.trim().slice(0, 120)
                        : deriveDefaultQueueTitle(cleanUrl, resolvedType);
                const cleanAdderName = String(
                    member?.fullName || socket.data?.user?.fullName || "Jammer"
                ).trim().slice(0, 60) || "Jammer";

                const newItem = {
                    id: `q_${crypto.randomBytes(6).toString("hex")}`,
                    url: cleanUrl,
                    title: cleanTitle,
                    mediaType: resolvedType,
                    addedBy: authUserId,
                    addedByName: cleanAdderName,
                    addedAt: Date.now(),
                };

                const updatedRoom = await Room.findOneAndUpdate(
                    { roomCode: cleanCode, [`queue.${MAX_ROOM_QUEUE_ITEMS - 1}`]: { $exists: false } },
                    { $push: { queue: newItem } },
                    { returnDocument: "after" }
                );
                if (!updatedRoom) {
                    socket.emit("queue-error", {
                        roomCode: cleanCode,
                        error: `Queue is full (max ${MAX_ROOM_QUEUE_ITEMS} items).`,
                    });
                    return;
                }
                io.to(cleanCode).emit("queue-updated", {
                    roomCode: cleanCode,
                    queue: formatRoomQueue(updatedRoom.queue),
                });
            } catch (err) {
                console.error("queue-add error:", err.message);
            }
            });
        });

        socket.on("queue-remove", async (payload = {}) => {
            const { roomCode, itemId } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const cleanItemId = typeof itemId === "string" ? itemId.trim() : "";
            if (!cleanItemId) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("control-denied", { roomCode: cleanCode, action: "queue-remove" });
                return;
            }

            enqueueRoomSync(cleanCode, async () => {
            try {
                const room = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!room) return;
                if (!canControlRoom(room, authUserId)) {
                    socket.emit("control-denied", { roomCode: cleanCode, action: "queue-remove" });
                    return;
                }
                const updatedRoom = await Room.findOneAndUpdate(
                    { roomCode: cleanCode },
                    { $pull: { queue: { id: cleanItemId } } },
                    { returnDocument: "after" }
                );
                if (updatedRoom) {
                    io.to(cleanCode).emit("queue-updated", {
                        roomCode: cleanCode,
                        queue: formatRoomQueue(updatedRoom.queue),
                    });
                }
            } catch (err) {
                console.error("queue-remove error:", err.message);
            }
            });
        });

        socket.on("queue-reorder", async (payload = {}) => {
            const { roomCode, itemId, direction, fromIndex, toIndex } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("control-denied", { roomCode: cleanCode, action: "queue-reorder" });
                return;
            }

            enqueueRoomSync(cleanCode, async () => {
            try {
                const room = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!room) return;
                if (!canControlRoom(room, authUserId)) {
                    socket.emit("control-denied", { roomCode: cleanCode, action: "queue-reorder" });
                    return;
                }
                const nextQueue = formatRoomQueue(room.queue);
                let srcIdx = -1;
                let dstIdx = -1;
                if (typeof itemId === "string" && itemId.trim()) {
                    srcIdx = nextQueue.findIndex((q) => q.id === itemId.trim());
                    if (srcIdx === -1) return;
                    if (direction === "up") dstIdx = srcIdx - 1;
                    else if (direction === "down") dstIdx = srcIdx + 1;
                } else if (Number.isInteger(fromIndex) && Number.isInteger(toIndex)) {
                    srcIdx = fromIndex;
                    dstIdx = toIndex;
                }
                if (
                    srcIdx < 0 ||
                    dstIdx < 0 ||
                    srcIdx >= nextQueue.length ||
                    dstIdx >= nextQueue.length ||
                    srcIdx === dstIdx
                ) {
                    return;
                }
                const [moved] = nextQueue.splice(srcIdx, 1);
                nextQueue.splice(dstIdx, 0, moved);

                const updatedRoom = await Room.findOneAndUpdate(
                    { roomCode: cleanCode },
                    { $set: { queue: nextQueue } },
                    { returnDocument: "after" }
                );
                if (updatedRoom) {
                    io.to(cleanCode).emit("queue-updated", {
                        roomCode: cleanCode,
                        queue: formatRoomQueue(updatedRoom.queue),
                    });
                }
            } catch (err) {
                console.error("queue-reorder error:", err.message);
            }
            });
        });

        socket.on("queue-clear", async (payload = {}) => {
            const { roomCode } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("control-denied", { roomCode: cleanCode, action: "queue-clear" });
                return;
            }

            enqueueRoomSync(cleanCode, async () => {
            try {
                const room = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!room) return;
                if (!canControlRoom(room, authUserId)) {
                    socket.emit("control-denied", { roomCode: cleanCode, action: "queue-clear" });
                    return;
                }
                const updatedRoom = await Room.findOneAndUpdate(
                    { roomCode: cleanCode },
                    { $set: { queue: [] } },
                    { returnDocument: "after" }
                );
                if (updatedRoom) {
                    io.to(cleanCode).emit("queue-updated", {
                        roomCode: cleanCode,
                        queue: [],
                    });
                }
            } catch (err) {
                console.error("queue-clear error:", err.message);
            }
            });
        });

        socket.on("queue-play", async (payload = {}) => {
            const { roomCode, itemId } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const cleanItemId = typeof itemId === "string" ? itemId.trim() : "";
            if (!cleanItemId) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("control-denied", { roomCode: cleanCode, action: "queue-play" });
                return;
            }

            enqueueRoomSync(cleanCode, async () => {
            try {
                const room = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!room) return;
                if (!canControlRoom(room, authUserId)) {
                    socket.emit("control-denied", { roomCode: cleanCode, action: "queue-play" });
                    return;
                }
                const currentQueue = formatRoomQueue(room.queue);
                const idx = currentQueue.findIndex((q) => q.id === cleanItemId);
                if (idx === -1) return;
                const [selected] = currentQueue.splice(idx, 1);
                const cleanUrl = sanitizeSyncMediaUrl(selected.url);
                if (!cleanUrl) {
                    await Room.updateOne({ roomCode: cleanCode }, { $set: { queue: currentQueue } });
                    io.to(cleanCode).emit("queue-updated", { roomCode: cleanCode, queue: currentQueue });
                    return;
                }
                const resolvedType = normalizeMediaType(selected.mediaType, cleanUrl);
                const now = Date.now();
                const initialMeta = buildFallbackRoomMediaMeta(cleanUrl, resolvedType, "", selected.title, "");
                const updatedRoom = await Room.findOneAndUpdate(
                    { roomCode: cleanCode },
                    {
                        $set: {
                            mediaUrl: cleanUrl,
                            mediaType: resolvedType,
                            mediaTitle: initialMeta.title,
                            mediaThumbnail: "",
                            mediaMeta: initialMeta,
                            localFileName: "",
                            localFileBy: "",
                            "playback.isPlaying": true,
                            "playback.currentTime": 0,
                            "playback.updatedAt": now,
                            queue: currentQueue,
                        },
                    },
                    { returnDocument: "after" }
                );
                if (!updatedRoom) return;
                refreshRoomMediaMetaInBackground(cleanCode, cleanUrl, resolvedType, "", selected.title, "");
                broadcastRoomParticipantsActivity(cleanCode, updatedRoom);
                io.to(cleanCode).emit("video-synced", {
                    action: "load",
                    url: cleanUrl,
                    type: resolvedType,
                    mediaType: resolvedType,
                    currentTime: 0,
                    isPlaying: true,
                    updatedAt: now,
                    serverTime: now,
                });
                io.to(cleanCode).emit("queue-updated", {
                    roomCode: cleanCode,
                    queue: formatRoomQueue(updatedRoom.queue),
                });
            } catch (err) {
                console.error("queue-play error:", err.message);
            }
            });
        });

        socket.on("queue-next", async (payload = {}) => {
            const { roomCode, expectedItemId } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("control-denied", { roomCode: cleanCode, action: "queue-next" });
                return;
            }

            enqueueRoomSync(cleanCode, async () => {
            try {
                const room = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!room) return;
                if (!canControlRoom(room, authUserId)) {
                    socket.emit("control-denied", { roomCode: cleanCode, action: "queue-next" });
                    return;
                }
                const currentQueue = formatRoomQueue(room.queue);
                if (currentQueue.length === 0) return;
                if (
                    typeof expectedItemId === "string" &&
                    expectedItemId.trim() &&
                    currentQueue[0].id !== expectedItemId.trim()
                ) {
                    return;
                }

                let nextItem = null;
                let cleanUrl = "";
                while (currentQueue.length > 0 && !cleanUrl) {
                    const shifted = currentQueue.shift();
                    const candidate = sanitizeSyncMediaUrl(shifted.url);
                    if (candidate) {
                        nextItem = shifted;
                        cleanUrl = candidate;
                    }
                }
                if (!nextItem || !cleanUrl) {
                    await Room.updateOne({ roomCode: cleanCode }, { $set: { queue: currentQueue } });
                    io.to(cleanCode).emit("queue-updated", { roomCode: cleanCode, queue: currentQueue });
                    return;
                }

                const resolvedType = normalizeMediaType(nextItem.mediaType, cleanUrl);
                const now = Date.now();
                const initialMeta = buildFallbackRoomMediaMeta(cleanUrl, resolvedType, "", nextItem.title, "");
                const updatedRoom = await Room.findOneAndUpdate(
                    { roomCode: cleanCode },
                    {
                        $set: {
                            mediaUrl: cleanUrl,
                            mediaType: resolvedType,
                            mediaTitle: initialMeta.title,
                            mediaThumbnail: "",
                            mediaMeta: initialMeta,
                            localFileName: "",
                            localFileBy: "",
                            "playback.isPlaying": true,
                            "playback.currentTime": 0,
                            "playback.updatedAt": now,
                            queue: currentQueue,
                        },
                    },
                    { returnDocument: "after" }
                );
                if (!updatedRoom) return;
                refreshRoomMediaMetaInBackground(cleanCode, cleanUrl, resolvedType, "", nextItem.title, "");
                broadcastRoomParticipantsActivity(cleanCode, updatedRoom);
                io.to(cleanCode).emit("video-synced", {
                    action: "load",
                    url: cleanUrl,
                    type: resolvedType,
                    mediaType: resolvedType,
                    currentTime: 0,
                    isPlaying: true,
                    updatedAt: now,
                    serverTime: now,
                });
                io.to(cleanCode).emit("queue-updated", {
                    roomCode: cleanCode,
                    queue: formatRoomQueue(updatedRoom.queue),
                });
            } catch (err) {
                console.error("queue-next error:", err.message);
            }
            });
        });

        socket.on("local-video-selected", async (payload = {}) => {
            const rawCode =
            typeof payload?.roomCode === "string" && payload.roomCode.trim()
                ? payload.roomCode
                : typeof payload?.roomId === "string" && payload.roomId.trim()
                ? payload.roomId
                : socket.data?.roomCode;
            const cleanCode = typeof rawCode === "string" ? rawCode.trim() : "";
            if (!cleanCode || !socket.rooms.has(cleanCode)) return;

            const authUserId = await resolveAuthenticatedSocketUserId(socket);
            if (!authUserId) {
                socket.emit("control-denied", { roomCode: cleanCode, action: "local-video-selected" });
                return;
            }

            const cleanFileName =
            typeof payload?.fileName === "string" ? payload.fileName.trim().slice(0, 200) : "";
            if (!cleanFileName) return;

            const senderName = socket.data?.user?.fullName || "Partner";

            enqueueRoomSync(cleanCode, async () => {
            try {
                const existingRoom = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!existingRoom) return;
                if (!canControlRoom(existingRoom, authUserId)) {
                    socket.emit("control-denied", { roomCode: cleanCode, action: "local-video-selected" });
                    return;
                }

                const isSameLocalSelection =
                existingRoom.mediaType === "local" &&
                existingRoom.localFileName === cleanFileName;

                const localMeta = buildFallbackRoomMediaMeta(
                    "",
                    "local",
                    cleanFileName,
                    payload?.title ?? payload?.mediaTitle,
                    ""
                );

                if (!isSameLocalSelection) {
                const now = Date.now();
                await Room.updateOne(
                    { roomCode: cleanCode },
                    {
                    $set: {
                        mediaUrl: "",
                        mediaType: "local",
                        mediaTitle: localMeta.title,
                        mediaThumbnail: "",
                        mediaMeta: localMeta,
                        localFileName: cleanFileName,
                        localFileBy: senderName,
                        "playback.isPlaying": false,
                        "playback.currentTime": 0,
                        "playback.updatedAt": now,
                    },
                    }
                );
                }

                socket.to(cleanCode).emit("local-video-selected", {
                roomId: cleanCode,
                roomCode: cleanCode,
                fileName: cleanFileName,
                userName: senderName,
                fromUserId: authUserId,
                });
                if (!isSameLocalSelection) {
                    broadcastRoomParticipantsActivity(cleanCode);
                }
            } catch (err) {
                console.error("local-video-selected error:", err.message);
            }
            });
        });

        const getAuthorizedRoomCode = (payload) => {
            const rawCode = typeof payload?.roomCode === "string" ? payload.roomCode : socket.data?.roomCode;
            const cleanCode = typeof rawCode === "string" ? rawCode.trim() : "";
            if (!cleanCode || !socket.rooms.has(cleanCode)) return "";
            if (!socket.data?.user?.userId && !socket.data?.registeredUserId) return "";
            return cleanCode;
        };

        const emitRoomCallRingIfIdle = async (cleanCode, fromUserId, callType = "voice") => {
            try {
                const roomSockets = await io.in(cleanCode).fetchSockets();
                const otherCallers = roomSockets.some(
                    (s) => s.id !== socket.id && s.data?.inCall === true
                );
                if (!otherCallers) {
                    const callerName = String(socket.data?.user?.fullName || "Someone").trim() || "Someone";
                    const callerAvatar = String(socket.data?.user?.profilePic || "img/dev.jpg");
                    socket.to(cleanCode).emit("room-call-ring", {
                        roomId: cleanCode,
                        callerId: fromUserId,
                        callerName,
                        callerAvatar,
                        callType: callType === "video" ? "video" : "voice",
                    });
                }
            } catch (_) {}
        };

        const emitRoomCallEndIfEmpty = async (cleanCode, fromUserId) => {
            try {
                const roomSockets = await io.in(cleanCode).fetchSockets();
                const anyCallerLeft = roomSockets.some((s) => s.data?.inCall === true);
                if (!anyCallerLeft) {
                    io.to(cleanCode).emit("room-call-ring-cancel", {
                        roomId: cleanCode,
                        callerId: fromUserId,
                    });
                    io.to(cleanCode).emit("room-call-ended", {
                        roomId: cleanCode,
                    });
                }
            } catch (_) {}
        };

        socket.on("webrtc-call-start", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            const callType = payload?.callType === "video" ? "video" : "voice";
            const wasInCall = socket.data.inCall === true;
            socket.data.inCall = true;
            socket.data.callType = callType;
            socket.to(cleanCode).emit("webrtc-call-start", {
                from: fromUserId,
                fromSocketId: socket.id,
                user: socket.data?.user || null,
                callType,
            });
            if (!wasInCall) {
                emitRoomCallRingIfIdle(cleanCode, fromUserId, callType);
            }
        });

        socket.on("room-call-ring", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            const callType = payload?.callType === "video" ? "video" : "voice";
            const callerName = String(socket.data?.user?.fullName || "Someone").trim() || "Someone";
            const callerAvatar = String(socket.data?.user?.profilePic || "img/dev.jpg");
            socket.data.inCall = true;
            socket.data.callType = callType;
            socket.to(cleanCode).emit("room-call-ring", {
                roomId: cleanCode,
                callerId: fromUserId,
                callerName,
                callerAvatar,
                callType,
            });
        });

        socket.on("room-call-ring-cancel", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            socket.to(cleanCode).emit("room-call-ring-cancel", {
                roomId: cleanCode,
                callerId: fromUserId,
            });
        });

        const emitWebRtcSignal = async (cleanCode, eventName, payload, body) => {
            const toSocketId = typeof payload?.toSocketId === "string" ? payload.toSocketId.trim() : "";
            const toUserId = typeof payload?.toUserId === "string" ? payload.toUserId.trim() : "";
            if (toSocketId) {
                const roomSockets = io.sockets.adapter.rooms.get(cleanCode);
                if (roomSockets && roomSockets.has(toSocketId)) {
                    io.to(toSocketId).emit(eventName, body);
                    return;
                }
            }
            if (toUserId) {
                const roomSockets = await io.in(cleanCode).fetchSockets();
                for (const s of roomSockets) {
                    if (s.id !== socket.id && s.data?.user?.userId === toUserId) {
                        s.emit(eventName, body);
                    }
                }
                return;
            }
            socket.to(cleanCode).emit(eventName, body);
        };

        socket.on("webrtc-offer", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.offer) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            emitWebRtcSignal(cleanCode, "webrtc-offer", payload, {
            offer: payload.offer,
            from: fromUserId,
            fromSocketId: socket.id,
            }).catch(() => {});
        });

        socket.on("webrtc-answer", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.answer) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            emitWebRtcSignal(cleanCode, "webrtc-answer", payload, {
            answer: payload.answer,
            from: fromUserId,
            fromSocketId: socket.id,
            }).catch(() => {});
        });

        socket.on("webrtc-ice-candidate", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.candidate) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            emitWebRtcSignal(cleanCode, "webrtc-ice-candidate", payload, {
            candidate: payload.candidate,
            from: fromUserId,
            fromSocketId: socket.id,
            }).catch(() => {});
        });

        // --- LIVE SHARED PDF BOOK REQUEST / ACCEPT / PAGE / MARKER SIGNALING ---
        socket.on("book-share-request", async (payload = {}, ack) => {
            try {
                const rawRoom =
                    typeof payload?.roomCode === "string" && payload.roomCode.trim()
                        ? payload.roomCode.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                if (!rawRoom || !socket.rooms.has(rawRoom)) {
                    return ack?.({ ok: false, error: "Join the room first." });
                }
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) {
                    return ack?.({ ok: false, error: "Authentication required." });
                }
                const targetUserId =
                    typeof payload?.targetUserId === "string" ? payload.targetUserId.trim() : "";
                if (!targetUserId || targetUserId === authUserId) {
                    return ack?.({ ok: false, error: "Invalid recipient." });
                }

                const roomSockets = await io.in(rawRoom).fetchSockets();
                const targetSocket = roomSockets.find(
                    (s) => s.data?.user?.userId === targetUserId
                );
                if (!targetSocket) {
                    return ack?.({ ok: false, error: "That member is not in the room right now." });
                }

                const state = getOrCreateRoomBookShareState(rawRoom);
                // Replace any prior pending request from this sharer in this room
                for (const [oldId, oldReq] of Array.from(state.requests.entries())) {
                    if (oldReq.fromUserId === authUserId && oldReq.status === "pending") {
                        cancelBookShareRequest(rawRoom, oldId, "replaced");
                    }
                }

                const requestId = `brq_${crypto.randomUUID()}`;
                const fromName = String(socket.data?.user?.fullName || "Jammer").trim() || "Jammer";
                const fromAvatar = String(socket.data?.user?.profilePic || "img/dev.jpg");
                const targetName =
                    String(targetSocket.data?.user?.fullName || "Jammer").trim() || "Jammer";
                const bookName = sanitizeSharedBookFileName(payload?.bookName || "document.pdf");
                const fileSize = Math.max(0, Math.min(SHARED_BOOK_MAX_BYTES, Number(payload?.fileSize) || 0));

                state.requests.set(requestId, {
                    requestId,
                    roomCode: rawRoom,
                    fromUserId: authUserId,
                    fromName,
                    fromAvatar,
                    targetUserId,
                    targetName,
                    bookName,
                    fileSize,
                    status: "pending",
                    shareId: "",
                    createdAt: Date.now(),
                });

                await emitBookEventToUserInRoom(rawRoom, targetUserId, "book-share-request-received", {
                    requestId,
                    roomCode: rawRoom,
                    fromUserId: authUserId,
                    fromName,
                    fromAvatar,
                    bookName,
                    fileSize,
                });

                return ack?.({ ok: true, requestId });
            } catch (err) {
                return ack?.({ ok: false, error: err.message });
            }
        });

        socket.on("book-share-cancel", async (payload = {}, ack) => {
            try {
                const rawRoom =
                    typeof payload?.roomCode === "string" && payload.roomCode.trim()
                        ? payload.roomCode.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                const requestId =
                    typeof payload?.requestId === "string" ? payload.requestId.trim() : "";
                if (!rawRoom || !requestId || !socket.rooms.has(rawRoom)) {
                    return ack?.({ ok: false });
                }
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                const state = roomBookShareSessions.get(rawRoom);
                const reqEntry = state?.requests?.get(requestId);
                if (!authUserId || !reqEntry || reqEntry.fromUserId !== authUserId) {
                    return ack?.({ ok: false });
                }
                cancelBookShareRequest(rawRoom, requestId, "cancelled");
                return ack?.({ ok: true });
            } catch (err) {
                return ack?.({ ok: false, error: err.message });
            }
        });

        socket.on("book-share-respond", async (payload = {}, ack) => {
            try {
                const rawRoom =
                    typeof payload?.roomCode === "string" && payload.roomCode.trim()
                        ? payload.roomCode.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                const requestId =
                    typeof payload?.requestId === "string" ? payload.requestId.trim() : "";
                const action = payload?.action === "accept" ? "accept" : "decline";
                if (!rawRoom || !requestId || !socket.rooms.has(rawRoom)) {
                    return ack?.({ ok: false, error: "Invalid room or request." });
                }
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                const state = roomBookShareSessions.get(rawRoom);
                const reqEntry = state?.requests?.get(requestId);
                if (
                    !authUserId ||
                    !reqEntry ||
                    reqEntry.targetUserId !== authUserId ||
                    reqEntry.status !== "pending"
                ) {
                    return ack?.({ ok: false, error: "Request is no longer active." });
                }

                const byName = String(socket.data?.user?.fullName || "Jammer").trim() || "Jammer";
                if (action === "decline") {
                    state.requests.delete(requestId);
                    await emitBookEventToUserInRoom(rawRoom, reqEntry.fromUserId, "book-share-declined", {
                        roomCode: rawRoom,
                        requestId,
                        byUserId: authUserId,
                        byName,
                    });
                    maybePruneRoomBookShareState(rawRoom);
                    return ack?.({ ok: true });
                }

                // Stop any existing share session involving either user before starting the new one
                for (const [oldShareId, oldSession] of Array.from(state.sessions.entries())) {
                    if (
                        oldSession.ownerId === reqEntry.fromUserId ||
                        oldSession.partnerId === reqEntry.fromUserId ||
                        oldSession.ownerId === authUserId ||
                        oldSession.partnerId === authUserId
                    ) {
                        stopBookShareSession(rawRoom, oldShareId, "replaced", true);
                    }
                }
                reqEntry.status = "accepted";
                reqEntry.targetName = byName;
                reqEntry.createdAt = Date.now();
                await emitBookEventToUserInRoom(rawRoom, reqEntry.fromUserId, "book-share-accepted", {
                    roomCode: rawRoom,
                    requestId,
                    byUserId: authUserId,
                    byName,
                });
                return ack?.({ ok: true });
            } catch (err) {
                return ack?.({ ok: false, error: err.message });
            }
        });

        socket.on("book-share-ready", async (payload = {}, ack) => {
            try {
                const rawRoom =
                    typeof payload?.roomCode === "string" && payload.roomCode.trim()
                        ? payload.roomCode.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                const requestId =
                    typeof payload?.requestId === "string" ? payload.requestId.trim() : "";
                const shareId =
                    typeof payload?.shareId === "string" ? payload.shareId.trim() : "";
                if (!rawRoom || !requestId || !shareId || !socket.rooms.has(rawRoom)) {
                    return ack?.({ ok: false, error: "Invalid share payload." });
                }
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                const state = roomBookShareSessions.get(rawRoom);
                const reqEntry = state?.requests?.get(requestId);
                const book = sharedRoomBooks.get(shareId);
                if (
                    !authUserId ||
                    !reqEntry ||
                    reqEntry.fromUserId !== authUserId ||
                    reqEntry.status !== "accepted" ||
                    !book ||
                    book.roomCode !== rawRoom ||
                    book.ownerId !== authUserId
                ) {
                    return ack?.({ ok: false, error: "Share session is not ready." });
                }

                book.targetUserId = reqEntry.targetUserId;
                book.acceptedUserIds.add(reqEntry.targetUserId);
                state.requests.delete(requestId);

                const session = {
                    shareId,
                    requestId,
                    roomCode: rawRoom,
                    ownerId: reqEntry.fromUserId,
                    ownerName: reqEntry.fromName,
                    partnerId: reqEntry.targetUserId,
                    partnerName: reqEntry.targetName,
                    bookName: reqEntry.bookName || book.fileName,
                    currentPage: book.currentPage || 1,
                    createdAt: Date.now(),
                };
                state.sessions.set(shareId, session);

                const startPayload = {
                    shareId,
                    roomCode: rawRoom,
                    bookName: session.bookName,
                    ownerId: session.ownerId,
                    ownerName: session.ownerName,
                    partnerId: session.partnerId,
                    partnerName: session.partnerName,
                    currentPage: session.currentPage,
                    markers: serializeBookMarkersByPage(book.markersByPage),
                };
                await emitBookEventToUserInRoom(rawRoom, session.ownerId, "book-share-started", startPayload);
                await emitBookEventToUserInRoom(rawRoom, session.partnerId, "book-share-started", startPayload);
                return ack?.({ ok: true, shareId });
            } catch (err) {
                return ack?.({ ok: false, error: err.message });
            }
        });

        socket.on("book-share-page", async (payload = {}) => {
            try {
                const rawRoom =
                    typeof payload?.roomCode === "string" && payload.roomCode.trim()
                        ? payload.roomCode.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                const shareId =
                    typeof payload?.shareId === "string" ? payload.shareId.trim() : "";
                if (!rawRoom || !shareId || !socket.rooms.has(rawRoom)) return;
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                const state = roomBookShareSessions.get(rawRoom);
                const session = state?.sessions?.get(shareId);
                const book = sharedRoomBooks.get(shareId);
                if (!authUserId || !session || !book) return;
                if (session.ownerId !== authUserId && session.partnerId !== authUserId) return;

                const page = Math.max(1, Math.floor(Number(payload?.page) || 1));
                book.currentPage = page;
                session.currentPage = page;
                const otherUserId =
                    session.ownerId === authUserId ? session.partnerId : session.ownerId;
                await emitBookEventToUserInRoom(rawRoom, otherUserId, "book-share-page-updated", {
                    roomCode: rawRoom,
                    shareId,
                    page,
                    fromUserId: authUserId,
                });
            } catch (_) {}
        });

        socket.on("book-share-marker", async (payload = {}) => {
            try {
                const rawRoom =
                    typeof payload?.roomCode === "string" && payload.roomCode.trim()
                        ? payload.roomCode.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                const shareId =
                    typeof payload?.shareId === "string" ? payload.shareId.trim() : "";
                const type = typeof payload?.type === "string" ? payload.type.trim() : "";
                if (!rawRoom || !shareId || !socket.rooms.has(rawRoom)) return;
                if (type !== "stroke" && type !== "undo" && type !== "clear") return;

                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                const state = roomBookShareSessions.get(rawRoom);
                const session = state?.sessions?.get(shareId);
                const book = sharedRoomBooks.get(shareId);
                if (!authUserId || !session || !book) return;
                if (session.ownerId !== authUserId && session.partnerId !== authUserId) return;

                const pageNum = Math.max(1, Math.floor(Number(payload?.page) || 1));
                const otherUserId =
                    session.ownerId === authUserId ? session.partnerId : session.ownerId;

                if (type === "stroke") {
                    const cleanStroke = sanitizeSharedBookStroke(payload?.stroke, authUserId);
                    if (!cleanStroke) return;
                    let list = book.markersByPage.get(pageNum);
                    if (!list) {
                        list = [];
                        book.markersByPage.set(pageNum, list);
                    }
                    if (list.length >= MAX_SHARED_BOOK_STROKES_PER_PAGE) list.shift();
                    list.push(cleanStroke);
                    await emitBookEventToUserInRoom(rawRoom, otherUserId, "book-share-marker-updated", {
                        roomCode: rawRoom,
                        shareId,
                        type: "stroke",
                        page: pageNum,
                        stroke: cleanStroke,
                        fromUserId: authUserId,
                    });
                } else if (type === "undo") {
                    const list = book.markersByPage.get(pageNum);
                    let removedId = "";
                    if (Array.isArray(list) && list.length > 0) {
                        const targetStrokeId =
                            typeof payload?.strokeId === "string" ? payload.strokeId.trim() : "";
                        let idx = -1;
                        if (targetStrokeId) {
                            idx = list.findIndex(
                                (s) => s.strokeId === targetStrokeId && s.userId === authUserId
                            );
                        }
                        if (idx === -1) {
                            for (let i = list.length - 1; i >= 0; i--) {
                                if (list[i].userId === authUserId) {
                                    idx = i;
                                    break;
                                }
                            }
                        }
                        if (idx !== -1) {
                            const [removed] = list.splice(idx, 1);
                            removedId = removed?.strokeId || "";
                        }
                    }
                    if (removedId) {
                        await emitBookEventToUserInRoom(rawRoom, otherUserId, "book-share-marker-updated", {
                            roomCode: rawRoom,
                            shareId,
                            type: "undo",
                            page: pageNum,
                            strokeId: removedId,
                            fromUserId: authUserId,
                        });
                    }
                } else if (type === "clear") {
                    book.markersByPage.delete(pageNum);
                    await emitBookEventToUserInRoom(rawRoom, otherUserId, "book-share-marker-updated", {
                        roomCode: rawRoom,
                        shareId,
                        type: "clear",
                        page: pageNum,
                        fromUserId: authUserId,
                    });
                }
            } catch (_) {}
        });

        socket.on("book-share-stop", async (payload = {}) => {
            try {
                const rawRoom =
                    typeof payload?.roomCode === "string" && payload.roomCode.trim()
                        ? payload.roomCode.trim()
                        : typeof socket.data?.roomCode === "string"
                        ? socket.data.roomCode.trim()
                        : "";
                const shareId =
                    typeof payload?.shareId === "string" ? payload.shareId.trim() : "";
                if (!rawRoom || !socket.rooms.has(rawRoom)) return;
                const authUserId = await resolveAuthenticatedSocketUserId(socket);
                if (!authUserId) return;
                const state = roomBookShareSessions.get(rawRoom);
                if (!state) return;
                if (shareId) {
                    const session = state.sessions.get(shareId);
                    if (session && (session.ownerId === authUserId || session.partnerId === authUserId)) {
                        stopBookShareSession(rawRoom, shareId, "stopped", true);
                    }
                } else {
                    for (const [sid, session] of Array.from(state.sessions.entries())) {
                        if (session.ownerId === authUserId || session.partnerId === authUserId) {
                            stopBookShareSession(rawRoom, sid, "stopped", true);
                        }
                    }
                }
            } catch (_) {}
        });

        // --- ISOLATED STUDY FOCUS WEBRTC SIGNALING (strictly separate from Call drawer) ---
        socket.on("study-rtc-offer", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.offer) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            emitWebRtcSignal(cleanCode, "study-rtc-offer", payload, {
                offer: payload.offer,
                from: fromUserId,
                fromSocketId: socket.id,
            }).catch(() => {});
        });

        socket.on("study-rtc-answer", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.answer) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            emitWebRtcSignal(cleanCode, "study-rtc-answer", payload, {
                answer: payload.answer,
                from: fromUserId,
                fromSocketId: socket.id,
            }).catch(() => {});
        });

        socket.on("study-rtc-ice", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.candidate) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            emitWebRtcSignal(cleanCode, "study-rtc-ice", payload, {
                candidate: payload.candidate,
                from: fromUserId,
                fromSocketId: socket.id,
            }).catch(() => {});
        });

        socket.on("study-rtc-stop", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            socket.data.studyMediaActive = false;
            socket.to(cleanCode).emit("study-rtc-stop", {
                roomCode: cleanCode,
                from: fromUserId,
                fromSocketId: socket.id,
            });
        });

        socket.on("webrtc-call-end", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            const isTargeted = Boolean(
                (typeof payload?.toSocketId === "string" && payload.toSocketId.trim()) ||
                (typeof payload?.toUserId === "string" && payload.toUserId.trim())
            );
            if (!isTargeted) {
                socket.data.inCall = false;
                socket.data.callType = "";
                emitRoomCallEndIfEmpty(cleanCode, fromUserId);
            }
            emitWebRtcSignal(cleanCode, "webrtc-call-end", payload, {
            from: fromUserId,
            fromSocketId: socket.id,
            reason: payload?.reason || "hangup",
            }).catch(() => {});
        });

        socket.on("mic-status", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            socket.data.isMicMuted = Boolean(payload?.isMicMuted);
            socket.to(cleanCode).emit("participant-mic-status", {
                userId: fromUserId,
                socketId: socket.id,
                isMicMuted: socket.data.isMicMuted,
            });
        });

        socket.on("spotify-now-playing", async (payload = {}) => {
            try {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const senderId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            let allowStatus = true;
            if (senderId) {
                const senderDoc = await User.findOne({ userId: senderId })
                    .select("spotify")
                    .lean()
                    .catch(() => null);
                if (senderDoc && senderDoc.spotify?.displayAsStatus === false) {
                    allowStatus = false;
                }
            }
            const track = allowStatus && payload?.track && typeof payload.track === "object"
            ? {
                isPlaying: Boolean(payload.track.isPlaying),
                title: typeof payload.track.title === "string" ? payload.track.title.slice(0, 120) : "",
                artist: typeof payload.track.artist === "string" ? payload.track.artist.slice(0, 120) : "",
                }
            : { isPlaying: false, title: "", artist: "" };
            socket.to(cleanCode).emit("partner-spotify-status", {
            userId: senderId,
            track,
            });
            } catch (err) {
            console.error("spotify-now-playing error:", err.message);
            }
        });

        socket.on("leave-room", async (payload = {}) => {
            try {
            const { roomCode } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (!socket.rooms.has(cleanCode)) return;
            const authUser = socket.data?.user?.userId
                ? socket.data.user
                : await resolveAuthenticatedSocketUserId(socket).then((uid) =>
                    uid ? { userId: uid } : null
                  );
            if (!authUser?.userId) return;
            clearPendingDisconnect(cleanCode, authUser.userId);
            socket.to(cleanCode).emit("user-stop-typing", { senderId: authUser.userId });
            socket.data.inCall = false;
            socket.data.callType = "";
            socket.to(cleanCode).emit("webrtc-call-end", {
                from: authUser.userId,
                fromSocketId: socket.id,
                reason: "left",
            });
            if (socket.data.studyMediaActive === true) {
                socket.data.studyMediaActive = false;
                socket.to(cleanCode).emit("study-rtc-stop", {
                    roomCode: cleanCode,
                    from: authUser.userId,
                    fromSocketId: socket.id,
                });
            }
            cleanupBookSharesForUser(cleanCode, authUser.userId, "user-left");
            await emitRoomCallEndIfEmpty(cleanCode, authUser.userId);
            await socket.leave(cleanCode);
            socket.data.roomCode = null;
            await removeParticipantIfLastSocket(cleanCode, authUser);
            const remainingUserSockets = await io.in(`user:${authUser.userId}`).fetchSockets();
            broadcastUserPresence(authUser.userId, remainingUserSockets.length > 0);
            } catch (err) {
            console.error("leave-room error:", err.message);
            }
        });

        socket.on("disconnect", async () => {
            try {
            await unregisterSocketUser(socket);
            const { roomCode, user } = socket.data || {};
            if (roomCode && user?.userId) {
                const wasInCall = socket.data?.inCall === true;
                const hadStudyMedia = socket.data?.studyMediaActive === true;
                socket.to(roomCode).emit("user-stop-typing", { senderId: user.userId });
                socket.data.inCall = false;
                socket.data.callType = "";
                socket.data.studyMediaActive = false;
                socket.data.roomCode = null;

                // Immediately notify peers so they tear down this dead socket's WebRTC connection
                // and rebuild cleanly on a reconnected socket instead of keeping a frozen/blank frame.
                if (wasInCall) {
                    io.to(roomCode).emit("webrtc-call-end", {
                        from: user.userId,
                        fromSocketId: socket.id,
                        reason: "left",
                    });
                    emitRoomCallEndIfEmpty(roomCode, user.userId);
                }
                if (hadStudyMedia) {
                    io.to(roomCode).emit("study-rtc-stop", {
                        roomCode,
                        from: user.userId,
                        fromSocketId: socket.id,
                    });
                    const stateMap = roomStudyStates.get(roomCode);
                    const prevStudy = stateMap?.get(user.userId);
                    if (prevStudy && (prevStudy.camOn || prevStudy.micOn)) {
                        io.in(roomCode).fetchSockets().then((socketsInRoom) => {
                            const otherStudyActive = socketsInRoom.some(
                                (s) =>
                                    s.id !== socket.id &&
                                    s.data?.user?.userId === user.userId &&
                                    s.data?.studyMediaActive === true
                            );
                            if (!otherStudyActive) {
                                const updated = {
                                    ...prevStudy,
                                    camOn: false,
                                    micOn: false,
                                    updatedAt: Date.now(),
                                };
                                stateMap.set(user.userId, updated);
                                io.to(roomCode).emit("study-media-state", {
                                    roomId: roomCode,
                                    userId: user.userId,
                                    camOn: false,
                                    micOn: false,
                                    fromSocketId: socket.id,
                                });
                            }
                        }).catch(() => {});
                    }
                }

                io.in(roomCode).fetchSockets().then((socketsInRoom) => {
                    const hasOtherSocketForUser = socketsInRoom.some(
                        (s) => s.id !== socket.id && s.data?.user?.userId === user.userId
                    );
                    if (!hasOtherSocketForUser) {
                        cleanupBookSharesForUser(roomCode, user.userId, "disconnected");
                    }
                }).catch(() => {});

                const key = `${roomCode}:${user.userId}`;
                clearPendingDisconnect(roomCode, user.userId);
                const timer = setTimeout(async () => {
                pendingDisconnectTimers.delete(key);
                try {
                    const socketsInRoom = await io.in(roomCode).fetchSockets();
                    const stillConnected = socketsInRoom.some(
                    (s) => s.data?.user?.userId === user.userId
                    );
                    if (stillConnected) return;

                    io.to(roomCode).emit("webrtc-call-end", {
                    from: user.userId,
                    fromSocketId: socket.id,
                    reason: "left",
                    });
                    await emitRoomCallEndIfEmpty(roomCode, user.userId);
                    await removeParticipantIfLastSocket(roomCode, user);
                    const remainingUserSockets = await io.in(`user:${user.userId}`).fetchSockets();
                    if (remainingUserSockets.length > 0) {
                        broadcastUserPresence(user.userId, true);
                    }
                } catch (err) {
                    console.error("delayed disconnect cleanup error:", err.message);
                }
                }, 12000);
                pendingDisconnectTimers.set(key, timer);
            }
            } catch (err) {
            console.error("disconnect error:", err.message);
            }
        });
        });

        // --- UNIVERSAL VIDEO / MEDIA LINK RESOLVER & PROTECTED PROXY API ---
        app.get("/api/media/resolve", mediaResolveRateLimiter, requireSessionUser, async (req, res) => {
        try {
            const rawUrl = typeof req.query?.url === "string" ? req.query.url.trim() : "";
            const check = await validateSafeExternalUrl(rawUrl);
            if (!check.ok) {
            return res.status(400).json({ error: check.error });
            }

            const result = await resolveExternalMediaStream(check.parsed.href);
            return res.json(result);
        } catch (err) {
            console.error("GET /api/media/resolve error:", err.message);
            if (err.statusCode === 400) {
            return res.status(400).json({ error: err.message });
            }
            const rawUrl = typeof req.query?.url === "string" ? req.query.url.trim() : "";
            if (isValidSafeHttpUrl(rawUrl)) {
            return res.json({ type: "iframe", embedUrl: rawUrl });
            }
            return res.status(500).json({ error: "Could not resolve media link." });
        }
        });

        app.get("/api/media/proxy", mediaProxyRateLimiter, async (req, res) => {
        res.setHeader("Vary", "Origin, Cookie");
        res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Type");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");

        const authUserId = await getAuthenticatedProxyUserId(req);
        if (!authUserId) {
            return res.status(401).json({ error: "Authentication required for media proxy." });
        }

        const rawStreamUrl = typeof req.query?.url === "string" ? req.query.url.trim() : "";
        const streamCheck = await validateSafeExternalUrl(rawStreamUrl);
        if (!streamCheck.ok) {
            return res.status(400).json({ error: streamCheck.error });
        }

        const rawReferer = typeof req.query?.referer === "string" ? req.query.referer.trim() : "";
        let safeReferer = "";
        if (rawReferer) {
            const refCheck = await validateSafeExternalUrl(rawReferer);
            if (refCheck.ok) {
            safeReferer = refCheck.parsed.href;
            }
        }

        const queryUserIdToPropagate = "";

        const proxyController = new AbortController();
        const onClientClose = () => {
            if (!res.writableEnded) {
            proxyController.abort();
            }
        };
        req.on("close", onClientClose);

        try {
            const upstreamHeaders = {
            "User-Agent": MEDIA_BROWSER_USER_AGENT,
            Accept: typeof req.headers.accept === "string" && req.headers.accept ? req.headers.accept : "*/*",
            "Accept-Language": "en-US,en;q=0.9",
            "Accept-Encoding": "identity",
            };
            if (safeReferer) {
            upstreamHeaders["Referer"] = safeReferer;
            try {
                upstreamHeaders["Origin"] = new URL(safeReferer).origin;
            } catch {}
            }
            if (typeof req.headers.range === "string" && req.headers.range.trim()) {
            upstreamHeaders["Range"] = req.headers.range.trim();
            }

            const { response: upstreamRes, finalUrl } = await fetchWithSafeRedirects(
            streamCheck.parsed.href,
            {
                method: "GET",
                headers: upstreamHeaders,
                timeoutMs: 15000,
                signal: proxyController.signal,
            }
            );

            if (!upstreamRes.ok && upstreamRes.status !== 206) {
            try { await upstreamRes.body?.cancel?.(); } catch {}
            return res.status(upstreamRes.status).end();
            }

            const rawCt = (upstreamRes.headers.get("content-type") || "")
            .split(";")[0]
            .trim()
            .toLowerCase();
            const finalPath = (() => {
            try {
                return new URL(finalUrl).pathname.toLowerCase();
            } catch {
                return "";
            }
            })();

            const upstreamLen = Number(upstreamRes.headers.get("content-length") || 0);
            const isHlsSegment = String(req.query?.hlsSegment || "") === "1";
            const isM3u8ContentType =
            rawCt === "application/vnd.apple.mpegurl" ||
            rawCt === "application/x-mpegurl" ||
            rawCt === "audio/mpegurl" ||
            rawCt === "audio/x-mpegurl" ||
            rawCt.includes("mpegurl");
            const isM3u8Ext = /\.m3u8(?:$|\/)/i.test(finalPath);
            const isVideoOrAudioMime =
            rawCt.startsWith("video/") ||
            rawCt.startsWith("audio/") ||
            rawCt === "application/mp4" ||
            rawCt === "application/mp2t";
            const isHtmlMime = rawCt === "text/html" || rawCt === "application/xhtml+xml";
            const isAllowedOctetMedia =
            (rawCt === "application/octet-stream" || rawCt === "binary/octet-stream" || !rawCt) &&
            (/\.(?:m3u8|mp4|webm|m4s|m4v|m4a|ts|aac|ogg|mp3)(?:$|\/)/i.test(finalPath) ||
                (/\.key$/i.test(finalPath) && upstreamLen > 0 && upstreamLen <= 4096));

            if (isM3u8ContentType || (!isHlsSegment && (rawCt === "text/plain" || ((rawCt === "application/octet-stream" || !rawCt) && isM3u8Ext)))) {
            if (upstreamLen > 5 * 1024 * 1024) {
                try { await upstreamRes.body?.cancel?.(); } catch {}
                return res.status(413).json({ error: "Playlist too large." });
            }
            const manifestText = await upstreamRes.text();
            if (Buffer.byteLength(manifestText, "utf8") > 5 * 1024 * 1024) {
                return res.status(413).json({ error: "Playlist too large." });
            }
            const looksLikeM3u8 = manifestText.trimStart().startsWith("#EXTM3U");
            if (!isM3u8ContentType && !looksLikeM3u8) {
                return res.status(415).json({ error: "Unsupported upstream MIME type." });
            }
            const rewritten = rewriteM3u8Manifest(
                manifestText,
                finalUrl,
                safeReferer,
                queryUserIdToPropagate
            );
            res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            return res.status(200).send(rewritten);
            }

            const isOctetOrEmpty =
            rawCt === "application/octet-stream" ||
            rawCt === "binary/octet-stream" ||
            !rawCt;
            if (isHlsSegment && !isVideoOrAudioMime && (isHtmlMime || rawCt === "text/plain" || isM3u8Ext || isOctetOrEmpty)) {
            if (req.method === "HEAD") {
                try { await upstreamRes.body?.cancel?.(); } catch {}
                if (isHtmlMime && upstreamLen > 65536) {
                return res.status(415).json({ error: "Unsupported upstream MIME type." });
                }
                res.status(upstreamRes.status);
                res.setHeader("Content-Type", rawCt || "application/octet-stream");
                const headAcceptRanges = upstreamRes.headers.get("accept-ranges");
                if (headAcceptRanges) res.setHeader("Accept-Ranges", headAcceptRanges);
                const headContentRange = upstreamRes.headers.get("content-range");
                if (headContentRange) res.setHeader("Content-Range", headContentRange);
                return res.end();
            }

            if (!upstreamRes.body) {
                return res.status(upstreamRes.status).end();
            }

            const reader = upstreamRes.body.getReader();
            const peekChunks = [];
            let peekLen = 0;
            while (peekLen < 16) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                peekChunks.push(value);
                peekLen += value.byteLength;
                }
            }
            let firstChunk = peekChunks.length > 0 ? Buffer.concat(peekChunks) : null;

            if (firstChunk && startsWithM3u8Magic(firstChunk)) {
                const chunks = [firstChunk];
                let totalBytes = firstChunk.byteLength;
                while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                    totalBytes += value.byteLength;
                    if (totalBytes > 5 * 1024 * 1024) {
                    try { await reader.cancel(); } catch {}
                    return res.status(413).json({ error: "Playlist too large." });
                    }
                    chunks.push(value);
                }
                }
                const manifestText = Buffer.concat(chunks).toString("utf8");
                const rewritten = rewriteM3u8Manifest(
                manifestText,
                finalUrl,
                safeReferer,
                queryUserIdToPropagate
                );
                res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
                res.setHeader("Cache-Control", "no-store");
                return res.status(200).send(rewritten);
            }

            if (isHtmlMime && (looksLikeHtmlErrorChunk(firstChunk) || (!looksLikeBinaryMediaChunk(firstChunk) && upstreamLen > 65536))) {
                try { await reader.cancel(); } catch {}
                return res.status(415).json({ error: "Unsupported upstream HTML response." });
            }

            res.status(upstreamRes.status);
            res.setHeader("Content-Type", rawCt || "application/octet-stream");
            const acceptRanges = upstreamRes.headers.get("accept-ranges");
            if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);
            const contentRange = upstreamRes.headers.get("content-range");
            if (contentRange) res.setHeader("Content-Range", contentRange);
            const contentEncoding = upstreamRes.headers.get("content-encoding");
            const contentLength = upstreamRes.headers.get("content-length");
            if (contentLength && !contentEncoding) {
                res.setHeader("Content-Length", contentLength);
            }

            const peekedStream = new Readable({
                async read() {
                try {
                    if (firstChunk) {
                    const chunkToPush = firstChunk;
                    firstChunk = null;
                    this.push(chunkToPush);
                    return;
                    }
                    const { done, value } = await reader.read();
                    if (done) {
                    this.push(null);
                    } else {
                    this.push(value);
                    }
                } catch (streamErr) {
                    this.destroy(streamErr);
                }
                },
                destroy(err, cb) {
                try { reader.cancel(); } catch {}
                cb(err);
                },
            });

            peekedStream.on("error", () => {
                if (!res.headersSent) res.status(502).end();
                else if (!res.writableEnded) res.end();
            });
            req.off("close", onClientClose);
            req.on("close", () => {
                if (!res.writableEnded) {
                proxyController.abort();
                try { reader.cancel(); } catch {}
                peekedStream.destroy();
                }
            });
            return peekedStream.pipe(res);
            }

            const isAllowedBinarySegment =
            isVideoOrAudioMime || isAllowedOctetMedia || (isHlsSegment && !isHtmlMime);

            if (!isAllowedBinarySegment) {
            try { await upstreamRes.body?.cancel?.(); } catch {}
            return res.status(415).json({ error: "Unsupported media MIME type." });
            }

            if (req.method === "HEAD") {
            try { await upstreamRes.body?.cancel?.(); } catch {}
            res.status(upstreamRes.status);
            res.setHeader("Content-Type", rawCt || "application/octet-stream");
            const headAcceptRanges = upstreamRes.headers.get("accept-ranges");
            if (headAcceptRanges) res.setHeader("Accept-Ranges", headAcceptRanges);
            const headContentRange = upstreamRes.headers.get("content-range");
            if (headContentRange) res.setHeader("Content-Range", headContentRange);
            const contentLength = upstreamRes.headers.get("content-length");
            if (contentLength && !upstreamRes.headers.get("content-encoding")) {
                res.setHeader("Content-Length", contentLength);
            }
            return res.end();
            }

            if (!upstreamRes.body) {
            return res.status(upstreamRes.status).end();
            }

            res.status(upstreamRes.status);
            res.setHeader("Content-Type", rawCt || "application/octet-stream");

            const acceptRanges = upstreamRes.headers.get("accept-ranges");
            if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);

            const contentRange = upstreamRes.headers.get("content-range");
            if (contentRange) res.setHeader("Content-Range", contentRange);

            const contentEncoding = upstreamRes.headers.get("content-encoding");
            const contentLength = upstreamRes.headers.get("content-length");
            if (contentLength && !contentEncoding) {
            res.setHeader("Content-Length", contentLength);
            }

            const nodeStream =
            typeof Readable.fromWeb === "function"
                ? Readable.fromWeb(upstreamRes.body)
                : Readable.from(upstreamRes.body);

            nodeStream.on("error", () => {
            if (!res.headersSent) {
                res.status(502).end();
            } else if (!res.writableEnded) {
                res.end();
            }
            });

            req.off("close", onClientClose);
            req.on("close", () => {
            if (!res.writableEnded) {
                proxyController.abort();
                nodeStream.destroy();
            }
            });

            nodeStream.pipe(res);
        } catch (err) {
            req.off("close", onClientClose);
            if (err.name === "AbortError") {
            if (!res.headersSent && !res.writableEnded) {
                return res.status(504).json({ error: "Upstream stream timed out." });
            }
            return;
            }
            console.error("GET /api/media/proxy error:", err.message);
            if (!res.headersSent && !res.writableEnded) {
            const status = err.statusCode === 400 ? 400 : 502;
            return res.status(status).json({ error: err.message || "Could not proxy stream." });
            }
        }
        });

        app.post("/api/media/resolve", mediaResolveRateLimiter, requireSessionUser, async (req, res) => {
        try {
            const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
            const check = await validateSafeExternalUrl(rawUrl);
            if (!check.ok) {
            return res.status(400).json({ error: check.error });
            }

            const result = await resolveExternalMediaStream(check.parsed.href);
            return res.json(result);
        } catch (err) {
            console.error("POST /api/media/resolve error:", err.message);
            if (err.statusCode === 400) {
            return res.status(400).json({ error: err.message });
            }
            const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
            if (isValidSafeHttpUrl(rawUrl)) {
            return res.json({ type: "iframe", embedUrl: rawUrl });
            }
            return res.status(500).json({ error: "Could not resolve media link." });
        }
        });

        // --- PRIVATE IN-APP DISCOVERY / SEARCH ENDPOINT ---
        function formatBrowseDuration(totalSeconds) {
        const secs = Math.floor(Number(totalSeconds) || 0);
        if (!Number.isFinite(secs) || secs <= 0) return "";
        const h = Math.floor(secs / 3600);
        const m = Math.floor((secs % 3600) / 60);
        const s = secs % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
        return `${m}:${String(s).padStart(2, "0")}`;
        }

        function decodeXmlEntities(str) {
        return String(str || "")
            .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
            .replace(/&amp;/gi, "&")
            .replace(/&lt;/gi, "<")
            .replace(/&gt;/gi, ">")
            .replace(/&quot;/gi, '"')
            .replace(/&#39;|&apos;/gi, "'")
            .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
            .trim();
        }

        function extractBalancedJsonFromText(text, startIdx) {
        const openCh = text[startIdx];
        const closeCh = openCh === "{" ? "}" : openCh === "[" ? "]" : "";
        if (!closeCh) return null;
        let depth = 0;
        let inStr = "";
        let escaped = false;
        const limit = Math.min(text.length, startIdx + 2500000);
        for (let i = startIdx; i < limit; i += 1) {
            const ch = text[i];
            if (inStr) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === inStr) inStr = "";
            continue;
            }
            if (ch === '"' || ch === "'") {
            inStr = ch;
            continue;
            }
            if (ch === openCh) depth += 1;
            else if (ch === closeCh) {
            depth -= 1;
            if (depth === 0) return text.slice(startIdx, i + 1);
            }
        }
        return null;
        }

        function extractYouTubeBrowseItems(html, maxItems = 20) {
        const markerRe = /(?:var\s+ytInitialData|window\["ytInitialData"\])\s*=\s*/;
        const match = markerRe.exec(html);
        if (!match) return [];
        const jsonStart = html.indexOf("{", match.index + match[0].length);
        if (jsonStart === -1) return [];
        const rawJson = extractBalancedJsonFromText(html, jsonStart);
        if (!rawJson) return [];
        let data;
        try {
            data = JSON.parse(rawJson);
        } catch {
            return [];
        }
        const items = [];
        const seen = new Set();
        const walk = (node, depth = 0) => {
            if (!node || depth > 28 || items.length >= maxItems) return;
            if (Array.isArray(node)) {
            for (const child of node) {
                walk(child, depth + 1);
                if (items.length >= maxItems) return;
            }
            return;
            }
            if (typeof node !== "object") return;
            const vr = node.videoRenderer;
            if (vr && typeof vr.videoId === "string" && /^[a-zA-Z0-9_-]{11}$/.test(vr.videoId)) {
            if (!seen.has(vr.videoId)) {
                seen.add(vr.videoId);
                const title =
                vr.title?.runs?.map((r) => r.text).join("") ||
                vr.title?.simpleText ||
                "YouTube Video";
                const author =
                vr.ownerText?.runs?.[0]?.text ||
                vr.longBylineText?.runs?.[0]?.text ||
                "YouTube";
                const duration = vr.lengthText?.simpleText || "";
                const views =
                vr.shortViewCountText?.simpleText ||
                vr.viewCountText?.simpleText ||
                vr.shortViewCountText?.runs?.map((r) => r.text).join("") ||
                vr.viewCountText?.runs?.map((r) => r.text).join("") ||
                "";
                const published = vr.publishedTimeText?.simpleText || "";
                const rawAvatar =
                vr.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails?.[0]?.url ||
                vr.avatar?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources?.[0]?.url ||
                "";
                const avatar = isValidSafeHttpUrl(rawAvatar) ? rawAvatar : "";
                const thumbs = Array.isArray(vr.thumbnail?.thumbnails) ? vr.thumbnail.thumbnails : [];
                const lastThumb = thumbs.length ? thumbs[thumbs.length - 1]?.url : "";
                const thumbnail = isValidSafeHttpUrl(lastThumb)
                ? lastThumb
                : `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`;
                items.push({
                id: vr.videoId,
                title: String(title).trim().slice(0, 120),
                author: String(author).trim().slice(0, 80),
                duration: String(duration).trim().slice(0, 20),
                views: String(views).trim().slice(0, 40),
                published: String(published).trim().slice(0, 40),
                avatar,
                thumbnail,
                url: `https://www.youtube.com/watch?v=${vr.videoId}`,
                });
            }
            return;
            }
            for (const key of Object.keys(node)) {
            walk(node[key], depth + 1);
            if (items.length >= maxItems) return;
            }
        };
        walk(data, 0);
        return items;
        }

        function extractSoundCloudBrowseItems(html, maxItems = 20) {
        const items = [];
        const seen = new Set();
        const pushTrack = (track) => {
            if (!track || items.length >= maxItems) return;
            const rawUrl = String(track.permalink_url || "").trim();
            if (!isValidSafeHttpUrl(rawUrl)) return;
            try {
            const parsed = new URL(rawUrl);
            if (parsed.hostname !== "soundcloud.com" && !parsed.hostname.endsWith(".soundcloud.com")) return;
            const segs = parsed.pathname.split("/").filter(Boolean);
            if (segs.length < 2) return;
            const cleanUrl = `https://soundcloud.com/${segs.join("/")}`;
            if (seen.has(cleanUrl)) return;
            seen.add(cleanUrl);
            const art = String(track.artwork_url || track.user?.avatar_url || "")
                .replace("-large.", "-t300x300.");
            items.push({
                id: String(track.id || cleanUrl),
                title: String(track.title || segs[segs.length - 1]).trim().slice(0, 120),
                author: String(track.user?.username || segs[0] || "SoundCloud").trim().slice(0, 80),
                duration: formatBrowseDuration((Number(track.duration) || 0) / 1000),
                thumbnail: isValidSafeHttpUrl(art) ? art : "",
                url: cleanUrl,
            });
            } catch {}
        };

        const hydMarker = /window\.__sc_hydration\s*=\s*/.exec(html);
        if (hydMarker) {
            const arrStart = html.indexOf("[", hydMarker.index + hydMarker[0].length);
            const rawJson = arrStart !== -1 ? extractBalancedJsonFromText(html, arrStart) : null;
            if (rawJson) {
            try {
                const parsed = JSON.parse(rawJson);
                const walk = (node, depth = 0) => {
                if (!node || depth > 14 || items.length >= maxItems) return;
                if (Array.isArray(node)) {
                    for (const child of node) {
                    walk(child, depth + 1);
                    if (items.length >= maxItems) return;
                    }
                    return;
                }
                if (typeof node !== "object") return;
                if ((node.kind === "track" || node.permalink_url) && node.title) {
                    pushTrack(node);
                }
                for (const key of Object.keys(node)) {
                    walk(node[key], depth + 1);
                    if (items.length >= maxItems) return;
                }
                };
                walk(parsed, 0);
            } catch {}
            }
        }

        if (items.length === 0) {
            const linkRe = /<h2[^>]*>\s*<a[^>]*href="(\/[^/"'?#]+\/[^/"'?#]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/gi;
            let m;
            while ((m = linkRe.exec(html)) !== null && items.length < maxItems) {
            const rel = m[1];
            if (/^\/(?:search|discover|charts|tags|pages|people|you|upload|settings)\b/i.test(rel)) continue;
            const cleanUrl = `https://soundcloud.com${rel}`;
            if (seen.has(cleanUrl)) continue;
            seen.add(cleanUrl);
            const artist = rel.split("/").filter(Boolean)[0] || "SoundCloud";
            items.push({
                id: cleanUrl,
                title: decodeXmlEntities(m[2].replace(/<[^>]+>/g, "")).slice(0, 120) || rel,
                author: artist.replace(/[-_]+/g, " ").slice(0, 80),
                duration: "",
                thumbnail: "",
                url: cleanUrl,
            });
            }
        }
        return items;
        }

        function extractVimeoRssItems(xml, maxItems = 20) {
        const items = [];
        const seen = new Set();
        const blockRe = /<item>([\s\S]*?)<\/item>/gi;
        let m;
        while ((m = blockRe.exec(xml)) !== null && items.length < maxItems) {
            const block = m[1];
            const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/i);
            const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
            const authorMatch = block.match(/<dc:creator>([\s\S]*?)<\/dc:creator>/i);
            const thumbMatch = block.match(/<media:thumbnail[^>]*url="([^"]+)"/i);
            const durMatch = block.match(/<media:content[^>]*duration="(\d+)"/i);
            const rawUrl = decodeXmlEntities(linkMatch?.[1] || "");
            const idMatch = rawUrl.match(/vimeo\.com\/(?:.*\/)?(\d+)/i);
            if (!idMatch) continue;
            const id = idMatch[1];
            if (seen.has(id)) continue;
            seen.add(id);
            const thumb = decodeXmlEntities(thumbMatch?.[1] || "");
            items.push({
            id,
            title: decodeXmlEntities(titleMatch?.[1] || `Vimeo Video ${id}`).slice(0, 120),
            author: decodeXmlEntities(authorMatch?.[1] || "Vimeo").slice(0, 80),
            duration: durMatch?.[1] ? formatBrowseDuration(durMatch[1]) : "",
            thumbnail: isValidSafeHttpUrl(thumb) ? thumb : "",
            url: `https://vimeo.com/${id}`,
            });
        }
        return items;
        }

        async function enrichSoundCloudThumbnails(items, limit = 10) {
        const targets = items
            .map((item, idx) => ({ item, idx }))
            .filter(({ item }) => !item.thumbnail && item.url)
            .slice(0, limit);
        if (targets.length === 0) return items;
        await Promise.allSettled(
            targets.map(async ({ item }) => {
            try {
                const oembedUrl = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(item.url)}`;
                const { response } = await fetchWithSafeRedirects(oembedUrl, {
                headers: { "User-Agent": MEDIA_BROWSER_USER_AGENT, Accept: "application/json" },
                timeoutMs: 3500,
                });
                if (!response.ok) return;
                const data = await response.json().catch(() => null);
                if (!data) return;
                if (isValidSafeHttpUrl(data.thumbnail_url)) {
                item.thumbnail = data.thumbnail_url;
                }
                if (typeof data.author_name === "string" && data.author_name.trim()) {
                item.author = data.author_name.trim().slice(0, 80);
                }
            } catch {}
            })
        );
        return items;
        }

        function extractDailymotionRssItems(xml, maxItems = 20) {
        const items = [];
        const seen = new Set();
        const blockRe = /<item>([\s\S]*?)<\/item>/gi;
        let m;
        while ((m = blockRe.exec(xml)) !== null && items.length < maxItems) {
            const block = m[1];
            const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/i);
            const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
            const authorMatch = block.match(/<dm:author>([\s\S]*?)<\/dm:author>|<dc:creator>([\s\S]*?)<\/dc:creator>/i);
            const thumbMatch = block.match(/<media:thumbnail[^>]*url="([^"]+)"/i);
            const durMatch = block.match(/<media:content[^>]*duration="(\d+)"/i);
            const rawUrl = decodeXmlEntities(linkMatch?.[1] || "");
            const idMatch = rawUrl.match(/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-zA-Z0-9]+)/i);
            if (!idMatch) continue;
            const id = idMatch[1];
            if (seen.has(id)) continue;
            seen.add(id);
            const thumb = decodeXmlEntities(thumbMatch?.[1] || "");
            items.push({
            id,
            title: decodeXmlEntities(titleMatch?.[1] || `Dailymotion Video ${id}`).slice(0, 120),
            author: decodeXmlEntities(authorMatch?.[1] || authorMatch?.[2] || "Dailymotion").slice(0, 80),
            duration: durMatch?.[1] ? formatBrowseDuration(durMatch[1]) : "",
            thumbnail: isValidSafeHttpUrl(thumb) ? thumb : "",
            url: `https://www.dailymotion.com/video/${id}`,
            });
        }
        return items;
        }

        async function fetchTwitchChannelCard(slug) {
        const cleanSlug = String(slug || "").trim();
        if (!/^[a-zA-Z0-9_]{2,25}$/.test(cleanSlug)) return null;
        const card = {
            id: `tw_${cleanSlug.toLowerCase()}`,
            title: cleanSlug,
            author: "Twitch Channel",
            duration: "LIVE",
            thumbnail: "",
            url: `https://www.twitch.tv/${encodeURIComponent(cleanSlug)}`,
        };
        try {
            const { response } = await fetchWithSafeRedirects(card.url, {
            headers: {
                "User-Agent": MEDIA_BROWSER_USER_AGENT,
                Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
            },
            timeoutMs: 4000,
            });
            if (response.ok) {
            const html = await response.text();
            const ogTitle = extractMetaContent(html, "property", "og:title");
            const ogImg = extractMetaContent(html, "property", "og:image");
            if (ogTitle) {
                card.title = ogTitle.replace(/\s*-\s*Twitch\s*$/i, "").trim().slice(0, 120) || cleanSlug;
            }
            if (isValidSafeHttpUrl(ogImg)) {
                card.thumbnail = ogImg;
            }
            }
        } catch {}
        return card;
        }

        app.get("/api/apps/browse", appsBrowseRateLimiter, requireSessionUser, async (req, res) => {
        const rawApp = String(req.query?.app || "").trim().toLowerCase();
        const q = String(req.query?.q || "").trim().slice(0, 120);
        const category = String(req.query?.category || "").trim().slice(0, 60);
        const ALLOWED_APPS = new Set([
            "youtube",
            "soundcloud",
            "vimeo",
            "dailymotion",
            "twitch",
            "drive",
            "archive",
            "audius",
            "mixcloud",
        ]);
        if (!ALLOWED_APPS.has(rawApp)) {
            return res.status(400).json({ error: "Unsupported app." });
        }

        const effectiveQuery = q || (category && !/^(all|trending|top live|featured|staff picks)$/i.test(category) ? category : "");

        const browserHeaders = {
            "User-Agent": MEDIA_BROWSER_USER_AGENT,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        };

        try {
            if (rawApp === "youtube") {
            const target = `https://www.youtube.com/results?search_query=${encodeURIComponent(
                effectiveQuery || "trending music videos"
            )}`;
            const { response } = await fetchWithSafeRedirects(target, {
                headers: browserHeaders,
                timeoutMs: 10000,
            });
            if (!response.ok) {
                return res.json({ app: rawApp, query: q, items: [], hint: "YouTube search is temporarily unavailable." });
            }
            const html = await response.text();
            const items = extractYouTubeBrowseItems(html, 20);
            return res.json({
                app: rawApp,
                query: q,
                items,
                hint: items.length ? "" : "No YouTube videos found for that query.",
            });
            }

            if (rawApp === "dailymotion") {
            let items = [];
            try {
                const target = effectiveQuery
                ? `https://api.dailymotion.com/videos?fields=id,title,owner.screenname,thumbnail_240_url,duration,url&limit=20&search=${encodeURIComponent(effectiveQuery)}`
                : "https://api.dailymotion.com/videos?fields=id,title,owner.screenname,thumbnail_240_url,duration,url&limit=20&sort=trending";
                const { response } = await fetchWithSafeRedirects(target, {
                headers: { "User-Agent": MEDIA_BROWSER_USER_AGENT, Accept: "application/json" },
                timeoutMs: 8000,
                });
                if (response.ok) {
                const data = await response.json().catch(() => ({}));
                const list = Array.isArray(data?.list) ? data.list : [];
                items = list
                    .map((v) => ({
                    id: String(v?.id || ""),
                    title: String(v?.title || "Dailymotion Video").slice(0, 120),
                    author: String(v?.["owner.screenname"] || "Dailymotion").slice(0, 80),
                    duration: formatBrowseDuration(v?.duration),
                    thumbnail: isValidSafeHttpUrl(v?.thumbnail_240_url) ? v.thumbnail_240_url : "",
                    url: isValidSafeHttpUrl(v?.url) ? v.url : `https://www.dailymotion.com/video/${v?.id}`,
                    }))
                    .filter((it) => it.id && isValidSafeHttpUrl(it.url));
                }
            } catch {}

            if (items.length === 0) {
                try {
                const rssUrl = effectiveQuery
                    ? `https://www.dailymotion.com/rss/search/${encodeURIComponent(effectiveQuery)}`
                    : "https://www.dailymotion.com/rss";
                const { response } = await fetchWithSafeRedirects(rssUrl, {
                    headers: browserHeaders,
                    timeoutMs: 7000,
                });
                if (response.ok) {
                    items = extractDailymotionRssItems(await response.text(), 20);
                }
                } catch {}
            }

            return res.json({
                app: rawApp,
                query: q,
                items,
                hint: items.length
                ? ""
                : "Dailymotion could not be reached from this network. Try pasting a Dailymotion link in the top bar.",
            });
            }

            if (rawApp === "vimeo") {
            let items = [];
            let fallbackUsed = false;
            if (effectiveQuery) {
                try {
                const { response } = await fetchWithSafeRedirects(
                    `https://vimeo.com/search?q=${encodeURIComponent(effectiveQuery)}`,
                    { headers: browserHeaders, timeoutMs: 8000 }
                );
                if (response.ok) {
                    const html = await response.text();
                    const seen = new Set();
                    const clipRe = /"uri"\s*:\s*"\/videos\/(\d+)"[^{}]{0,600}?"name"\s*:\s*"([^"]{1,160})"/g;
                    let m;
                    while ((m = clipRe.exec(html)) !== null && items.length < 20) {
                    const id = m[1];
                    if (seen.has(id)) continue;
                    seen.add(id);
                    items.push({
                        id,
                        title: m[2].replace(/\\"/g, '"').slice(0, 120),
                        author: "Vimeo",
                        duration: "",
                        thumbnail: "",
                        url: `https://vimeo.com/${id}`,
                    });
                    }
                }
                } catch {}
            }

            if (items.length === 0) {
                try {
                const { response } = await fetchWithSafeRedirects(
                    "https://vimeo.com/channels/staffpicks/videos/rss",
                    { headers: browserHeaders, timeoutMs: 9000 }
                );
                if (response.ok) {
                    const staffItems = extractVimeoRssItems(await response.text(), 20);
                    if (effectiveQuery) {
                    const ql = effectiveQuery.toLowerCase();
                    const filtered = staffItems.filter(
                        (it) =>
                        it.title.toLowerCase().includes(ql) ||
                        it.author.toLowerCase().includes(ql)
                    );
                    items = filtered.length > 0 ? filtered : staffItems;
                    fallbackUsed = filtered.length === 0;
                    } else {
                    items = staffItems;
                    }
                }
                } catch {}
            }

            return res.json({
                app: rawApp,
                query: q,
                items,
                hint: items.length === 0
                ? "Vimeo is temporarily unavailable."
                : fallbackUsed
                ? `Showing Vimeo Staff Picks (anonymous search unavailable for "${effectiveQuery}").`
                : "",
            });
            }

            if (rawApp === "soundcloud") {
            const scQuery = effectiveQuery || "popular music";
            const target = `https://soundcloud.com/search/sounds?q=${encodeURIComponent(scQuery)}`;
            const { response } = await fetchWithSafeRedirects(target, {
                headers: browserHeaders,
                timeoutMs: 10000,
            });
            if (!response.ok) {
                return res.json({
                app: rawApp,
                query: q,
                items: [],
                hint: "SoundCloud browse is temporarily unavailable.",
                });
            }
            const html = await response.text();
            const items = extractSoundCloudBrowseItems(html, 16);
            await enrichSoundCloudThumbnails(items, 10);
            if (category && category.toLowerCase() !== "all") {
                items.forEach((it) => { if (!it.genre) it.genre = category; });
            }
            return res.json({
                app: rawApp,
                query: q,
                items,
                hint: items.length
                ? ""
                : "No public SoundCloud tracks returned for that search. Try another query.",
            });
            }

            if (rawApp === "twitch") {
            const items = [];
            const channelSlug = q
                .replace(/^https?:\/\/(?:www\.)?twitch\.tv\//i, "")
                .replace(/[/?#].*$/, "")
                .trim();

            if (process.env.TWITCH_CLIENT_ID && process.env.TWITCH_ACCESS_TOKEN) {
                try {
                const helixUrl = effectiveQuery
                    ? `https://api.twitch.tv/helix/search/channels?query=${encodeURIComponent(effectiveQuery)}&first=15`
                    : "https://api.twitch.tv/helix/streams?first=15";
                const { response } = await fetchWithSafeRedirects(helixUrl, {
                    headers: {
                    "Client-ID": process.env.TWITCH_CLIENT_ID,
                    Authorization: `Bearer ${process.env.TWITCH_ACCESS_TOKEN}`,
                    Accept: "application/json",
                    },
                    timeoutMs: 8000,
                });
                if (response.ok) {
                    const data = await response.json().catch(() => ({}));
                    const list = Array.isArray(data?.data) ? data.data : [];
                    for (const entry of list) {
                    const login = String(entry?.broadcaster_login || entry?.user_login || "").trim();
                    if (!login) continue;
                    const rawThumb = String(entry?.thumbnail_url || "")
                        .replace("{width}", "320")
                        .replace("{height}", "180");
                    items.push({
                        id: String(entry?.id || login),
                        title: String(entry?.title || entry?.display_name || entry?.user_name || login).slice(0, 120),
                        author: String(entry?.display_name || entry?.user_name || login).slice(0, 80),
                        duration: entry?.is_live || entry?.type === "live" ? "LIVE" : "",
                        category: String(entry?.game_name || category || "").slice(0, 40),
                        viewers: typeof entry?.viewer_count === "number" ? entry.viewer_count : undefined,
                        thumbnail: isValidSafeHttpUrl(rawThumb) ? rawThumb : "",
                        url: `https://www.twitch.tv/${encodeURIComponent(login)}`,
                    });
                    }
                }
                } catch {}
            }

            if (items.length === 0) {
                const twitchCatMap = {
                "top live": ["shroud", "riotgames", "summit1g", "nasa", "pokimane", "lofi_girl"],
                "just chatting": ["hasanabi", "pokimane", "nmplol", "ironmouse"],
                "valorant": ["tenz", "tarik", "valorant", "shroud"],
                "gta v": ["summit1g", "lord_kebun", "buddha", "fuslie"],
                "minecraft": ["tubbo", "philza", "purpled", "tommyinnit"],
                "music": ["monstercat", "lofi_girl", "chilledcow", "insomniac"],
                };
                const catKey = category.toLowerCase();
                const slugs = channelSlug && /^[a-zA-Z0-9_]{2,25}$/.test(channelSlug)
                ? [channelSlug]
                : twitchCatMap[catKey] || twitchCatMap["top live"];
                const cards = await Promise.allSettled(slugs.map((s) => fetchTwitchChannelCard(s)));
                for (const r of cards) {
                if (r.status === "fulfilled" && r.value) {
                    r.value.category = category && !/^top live$/i.test(category) ? category : "Live";
                    items.push(r.value);
                }
                }
            }

            return res.json({
                app: rawApp,
                query: q,
                items,
                hint: q ? "" : "Type any Twitch channel name above to load it directly.",
            });
            }

            if (rawApp === "archive") {
            const archiveCatQueries = {
                "feature films": 'subject:"feature_films"',
                "sci-fi": 'subject:"sci-fi" OR title:"sci-fi" OR subject:"science fiction"',
                "cartoons & anime": 'subject:"animation" OR subject:"cartoons" OR subject:"anime"',
                "comedy": 'subject:"comedy"',
                "documentaries": 'subject:"documentary"',
                "concerts": 'subject:"concert" OR collection:"etree"',
            };
            const clauses = ["mediatype:movies", "format:MPEG4"];
            const catClause = archiveCatQueries[category.toLowerCase()];
            if (q) {
                const safeQ = q.replace(/["\\]/g, " ").trim();
                if (safeQ) clauses.push(`(title:("${safeQ}") OR description:("${safeQ}") OR creator:("${safeQ}"))`);
            } else if (catClause) {
                clauses.push(`(${catClause})`);
            } else {
                clauses.push(`(${archiveCatQueries["feature films"]})`);
            }
            const queryStr = clauses.join(" AND ");
            const sortClause = q ? "downloads desc" : "downloads desc";
            const apiUrl =
                `https://archive.org/advancedsearch.php?q=${encodeURIComponent(queryStr)}` +
                `&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=year&fl[]=runtime` +
                `&sort[]=${encodeURIComponent(sortClause)}&rows=20&output=json`;
            const { response } = await fetchWithSafeRedirects(apiUrl, {
                headers: { "User-Agent": MEDIA_BROWSER_USER_AGENT, Accept: "application/json" },
                timeoutMs: 10000,
            });
            if (!response.ok) {
                return res.json({ app: rawApp, query: q, items: [], hint: "Internet Archive is temporarily unavailable." });
            }
            const data = await response.json().catch(() => ({}));
            const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
            const items = docs
                .filter((d) => d?.identifier && /^[a-zA-Z0-9._-]+$/.test(String(d.identifier)))
                .map((d) => {
                const id = String(d.identifier);
                const creator = Array.isArray(d.creator) ? d.creator[0] : d.creator;
                return {
                    id,
                    title: String(d.title || id).trim().slice(0, 120),
                    author: String(creator || "Internet Archive").trim().slice(0, 80),
                    duration: String(d.runtime || "").trim().slice(0, 20),
                    year: d.year ? String(d.year).slice(0, 10) : "",
                    thumbnail: `https://archive.org/services/img/${encodeURIComponent(id)}`,
                    url: `https://archive.org/details/${encodeURIComponent(id)}`,
                };
                });
            return res.json({
                app: rawApp,
                query: q,
                items,
                hint: items.length ? "" : "No Internet Archive movies found for that query.",
            });
            }

            if (rawApp === "audius") {
            let apiUrl;
            if (q) {
                apiUrl = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&limit=24`;
            } else if (category && !/^trending$/i.test(category)) {
                apiUrl = `https://api.audius.co/v1/tracks/trending?genre=${encodeURIComponent(category)}&limit=24`;
            } else {
                apiUrl = "https://api.audius.co/v1/tracks/trending?limit=24";
            }
            const { response } = await fetchWithSafeRedirects(apiUrl, {
                headers: { "User-Agent": MEDIA_BROWSER_USER_AGENT, Accept: "application/json" },
                timeoutMs: 9000,
            });
            if (!response.ok) {
                return res.json({ app: rawApp, query: q, items: [], hint: "Audius API is temporarily unavailable." });
            }
            const data = await response.json().catch(() => ({}));
            const list = Array.isArray(data?.data) ? data.data : [];
            const items = list
                .filter((t) => t?.id && t?.title)
                .map((t) => {
                const art = t.artwork?.["480x480"] || t.artwork?.["150x150"] || "";
                return {
                    id: String(t.id),
                    title: String(t.title).trim().slice(0, 120),
                    author: String(t.user?.name || t.user?.handle || "Audius Artist").trim().slice(0, 80),
                    genre: String(t.genre || "").trim().slice(0, 40),
                    duration: formatBrowseDuration(t.duration),
                    thumbnail: isValidSafeHttpUrl(art) ? art : "",
                    url: `https://api.audius.co/v1/tracks/${encodeURIComponent(String(t.id))}/stream`,
                };
                });
            return res.json({
                app: rawApp,
                query: q,
                items,
                hint: items.length ? "" : "No Audius tracks found.",
            });
            }

            if (rawApp === "mixcloud") {
            const mcQuery = effectiveQuery || "lofi";
            const apiUrl = `https://api.mixcloud.com/search/?q=${encodeURIComponent(mcQuery)}&type=cloudcast&limit=20`;
            const { response } = await fetchWithSafeRedirects(apiUrl, {
                headers: { "User-Agent": MEDIA_BROWSER_USER_AGENT, Accept: "application/json" },
                timeoutMs: 9000,
            });
            if (!response.ok) {
                return res.json({ app: rawApp, query: q, items: [], hint: "Mixcloud API is temporarily unavailable." });
            }
            const data = await response.json().catch(() => ({}));
            const list = Array.isArray(data?.data) ? data.data : [];
            const items = list
                .filter((c) => c?.url && isValidSafeHttpUrl(c.url))
                .map((c) => {
                const pic = c.pictures?.large || c.pictures?.extra_large || c.pictures?.medium || "";
                const tags = Array.isArray(c.tags)
                    ? c.tags.slice(0, 3).map((t) => String(t?.name || "").trim()).filter(Boolean)
                    : [];
                return {
                    id: String(c.key || c.url),
                    title: String(c.name || "Mixcloud Set").trim().slice(0, 120),
                    author: String(c.user?.name || c.user?.username || "Mixcloud DJ").trim().slice(0, 80),
                    duration: formatBrowseDuration(c.audio_length),
                    tags,
                    thumbnail: isValidSafeHttpUrl(pic) ? pic : "",
                    url: String(c.url),
                };
                });
            return res.json({
                app: rawApp,
                query: q,
                items,
                hint: items.length ? "" : "No Mixcloud mixes found.",
            });
            }

            if (rawApp === "drive") {
            return res.json({
                app: rawApp,
                query: q,
                items: [],
                hint: "Paste a shared Google Drive video link or file ID above (set sharing to 'Anyone with the link').",
            });
            }

            return res.json({ app: rawApp, query: q, items: [], hint: "" });
        } catch (err) {
            console.error("GET /api/apps/browse error:", err.message);
            return res.json({
            app: rawApp,
            query: q,
            items: [],
            hint: "Could not load browse results right now.",
            });
        }
        });

        // --- GIF SEARCH ENDPOINT ---
        app.get("/api/gifs", gifsRateLimiter, async (req, res) => {
        try {
            const q = String(req.query.q || "").trim();
            const giphyKey = process.env.GIPHY_API_KEY?.trim();
            const klipyKey = process.env.KLIPY_API_KEY?.trim();

            if (klipyKey) {
            const endpoint = q
                ? `https://api.klipy.com/api/v1/${encodeURIComponent(klipyKey)}/gifs/search?q=${encodeURIComponent(q)}&per_page=18`
                : `https://api.klipy.com/api/v1/${encodeURIComponent(klipyKey)}/gifs/trending?per_page=18`;
            const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000) });
            if (!response.ok) {
                return res.status(502).json({ error: `Klipy GIF API returned ${response.status}.` });
            }
            const data = await response.json();
            const items = data?.data?.data || data?.results || [];
            const results = items
                .map((item) => {
                const preview = item.file?.sm?.gif?.url || item.file?.xs?.gif?.url || item.file?.md?.gif?.url;
                const url = item.file?.md?.gif?.url || item.file?.hd?.gif?.url || preview;
                return {
                    id: String(item.id || item.slug || Math.random()),
                    title: item.title || "GIF",
                    preview,
                    url,
                };
                })
                .filter((item) => isValidSafeHttpUrl(item.preview) && isValidSafeHttpUrl(item.url));
            return res.json(results);
            }

            if (giphyKey) {
            const endpoint = q
                ? `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(giphyKey)}&q=${encodeURIComponent(q)}&limit=18&rating=pg-13`
                : `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(giphyKey)}&limit=18&rating=pg-13`;
            const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000) });
            if (!response.ok) {
                return res.status(502).json({ error: `Giphy GIF API returned ${response.status}.` });
            }
            const data = await response.json();
            const results = (data.data || [])
                .map((item) => ({
                id: item.id,
                title: item.title || "GIF",
                preview: item.images?.fixed_width_small?.url || item.images?.fixed_width?.url,
                url: item.images?.fixed_width?.url || item.images?.original?.url,
                }))
                .filter((item) => isValidSafeHttpUrl(item.preview) && isValidSafeHttpUrl(item.url));
            return res.json(results);
            }

            return res.status(503).json({
            error: "GIF service requires GIPHY_API_KEY or KLIPY_API_KEY in backend/.env (Tenor API v1 was discontinued).",
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.use("/api", (_req, res) => {
        res.status(404).json({ error: "API endpoint not found." });
        });

        app.use("/auth", (_req, res) => {
        res.status(404).json({ error: "Auth endpoint not found." });
        });

        app.use("/socket.io", (_req, res) => {
        res.status(404).end();
        });

        app.use(["/css", "/js", "/img", "/fonts", "/assets", "/downloads"], (_req, res) => {
        res.status(404).send("Asset not found.");
        });

        app.get("/{*splat}", (req, res) => {
        const reqPath = String(req.path || "");
        const ext = path.extname(reqPath).toLowerCase();
        const hasDotSegment = reqPath.split("/").some((seg) => seg.startsWith(".") && seg.length > 1);
        if ((ext && ext !== ".html") || hasDotSegment) {
            return res.status(404).send("File not found.");
        }
        res.setHeader("Cache-Control", "no-cache");
        res.sendFile(spaEntryPath);
        });

        process.on("unhandledRejection", (reason) => {
            console.error("Unhandled promise rejection:", reason instanceof Error ? reason.message : reason);
        });

        connectDB()
        .then(() => {
            server.listen(PORT, () => {
            console.log(`Jamming server running at http://localhost:${PORT}`);
            });
            server.on("error", (error) => {
            if (error?.code === "EADDRINUSE") {
                console.error(`Port ${PORT} is already in use.`);
            } else {
                console.error("Server listen error:", error.message);
            }
            process.exitCode = 1;
            });
        })
        .catch((error) => {
            console.error("MongoDB connection error:", error.message);
            process.exitCode = 1;
        });