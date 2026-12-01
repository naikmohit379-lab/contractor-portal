import { Schema, model } from "mongoose";

const bootstrapClaimSchema = new Schema({
  _id: { type: String, required: true },
  adminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true },
  createdAt: { type: Date, required: true },
}, { versionKey: false, collection: "platformAdminBootstrapClaims" });

export const PlatformAdminBootstrapClaim = model("PlatformAdminBootstrapClaim", bootstrapClaimSchema);
