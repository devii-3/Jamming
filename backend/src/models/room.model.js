import crypto from "crypto";
import mongoose from "mongoose";

const roomSchema = new mongoose.Schema(
  {
    publicId: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
      default: () => crypto.randomUUID(),
    },
    roomCode: {
      type: String,
      required: true,
      unique: true,
    },
    roomName: {
      type: String,
      default: "",
      trim: true,
      maxlength: 60,
    },
    roomDescription: {
      type: String,
      default: "",
      trim: true,
      maxlength: 280,
    },
    hubBackground: {
      type: String,
      default: "",
    },
    ownerId: {
      type: String,
      required: true,
      index: true,
    },
    controllers: {
      type: [String],
      default: [],
    },
    roomType: {
      type: String,
      enum: ["temporary", "permanent"],
      default: "temporary",
    },
    isLocked: {
      type: Boolean,
      default: true,
    },
    participants: [
      {
        userId: String,
        fullName: String,
        profilePic: String,
      },
    ],
    mediaUrl: {
      type: String,
      default: "",
    },
    mediaType: {
      type: String,
      default: "",
    },
    mediaTitle: {
      type: String,
      default: "",
      trim: true,
      maxlength: 160,
    },
    mediaThumbnail: {
      type: String,
      default: "",
    },
    mediaMeta: {
      title: { type: String, default: "", trim: true, maxlength: 160 },
      poster: { type: String, default: "" },
      mediaType: { type: String, default: "" },
      source: { type: String, default: "" },
    },
    localFileName: {
      type: String,
      default: "",
    },
    localFileBy: {
      type: String,
      default: "",
    },
    playback: {
      isPlaying: { type: Boolean, default: false },
      currentTime: { type: Number, default: 0 },
      updatedAt: { type: Number, default: Date.now },
    },
    queue: {
      type: [
        {
          id: { type: String, required: true },
          url: { type: String, required: true },
          title: { type: String, default: "" },
          mediaType: { type: String, default: "" },
          addedBy: { type: String, default: "" },
          addedByName: { type: String, default: "Jammer" },
          addedAt: { type: Number, default: Date.now },
        },
      ],
      default: [],
    },
    events: {
      type: [
        {
          id: { type: String, required: true },
          title: { type: String, required: true, trim: true, maxlength: 100 },
          date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
          time: { type: String, default: "", maxlength: 8 },
          createdBy: { type: String, default: "" },
          createdByName: { type: String, default: "Jammer" },
          createdAt: { type: Number, default: Date.now },
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

const Room = mongoose.model("Room", roomSchema);
export default Room;