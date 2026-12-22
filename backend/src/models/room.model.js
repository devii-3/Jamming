import mongoose from "mongoose";

const roomSchema = new mongoose.Schema(
  {
    roomCode: {
      type: String,
      required: true,
      unique: true,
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
  },
  { timestamps: true }
);

const Room = mongoose.model("Room", roomSchema);
export default Room;