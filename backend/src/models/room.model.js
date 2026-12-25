import mongoose from "mongoose";

const roomSchema = new mongoose.Schema(
  {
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
  },
  { timestamps: true }
);

const Room = mongoose.model("Room", roomSchema);
export default Room;