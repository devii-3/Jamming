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
  },
  { timestamps: true }
);

const User = mongoose.model("User", userSchema);
export default User;