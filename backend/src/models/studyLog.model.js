import mongoose from "mongoose";

const studyLogSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      index: true,
    },
    dateKey: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    seconds: {
      type: Number,
      default: 0,
      min: 0,
      max: 64800,
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

studyLogSchema.index({ userId: 1, dateKey: 1 }, { unique: true });
studyLogSchema.index({ userId: 1, dateKey: -1 });

const StudyLog = mongoose.model("StudyLog", studyLogSchema);
export default StudyLog;
