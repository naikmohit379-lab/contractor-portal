import type { Request } from "express";
import type { Types } from "mongoose";
import { AuditLog } from "../models/AuditLog";
import { ContractorActivityLog } from "../models/ContractorActivityLog";

export async function recordContractorActivity(input: { companyId: unknown; actorId?: unknown; action: string; resourceType: string; resourceId?: unknown; meta?: unknown; ip?: string }) {
  await ContractorActivityLog.create({ companyId: input.companyId, actorId: input.actorId, action: input.action, resourceType: input.resourceType, resourceId: input.resourceId == null ? undefined : String(input.resourceId), meta: input.meta, ip: input.ip?.slice(0, 80) });
}

/** Append-only record of who did what. Call inside an authenticated request. */
export async function audit(req: Request, action: string, entity: string, entityId: Types.ObjectId | string, meta?: unknown) {
  await AuditLog.create({ actorId: req.auth?.userId, action, entity, entityId, meta, ip: req.ip });
  if (req.auth?.companyId) await recordContractorActivity({ companyId: req.auth.companyId, actorId: req.auth.userId, action, resourceType: entity, resourceId: entityId, meta, ip: req.ip });
}
