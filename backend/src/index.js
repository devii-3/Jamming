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
        import nodemailer from "nodemailer";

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
        cors: {
            origin: true,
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
            origin: true,
            credentials: true,
        })
        );
        app.use(express.json({ limit: "2mb" }));
        app.use(express.urlencoded({ extended: true, limit: "2mb" }));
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

        // 2b. Forgot Password — Generate OTP hash (expires in 10 minutes) & send via email
        app.post("/api/auth/forgot-password", async (req, res) => {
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
            await user.save();

            res.json({ message: "A 6-digit reset code has been sent to your email." });
        } catch (err) {
            console.error("Forgot password email error:", err?.message || err);
            res.status(500).json({ error: "Failed to send reset code email. Please try again later." });
        }
        });

        // 2c. Reset Password — Verify 6-digit OTP & update password
        app.post("/api/auth/reset-password", async (req, res) => {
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
            await user.save();
            return res.status(400).json({ error: "Reset code has expired. Please request a new one." });
            }

            const expectedBuf = Buffer.from(user.resetCodeHash, "hex");
            const actualBuf = Buffer.from(hashResetCode(cleanCode), "hex");
            if (
            expectedBuf.length !== actualBuf.length ||
            !crypto.timingSafeEqual(expectedBuf, actualBuf)
            ) {
            return res.status(400).json({ error: "Invalid reset code." });
            }

            const { salt, hash } = hashPassword(newPassword);
            user.passwordHash = hash;
            user.salt = salt;
            user.resetCodeHash = "";
            user.resetCodeExpires = null;
            await user.save();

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
            const isViewingOther = Boolean(viewerId && viewerId !== userId);
            res.json({
            user: isViewingOther ? formatPublicProfileResponse(user) : formatUserResponse(user),
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
        });

        // 2d. Update User Account / Profile Settings
        app.put("/api/auth/profile", async (req, res) => {
        try {
            const {
            userId,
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
            mfaEnabled,
            } = req.body || {};

            if (typeof userId !== "string" || !userId.trim()) {
            return res.status(400).json({ error: "User ID is required." });
            }
            if (fullName !== undefined && (typeof fullName !== "string" || !fullName.trim())) {
            return res.status(400).json({ error: "Display name is required." });
            }

            const user = await User.findOne({ userId: userId.trim() });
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

            await user.save();
            res.json({ message: "Saved!", user: formatUserResponse(user) });
        } catch (err) {
            if (err?.code === 11000) {
            return res.status(409).json({ error: "That email or phone number is already in use." });
            }
            res.status(500).json({ error: err.message });
        }
        });

        // 2d-bis. Change Password from Settings -> Password & Security
        app.put("/api/auth/password", async (req, res) => {
        try {
            const { userId, currentPassword, newPassword } = req.body || {};
            if (typeof userId !== "string" || !userId.trim()) {
            return res.status(400).json({ error: "User ID is required." });
            }
            if (typeof newPassword !== "string" || newPassword.length < 4) {
            return res.status(400).json({ error: "New password must be at least 4 characters." });
            }

            const user = await User.findOne({ userId: userId.trim() });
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
        app.delete("/api/account/delete", async (req, res) => {
        try {
            const rawUserId = req.body?.userId || req.query?.userId || req.headers["x-user-id"] || "";
            const rawEmail = req.body?.email || req.query?.email || "";
            const cleanUserId = typeof rawUserId === "string" ? rawUserId.trim() : "";
            const cleanEmail = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";

            if (!cleanUserId && !cleanEmail) {
            return res.status(400).json({ error: "Authenticated user ID or email is required." });
            }

            const user = await User.findOne(
            cleanUserId ? { userId: cleanUserId } : { email: cleanEmail }
            );
            if (!user) {
            return res.status(404).json({ error: "User account not found." });
            }
            if (cleanEmail && user.email && user.email.toLowerCase() !== cleanEmail) {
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
            await Room.updateMany(
            { "participants.userId": user.userId },
            { $pull: { participants: { userId: user.userId } } }
            );
            await User.updateMany(
            {
                $or: [
                { friends: user.userId },
                { sentFriendRequests: user.userId },
                { "friendRequests.fromUserId": user.userId },
                ],
            },
            {
                $pull: {
                friends: user.userId,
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
            res.clearCookie("jamming_session");
            res.json({ success: true });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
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
            (process.env.SPOTIFY_REDIRECT_URI || "").trim() ||
            (origin ? `${origin}/auth/spotify/callback` : "");
        return { clientId, clientSecret, redirectUri };
        }

        function getSpotifyStateSecret() {
        return (
            process.env.SPOTIFY_STATE_SECRET ||
            process.env.SESSION_SECRET ||
            process.env.SPOTIFY_CLIENT_SECRET ||
            process.env.IMAGEKIT_PRIVATE_KEY ||
            "jamming_spotify_state_secret"
        );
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
            const userId = String(req.query.userId || "").trim();
            if (!userId) {
            return res.redirect("/?spotify_error=missing_user");
            }
            const user = await User.findOne({ userId });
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

        app.get("/api/spotify/now-playing", async (req, res) => {
        try {
            const userId = String(req.query.userId || req.headers["x-user-id"] || "").trim();
            if (!userId) {
            return res.status(400).json({ error: "User ID is required." });
            }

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

        app.post("/api/spotify/disconnect", async (req, res) => {
        try {
            const userId = String(
            req.body?.userId || req.query?.userId || req.headers["x-user-id"] || ""
            ).trim();
            if (!userId) {
            return res.status(400).json({ error: "User ID is required." });
            }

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

            const roomObj = room.toObject ? room.toObject() : { ...room };
            roomObj.playback = getEffectivePlayback(roomObj);
            res.json(roomObj);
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
        socket.on("register-user", ({ userId } = {}) => {
            const cleanId = typeof userId === "string" ? userId.trim() : "";
            if (!cleanId) return;
            if (socket.data.registeredUserId && socket.data.registeredUserId !== cleanId) {
            socket.leave(`user:${socket.data.registeredUserId}`);
            }
            socket.data.registeredUserId = cleanId;
            socket.join(`user:${cleanId}`);
        });

        socket.on("unregister-user", () => {
            if (socket.data.registeredUserId) {
            socket.leave(`user:${socket.data.registeredUserId}`);
            socket.data.registeredUserId = null;
            }
        });

        socket.on("friend-request-send", async (payload = {}, ack) => {
            try {
            const fromUserId =
                typeof payload?.fromUserId === "string"
                ? payload.fromUserId.trim()
                : String(socket.data?.registeredUserId || socket.data?.user?.userId || "").trim();
            const toUserId = typeof payload?.toUserId === "string" ? payload.toUserId.trim() : "";

            if (!fromUserId || !toUserId || fromUserId === toUserId) {
                return ack?.({ ok: false, error: "Invalid user target." });
            }

            const [sender, recipient] = await Promise.all([
                User.findOne({ userId: fromUserId }),
                User.findOne({ userId: toUserId }),
            ]);
            if (!sender || !recipient) {
                return ack?.({ ok: false, error: "User account not found." });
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
            const userId =
                typeof payload?.userId === "string"
                ? payload.userId.trim()
                : String(socket.data?.registeredUserId || socket.data?.user?.userId || "").trim();
            const fromUserId =
                typeof payload?.fromUserId === "string" ? payload.fromUserId.trim() : "";
            const action = payload?.action === "accept" ? "accept" : payload?.action === "decline" ? "decline" : "";

            if (!userId || !fromUserId || !action || userId === fromUserId) {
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
            const { roomCode, user, isMicMuted } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            if (user?.userId) {
                clearPendingDisconnect(cleanCode, user.userId);
            }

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
            socket.data.inCall = false;
            socket.data.isMicMuted = typeof isMicMuted === "boolean" ? isMicMuted : true;

            io.to(cleanCode).emit("room-updated", room);

            socket.to(cleanCode).emit("participant-mic-status", {
                userId: user?.userId || "",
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
            const activeCaller = socketsInRoom.find(
                (s) => s.id !== socket.id && s.data?.inCall
            );
            if (activeCaller) {
                socket.emit("webrtc-call-start", {
                from: activeCaller.data?.user?.userId || "",
                fromSocketId: activeCaller.id,
                user: activeCaller.data?.user || null,
                });
            }

            await enqueueRoomSync(cleanCode, async () => {
                const latestRoom = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!latestRoom) return;
                socket.emit("video-state", {
                roomCode: cleanCode,
                mediaUrl: latestRoom.mediaUrl || "",
                playback: getEffectivePlayback(latestRoom),
                });
            });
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

        socket.on("sync-video", (payload = {}) => {
            const { roomCode, action, url, currentTime } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim()) return;
            const cleanCode = roomCode.trim();
            const validTime = typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime >= 0
                ? currentTime
                : undefined;

            enqueueRoomSync(cleanCode, async () => {
            try {
                const now = Date.now();
                const updateFields = { "playback.updatedAt": now };
                let nextIsPlaying;

                if (action === "load" && typeof url === "string" && url.trim()) {
                updateFields.mediaUrl = url.trim();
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

                socket.to(cleanCode).emit("video-synced", {
                action,
                url: typeof url === "string" ? url.trim() : url,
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
            if (!cleanCode) return;

            enqueueRoomSync(cleanCode, async () => {
            try {
                const room = await Room.findOne({ roomCode: cleanCode }).lean();
                if (!room) return;
                socket.emit("video-state", {
                roomCode: cleanCode,
                mediaUrl: room.mediaUrl || "",
                playback: getEffectivePlayback(room),
                forceSeek: true,
                });
            } catch (err) {
                console.error("request-video-sync error:", err.message);
            }
            });
        });

        const getAuthorizedRoomCode = (payload) => {
            const rawCode = typeof payload?.roomCode === "string" ? payload.roomCode : socket.data?.roomCode;
            const cleanCode = typeof rawCode === "string" ? rawCode.trim() : "";
            if (!cleanCode || !socket.rooms.has(cleanCode)) return "";
            return cleanCode;
        };

        socket.on("webrtc-call-start", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            socket.data.inCall = true;
            socket.to(cleanCode).emit("webrtc-call-start", {
            from: payload?.from || socket.data?.user?.userId || "",
            fromSocketId: socket.id,
            user: socket.data?.user || null,
            });
        });

        socket.on("webrtc-offer", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.offer) return;
            socket.to(cleanCode).emit("webrtc-offer", {
            offer: payload.offer,
            from: payload.from || socket.data?.user?.userId || "",
            fromSocketId: socket.id,
            });
        });

        socket.on("webrtc-answer", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.answer) return;
            socket.to(cleanCode).emit("webrtc-answer", {
            answer: payload.answer,
            from: payload.from || socket.data?.user?.userId || "",
            fromSocketId: socket.id,
            });
        });

        socket.on("webrtc-ice-candidate", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode || !payload?.candidate) return;
            socket.to(cleanCode).emit("webrtc-ice-candidate", {
            candidate: payload.candidate,
            from: payload.from || socket.data?.user?.userId || "",
            fromSocketId: socket.id,
            });
        });

        socket.on("webrtc-call-end", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            socket.data.inCall = false;
            socket.to(cleanCode).emit("webrtc-call-end", {
            from: payload?.from || socket.data?.user?.userId || "",
            fromSocketId: socket.id,
            reason: payload?.reason || "hangup",
            });
        });

        socket.on("mic-status", (payload = {}) => {
            const cleanCode = getAuthorizedRoomCode(payload);
            if (!cleanCode) return;
            socket.data.isMicMuted = Boolean(payload?.isMicMuted);
            socket.to(cleanCode).emit("participant-mic-status", {
                userId: payload?.from || socket.data?.user?.userId || "",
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
            const { roomCode, user } = payload || {};
            if (typeof roomCode !== "string" || !roomCode.trim() || !user?.userId) return;
            const cleanCode = roomCode.trim();
            clearPendingDisconnect(cleanCode, user.userId);
            socket.to(cleanCode).emit("user-stop-typing");
            socket.data.inCall = false;
            socket.to(cleanCode).emit("webrtc-call-end", {
                from: user.userId,
                fromSocketId: socket.id,
                reason: "left",
            });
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