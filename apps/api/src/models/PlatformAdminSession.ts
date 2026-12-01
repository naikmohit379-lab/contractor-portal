import { Schema, model } from "mongoose";

const platformAdminSessionSchema = new Schema({
  adminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  stage: { type: String, enum: ["enrollment", "challenge", "authenticated"], required: true },
  expiresAt: { type: Date, required: true },
  revokedAt: Date,
  lastActivityAt: { type: Date, default: Date.now },
}, { timestamps: true });
platformAdminSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PlatformAdminSession = model("PlatformAdminSession", platformAdminSessionSchema);
