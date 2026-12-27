import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      unique: true,
    },
    fullName: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      unique: true,
      sparse: true,
      lowercase: true,
      trim: true,
    },
    phone: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },
    provider: {
      type: String,
      enum: ["local", "google", "github", "apple"],
      default: "local",
    },
    providerId: {
      type: String,
      default: "",
    },
    passwordHash: {
      type: String,
      default: "",
    },
    salt: {
      type: String,
      default: "",
    },
    profilePic: {
      type: String,
      default: "img/dev.jpg",
    },
    bannerUrl: {
      type: String,
      default: "",
    },
    username: {
      type: String,
      default: "",
      trim: true,
    },
    country: {
      type: String,
      default: "",
      trim: true,
    },
    status: {
      type: String,
      default: "",
      trim: true,
    },
    presence: {
      type: String,
      enum: ["online", "benching", "dnd", "ghosted", "idle", "invisible"],
      default: "online",
    },
    privacy: {
      showActivity: {
        type: Boolean,
        default: true,
      },
    },
    website: {
      type: String,
      default: "",
      trim: true,
    },
    socialLinks: {
      type: [
        {
          _id: false,
          id: { type: String, required: true, trim: true },
          url: { type: String, required: true, trim: true },
          label: { type: String, default: "", trim: true },
          iconUrl: { type: String, default: "", trim: true },
          domain: { type: String, default: "", trim: true },
        },
      ],
      default: [],
    },
    favoriteGenre: {
      type: String,
      default: "",
      trim: true,
    },
    bio: {
      type: String,
      default: "",
      trim: true,
      maxlength: 160,
    },
    pronouns: {
      type: String,
      default: "",
      trim: true,
      maxlength: 40,
    },
    mfaEnabled: {
      type: Boolean,
      default: false,
    },
    lastSeenAt: {
      type: Date,
      default: null,
    },
    spotifyAccessToken: {
      type: String,
      default: "",
    },
    spotifyRefreshToken: {
      type: String,
      default: "",
    },
    spotifyTokenExpiresAt: {
      type: Date,
      default: null,
    },
    spotifyDisplayName: {
      type: String,
      default: "",
      trim: true,
    },
    spotify: {
      displayOnProfile: {
        type: Boolean,
        default: true,
      },
      displayAsStatus: {
        type: Boolean,
        default: true,
      },
    },
    resetCodeHash: {
      type: String,
      default: "",
    },
    resetCodeExpires: {
      type: Date,
      default: null,
    },
    friends: {
      type: [String],
      default: [],
    },
    blockedUsers: {
      type: [String],
      default: [],
    },
    sentFriendRequests: {
      type: [String],
      default: [],
    },
    friendRequests: {
      type: [
        {
          fromUserId: { type: String, required: true },
          fullName: { type: String, default: "" },
          username: { type: String, default: "" },
          profilePic: { type: String, default: "img/dev.jpg" },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

const User = mongoose.model("User", userSchema);
export default User;