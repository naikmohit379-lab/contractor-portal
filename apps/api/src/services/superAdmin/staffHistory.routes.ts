import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../core/auth";
import { asyncHandler, requirePermission, validate } from "../../core/http";
import { ContractorActivityLog } from "../../models/ContractorActivityLog";
import { PlatformAuditLog } from "../../models/PlatformAuditLog";
import { SupportAccessSession } from "../../models/SupportAccessSession";
import { withPlatformTransaction, writePlatformAudit } from "./transactions";

export const staffHistoryRouter = Router();
const querySchema = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25), actorId: z.string().regex(/^[a-f\d]{24}$/i).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() });

staffHistoryRouter.get("/staff-access-history", requireAuth, requirePermission("user:manage"), validate({ query: querySchema }), asyncHandler(async (req, res) => {
  const { page, pageSize, actorId, from, to } = req.query as unknown as z.infer<typeof querySchema>;
  const filter: Record<string, any> = {};
  if (actorId) filter.actorId = actorId;
  if (from || to) filter.at = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  const expiredSessions = await SupportAccessSession.find({ companyId: req.auth!.companyId, revokedAt: null, expiresAt: { $lte: new Date() } }).limit(100);
  for (const session of expiredSessions) {
    await withPlatformTransaction(async (transaction) => {
      const now = new Date();
      const expired = await SupportAccessSession.findOneAndUpdate({ _id: session._id, revokedAt: null, expiresAt: { $lte: now } }, { $set: { revokedAt: now } }, { new: true, session: transaction });
      if (expired) await writePlatformAudit({ actorRole: "system", action: "support_access.session_expired", resourceType: "SupportAccessSession", resourceId: expired.id, contractorId: expired.companyId, reason: expired.reason, supportSessionId: expired._id, details: { requesterAdminId: String(expired.adminId), approvedByAdminId: String(expired.approvedByAdminId), permissions: expired.permissions, expiresAt: expired.expiresAt } }, transaction);
    });
  }
  const [items, total, supportEvents] = await Promise.all([
    ContractorActivityLog.find(filter).sort({ at: -1 }).skip((page - 1) * pageSize).limit(pageSize).select("actorId action resourceType resourceId at ip").populate("actorId", "name email role"),
    ContractorActivityLog.countDocuments(filter),
    PlatformAuditLog.find({ contractorId: req.auth!.companyId, action: { $in: ["support_access.session_started", "support_access.session_revoked", "support_access.session_expired"] } }).sort({ at: -1 }).limit(100).select("actorId actorRole action resourceId at reason details").populate("actorId", "name email"),
  ]);
  res.json({ items: items.map((entry: any) => ({ id: entry.id, actor: entry.actorId ? { id: entry.actorId.id, name: entry.actorId.name, email: entry.actorId.email, role: entry.actorId.role } : null, action: entry.action, resourceType: entry.resourceType, resourceId: entry.resourceId, at: entry.at.toISOString(), ip: entry.ip })), supportEvents: supportEvents.map((entry: any) => ({ id: entry.id, admin: entry.actorId ? { name: entry.actorId.name, email: entry.actorId.email } : null, actorType: entry.actorRole, action: entry.action, sessionId: entry.resourceId, at: entry.at.toISOString(), reason: entry.reason })), page, pageSize, total });
}));
