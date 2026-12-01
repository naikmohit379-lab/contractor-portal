import { Schema, model } from "mongoose";
import { PLATFORM_PERMISSIONS, PLATFORM_ROLES } from "../services/superAdmin/permissions";

const inviteSchema = new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, lowercase: true, trim: true, index: true },
  role: { type: String, enum: ["platform_admin", "support_admin"], required: true },
  permissions: [{ type: String, enum: PLATFORM_PERMISSIONS }],
  authorizedCompanyIds: [{ type: Schema.Types.ObjectId, ref: "Company" }],
  tokenHash: { type: String, required: true, unique: true },
  createdByAdminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true },
  expiresAt: { type: Date, required: true },
  deliveryStatus: { type: String, enum: ["pending", "sent", "email_not_configured", "delivery_failed"], default: "pending" },
  resendCount: { type: Number, default: 0, min: 0 },
  lastResentAt: Date,
  acceptedAt: Date,
}, { timestamps: true });
inviteSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const PlatformAdminInvite = model("PlatformAdminInvite", inviteSchema);
