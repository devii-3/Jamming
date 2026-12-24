        import dotenv from "dotenv";
        import crypto from "crypto";
        import dns from "dns/promises";
        import { Readable } from "stream";
        import express from "express";
        import http from "http";
        import path from "path";
        import fs from "fs";
        import { fileURLToPath } from "url";
        import cors from "cors";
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

        const __filename = fileURLToPath(import.meta.url);
        const __dirname = path.dirname(__filename);

        dotenv.config({ path: path.resolve(__dirname, "../.env") });

        const app = express();
        app.set("trust proxy", 1);
        const server = http.createServer(app);
        const ALLOWED_CORS_ORIGINS = new Set(
        [
            process.env.RENDER_EXTERNAL_URL ||
            process.env.BASE_URL ||
            process.env.CLIENT_URL ||
            process.env.APP_URL ||
            "",
            "https://jamming-lsy7.onrender.com",
            "http://localhost:3000",
            "http://127.0.0.1:3000",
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

        function isAllowedCorsOrigin(origin, callback) {
        if (!origin) return callback(null, true);
        try {
            if (ALLOWED_CORS_ORIGINS.has(new URL(origin).origin)) {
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

        const VALID_PRESENCE_VALUES = new Set(["online", "idle", "dnd", "invisible"]);

        function formatPublicProfileResponse(user) {
        return {
            userId: user.userId,
            fullName: user.fullName || "Jammer",
            profilePic: user.profilePic || "img/dev.jpg",
            bannerUrl: user.bannerUrl || "",
            username: user.username || "",
            pronouns: user.pronouns || "",
            country: user.country || "",
            status: user.status || "",
            presence: VALID_PRESENCE_VALUES.has(user.presence) ? user.presence : "online",
            website: user.website || "",
            favoriteGenre: user.favoriteGenre || "",
            bio: user.bio || "",
            spotifyConnected: Boolean(user.spotifyRefreshToken || user.spotifyAccessToken),
            createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
        };
        }

        function formatUserResponse(user) {
        return {
            ...formatPublicProfileResponse(user),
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

        const PORT = process.env.PORT || 3000;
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

        const EPHEMERAL_DEV_SESSION_SECRET = crypto.randomBytes(32).toString("hex");
        const EPHEMERAL_DEV_SPOTIFY_SECRET = crypto.randomBytes(32).toString("hex");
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
                "[security] SESSION_SECRET is not set; using an ephemeral dev secret for this process."
            );
        }
        return EPHEMERAL_DEV_SESSION_SECRET;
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
        const [payload, sig] = rawToken.split(".");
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
            if (!parsed?.userId || !parsed?.ts) return "";
            if (Date.now() - Number(parsed.ts) > 30 * 24 * 60 * 60 * 1000) return "";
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

        function setJammingSessionCookie(req, res, userId) {
        const token = signSessionCookieToken(userId);
        if (!token || !res?.cookie) return;
        const forwardedProto = String(req?.headers?.["x-forwarded-proto"] || "")
            .split(",")[0]
            .trim()
            .toLowerCase();
        const isHttps = Boolean(req?.secure || forwardedProto === "https");
        res.cookie(JAMMING_SESSION_COOKIE, token, {
            httpOnly: true,
            sameSite: "lax",
            secure: isHttps,
            path: "/",
            maxAge: 30 * 24 * 60 * 60 * 1000,
        });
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

        function collectStreamCandidatesFromText(rawText, pageUrl, addCandidate, baseBonus = 0, b64Depth = 0) {
        const scanText = decodeEscapedUrlText(String(rawText || "").slice(0, 1500000));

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
                b64Depth + 1
                );
            } else if (/aHR0c|[A-Za-z0-9+/]{32,}/.test(decodedText) && b64Depth === 0) {
                collectStreamCandidatesFromText(
                decodedText,
                pageUrl,
                addCandidate,
                baseBonus + bonusOffset,
                b64Depth + 1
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

        function extractBestStreamFromHtml(html, pageUrl) {
        if (!html || typeof html !== "string") return null;
        const bestByUrl = new Map();
        const addCandidate = (rawVal, bonus, extType = "") => {
            const candidate = resolveSafeStreamCandidate(rawVal, pageUrl, extType);
            if (!candidate) return;
            const score = scoreStreamCandidate(candidate, bonus);
            const prev = bestByUrl.get(candidate.url);
            if (!prev || score > prev.score) {
            bestByUrl.set(candidate.url, { ...candidate, score });
            }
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
            for (const attr of ["src", "data-src", "data-hls", "data-stream", "data-file"]) {
            const val = extractAttrFromTag(tag, attr);
            if (val) addCandidate(val, 250, inferredMime);
            }
        }

        // 2. OpenGraph video meta tags
        for (const metaKey of ["og:video:secure_url", "og:video:url", "og:video"]) {
            const metaVal = extractMetaContent(html, "property", metaKey);
            if (metaVal) addCandidate(metaVal, 220);
        }

        // 3. Inline scripts, JW Player configs, escaped URLs, Base64 payloads
        collectStreamCandidatesFromText(html, pageUrl, addCandidate, 0, 0);

        let best = null;
        for (const entry of bestByUrl.values()) {
            if (!best || entry.score > best.score) {
            best = entry;
            }
        }
        return best ? { type: best.type, streamUrl: best.url } : null;
        }

        function extractNestedIframeCandidates(html, pageUrl) {
        if (!html || typeof html !== "string") return [];
        const scored = new Map();
        const addIframeUrl = (rawSrc, baseScore = 0) => {
            if (!rawSrc || typeof rawSrc !== "string") return;
            const cleaned = decodeEscapedUrlText(rawSrc)
            .trim()
            .replace(/^["'`]+|["'`\\]+$/g, "");
            if (!cleaned || cleaned === "about:blank" || /^(?:javascript|data):/i.test(cleaned)) return;
            let resolved;
            try {
            resolved = new URL(cleaned, pageUrl);
            } catch {
            return;
            }
            if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
            if (resolved.href === pageUrl || isBlockedMediaHostOrIp(resolved.hostname)) return;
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

        for (const searchHtml of [html, decodeEscapedUrlText(html)]) {
            const iframeTags = searchHtml.match(/<iframe\b[^>]*>/gi) || [];
            for (const tag of iframeTags) {
            const rawSrc = extractAttrFromTag(tag, "src") || extractAttrFromTag(tag, "data-src");
            if (!rawSrc) continue;
            let bonus = 20;
            if (/allowfullscreen/i.test(tag)) bonus += 20;
            if (/(?:player|embed|video|stream|watch)/i.test(tag)) bonus += 30;
            addIframeUrl(rawSrc, bonus);
            }
        }

        const twitterPlayer = extractMetaContent(html, "name", "twitter:player");
        if (twitterPlayer) addIframeUrl(twitterPlayer, 40);

        return Array.from(scored.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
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
                return line.replace(/URI=(["'])([^"']+)\1/gi, (fullMatch, quote, uriVal) => {
                try {
                    const abs = new URL(uriVal.trim(), baseUrl);
                    if (!isValidSafeHttpUrl(abs.href) || isBlockedMediaHostOrIp(abs.hostname)) return fullMatch;
                    return `URI=${quote}${buildMediaProxyPath(abs.href, refererUrl, queryUserId, true)}${quote}`;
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

        async function resolveExternalMediaStream(targetUrl) {
        const directKind = getDirectStreamKindFromUrl(targetUrl);
        if (directKind) {
            return { type: directKind, streamUrl: targetUrl, headers: {} };
        }

        const basePageHeaders = {
            "User-Agent": MEDIA_BROWSER_USER_AGENT,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        };

        const resolveController = new AbortController();
        const resolveTimer = setTimeout(() => resolveController.abort(), 20000);
        const visitedUrls = new Set();
        let iframeFetches = 0;
        const MAX_IFRAME_DEPTH = 2;
        const MAX_IFRAME_FETCHES = 6;

        async function scanPageAndNestedIframes(pageUrl, refererUrl, depth) {
            if (visitedUrls.has(pageUrl)) return null;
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
            return {
                type: redirectedDirectKind,
                streamUrl: finalUrl,
                ...(depth === 0 ? { headers: {} } : { referer: refererUrl }),
            };
            }

            const contentType = (response.headers.get("content-type") || "").toLowerCase();
            if (contentType.includes("mpegurl")) {
            return { type: "hls", streamUrl: finalUrl, referer: refererUrl };
            }
            if (contentType.startsWith("video/")) {
            return { type: "video", streamUrl: finalUrl, referer: refererUrl };
            }
            if (!response.ok) {
            return null;
            }

            const html = await response.text();
            const directMatch = extractBestStreamFromHtml(html, finalUrl);
            if (directMatch) {
            return {
                type: directMatch.type,
                streamUrl: directMatch.streamUrl,
                referer: finalUrl || pageUrl,
            };
            }

            if (depth >= MAX_IFRAME_DEPTH) return null;

            const nestedIframes = extractNestedIframeCandidates(html, finalUrl);
            for (const iframeUrl of nestedIframes) {
            if (iframeFetches >= MAX_IFRAME_FETCHES) break;
            if (visitedUrls.has(iframeUrl)) continue;
            iframeFetches += 1;
            try {
                const nestedFound = await scanPageAndNestedIframes(
                iframeUrl,
                finalUrl || pageUrl,
                depth + 1
                );
                if (nestedFound) return nestedFound;
            } catch {
                // Skip failing nested iframe and try remaining candidates
            }
            }
            return null;
        }

        try {
            const originReferer = `${new URL(targetUrl).origin}/`;
            const found = await scanPageAndNestedIframes(targetUrl, originReferer, 0);
            if (found) return found;
            return { type: "iframe", embedUrl: targetUrl };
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

        app.use("/css", express.static(path.join(frontendPath, "css")));
        app.use("/js", express.static(path.join(frontendPath, "js")));
        app.use("/img", express.static(path.join(frontendPath, "img")));
        app.use("/fonts", express.static(path.join(frontendPath, "fonts")));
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
            if (publicFile === "sw.js") {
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

        // 2c-bis. Fetch User Account / Profile Details (for Member Since, sync & viewing others)
        app.get("/api/auth/profile", async (req, res) => {
        try {
            const userId = typeof req.query?.userId === "string" ? req.query.userId.trim() : "";
            const viewerId = typeof req.query?.viewerId === "string" ? req.query.viewerId.trim() : "";
            if (!userId) {
            return res.status(400).json({ error: "User ID is required." });
            }
            const user = await User.findOne({ userId });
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
            res.json({
            user:
                !isViewingOther && authenticatedUserId === userId
                ? formatUserResponse(user)
                : formatPublicProfileResponse(user),
            });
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
            if (presence !== undefined) {
            const cleanPresence = typeof presence === "string" ? presence.trim().toLowerCase() : "";
            if (!VALID_PRESENCE_VALUES.has(cleanPresence)) {
                return res.status(400).json({ error: "Invalid presence status value." });
            }
            user.presence = cleanPresence;
            }
            if (typeof website === "string") {
            const rawSite = website.trim();
            if (!rawSite) {
                user.website = "";
            } else {
                const candidate = /^https?:\/\//i.test(rawSite) ? rawSite : `https://${rawSite}`;
                if (!isValidSafeHttpUrl(candidate)) {
                return res.status(400).json({ error: "Please enter a valid http/https website URL." });
                }
                user.website = candidate.slice(0, 200);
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
            if (presence !== undefined) {
            const activeSockets = await io.in(`user:${user.userId}`).fetchSockets();
            broadcastUserPresence(user.userId, activeSockets.length > 0);
            }
            res.json({ message: "Saved!", user: formatUserResponse(user) });
        } catch (err) {
            if (err?.code === 11000) {
            return res.status(409).json({ error: "That email or phone number is already in use." });
            }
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
            io.to(roomCode).emit("room-closed", { roomCode });
            });

            res.clearCookie("connect.sid");
            res.clearCookie("token");
            res.clearCookie(JAMMING_SESSION_COOKIE, { path: "/" });
            res.json({ success: true });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        app.post("/api/auth/logout", (_req, res) => {
        res.clearCookie("connect.sid");
        res.clearCookie("token");
        res.clearCookie(JAMMING_SESSION_COOKIE, { path: "/" });
        res.json({ success: true });
        });

        // --- SPOTIFY OAUTH 2.0 & CURRENTLY PLAYING ---
        const SPOTIFY_SCOPES = "user-read-currently-playing user-read-playback-state";

        function getSpotifyConfig(req) {
        const clientId = (process.env.SPOTIFY_CLIENT_ID || "").trim();
        const clientSecret = (process.env.SPOTIFY_CLIENT_SECRET || "").trim();
        const origin = (
            APP_URL ||
            (req ? `${req.protocol}://${req.get("host")}` : "")
        ).replace(/\/$/, "");
        const redirectUri =
            (process.env.SPOTIFY_REDIRECT_URI || process.env.SPOTIFY_REDIRECT_URL || "").trim() ||
            (origin ? `${origin}/auth/spotify/callback` : "");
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
                "[security] SPOTIFY_STATE_SECRET/SESSION_SECRET is not set; using an ephemeral dev secret."
            );
        }
        return EPHEMERAL_DEV_SPOTIFY_SECRET;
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
        const getGoogleRedirectUri = (req) => {
        const origin =
            process.env.RENDER_EXTERNAL_URL ||
            process.env.BASE_URL ||
            process.env.CLIENT_URL ||
            `${req.protocol}://${req.get("host")}`;
        return `${origin.replace(/\/$/, "")}/api/auth/google/callback`;
        };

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
                localStorage.setItem("jamming_user", JSON.stringify(user));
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
        passport.authenticate("github", { scope: ["user:email"], session: false })(req, res, next);
        });

        app.get("/api/auth/github/callback", handleOAuthCallback("github", githubEnabled, "GitHub"));

        app.get("/api/auth/apple", (req, res, next) => {
        if (!appleEnabled) {
            return res.status(501).send("Add Apple OAuth credentials in backend/.env");
        }
        passport.authenticate("apple", { session: false })(req, res, next);
        });

        app.post("/api/auth/apple/callback", handleOAuthCallback("apple", appleEnabled, "Apple"));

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
            const { roomType = "temporary" } = req.body || {};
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

            const room = await Room.create({
            roomCode,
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

            res.status(201).json(room);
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
            io.to(roomCode).emit("room-closed", { roomCode });
            res.json({ deleted: true });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Join an existing 6-digit Room (capped at 50 people)
        app.post("/api/rooms/join", roomJoinRateLimiter, requireSessionUser, async (req, res) => {
        try {
            const { roomCode } = req.body || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) {
            return res.status(400).json({ error: "Valid room code is required." });
            }

            const authUser = await User.findOne({ userId: req.authUserId }).lean();
            if (!authUser) {
            return res.status(401).json({ error: "Authentication required." });
            }

            const cleanCode = roomCode.trim();
            const cleanUserId = authUser.userId;
            const cleanName = authUser.fullName || "Jammer";
            const cleanPic = sanitizeProfilePicInput(authUser.profilePic) || "img/dev.jpg";

            // If already in room, return current room
            let room = await Room.findOne({ roomCode: cleanCode });
            if (!room) {
            return res.status(404).json({ error: "Room not found. Check the 6-digit code." });
            }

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

            const roomObj = room.toObject ? room.toObject() : { ...room };
            roomObj.mediaType = roomObj.mediaType || inferMediaTypeFromUrl(roomObj.mediaUrl);
            roomObj.playback = getEffectivePlayback(roomObj);
            res.json(roomObj);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Get saved message history for a room (last 200 messages in chronological order)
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

        async function getOnlineUserIdSet() {
        const sockets = await io.fetchSockets();
        const set = new Set();
        for (const s of sockets) {
            const uid = s.data?.registeredUserId || s.data?.user?.userId;
            if (uid) set.add(String(uid));
        }
        return set;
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

            const users = docs.map((u) => {
            let relationship = "none";
            if (friendSet.has(u.userId)) relationship = "friend";
            else if (sentSet.has(u.userId)) relationship = "sent";
            else if (incomingSet.has(u.userId)) relationship = "incoming";
            return {
                ...formatPublicProfileResponse(u),
                relationship,
            };
            });

            res.json({ users });
        } catch (err) {
            console.error("GET /api/users/search error:", err.message);
            res.status(500).json({ error: "Could not search users." });
        }
        });

        app.get("/api/dm/conversations", requireSessionUser, async (req, res) => {
        try {
            const userId = req.authUserId;

            const currentUser = await User.findOne({ userId }).lean();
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

            const [friendDocs, latestAgg, unreadAgg, onlineSet] = await Promise.all([
            friendIds.length ? User.find({ userId: { $in: friendIds } }).lean() : Promise.resolve([]),
            DirectMessage.aggregate([
                { $match: { conversationKey: { $in: allKeys } } },
                { $sort: { createdAt: -1 } },
                { $group: { _id: "$conversationKey", lastMessage: { $first: "$$ROOT" } } },
            ]),
            DirectMessage.aggregate([
                { $match: { receiverId: userId, senderId: { $ne: userId }, read: false } },
                { $group: { _id: "$senderId", count: { $sum: 1 } } },
            ]),
            getOnlineUserIdSet(),
            ]);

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

            const conversations = friendDocs
            .filter((friend) => !isEitherUserBlocked(currentUser, friend))
            .map((friend) => {
                const key = buildDmConversationKey(userId, friend.userId);
                const visibleOnline = onlineSet.has(friend.userId) && friend.presence !== "invisible";
                return {
                ...formatPublicProfileResponse(friend),
                friendId: friend.userId,
                isSavedMessages: false,
                isOnline: visibleOnline,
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

            const messages = await DirectMessage.find({ conversationKey: convKey })
            .sort({ createdAt: 1 })
            .lean();

            const onlineSet = isSaved ? new Set([userId]) : await getOnlineUserIdSet();
            const friendPayload = isSaved
            ? {
                ...formatPublicProfileResponse(currentUser),
                friendId: "saved",
                isSavedMessages: true,
                fullName: "Saved messages",
                isOnline: true,
                lastSeenAt: null,
                }
            : {
                ...formatPublicProfileResponse(friendUser),
                friendId: friendUser.userId,
                isSavedMessages: false,
                isOnline: onlineSet.has(friendUser.userId) && friendUser.presence !== "invisible",
                lastSeenAt: friendUser.lastSeenAt ? new Date(friendUser.lastSeenAt).toISOString() : null,
                };

            res.json({
            friend: friendPayload,
            messages: messages.map(formatDmMessage),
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
            } else {
            io.to(roomCode).emit("room-updated", room);
            }
        }
        }

        async function broadcastUserPresence(userId, isOnline) {
        try {
            const user = await User.findOne({ userId }).lean();
            if (!user) return;
            const visibleOnline = Boolean(isOnline && user.presence !== "invisible");
            const lastSeenAt = user.lastSeenAt ? new Date(user.lastSeenAt).toISOString() : new Date().toISOString();
            const friends = Array.isArray(user.friends) ? user.friends : [];
            friends.forEach((fid) => {
            if (fid && fid !== userId) {
                io.to(`user:${fid}`).emit("user-presence-updated", {
                userId,
                isOnline: visibleOnline,
                lastSeenAt,
                });
            }
            });
        } catch (_) {}
        }

        async function registerSocketUser(socket, rawUserId) {
        const cleanId = typeof rawUserId === "string" ? rawUserId.trim() : "";
        if (!cleanId) return;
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
            const now = new Date();
            await User.updateOne({ userId: prevId }, { $set: { lastSeenAt: now } }).catch(() => {});
            await broadcastUserPresence(prevId, false);
        }
        }

        async function resolveAuthenticatedSocketUserId(socket) {
        const registered = String(socket.data?.registeredUserId || "").trim();
        if (registered) return registered;
        const cookieToken = parseCookieValue(socket.handshake?.headers?.cookie, JAMMING_SESSION_COOKIE);
        const cookieUserId = verifySessionCookieToken(cookieToken);
        if (!cookieUserId) return "";
        const userExists = await User.exists({ userId: cookieUserId }).catch(() => null);
        if (!userExists || socket.disconnected) return "";
        await registerSocketUser(socket, cookieUserId);
        return cookieUserId;
        }

        io.on("connection", (socket) => {
        const handshakeCookieToken = parseCookieValue(
            socket.handshake?.headers?.cookie,
            JAMMING_SESSION_COOKIE
        );
        const verifiedHandshakeUserId = verifySessionCookieToken(handshakeCookieToken);
        if (verifiedHandshakeUserId) {
            User.exists({ userId: verifiedHandshakeUserId })
            .then((exists) => {
                if (!exists || socket.disconnected) return;
                registerSocketUser(socket, verifiedHandshakeUserId);
            })
            .catch(() => {});
        }

        socket.on("register-user", async () => {
            await resolveAuthenticatedSocketUserId(socket);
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
            const fromUserId = String(socket.data?.registeredUserId || "").trim();
            const toUserId = typeof payload?.toUserId === "string" ? payload.toUserId.trim() : "";
            if (!fromUserId || !toUserId || fromUserId === toUserId || toUserId === "saved") return;
            const [sender, recipient] = await Promise.all([
            User.findOne({ userId: fromUserId }).lean().catch(() => null),
            User.findOne({ userId: toUserId }).lean().catch(() => null),
            ]);
            if (
            !sender ||
            !recipient ||
            isEitherUserBlocked(sender, recipient) ||
            !Array.isArray(sender.friends) ||
            !sender.friends.includes(toUserId)
            ) {
            return;
            }
            io.to(`user:${toUserId}`).emit(eventName, {
            ...payload,
            fromUserId,
            fromName: sender.fullName || "Friend",
            fromProfilePic: sender.profilePic || "img/dev.jpg",
            });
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

            // Ensure reconnecting users stay in participants (capped at 50)
            if (!room.participants.some((p) => p.userId === verifiedUser.userId)) {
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
                            roomCode: cleanCode,
                            error: "Room is full (max 50 people allowed).",
                        });
                        return;
                    }
                    room = recheck;
                } else {
                    room = updated;
                }
            }

            socket.join(cleanCode);
            socket.data.roomCode = cleanCode;
            socket.data.user = verifiedUser;
            socket.data.inCall = false;
            socket.data.isMicMuted = typeof isMicMuted === "boolean" ? isMicMuted : true;

            io.to(cleanCode).emit("room-updated", room);

            socket.to(cleanCode).emit("participant-mic-status", {
                userId: verifiedUser.userId,
                socketId: socket.id,
                isMicMuted: socket.data.isMicMuted,
            });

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
                socket.emit("webrtc-call-start", {
                from: s.data?.user?.userId || "",
                fromSocketId: s.id,
                user: s.data?.user || null,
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

        socket.on("sync-video", async (payload = {}) => {
            const { roomCode, action, url, type, mediaType, currentTime } = payload || {};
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
                updateFields.mediaUrl = cleanLoadedUrl;
                updateFields.mediaType = resolvedType;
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
                } else {
                return;
                }

                const updatedRoom = await Room.findOneAndUpdate(
                { roomCode: cleanCode },
                { $set: updateFields },
                { returnDocument: "after" }
                );
                if (!updatedRoom) return;

                const effectiveType =
                action === "load"
                    ? resolvedType
                    : updatedRoom.mediaType || inferMediaTypeFromUrl(updatedRoom.mediaUrl);

                socket.to(cleanCode).emit("video-synced", {
                action,
                url: action === "load" ? cleanLoadedUrl : typeof url === "string" ? url.trim() : url,
                type: effectiveType,
                mediaType: effectiveType,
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
                forceSeek: true,
                });
            } catch (err) {
                console.error("request-video-sync error:", err.message);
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

                if (!isSameLocalSelection) {
                const now = Date.now();
                await Room.updateOne(
                    { roomCode: cleanCode },
                    {
                    $set: {
                        mediaUrl: "",
                        mediaType: "local",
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

        socket.on("webrtc-call-start", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const fromUserId = socket.data?.user?.userId || socket.data?.registeredUserId || "";
            socket.data.inCall = true;
            socket.to(cleanCode).emit("webrtc-call-start", {
            from: fromUserId,
            fromSocketId: socket.id,
            user: socket.data?.user || null,
            });
        });

        const emitWebRtcSignal = async (cleanCode, eventName, payload, body) => {
            const toSocketId = typeof payload?.toSocketId === "string" ? payload.toSocketId.trim() : "";
            const toUserId = typeof payload?.toUserId === "string" ? payload.toUserId.trim() : "";
            if (toSocketId) {
                const roomSockets = io.sockets.adapter.rooms.get(cleanCode);
                if (roomSockets && roomSockets.has(toSocketId)) {
                    io.to(toSocketId).emit(eventName, body);
                }
                return;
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

        socket.on("spotify-now-playing", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            const track = payload?.track && typeof payload.track === "object"
            ? {
                isPlaying: Boolean(payload.track.isPlaying),
                title: typeof payload.track.title === "string" ? payload.track.title.slice(0, 120) : "",
                artist: typeof payload.track.artist === "string" ? payload.track.artist.slice(0, 120) : "",
                }
            : { isPlaying: false, title: "", artist: "" };
            socket.to(cleanCode).emit("partner-spotify-status", {
            userId: socket.data?.user?.userId || "",
            track,
            });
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
            socket.to(cleanCode).emit("webrtc-call-end", {
                from: authUser.userId,
                fromSocketId: socket.id,
                reason: "left",
            });
            await socket.leave(cleanCode);
            socket.data.roomCode = null;
            await removeParticipantIfLastSocket(cleanCode, authUser);
            } catch (err) {
            console.error("leave-room error:", err.message);
            }
        });

        socket.on("disconnect", async () => {
            try {
            await unregisterSocketUser(socket);
            const { roomCode, user } = socket.data || {};
            if (roomCode && user?.userId) {
                socket.to(roomCode).emit("user-stop-typing", { senderId: user.userId });
                socket.data.inCall = false;
                socket.data.roomCode = null;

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
                    await removeParticipantIfLastSocket(roomCode, user);
                } catch (err) {
                    console.error("delayed disconnect cleanup error:", err.message);
                }
                }, 5000);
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

            if (isHlsSegment && !isVideoOrAudioMime && (isHtmlMime || rawCt === "text/plain" || isM3u8Ext)) {
            if (req.method === "HEAD") {
                try { await upstreamRes.body?.cancel?.(); } catch {}
                if (isHtmlMime && upstreamLen > 65536) {
                return res.status(415).json({ error: "Unsupported upstream MIME type." });
                }
                res.status(upstreamRes.status);
                res.setHeader("Content-Type", rawCt || "application/octet-stream");
                return res.end();
            }

            if (!upstreamRes.body) {
                return res.status(upstreamRes.status).end();
            }

            const reader = upstreamRes.body.getReader();
            let firstChunk = null;
            while (!firstChunk) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                firstChunk = value;
                }
            }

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
            const acceptRanges = upstreamRes.headers.get("accept-ranges");
            if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);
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
        res.sendFile(spaEntryPath);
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