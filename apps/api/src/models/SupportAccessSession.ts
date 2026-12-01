import { Schema, model } from "mongoose";
import { SUPPORT_SESSION_PERMISSIONS } from "../services/superAdmin/permissions";

const supportAccessSessionSchema = new Schema({
  requestId: { type: Schema.Types.ObjectId, ref: "SupportAccessRequest", required: true, index: true },
  companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
  adminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true, index: true },
  approvedByAdminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true },
  permissions: [{ type: String, enum: SUPPORT_SESSION_PERMISSIONS }],
  reason: { type: String, required: true, maxlength: 500 },
  startedAt: Date,
  lastAccessAt: Date,
  expiresAt: { type: Date, required: true, index: true },
  revokedAt: Date,
}, { timestamps: true });
// Keep expired session metadata for the contractor-facing access history. Authorization
// checks enforce expiresAt synchronously; scheduled cleanup can be added after audit retention policy is set.
export const SupportAccessSession = model("SupportAccessSession", supportAccessSessionSchema);
