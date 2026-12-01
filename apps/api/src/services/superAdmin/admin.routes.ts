import crypto from "node:crypto";
import mongoose from "mongoose";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { asyncHandler, validate } from "../../core/http";
import { hashPassword } from "../../core/password";
import { AppError, notFound } from "../../core/errors";
import { Company } from "../../models/Company";
import { Job } from "../../models/Job";
import { PlatformAdmin } from "../../models/PlatformAdmin";
import { PlatformAdminInvite } from "../../models/PlatformAdminInvite";
import { PlatformAdminSession } from "../../models/PlatformAdminSession";
import { PlatformAuditLog } from "../../models/PlatformAuditLog";
import { PlatformMfaResetRequest } from "../../models/PlatformMfaResetRequest";
import { SupportAccessSession } from "../../models/SupportAccessSession";
import { User } from "../../models/User";
import { PLATFORM_PERMISSIONS, permissionAllowedForRole, platformPermissionForSupport } from "./permissions";
import { requirePlatformAdmin, requirePlatformPermission, requirePlatformSameOrigin } from "./platformAuth";
import { companyScope } from "./scope";
import { tenantBypassOptions } from "../../core/tenancyPlugin";
import { withApprovedSupportScope } from "./supportScope";
import { withPlatformTransaction, writePlatformAudit } from "./transactions";

export const superAdminAdminRouter = Router();
const pageSchema = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25), search: z.string().trim().max(100).optional(), companyId: z.string().regex(/^[a-f\d]{24}$/i).optional(), supportSessionId: z.string().regex(/^[a-f\d]{24}$/i).optional() });
const companyIdsSchema = z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(500).default([]);
const createSchema = z.object({ name: z.string().trim().min(2).max(120), email: z.string().trim().toLowerCase().email(), role: z.enum(["platform_admin", "support_admin"]), permissions: z.array(z.enum(PLATFORM_PERMISSIONS)).max(PLATFORM_PERMISSIONS.length).default([]), authorizedCompanyIds: companyIdsSchema });
const updateSchema = z.object({ name: z.string().trim().min(2).max(120).optional(), role: z.enum(["platform_admin", "support_admin"]).optional(), permissions: z.array(z.enum(PLATFORM_PERMISSIONS)).max(PLATFORM_PERMISSIONS.length).optional(), authorizedCompanyIds: companyIdsSchema.optional() }).refine((v) => Object.keys(v).length > 0);
const statusSchema = z.object({ status: z.enum(["active", "disabled"]), reason: z.string().trim().min(8).max(500) });
const mfaResetSchema = z.object({ reason: z.string().trim().min(8).max(500) });
const hashToken = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
const resendLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });
const administratorMutationLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_INVITE_RESENDS = 3;

async function deliverInvite(email: string, name: string, inviteUrl: string) {
  const { env } = await import("../../config/env");
  if (env.EMAIL_PROVIDER !== "resend" || !env.RESEND_API_KEY) return "email_not_configured" as const;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [email], subject: "Your Roofora administrator invitation", text: `Hello ${name},\n\nUse this one-time link to activate your Roofora platform administrator account and enroll MFA. The link expires in 24 hours.\n\n${inviteUrl}\n\nIf you did not expect this invitation, ignore this message.` }),
    });
    return response.ok ? "sent" as const : "delivery_failed" as const;
  } catch {
    // Do not log the provider error or invitation URL; the URL contains a bearer token.
    return "delivery_failed" as const;
  }
}

function invitationUrl(webOrigin: string, rawToken: string) {
  // URL fragments are not sent in HTTP requests or standard access logs.
  return `${webOrigin.replace(/\/$/, "")}/super-admin/activate#token=${encodeURIComponent(rawToken)}`;
}

superAdminAdminRouter.use(requirePlatformSameOrigin, requirePlatformAdmin);

superAdminAdminRouter.get("/administrators", requirePlatformPermission("platform_admins.manage"), validate({ query: pageSchema }), asyncHandler(async (req, res) => {
  const { page, pageSize, search } = req.query as unknown as z.infer<typeof pageSchema>;
  const filter = search ? { $or: [{ name: { $regex: search, $options: "i" } }, { email: { $regex: search, $options: "i" } }] } : {};
  const [items, total, invites] = await Promise.all([
    PlatformAdmin.find(filter).select("name email role permissions authorizedCompanyIds status mfaEnabled lastLoginAt createdAt deactivatedAt createdByAdminId").populate("createdByAdminId", "name email").sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize),
    PlatformAdmin.countDocuments(filter),
    PlatformAdminInvite.find({ acceptedAt: null, expiresAt: { $gt: new Date() }, ...(search ? { $or: [{ name: { $regex: search, $options: "i" } }, { email: { $regex: search, $options: "i" } }] } : {}) }).select("name email role permissions createdAt expiresAt deliveryStatus resendCount").sort({ createdAt: -1 }).limit(pageSize),
  ]);
  await PlatformAuditLog.create({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "platform_admin.administrators_viewed", resourceType: "PlatformAdmin", details: { page, pageSize, resultCount: items.length }, ip: req.ip?.slice(0, 80) });
  res.json({ items: items.map((a: any) => ({ id: a.id, name: a.name, email: a.email, role: a.role, permissions: a.permissions, authorizedCompanyIds: a.authorizedCompanyIds.map(String), status: a.status, mfaEnabled: a.mfaEnabled, lastLoginAt: a.lastLoginAt?.toISOString(), createdAt: a.createdAt.toISOString(), deactivatedAt: a.deactivatedAt?.toISOString(), createdBy: a.createdByAdminId ? { id: a.createdByAdminId.id, name: a.createdByAdminId.name, email: a.createdByAdminId.email } : null })), invites: invites.map((i: any) => ({ id: i.id, name: i.name, email: i.email, role: i.role, permissions: i.permissions, authorizedCompanyIds: i.authorizedCompanyIds.map(String), createdAt: i.createdAt.toISOString(), expiresAt: i.expiresAt.toISOString(), deliveryStatus: i.deliveryStatus ?? "pending", resendCount: i.resendCount ?? 0 })), page, pageSize, total });
}));

superAdminAdminRouter.post("/administrators", administratorMutationLimiter, requirePlatformPermission("platform_admins.manage"), validate({ body: createSchema }), asyncHandler(async (req, res) => {
  if (req.body.role === "platform_super_admin") throw new AppError(403, "role_not_assignable", "The initial Super Admin is created only through the secure bootstrap process");
  const email = req.body.email.toLowerCase();
  if (req.body.permissions.some((permission: string) => !permissionAllowedForRole(req.body.role, permission as any))) throw new AppError(422, "role_permission_invalid", "One or more permissions are not allowed for this administrator role");
  const authorizedCompanyIds = [...new Set(req.body.authorizedCompanyIds)];
  if (authorizedCompanyIds.length && await Company.countDocuments({ _id: { $in: authorizedCompanyIds } }) !== authorizedCompanyIds.length) throw new AppError(422, "contractor_assignment_invalid", "One or more assigned contractors do not exist");
  if (await PlatformAdmin.exists({ email }) || await PlatformAdminInvite.exists({ email, acceptedAt: null, expiresAt: { $gt: new Date() } })) throw new AppError(409, "email_in_use", "An administrator account or invitation already uses this email");
  if (await User.exists({ email }).setOptions(tenantBypassOptions())) throw new AppError(409, "email_in_use", "This email is already used by a contractor account");
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const invite = await withPlatformTransaction(async (session) => {
    const [created] = await PlatformAdminInvite.create([{ ...req.body, authorizedCompanyIds, email, tokenHash: hashToken(rawToken), createdByAdminId: req.platformAdmin!.adminId, expiresAt: new Date(Date.now() + INVITE_TTL_MS), deliveryStatus: "pending" }], { session });
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "platform_admin.invited", resourceType: "PlatformAdminInvite", resourceId: created.id, details: { email, role: req.body.role, permissions: req.body.permissions, deliveryStatus: "pending" }, ip: req.ip?.slice(0, 80) }, session);
    return created;
  });
  const { env } = await import("../../config/env");
  const deliveryStatus = await deliverInvite(email, req.body.name, invitationUrl(env.WEB_ORIGIN, rawToken));
  await withPlatformTransaction(async (session) => {
    const updated = await PlatformAdminInvite.findOneAndUpdate({ _id: invite._id, tokenHash: hashToken(rawToken), acceptedAt: null }, { $set: { deliveryStatus } }, { new: true, session });
    if (!updated) throw new AppError(409, "invitation_unavailable", "The invitation changed while delivery was being recorded");
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "platform_admin.invitation_delivery_updated", resourceType: "PlatformAdminInvite", resourceId: updated.id, details: { email, deliveryStatus }, ip: req.ip?.slice(0, 80) }, session);
  });
  res.status(201).json({ id: invite.id, deliveryStatus });
}));

superAdminAdminRouter.post("/administrators/invitations/:id/resend", resendLimiter, requirePlatformPermission("platform_admins.manage"), validate({ params: z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) }) }), asyncHandler(async (req, res) => {
  const now = new Date();
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const invite = await withPlatformTransaction(async (session) => {
    const updated = await PlatformAdminInvite.findOneAndUpdate({
    _id: req.params.id,
    acceptedAt: null,
    expiresAt: { $gt: now },
    $and: [
      { $or: [{ resendCount: { $lt: MAX_INVITE_RESENDS } }, { resendCount: { $exists: false } }] },
      { $or: [{ lastResentAt: { $exists: false } }, { lastResentAt: null }, { lastResentAt: { $lte: new Date(now.getTime() - RESEND_COOLDOWN_MS) } }] },
    ],
  }, {
    $set: { tokenHash: hashToken(rawToken), lastResentAt: now, expiresAt: new Date(now.getTime() + INVITE_TTL_MS), deliveryStatus: "pending" },
    $inc: { resendCount: 1 },
  }, { new: true, session });
    if (!updated) return null;
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "platform_admin.invitation_resent", resourceType: "PlatformAdminInvite", resourceId: updated.id, details: { email: updated.email, deliveryStatus: "pending", resendCount: updated.resendCount }, ip: req.ip?.slice(0, 80) }, session);
    return updated;
  });

  if (!invite) {
    const current = await PlatformAdminInvite.findById(req.params.id).select("acceptedAt expiresAt resendCount lastResentAt");
    if (!current) throw notFound("Invitation");
    if (current.acceptedAt) throw new AppError(409, "invitation_already_accepted", "This invitation has already been accepted");
    if (current.expiresAt <= now) throw new AppError(410, "invitation_expired", "This invitation has expired; create a new invitation");
    const cooldownRemaining = current.lastResentAt ? Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - (now.getTime() - current.lastResentAt.getTime())) / 1000)) : 0;
    if ((current.resendCount ?? 0) >= MAX_INVITE_RESENDS || cooldownRemaining > 0) {
      throw new AppError(429, "invitation_resend_limited", cooldownRemaining ? `Wait ${cooldownRemaining} seconds before resending this invitation` : "This invitation has reached its resend limit; create a new invitation");
    }
    throw new AppError(409, "invitation_unavailable", "This invitation cannot be resent");
  }

  const { env } = await import("../../config/env");
  const deliveryStatus = await deliverInvite(invite.email, invite.name, invitationUrl(env.WEB_ORIGIN, rawToken));
  await withPlatformTransaction(async (session) => {
    const updated = await PlatformAdminInvite.findOneAndUpdate({ _id: invite._id, tokenHash: hashToken(rawToken), acceptedAt: null }, { $set: { deliveryStatus } }, { new: true, session });
    if (!updated) throw new AppError(409, "invitation_unavailable", "The invitation changed while delivery was being recorded");
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "platform_admin.invitation_delivery_updated", resourceType: "PlatformAdminInvite", resourceId: updated.id, details: { email: updated.email, deliveryStatus, resendCount: updated.resendCount }, ip: req.ip?.slice(0, 80) }, session);
  });
  res.json({ id: invite.id, deliveryStatus, resendCount: invite.resendCount, expiresAt: invite.expiresAt.toISOString() });
}));

superAdminAdminRouter.patch("/administrators/:id", administratorMutationLimiter, requirePlatformPermission("platform_admins.manage"), validate({ params: z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) }), body: updateSchema }), asyncHandler(async (req, res) => {
  if (req.params.id === req.platformAdmin!.adminId) throw new AppError(409, "self_change_denied", "You cannot change your own role or permissions");
  const admin = await withPlatformTransaction(async (session) => {
    const target = await PlatformAdmin.findById(req.params.id).session(session);
    if (!target) throw notFound("Platform administrator");
    if (target.role === "platform_super_admin") throw new AppError(403, "super_admin_protected", "A Super Admin cannot be modified here");
    const effectiveRole = req.body.role ?? target.role;
    const effectivePermissions = req.body.permissions ?? target.permissions;
    const authorizedCompanyIds = req.body.authorizedCompanyIds ? [...new Set(req.body.authorizedCompanyIds)] : target.authorizedCompanyIds.map(String);
    if (req.body.authorizedCompanyIds && authorizedCompanyIds.length && await Company.countDocuments({ _id: { $in: authorizedCompanyIds } }).session(session) !== authorizedCompanyIds.length) throw new AppError(422, "contractor_assignment_invalid", "One or more assigned contractors do not exist");
    if (effectivePermissions.some((permission: string) => !permissionAllowedForRole(effectiveRole as any, permission as any))) throw new AppError(422, "role_permission_invalid", "One or more permissions are not allowed for this administrator role");
    const before = { name: target.name, role: target.role, permissions: target.permissions, authorizedCompanyIds: target.authorizedCompanyIds.map(String) };
    target.set({ ...req.body, ...(req.body.authorizedCompanyIds ? { authorizedCompanyIds } : {}) });
    await target.save({ session });
    const assigned = new Set(target.authorizedCompanyIds.map(String));
    const activeSupportSessions = await SupportAccessSession.find({ adminId: target._id, revokedAt: null, expiresAt: { $gt: new Date() } }).session(session);
    for (const supportSession of activeSupportSessions) {
      const stillAssigned = assigned.has(String(supportSession.companyId));
      const stillPermitted = supportSession.permissions.every((permission) => {
        const required = platformPermissionForSupport(permission);
        return permissionAllowedForRole(target.role as any, required) && target.permissions.includes(required);
      });
      if (stillAssigned && stillPermitted) continue;
      const revokedAt = new Date();
      const revoked = await SupportAccessSession.findOneAndUpdate({ _id: supportSession._id, revokedAt: null }, { $set: { revokedAt } }, { new: true, session });
      if (revoked) await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "support_access.session_revoked_authorization_changed", resourceType: "SupportAccessSession", resourceId: revoked.id, contractorId: revoked.companyId, reason: "Requester company assignment or permissions changed", supportSessionId: revoked._id, details: { requesterAdminId: target.id }, ip: req.ip?.slice(0, 80) }, session);
    }
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "platform_admin.permissions_updated", resourceType: "PlatformAdmin", resourceId: target.id, details: { before, after: { name: target.name, role: target.role, permissions: target.permissions, authorizedCompanyIds: target.authorizedCompanyIds.map(String) } }, ip: req.ip?.slice(0, 80) }, session);
    return target;
  });
  res.json({ id: admin.id, name: admin.name, email: admin.email, role: admin.role, permissions: admin.permissions, authorizedCompanyIds: admin.authorizedCompanyIds.map(String) });
}));

superAdminAdminRouter.patch("/administrators/:id/status", administratorMutationLimiter, requirePlatformPermission("platform_admins.manage"), validate({ params: z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) }), body: statusSchema }), asyncHandler(async (req, res) => {
  if (req.params.id === req.platformAdmin!.adminId) throw new AppError(409, "self_change_denied", "You cannot deactivate your own account");
  const admin = await withPlatformTransaction(async (session) => {
    const target = await PlatformAdmin.findById(req.params.id).session(session);
    if (!target) throw notFound("Platform administrator");
    if (target.role === "platform_super_admin") throw new AppError(403, "super_admin_protected", "A Super Admin account requires a separate protected workflow");
    const now = new Date();
    target.status = req.body.status;
    target.deactivatedAt = req.body.status === "disabled" ? now : undefined;
    await target.save({ session });
    if (req.body.status === "disabled") await PlatformAdminSession.updateMany({ adminId: target._id, revokedAt: null }, { $set: { revokedAt: now } }, { session });
    if (req.body.status === "disabled") {
      const activeSupportSessions = await SupportAccessSession.find({ adminId: target._id, revokedAt: null, expiresAt: { $gt: now } }).session(session);
      for (const supportSession of activeSupportSessions) {
        const revoked = await SupportAccessSession.findOneAndUpdate({ _id: supportSession._id, revokedAt: null }, { $set: { revokedAt: now } }, { new: true, session });
        if (revoked) await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "support_access.session_revoked_admin_disabled", resourceType: "SupportAccessSession", resourceId: revoked.id, contractorId: revoked.companyId, reason: req.body.reason, supportSessionId: revoked._id, details: { requesterAdminId: target.id }, ip: req.ip?.slice(0, 80) }, session);
      }
    }
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: `platform_admin.${req.body.status}`, resourceType: "PlatformAdmin", resourceId: target.id, reason: req.body.reason, ip: req.ip?.slice(0, 80) }, session);
    return target;
  });
  res.json({ id: admin.id, status: admin.status, deactivatedAt: admin.deactivatedAt?.toISOString() });
}));

superAdminAdminRouter.get("/mfa-reset-requests", requirePlatformPermission("platform_admins.manage"), asyncHandler(async (_req, res) => {
  const items = await PlatformMfaResetRequest.find({ status: "pending" }).populate("adminId", "name email role").sort({ requestedAt: 1 }).limit(100);
  await PlatformAuditLog.create({ actorId: _req.platformAdmin!.adminId, actorRole: _req.platformAdmin!.role, action: "platform_admin.mfa_reset_requests_viewed", resourceType: "PlatformMfaResetRequest", details: { resultCount: items.length }, ip: _req.ip?.slice(0, 80) });
  res.json({ items: items.map((item: any) => ({ id: item.id, admin: item.adminId ? { id: item.adminId.id, name: item.adminId.name, email: item.adminId.email, role: item.adminId.role } : null, reason: item.reviewReason, requestedAt: item.requestedAt.toISOString() })) });
}));

superAdminAdminRouter.post("/mfa-reset-requests/:id/approve", administratorMutationLimiter, requirePlatformPermission("platform_admins.manage"), validate({ params: z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) }), body: mfaResetSchema }), asyncHandler(async (req, res) => {
  const transaction = await mongoose.startSession();
  let targetId: string | undefined;
  try {
    await transaction.withTransaction(async () => {
      const reset = await PlatformMfaResetRequest.findOne({ _id: req.params.id, status: "pending" }).session(transaction);
      if (!reset) throw notFound("Pending MFA reset request");
      if (String(reset.adminId) === req.platformAdmin!.adminId) throw new AppError(403, "self_approval_denied", "An administrator cannot approve their own MFA reset");
      const now = new Date();
      const claimed = await PlatformMfaResetRequest.findOneAndUpdate({ _id: reset._id, status: "pending" }, { $set: { status: "approved", reviewedByAdminId: req.platformAdmin!.adminId, reviewedAt: now, reviewReason: req.body.reason } }, { new: true, session: transaction });
      if (!claimed) throw notFound("Pending MFA reset request");
      const target = await PlatformAdmin.findOneAndUpdate({ _id: claimed.adminId, status: "active" }, { $set: { mfaEnabled: false }, $unset: { mfaSecretEncrypted: 1, pendingMfaSecretEncrypted: 1, lastTotpStep: 1 } }, { new: true, session: transaction });
      if (!target) throw notFound("Active platform administrator");
      // Clear all recovery hashes in the same transaction without loading secrets into the route.
      await PlatformAdmin.updateOne({ _id: target._id }, { $set: { recoveryCodeHashes: [] } }, { session: transaction });
      await PlatformAdminSession.updateMany({ adminId: target._id, revokedAt: null }, { $set: { revokedAt: now } }, { session: transaction });
      await PlatformAuditLog.create([{ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "platform_admin.mfa_reset_approved", resourceType: "PlatformAdmin", resourceId: target.id, reason: req.body.reason, details: { requestId: claimed.id }, ip: req.ip?.slice(0, 80) }], { session: transaction });
      targetId = target.id;
    });
  } finally {
    await transaction.endSession();
  }
  if (!targetId) throw new AppError(500, "mfa_reset_failed", "The MFA reset could not be completed");
  res.json({ status: "approved", reEnrollmentRequired: true });
}));

superAdminAdminRouter.get("/contractors", requirePlatformPermission("contractors.read"), validate({ query: pageSchema }), asyncHandler(async (req, res) => {
  const { page, pageSize, search, companyId } = req.query as unknown as z.infer<typeof pageSchema>;
  const result = await withApprovedSupportScope(req, companyId, "company.read", async (support, transaction) => {
    const filter = { _id: support.companyId, ...(search ? { name: { $regex: search, $options: "i" } } : {}) };
    const items = await Company.find(filter).session(transaction).select("name slug plan settings.country settings.currency settings.timezone createdAt updatedAt").sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize);
    const total = await Company.countDocuments(filter).session(transaction);
    const ids = items.map((company) => company._id);
    const userRows = await User.aggregate([{ $match: { companyId: { $in: ids } } }, { $group: { _id: "$companyId", count: { $sum: 1 } } }]).option(tenantBypassOptions()).session(transaction);
    const projectRows = await Job.aggregate([{ $match: { companyId: { $in: ids } } }, { $group: { _id: "$companyId", count: { $sum: 1 } } }]).option(tenantBypassOptions()).session(transaction);
    const usersByCompany = new Map(userRows.map((row: any) => [String(row._id), row.count]));
    const jobsByCompany = new Map(projectRows.map((row: any) => [String(row._id), row.count]));
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "platform_admin.contractors_viewed", resourceType: "Company", details: { page, pageSize, resultCount: items.length, companyId: String(support.companyId) }, contractorId: support.companyId, supportSessionId: support._id, ip: req.ip?.slice(0, 80) }, transaction);
    return { items: items.map((company) => ({ id: company.id, name: company.name, slug: company.slug, plan: company.plan, country: company.settings?.country, currency: company.settings?.currency, timezone: company.settings?.timezone, createdAt: company.createdAt.toISOString(), updatedAt: company.updatedAt.toISOString(), userCount: usersByCompany.get(company.id) ?? 0, projectCount: jobsByCompany.get(company.id) ?? 0 })), page, pageSize, total };
  });
  res.json(result);
}));
