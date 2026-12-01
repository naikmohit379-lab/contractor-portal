import crypto from "node:crypto";
import mongoose from "mongoose";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { env } from "../../config/env";
import { asyncHandler, validate } from "../../core/http";
import { hashPassword, verifyPassword } from "../../core/password";
import { tenantBypassOptions } from "../../core/tenancyPlugin";
import { AppError, unauthenticated } from "../../core/errors";
import { PlatformAdmin } from "../../models/PlatformAdmin";
import { PlatformAdminSession } from "../../models/PlatformAdminSession";
import { PlatformAuditLog } from "../../models/PlatformAuditLog";
import { PlatformMfaResetRequest } from "../../models/PlatformMfaResetRequest";
import { PlatformAdminInvite } from "../../models/PlatformAdminInvite";
import { User } from "../../models/User";
import { clearPlatformCookie, createPlatformSession, PLATFORM_COOKIE, requirePlatformSameOrigin, requirePlatformStage, setPlatformCookie } from "./platformAuth";
import { buildTotpEnrollment, createTotpSecret, decryptTotpSecret, encryptTotpSecret, hashRecoveryCode, matchedTotpStep, newRecoveryCodes } from "./mfa";
import { withPlatformTransaction, writePlatformAudit } from "./transactions";

export const superAdminAuthRouter = Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false });
const mfaLimiter = rateLimit({ windowMs: 5 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(128) });
const codeSchema = z.object({ code: z.string().trim().min(6).max(32) });
const resetRequestSchema = z.object({ reason: z.string().trim().min(15).max(500) });
const acceptInviteSchema = z.object({ token: z.string().min(30).max(200), password: z.string().min(12).max(128) });
const hashToken = (v: string) => crypto.createHash("sha256").update(v).digest("hex");

async function claimTotpStep(adminId: unknown, step: number, session?: mongoose.ClientSession) {
  const result = await PlatformAdmin.updateOne(
    { _id: adminId, $or: [{ lastTotpStep: { $lt: step } }, { lastTotpStep: { $exists: false } }] },
    { $set: { lastTotpStep: step } },
    session ? { session } : {},
  );
  return result.modifiedCount === 1;
}

superAdminAuthRouter.use(requirePlatformSameOrigin);

superAdminAuthRouter.post("/accept-invite", loginLimiter, validate({ body: acceptInviteSchema }), asyncHandler(async (req, res) => {
  if (!env.PLATFORM_ADMIN_ENABLED) return res.status(404).json({ error: { code: "not_found", message: "Route not found" } });
  let admin;
  try {
    admin = await withPlatformTransaction(async (transaction) => {
      const invite = await PlatformAdminInvite.findOneAndUpdate({ tokenHash: hashToken(req.body.token), acceptedAt: null, expiresAt: { $gt: new Date() } }, { $set: { acceptedAt: new Date() } }, { new: true, session: transaction });
      if (!invite) return null;
      if (await PlatformAdmin.exists({ email: invite.email }).session(transaction) || await User.exists({ email: invite.email }).setOptions(tenantBypassOptions()).session(transaction)) {
        throw new AppError(400, "invite_invalid", "This invitation link is invalid or cannot be used");
      }
      const [created] = await PlatformAdmin.create([{ name: invite.name, email: invite.email, passwordHash: await hashPassword(req.body.password), role: invite.role, permissions: invite.permissions, authorizedCompanyIds: invite.authorizedCompanyIds, createdByAdminId: invite.createdByAdminId, status: "active", mfaEnabled: false }], { session: transaction });
      await writePlatformAudit({ actorId: created._id, actorRole: created.role, action: "platform_admin.account_activated", resourceType: "PlatformAdmin", resourceId: created.id, details: { invitedBy: String(invite.createdByAdminId) }, ip: req.ip?.slice(0, 80), userAgent: req.get("user-agent")?.slice(0, 300) }, transaction);
      return created;
    });
  } catch (error: any) {
    if (error?.code === 11000) return res.status(400).json({ error: { code: "invite_invalid", message: "This invitation link is invalid or cannot be used" } });
    if (error instanceof AppError && error.code === "invite_invalid") return res.status(400).json({ error: { code: "invite_invalid", message: error.message } });
    throw error;
  }
  if (!admin) return res.status(400).json({ error: { code: "invite_invalid", message: "This invitation link is invalid or cannot be used" } });
  res.status(201).json({ activated: true, mfaEnrollmentRequired: true });
}));

superAdminAuthRouter.post("/login", loginLimiter, validate({ body: loginSchema }), asyncHandler(async (req, res) => {
  if (!env.PLATFORM_ADMIN_ENABLED) return res.status(404).json({ error: { code: "not_found", message: "Route not found" } });
  const { email, password } = req.body;
  const admin = await PlatformAdmin.findOne({ email }).select("+passwordHash");
  const valid = Boolean(admin && admin.status === "active" && await verifyPassword(admin.passwordHash, password));
  if (!admin || !valid) {
    await PlatformAuditLog.create({ actorId: admin?._id, actorRole: admin?.role ?? "unknown", action: "platform_admin.login_failed", resourceType: "PlatformAdmin", resourceId: admin?.id, ip: req.ip?.slice(0, 80), userAgent: req.get("user-agent")?.slice(0, 300) });
    return res.status(401).json({ error: { code: "invalid_credentials", message: "Email or password is incorrect" } });
  }
  const stage = admin.mfaEnabled ? "challenge" : "enrollment";
  const created = await withPlatformTransaction(async (transaction) => {
    const session = await createPlatformSession(res, admin.id, stage, { transaction, deferCookie: true });
    await writePlatformAudit({ actorId: admin._id, actorRole: admin.role, action: "platform_admin.password_verified", resourceType: "PlatformAdmin", resourceId: admin.id, ip: req.ip?.slice(0, 80), userAgent: req.get("user-agent")?.slice(0, 300) }, transaction);
    return session;
  });
  setPlatformCookie(res, created.token, created.lifetimeMs);
  res.json({ stage, sessionId: created.session.id });
}));

superAdminAuthRouter.get("/me", requirePlatformStage("enrollment", "challenge", "authenticated"), asyncHandler(async (req, res) => {
  const session = req.platformSession;
  const admin = await PlatformAdmin.findById(session.adminId).select("name email role permissions mfaEnabled lastLoginAt");
  if (!admin) throw unauthenticated();
  res.json({ stage: session.stage, admin: { id: admin.id, name: admin.name, email: admin.email, role: admin.role, permissions: admin.permissions, mfaEnabled: admin.mfaEnabled, lastLoginAt: admin.lastLoginAt?.toISOString() } });
}));

superAdminAuthRouter.post("/mfa/enroll", mfaLimiter, requirePlatformStage("enrollment"), asyncHandler(async (req, res) => {
  const admin = await PlatformAdmin.findById(req.platformSession.adminId).select("+pendingMfaSecretEncrypted");
  if (!admin) throw unauthenticated();
  const secret = admin.pendingMfaSecretEncrypted ? decryptTotpSecret(admin.pendingMfaSecretEncrypted) : createTotpSecret();
  if (!admin.pendingMfaSecretEncrypted) {
    await withPlatformTransaction(async (transaction) => {
      admin.pendingMfaSecretEncrypted = encryptTotpSecret(secret);
      await admin.save({ session: transaction });
      await writePlatformAudit({ actorId: admin._id, actorRole: admin.role, action: "platform_admin.mfa_enrollment_started", resourceType: "PlatformAdmin", resourceId: admin.id, ip: req.ip?.slice(0, 80) }, transaction);
    });
  } else {
    await PlatformAuditLog.create({ actorId: admin._id, actorRole: admin.role, action: "platform_admin.mfa_enrollment_started", resourceType: "PlatformAdmin", resourceId: admin.id, ip: req.ip?.slice(0, 80) });
  }
  const enrollment = await buildTotpEnrollment(admin.email, secret);
  res.json({ qrDataUrl: enrollment.qrDataUrl, manualEntryKey: secret, issuer: "Roofora", account: admin.email });
}));

async function authenticateAndRotate(req: any, res: any, admin: any, action: string, transaction: mongoose.ClientSession) {
  const oldSession = req.platformSession;
  oldSession.revokedAt = new Date();
  await oldSession.save({ session: transaction });
  admin.lastLoginAt = new Date();
  await admin.save({ session: transaction });
  const created = await createPlatformSession(res, admin.id, "authenticated", { transaction, deferCookie: true });
  await writePlatformAudit({ actorId: admin._id, actorRole: admin.role, action, resourceType: "PlatformAdmin", resourceId: admin.id, ip: req.ip?.slice(0, 80), userAgent: req.get("user-agent")?.slice(0, 300) }, transaction);
  return created;
}

superAdminAuthRouter.post("/mfa/confirm", mfaLimiter, requirePlatformStage("enrollment"), validate({ body: codeSchema }), asyncHandler(async (req, res) => {
  const admin = await PlatformAdmin.findById(req.platformSession.adminId).select("+pendingMfaSecretEncrypted +recoveryCodeHashes");
  if (!admin?.pendingMfaSecretEncrypted) return res.status(409).json({ error: { code: "mfa_not_started", message: "Start authenticator enrollment first" } });
  const step = matchedTotpStep(decryptTotpSecret(admin.pendingMfaSecretEncrypted), req.body.code);
  if (step === undefined) return res.status(422).json({ error: { code: "mfa_invalid", message: "That authenticator code is incorrect, expired, or already used" } });
  const codes = newRecoveryCodes();
  const created = await withPlatformTransaction(async (transaction) => {
    const current = await PlatformAdmin.findById(admin._id).select("+pendingMfaSecretEncrypted +recoveryCodeHashes").session(transaction);
    if (!current?.pendingMfaSecretEncrypted || !(await claimTotpStep(current._id, step, transaction))) throw new AppError(422, "mfa_invalid", "That authenticator code is incorrect, expired, or already used");
    current.mfaSecretEncrypted = current.pendingMfaSecretEncrypted;
    current.pendingMfaSecretEncrypted = undefined;
    current.recoveryCodeHashes = codes.map(hashRecoveryCode);
    current.mfaEnabled = true;
    current.lastTotpStep = step;
    await current.save({ session: transaction });
    return authenticateAndRotate(req, res, current, "platform_admin.mfa_enrolled", transaction);
  });
  setPlatformCookie(res, created.token, created.lifetimeMs);
  res.json({ authenticated: true, recoveryCodes: codes, message: "Save these recovery codes now. They will not be shown again." });
}));

superAdminAuthRouter.post("/mfa/verify", mfaLimiter, requirePlatformStage("challenge"), validate({ body: codeSchema }), asyncHandler(async (req, res) => {
  const admin = await PlatformAdmin.findById(req.platformSession.adminId).select("+mfaSecretEncrypted");
  const step = admin?.mfaSecretEncrypted ? matchedTotpStep(decryptTotpSecret(admin.mfaSecretEncrypted), req.body.code) : undefined;
  if (!admin?.mfaEnabled || !admin.mfaSecretEncrypted || step === undefined) {
    await PlatformAuditLog.create({ actorId: admin?._id, actorRole: admin?.role ?? "unknown", action: "platform_admin.mfa_failed", resourceType: "PlatformAdmin", resourceId: admin?.id, ip: req.ip?.slice(0, 80) });
    return res.status(422).json({ error: { code: "mfa_invalid", message: "That authenticator code is incorrect or expired" } });
  }
  const created = await withPlatformTransaction(async (transaction) => {
    const current = await PlatformAdmin.findOne({ _id: admin._id, status: "active", mfaEnabled: true }).select("+mfaSecretEncrypted").session(transaction);
    if (!current?.mfaSecretEncrypted || !(await claimTotpStep(current._id, step, transaction))) throw new AppError(422, "mfa_invalid", "That authenticator code is incorrect or expired");
    current.lastTotpStep = step;
    await current.save({ session: transaction });
    return authenticateAndRotate(req, res, current, "platform_admin.login_succeeded", transaction);
  });
  setPlatformCookie(res, created.token, created.lifetimeMs);
  res.json({ authenticated: true });
}));

superAdminAuthRouter.post("/mfa/recovery", mfaLimiter, requirePlatformStage("challenge"), validate({ body: codeSchema }), asyncHandler(async (req, res) => {
  const result = await withPlatformTransaction(async (transaction) => {
    const admin = await PlatformAdmin.findOneAndUpdate({ _id: req.platformSession.adminId, mfaEnabled: true, recoveryCodeHashes: hashRecoveryCode(req.body.code) }, { $pull: { recoveryCodeHashes: hashRecoveryCode(req.body.code) } }, { new: true, session: transaction }).select("+recoveryCodeHashes");
    if (!admin) return null;
    const created = await authenticateAndRotate(req, res, admin, "platform_admin.recovery_code_used", transaction);
    return { admin, created };
  });
  if (!result) return res.status(422).json({ error: { code: "recovery_invalid", message: "That recovery code is invalid or already used" } });
  setPlatformCookie(res, result.created.token, result.created.lifetimeMs);
  res.json({ authenticated: true, remainingRecoveryCodes: result.admin.recoveryCodeHashes.length });
}));

superAdminAuthRouter.post("/mfa/reset-request", mfaLimiter, requirePlatformStage("challenge"), validate({ body: resetRequestSchema }), asyncHandler(async (req, res) => {
  const adminId = req.platformSession.adminId;
  let request;
  try {
    request = await withPlatformTransaction(async (transaction) => {
      const existing = await PlatformMfaResetRequest.findOne({ adminId, status: "pending" }).session(transaction);
      if (existing) throw new AppError(409, "mfa_reset_pending", "An MFA reset request is already awaiting review");
      const [created] = await PlatformMfaResetRequest.create([{ adminId, reviewReason: req.body.reason }], { session: transaction });
      const admin = await PlatformAdmin.findById(adminId).session(transaction);
      await writePlatformAudit({ actorId: admin?._id, actorRole: admin?.role ?? "unknown", action: "platform_admin.mfa_reset_requested", resourceType: "PlatformAdmin", resourceId: adminId, reason: req.body.reason, ip: req.ip?.slice(0, 80) }, transaction);
      return created;
    });
  } catch (error: any) {
    // The partial unique index is authoritative when simultaneous requests race
    // past the initial lookup; return the same safe conflict as the ordinary path.
    if (error?.code === 11000) throw new AppError(409, "mfa_reset_pending", "An MFA reset request is already awaiting review");
    throw error;
  }
  res.status(201).json({ id: request.id, status: request.status });
}));

superAdminAuthRouter.post("/logout", requirePlatformStage("enrollment", "challenge", "authenticated"), asyncHandler(async (req, res) => {
  const session = req.platformSession;
  await withPlatformTransaction(async (transaction) => {
    const current = await PlatformAdminSession.findOne({ _id: session._id, revokedAt: null }).session(transaction);
    if (!current) return;
    current.revokedAt = new Date();
    await current.save({ session: transaction });
    const admin = await PlatformAdmin.findById(current.adminId).session(transaction);
    if (admin) await writePlatformAudit({ actorId: admin._id, actorRole: admin.role, action: "platform_admin.logout", resourceType: "PlatformAdmin", resourceId: admin.id, ip: req.ip?.slice(0, 80) }, transaction);
  });
  clearPlatformCookie(res);
  res.status(204).end();
}));
