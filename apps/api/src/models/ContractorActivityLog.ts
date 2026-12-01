import { Schema, model } from "mongoose";
import { tenancyPlugin } from "../core/tenancyPlugin";

const contractorActivitySchema = new Schema({
  actorId: { type: Schema.Types.ObjectId, ref: "User" },
  action: { type: String, required: true, maxlength: 120 },
  resourceType: { type: String, required: true, maxlength: 100 },
  resourceId: { type: String, maxlength: 120 },
  meta: { type: Schema.Types.Mixed, select: false },
  ip: { type: String, maxlength: 80 },
  at: { type: Date, default: Date.now, immutable: true, index: true },
}, { versionKey: false });
contractorActivitySchema.plugin(tenancyPlugin);
contractorActivitySchema.index({ companyId: 1, actorId: 1, at: -1 });
for (const operation of ["updateOne", "updateMany", "findOneAndUpdate", "findOneAndReplace", "findOneAndDelete", "deleteOne", "deleteMany", "replaceOne"] as const) {
  contractorActivitySchema.pre(operation, function () { throw new Error("Contractor activity records are append-only"); });
}
contractorActivitySchema.pre("bulkWrite", function () { throw new Error("Contractor activity records are append-only"); });
contractorActivitySchema.pre("save", function (next) {
  if (!this.isNew) return next(new Error("Contractor activity records are append-only"));
  next();
});
contractorActivitySchema.pre("deleteOne", { document: true, query: false }, function (next) { next(new Error("Contractor activity records are append-only")); });
export const ContractorActivityLog = model("ContractorActivityLog", contractorActivitySchema);
