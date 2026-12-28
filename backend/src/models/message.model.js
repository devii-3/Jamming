import mongoose from "mongoose";

const messageSchema = new mongoose.Schema(
  {
    roomCode: {
      type: String,
      required: true,
      index: true,
    },
    chatScope: {
      type: String,
      enum: ["watch", "study"],
      default: "watch",
      index: true,
    },
    senderId: {
      type: String,
      required: true,
    },
    senderName: {
      type: String,
      required: true,
    },
    text: {
      type: String,
      default: "",
    },
    gif: {
      type: String,
      default: "",
    },
    replyTo: {
      messageId: { type: String, default: "" },
      senderName: { type: String, default: "" },
      text: { type: String, default: "" },
      gif: { type: String, default: "" },
    },
  },
  { timestamps: true }
);

messageSchema.index({ roomCode: 1, createdAt: -1 });
messageSchema.index({ roomCode: 1, chatScope: 1, createdAt: -1 });

const Message = mongoose.model("Message", messageSchema);
export default Message;