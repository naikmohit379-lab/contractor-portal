import type { Request } from "express";
import mongoose from "mongoose";
import type { ClientSession } from "mongoose";
import { AppError } from "../../core/errors";
import { SupportAccessSession } from "../../models/SupportAccessSession";
import { PlatformAdmin } from "../../models/PlatformAdmin";
import { SupportAccessRequest } from "../../models/SupportAccessRequest";
import { hasPlatformPermission, platformPermissionForSupport, type SupportSessionPermission } from "./permissions";
import { withPlatformTransaction, writePlatformAudit } from "./transactions";

declare global {
  namespace Express { interface Request { supportAccessSession?: any } }
}

/** Requires a live, approved, administrator-owned session for exactly one contractor. */
export async function requireApprovedSupportScope(req: Request, requestedCompanyId: string | undefined, permission: SupportSessionPermission | SupportSessionPermission[], transaction: ClientSession, supportSessionIdOverride?: string) {
  const sessionId = supportSessionIdOverride ?? (typeof req.query.supportSessionId === "string" ? req.query.supportSessionId : "");
  if (!mongoose.isValidObjectId(sessionId) || !req.platformAdmin) throw new AppError(403, "support_session_required", "An approved support session is required to view contractor data");
  const now = new Date();
  const currentAdmin = await PlatformAdmin.findOne({ _id: req.platformAdmin.adminId, status: "active", mfaEnabled: true }).session(transaction);
  const requiredPermissions = Array.isArray(permission) ? permission : [permission];
  if (!currentAdmin || currentAdmin.status !== "active" || !currentAdmin.mfaEnabled || requiredPermissions.some((required) => !hasPlatformPermission({ role: currentAdmin.role as any, permissions: currentAdmin.permissions }, platformPermissionForSupport(required)))) {
    throw new AppError(403, "support_session_unavailable", "Current administrator access does not allow this contractor data view");
  }
  const session = await SupportAccessSession.findOneAndUpdate({
    _id: sessionId,
    adminId: req.platformAdmin.adminId,
    revokedAt: null,
    expiresAt: { $gt: now },
    permissions: { $all: requiredPermissions },
  }, { $set: { lastAccessAt: now } }, { new: true, session: transaction });
  if (!session || (requestedCompanyId && String(session.companyId) !== requestedCompanyId)) {
    throw new AppError(403, "support_session_unavailable", "An active support session for the requested contractor and permission is required");
  }
  if (session.permissions.some((granted) => !hasPlatformPermission({ role: currentAdmin.role as any, permissions: currentAdmin.permissions }, platformPermissionForSupport(granted)))) {
    throw new AppError(403, "support_session_unavailable", "Current administrator access does not allow all permissions in this support session");
  }
  if (currentAdmin.role !== "platform_super_admin" && !currentAdmin.authorizedCompanyIds.some((id) => String(id) === String(session.companyId))) {
    throw new AppError(403, "support_session_unavailable", "Current administrator access does not allow this contractor data view");
  }
  const request = await SupportAccessRequest.findOne({ _id: session.requestId, status: "approved", sessionId: session._id, companyId: session.companyId, requestedByAdminId: currentAdmin._id }).session(transaction);
  if (!request || request.status !== "approved" || String(request.sessionId) !== String(session._id) || String(request.companyId) !== String(session.companyId) || String(request.requestedByAdminId) !== String(currentAdmin._id)) {
    throw new AppError(403, "support_session_unavailable", "This support session no longer has an approved request");
  }
  req.supportAccessSession = session;
  return session;
}

export async function withApprovedSupportScope<T>(
  req: Request,
  requestedCompanyId: string | undefined,
  permission: SupportSessionPermission,
  work: (session: Awaited<ReturnType<typeof requireApprovedSupportScope>>, transaction: ClientSession) => Promise<T>,
  supportSessionId?: string,
) {
  const sessionId = supportSessionId ?? (typeof req.query.supportSessionId === "string" ? req.query.supportSessionId : "");
  try {
    return await withPlatformTransaction(async (transaction) => {
      const support = await requireApprovedSupportScope(req, requestedCompanyId, permission, transaction, supportSessionId);
      return work(support, transaction);
    });
  } catch (error) {
    if (
      error instanceof AppError && error.status === 403 && error.code === "support_session_unavailable" &&
      req.platformAdmin && mongoose.isValidObjectId(sessionId)
    ) {
      await withPlatformTransaction((transaction) => writePlatformAudit({
        actorId: req.platformAdmin!.adminId,
        actorRole: req.platformAdmin!.role,
        action: "support_access.data_access_denied",
        resourceType: "SupportAccessSession",
        resourceId: sessionId,
        supportSessionId: new mongoose.Types.ObjectId(sessionId),
        details: { requestedPermission: permission, denialCode: error.code },
        ip: req.ip?.slice(0, 80),
        userAgent: req.get("user-agent")?.slice(0, 300),
      }, transaction));
    }
    throw error;
  }
}
