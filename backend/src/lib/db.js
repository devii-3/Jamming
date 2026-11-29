import mongoose from "mongoose";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

export async function connectDB() {
  try {
    const mongoUri = process.env.MONGO_URI;
    if (!mongoUri) {
      throw new Error(
        `MONGO_URI is missing! Checked path: ${path.resolve(__dirname, "../../.env")}`
      );
    }
    const conn = await mongoose.connect(mongoUri);
    console.log("MongoDB connected:", conn.connection.host);

    // Drop legacy Clerk unique index if it still exists in MongoDB
    try {
      await mongoose.connection.collection("users").dropIndex("clerkId_1");
      console.log("Dropped stale clerkId_1 index from users collection");
    } catch (_) {
      // Index already removed — safe to ignore
    }
  } catch (error) {
    console.error("MongoDB connection error:", error.message);
  }
}