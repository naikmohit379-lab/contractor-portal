import { Schema, model } from "mongoose";
import { SUPPORT_SESSION_PERMISSIONS } from "../services/superAdmin/permissions";

const supportAccessRequestSchema = new Schema({
  companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
  requestedByAdminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true },
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  permissions: [{ type: String, enum: SUPPORT_SESSION_PERMISSIONS }],
  durationMinutes: { type: Number, required: true, min: 1, max: 30 },
  status: { type: String, enum: ["pending", "approved", "rejected", "expired", "revoked"], default: "pending", index: true },
  reviewedByAdminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin" },
  reviewedAt: Date,
  reviewReason: { type: String, maxlength: 500 },
  sessionId: { type: Schema.Types.ObjectId, ref: "SupportAccessSession" },
}, { timestamps: true });
supportAccessRequestSchema.index({ requestedByAdminId: 1, status: 1, createdAt: -1 });
export const SupportAccessRequest = model("SupportAccessRequest", supportAccessRequestSchema);
