import { Schema, model } from "mongoose";

const platformMfaResetRequestSchema = new Schema({
  adminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true, index: true },
  requestedAt: { type: Date, default: Date.now },
  status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending", index: true },
  reviewedByAdminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin" },
  reviewedAt: Date,
  reviewReason: { type: String, required: true, maxlength: 500 },
}, { timestamps: true });
platformMfaResetRequestSchema.index({ adminId: 1, status: 1, requestedAt: -1 });
// A user can have only one active recovery workflow. This is the concurrency guard
// for simultaneous reset requests; the route translates duplicate-key races to 409.
platformMfaResetRequestSchema.index(
  { adminId: 1 },
  { unique: true, partialFilterExpression: { status: "pending" }, name: "uniq_pending_mfa_reset_per_admin" },
);
export const PlatformMfaResetRequest = model("PlatformMfaResetRequest", platformMfaResetRequestSchema);
