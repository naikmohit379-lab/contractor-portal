import { Schema, model } from "mongoose";
import { PLATFORM_PERMISSIONS, PLATFORM_ROLES } from "../services/superAdmin/permissions";

const platformAdminSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: PLATFORM_ROLES, required: true },
  permissions: { type: [{ type: String, enum: PLATFORM_PERMISSIONS }], default: [] },
  authorizedCompanyIds: { type: [{ type: Schema.Types.ObjectId, ref: "Company" }], default: [] },
  status: { type: String, enum: ["active", "disabled"], default: "active", index: true },
  mfaEnabled: { type: Boolean, default: false },
  lastTotpStep: Number,
  mfaSecretEncrypted: { type: String, select: false },
  pendingMfaSecretEncrypted: { type: String, select: false },
  recoveryCodeHashes: { type: [String], select: false, default: [] },
  createdByAdminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin" },
  lastLoginAt: Date,
  deactivatedAt: Date,
}, { timestamps: true });

export const PlatformAdmin = model("PlatformAdmin", platformAdminSchema);
