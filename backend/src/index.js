        import dotenv from "dotenv";
        import crypto from "crypto";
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

        import { connectDB } from "./lib/db.js";
        import User from "./models/user.model.js";
        import Room from "./models/room.model.js";
        import Message from "./models/message.model.js";

        const __filename = fileURLToPath(import.meta.url);
        const __dirname = path.dirname(__filename);

        dotenv.config({ path: path.resolve(__dirname, "../.env") });

        const app = express();
        app.set("trust proxy", 1);
        const server = http.createServer(app);
        const io = new Server(server, {
        cors: { origin: "*" },
        });

        const imagekit = new ImageKit({
        privateKey: process.env.IMAGEKIT_PRIVATE_KEY || "placeholder_key",
        });

        function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
        const hash = crypto.scryptSync(password, salt, 64).toString("hex");
        return { salt, hash };
        }

        function formatUserResponse(user) {
        return {
            userId: user.userId,
            fullName: user.fullName,
            email: user.email || "",
            phone: user.phone || "",
            provider: user.provider,
            profilePic: user.profilePic || "img/dev.jpg",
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

        app.use(cors());
        app.use(express.json());
        app.use(express.urlencoded({ extended: true }));
        app.use(passport.initialize());

        // Auto-detect frontend directory
        const nestedFrontend = path.join(__dirname, "../../frontend");
        const rootFrontend = path.join(__dirname, "../../");
        const frontendPath = fs.existsSync(path.join(nestedFrontend, "jamming.html"))
        ? nestedFrontend
        : rootFrontend;

        app.use(express.static(frontendPath));

        // --- CUSTOM JAMMING AUTH ROUTES (SAVED IN MONGODB) ---

        // 1. Register via Email OR Phone Number
        app.post("/api/auth/register", async (req, res) => {
        try {
            const { fullName, identifier, password, profilePic } = req.body || {};
            if (
            typeof fullName !== "string" ||
            typeof identifier !== "string" ||
            typeof password !== "string"
            ) {
            return res.status(400).json({ error: "Name, email/phone, and password are required." });
            }

            const cleanName = fullName.trim();
            const cleanId = identifier.trim();
            if (!cleanName || !cleanId || !password) {
            return res.status(400).json({ error: "Name, email/phone, and password are required." });
            }
            if (password.length < 4) {
            return res.status(400).json({ error: "Password must be at least 4 characters." });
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
            profilePic: typeof profilePic === "string" && profilePic.trim() ? profilePic.trim() : "img/dev.jpg",
            });

            res.status(201).json(formatUserResponse(user));
        } catch (err) {
            if (err?.code === 11000) {
            return res.status(409).json({ error: "An account with these credentials already exists." });
            }
            res.status(500).json({ error: err.message });
        }
        });

        // 2. Sign in via Email OR Phone Number
        app.post("/api/auth/login", async (req, res) => {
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

            res.json(formatUserResponse(user));
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // 3. OAuth Redirects & Callbacks (Google, GitHub, Apple)
        const getGoogleRedirectUri = (req) => {
        const origin =
            process.env.RENDER_EXTERNAL_URL ||
            process.env.BASE_URL ||
            process.env.CLIENT_URL ||
            `${req.protocol}://${req.get("host")}`;
        return `${origin.replace(/\/$/, "")}/api/auth/google/callback`;
        };

        function sendOAuthPopupResult(res, user) {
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
            sendOAuthPopupResult(res, req.user);
            });
        };
        }

        app.get("/api/auth/google", (req, res, next) => {
        if (!googleEnabled) {
            return res.status(501).send("Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend/.env");
        }
        passport.authenticate("google", {
            scope: ["profile", "email"],
            session: false,
            callbackURL: getGoogleRedirectUri(req),
        })(req, res, next);
        });

        app.get(
        "/api/auth/google/callback",
        handleOAuthCallback("google", googleEnabled, "Google", getGoogleRedirectUri)
        );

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
        app.get("/api/rooms/mine/:userId", async (req, res) => {
        try {
            const userId = String(req.params.userId || "").trim();
            if (!userId) return res.status(400).json({ error: "User ID is required." });
            const rooms = await Room.find({ ownerId: userId }).sort({ updatedAt: -1 });
            res.json(rooms);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Create a new Temporary or Permanent 2-person Room
        app.post("/api/rooms", async (req, res) => {
        try {
            const { userId, fullName, profilePic, roomType = "temporary" } = req.body || {};
            if (typeof userId !== "string" || !userId.trim()) {
            return res.status(400).json({ error: "User ID is required." });
            }

            let roomCode;
            let exists = true;
            while (exists) {
            roomCode = crypto.randomInt(100000, 1000000).toString();
            exists = await Room.findOne({ roomCode });
            }

            const cleanUserId = userId.trim();
            const room = await Room.create({
            roomCode,
            ownerId: cleanUserId,
            roomType: roomType === "permanent" ? "permanent" : "temporary",
            participants: [
                {
                userId: cleanUserId,
                fullName: typeof fullName === "string" && fullName.trim() ? fullName.trim() : "Jammer",
                profilePic: typeof profilePic === "string" && profilePic.trim() ? profilePic.trim() : "img/dev.jpg",
                },
            ],
            });

            res.status(201).json(room);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Delete a room & its messages (used when replacing or deleting an existing room)
        app.delete("/api/rooms/:roomCode", async (req, res) => {
        try {
            const roomCode = String(req.params.roomCode || "").trim();
            const userId = String(req.query.userId || req.body?.userId || "").trim();
            if (!roomCode) return res.status(400).json({ error: "Room code is required." });

            const room = await Room.findOne({ roomCode });
            if (!room) {
            return res.status(404).json({ error: "Room not found." });
            }
            if (userId && room.ownerId !== userId) {
            return res.status(403).json({ error: "Only the room owner can delete this room." });
            }

            await Room.deleteOne({ roomCode });
            await Message.deleteMany({ roomCode });
            res.json({ deleted: true });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Join an existing 6-digit Room (strictly capped at 2 people)
        app.post("/api/rooms/join", async (req, res) => {
        try {
            const { roomCode, userId, fullName, profilePic } = req.body || {};
            if (typeof roomCode !== "string" || !roomCode.trim() || typeof userId !== "string" || !userId.trim()) {
            return res.status(400).json({ error: "Valid room code and user ID are required." });
            }

            const cleanCode = roomCode.trim();
            const cleanUserId = userId.trim();
            const cleanName = typeof fullName === "string" && fullName.trim() ? fullName.trim() : "Jammer";
            const cleanPic = typeof profilePic === "string" && profilePic.trim() ? profilePic.trim() : "img/dev.jpg";

            // If already in room, return current room
            let room = await Room.findOne({ roomCode: cleanCode });
            if (!room) {
            return res.status(404).json({ error: "Room not found. Check the 6-digit code." });
            }

            const alreadyInRoom = room.participants.some((p) => p.userId === cleanUserId);
            if (!alreadyInRoom) {
            // Atomically add participant only if fewer than 2 participants exist
            const updated = await Room.findOneAndUpdate(
                {
                roomCode: cleanCode,
                "participants.userId": { $ne: cleanUserId },
                "participants.1": { $exists: false },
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
                return res.status(403).json({ error: "Room is full (max 2 people allowed)." });
                }
                room = recheck;
            } else {
                room = updated;
            }
            }

            res.json(room);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // Get saved message history for a room
        app.get("/api/rooms/:roomCode/messages", async (req, res) => {
        try {
            const roomCode = String(req.params.roomCode || "").trim();
            if (!roomCode) return res.status(400).json({ error: "Room code is required." });
            const messages = await Message.find({ roomCode })
            .sort({ createdAt: 1 })
            .lean();
            res.json(messages);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // --- REAL-TIME SOCKET.IO EVENTS ---
        async function removeParticipantIfLastSocket(roomCode, user) {
        if (!roomCode || !user?.userId) return;
        const socketsInRoom = await io.in(roomCode).fetchSockets();
        const stillConnected = socketsInRoom.some((s) => s.data?.user?.userId === user.userId);
        if (stillConnected) return;

        const room = await Room.findOneAndUpdate(
            { roomCode },
            { $pull: { participants: { userId: user.userId } } },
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

        io.on("connection", (socket) => {
        socket.on("join-room", async (payload = {}) => {
            try {
            const { roomCode, user } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();

            let room = await Room.findOne({ roomCode: cleanCode });
            if (!room) {
                socket.emit("room-closed", { roomCode: cleanCode });
                return;
            }

            // Ensure reconnecting users stay in participants (capped at 2)
            if (user?.userId && !room.participants.some((p) => p.userId === user.userId)) {
                const updated = await Room.findOneAndUpdate(
                {
                    roomCode: cleanCode,
                    "participants.userId": { $ne: user.userId },
                    "participants.1": { $exists: false },
                },
                {
                    $push: {
                    participants: {
                        userId: user.userId,
                        fullName: user.fullName || "Jammer",
                        profilePic: user.profilePic || "img/dev.jpg",
                    },
                    },
                },
                { returnDocument: "after" }
                );
                if (updated) room = updated;
            }

            socket.join(cleanCode);
            socket.data.roomCode = cleanCode;
            socket.data.user = user || null;

            io.to(cleanCode).emit("room-updated", room);
            } catch (err) {
            console.error("join-room error:", err.message);
            }
        });

        socket.on("send-message", async (payload = {}) => {
            try {
            const { roomCode, senderId, senderName, text, gif, replyTo } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanText = typeof text === "string" ? text.trim() : "";
            const cleanGif = typeof gif === "string" && isValidSafeHttpUrl(gif) ? gif.trim() : "";
            if (!cleanText && !cleanGif) return;

            const safeReply =
                replyTo && typeof replyTo === "object" && (replyTo.text || replyTo.gif)
                ? {
                    messageId: String(replyTo.messageId || ""),
                    senderName: String(replyTo.senderName || ""),
                    text: String(replyTo.text || ""),
                    gif: isValidSafeHttpUrl(replyTo.gif) ? replyTo.gif.trim() : "",
                    }
                : undefined;

            const savedMsg = await Message.create({
                roomCode: roomCode.trim(),
                senderId: String(senderId || "unknown"),
                senderName: String(senderName || "Jammer"),
                text: cleanText,
                gif: cleanGif,
                replyTo: safeReply,
            });

            io.to(roomCode.trim()).emit("receive-message", savedMsg);
            } catch (err) {
            console.error("send-message error:", err.message);
            }
        });

        socket.on("typing", (payload = {}) => {
            const { roomCode, senderName } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            socket.to(roomCode.trim()).emit("user-typing", { senderName });
        });

        socket.on("stop-typing", (payload = {}) => {
            const { roomCode } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            socket.to(roomCode.trim()).emit("user-stop-typing");
        });

        socket.on("sync-video", async (payload = {}) => {
            try {
            const { roomCode, action, url, currentTime } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            const validTime = typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime >= 0
                ? currentTime
                : undefined;

            const updateFields = { "playback.updatedAt": Date.now() };
            if (action === "load" && typeof url === "string" && url.trim()) {
                updateFields.mediaUrl = url.trim();
                updateFields["playback.isPlaying"] = false;
                updateFields["playback.currentTime"] = 0;
            } else if (action === "play") {
                updateFields["playback.isPlaying"] = true;
                if (validTime !== undefined) updateFields["playback.currentTime"] = validTime;
            } else if (action === "pause") {
                updateFields["playback.isPlaying"] = false;
                if (validTime !== undefined) updateFields["playback.currentTime"] = validTime;
            } else if (action === "seek" && validTime !== undefined) {
                updateFields["playback.currentTime"] = validTime;
            } else {
                return;
            }

            await Room.findOneAndUpdate({ roomCode: cleanCode }, { $set: updateFields });
            socket.to(cleanCode).emit("video-synced", {
                action,
                url: typeof url === "string" ? url.trim() : url,
                currentTime: validTime,
            });
            } catch (err) {
            console.error("sync-video error:", err.message);
            }
        });

        socket.on("leave-room", async (payload = {}) => {
            try {
            const { roomCode, user } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim() || !user?.userId) return;
            const cleanCode = roomCode.trim();
            socket.to(cleanCode).emit("user-stop-typing");
            await socket.leave(cleanCode);
            socket.data.roomCode = null;
            await removeParticipantIfLastSocket(cleanCode, user);
            } catch (err) {
            console.error("leave-room error:", err.message);
            }
        });

        socket.on("disconnect", async () => {
            try {
            const { roomCode, user } = socket.data || {};
            if (roomCode && user?.userId) {
                socket.to(roomCode).emit("user-stop-typing");
                await removeParticipantIfLastSocket(roomCode, user);
            }
            } catch (err) {
            console.error("disconnect error:", err.message);
            }
        });
        });

        // --- UNIVERSAL VIDEO / MEDIA LINK RESOLVER API ---
        app.post("/api/media/resolve", async (req, res) => {
        try {
            let { url } = req.body || {};
            if (!url || typeof url !== "string") {
            return res.status(400).json({ error: "Valid URL is required." });
            }

            url = url.trim();
            if (!/^https?:\/\//i.test(url)) {
            url = `https://${url}`;
            }

            let parsedUrl;
            try {
            parsedUrl = new URL(url);
            } catch {
            return res.status(400).json({ error: "Invalid URL format." });
            }

            if ((parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || isBlockedHost(parsedUrl.hostname)) {
            return res.status(400).json({ error: "URL host is not allowed." });
            }

            // 1. Direct media extensions (.mp4, .webm, .m3u8, .mp3, .ogg)
            if (/\.(mp4|webm|ogg|mp3|wav)(\?.*)?$/i.test(url)) {
            return res.json({ type: "direct", platform: "DIRECT", url });
            }
            if (/\.m3u8(\?.*)?$/i.test(url)) {
            return res.json({ type: "hls", platform: "HLS", url });
            }

            // 2. Fetch target URL (follows shortlinks like bit.ly, youtu.be, etc.)
            const response = await fetch(url, {
            redirect: "follow",
            signal: AbortSignal.timeout(8000),
            headers: {
                "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
                Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            },
            });

            const finalUrl = response.url || url;
            try {
            const resolvedHost = new URL(finalUrl).hostname;
            if (isBlockedHost(resolvedHost)) {
                return res.status(400).json({ error: "Resolved URL host is not allowed." });
            }
            } catch {
            return res.status(400).json({ error: "Invalid resolved URL." });
            }

            const contentType = (response.headers.get("content-type") || "").toLowerCase();

            // Check if the resolved URL itself is a direct video/audio stream
            if (contentType.startsWith("video/") || contentType.startsWith("audio/")) {
            return res.json({ type: "direct", platform: "DIRECT", url: finalUrl });
            }
            if (contentType.includes("mpegurl")) {
            return res.json({ type: "hls", platform: "HLS", url: finalUrl });
            }

            if (!response.ok) {
            return res.json({
                type: "iframe",
                platform: "WEB",
                url: finalUrl,
                resolvedUrl: finalUrl,
            });
            }

            const html = await response.text();

            // 3. Extract OpenGraph / Twitter Player iframe or direct og:video stream
            const ogVideoSecure = extractMetaContent(html, "property", "og:video:secure_url");
            const ogVideo =
            extractMetaContent(html, "property", "og:video:url") ||
            extractMetaContent(html, "property", "og:video");
            const twitterPlayer = extractMetaContent(html, "name", "twitter:player");
            const directMp4InHtml = html.match(/https?:\/\/[^"'\\\s<>]+\.(?:mp4|m3u8)(?:\?[^"'\\\s<>]*)?/i);

            const extracted =
            ogVideoSecure ||
            ogVideo ||
            twitterPlayer ||
            directMp4InHtml?.[0] ||
            "";

            if (extracted) {
            const cleanUrl = extracted.replace(/&amp;/g, "&");
            if (/\.m3u8(\?.*)?$/i.test(cleanUrl)) {
                return res.json({ type: "hls", platform: "HLS", url: cleanUrl, resolvedUrl: finalUrl });
            }
            if (/\.(mp4|webm|ogg)(\?.*)?$/i.test(cleanUrl)) {
                return res.json({ type: "direct", platform: "DIRECT", url: cleanUrl, resolvedUrl: finalUrl });
            }
            return res.json({ type: "iframe", platform: "EMBED", url: cleanUrl, resolvedUrl: finalUrl });
            }

            // 4. Fallback: return expanded URL for iframe embedding
            return res.json({
            type: "iframe",
            platform: "WEB",
            url: finalUrl,
            resolvedUrl: finalUrl,
            });
        } catch (err) {
            console.error("Media resolve error:", err.message);
            return res.status(500).json({ error: "Could not resolve media link." });
        }
        });

        // --- GIF SEARCH ENDPOINT ---
        app.get("/api/gifs", async (req, res) => {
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

        app.get("/{*splat}", (req, res) => {
        res.sendFile(path.join(frontendPath, "jamming.html"));
        });

        connectDB().then(() => {
        server.listen(PORT, () => {
            console.log(`Jamming server running at http://localhost:${PORT}`);
        });
        });