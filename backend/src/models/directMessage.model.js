import mongoose from "mongoose";

const directMessageSchema = new mongoose.Schema(
  {
    senderId: {
      type: String,
      required: true,
      index: true,
    },
    receiverId: {
      type: String,
      required: true,
      index: true,
    },
    conversationKey: {
      type: String,
      required: true,
      index: true,
    },
    text: {
      type: String,
      default: "",
    },
    replyTo: {
      messageId: { type: String, default: "" },
      senderName: { type: String, default: "" },
      text: { type: String, default: "" },
    },
    mediaUrl: {
      type: String,
      default: "",
    },
    read: {
      type: Boolean,
      default: false,
    },
    reactions: {
      type: [
        {
          emoji: { type: String, required: true },
          userIds: { type: [String], default: [] },
        },
      ],
      default: [],
    },
    editedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

directMessageSchema.index({ conversationKey: 1, createdAt: -1 });
directMessageSchema.index({ senderId: 1, receiverId: 1, createdAt: -1 });
directMessageSchema.index({ conversationKey: 1, createdAt: 1 });
directMessageSchema.index({ receiverId: 1, senderId: 1, read: 1 });

const DirectMessage = mongoose.model("DirectMessage", directMessageSchema);
export default DirectMessage;
