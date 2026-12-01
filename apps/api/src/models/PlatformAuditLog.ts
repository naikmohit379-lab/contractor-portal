import { Schema, model } from "mongoose";

const platformAuditSchema = new Schema({
  actorId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin" },
  actorRole: { type: String, required: true },
  action: { type: String, required: true, maxlength: 120 },
  resourceType: { type: String, required: true, maxlength: 100 },
  resourceId: { type: String, maxlength: 120 },
  contractorId: { type: Schema.Types.ObjectId, ref: "Company" },
  reason: { type: String, maxlength: 500 },
  supportSessionId: { type: Schema.Types.ObjectId, ref: "SupportAccessSession" },
  requestId: { type: String, maxlength: 100 },
  ip: { type: String, maxlength: 80 },
  userAgent: { type: String, maxlength: 300 },
  details: { type: Schema.Types.Mixed, select: false },
  at: { type: Date, default: Date.now, immutable: true, index: true },
}, { versionKey: false });
platformAuditSchema.index({ contractorId: 1, at: -1 });
platformAuditSchema.index({ actorId: 1, at: -1 });
platformAuditSchema.index({ action: 1, at: -1 });
for (const operation of ["updateOne", "updateMany", "findOneAndUpdate", "findOneAndReplace", "findOneAndDelete", "deleteOne", "deleteMany", "replaceOne"] as const) {
  platformAuditSchema.pre(operation, function () { throw new Error("Platform audit records are append-only"); });
}
platformAuditSchema.pre("bulkWrite", function () { throw new Error("Platform audit records are append-only"); });
platformAuditSchema.pre("save", function (next) {
  if (!this.isNew) return next(new Error("Platform audit records are append-only"));
  next();
});
platformAuditSchema.pre("deleteOne", { document: true, query: false }, function (next) { next(new Error("Platform audit records are append-only")); });

export const PlatformAuditLog = model("PlatformAuditLog", platformAuditSchema);
