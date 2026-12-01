import type { Request } from "express";
import type { ClientSession } from "mongoose";
import { PlatformAuditLog } from "../../models/PlatformAuditLog";

export async function platformAudit(req: Request, action: string, resourceType: string, resourceId?: string, options: { contractorId?: string; reason?: string; supportSessionId?: string; details?: unknown } = {}, session?: ClientSession) {
  const actor = req.platformAdmin;
  const entry = {
    actorId: actor?.adminId,
    actorRole: actor?.role ?? "unauthenticated",
    action,
    resourceType,
    resourceId,
    contractorId: options.contractorId,
    reason: options.reason,
    supportSessionId: options.supportSessionId,
    details: options.details,
    ip: req.ip?.slice(0, 80),
    userAgent: req.get("user-agent")?.slice(0, 300),
  };
  if (session) await PlatformAuditLog.create([entry], { session });
  else await PlatformAuditLog.create(entry);
}
