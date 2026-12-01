import { Router } from "express";
import mongoose from "mongoose";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { asyncHandler, validate } from "../../core/http";
import { AppError, notFound } from "../../core/errors";
import { Company } from "../../models/Company";
import { Job } from "../../models/Job";
import { MeasurementReport } from "../../models/MeasurementReport";
import { Document } from "../../models/Document";
import { PlatformAuditLog } from "../../models/PlatformAuditLog";
import { SupportAccessRequest } from "../../models/SupportAccessRequest";
import { SupportAccessSession } from "../../models/SupportAccessSession";
import { SUPPORT_SESSION_PERMISSIONS } from "./permissions";
import { requirePlatformAdmin, requirePlatformPermission, requirePlatformSameOrigin } from "./platformAuth";
import { companyScope } from "./scope";
import { tenantBypassOptions } from "../../core/tenancyPlugin";
import { withPlatformTransaction, writePlatformAudit } from "./transactions";
import { withApprovedSupportScope } from "./supportScope";
import { platformAudit } from "./platformAudit";

export const superAdminSupportRouter = Router();
const requestSchema = z.object({ companyId: z.string().regex(/^[a-f\d]{24}$/i), reason: z.string().trim().min(15).max(500), permissions: z.array(z.enum(SUPPORT_SESSION_PERMISSIONS)).min(1).max(SUPPORT_SESSION_PERMISSIONS.length), durationMinutes: z.number().int().min(1).max(30) });
const decisionSchema = z.object({ reason: z.string().trim().min(8).max(500) });
const objectId = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) });
const supportRequestLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const supportDecisionLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
superAdminSupportRouter.use(requirePlatformSameOrigin, requirePlatformAdmin);

superAdminSupportRouter.post("/support-access/requests", supportRequestLimiter, requirePlatformPermission("contractor_support_access.request"), validate({ body: requestSchema }), asyncHandler(async (req, res) => {
  const company = await Company.findOne({ _id: req.body.companyId, ...companyScope(req.platformAdmin!, req.body.companyId, "_id") }).select("name");
  if (!company) throw notFound("Contractor");
  const request = await withPlatformTransaction(async (session) => {
    const [created] = await SupportAccessRequest.create([{ ...req.body, requestedByAdminId: req.platformAdmin!.adminId, status: "pending" }], { session });
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "support_access.requested", resourceType: "SupportAccessRequest", resourceId: created.id, contractorId: company._id, reason: req.body.reason, details: { permissions: req.body.permissions, durationMinutes: req.body.durationMinutes }, ip: req.ip?.slice(0, 80) }, session);
    return created;
  });
  res.status(201).json({ id: request.id, status: request.status, contractor: { id: company.id, name: company.name }, permissions: request.permissions, durationMinutes: request.durationMinutes });
}));

superAdminSupportRouter.get("/support-access/requests", requirePlatformPermission("contractor_support_access.request"), asyncHandler(async (req, res) => {
  const pending = req.query.pending === "true";
  const approvalsView = req.platformAdmin!.role === "platform_super_admin" && req.query.view === "approvals";
  const filter: Record<string, unknown> = approvalsView
    ? companyScope(req.platformAdmin!, undefined, "companyId")
    : { requestedByAdminId: req.platformAdmin!.adminId };
  if (pending) filter.status = "pending";
  const items = await SupportAccessRequest.find(filter).populate("companyId", "name slug").populate("requestedByAdminId", "name email role").populate("reviewedByAdminId", "name email").sort({ createdAt: -1 }).limit(100);
  await PlatformAuditLog.create({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "support_access.requests_viewed", resourceType: "SupportAccessRequest", details: { view: approvalsView ? "approvals" : "own_requests", status: pending ? "pending" : "all", resultCount: items.length, companyIds: [...new Set(items.map((item: any) => String(item.companyId?._id ?? item.companyId)))] }, ip: req.ip?.slice(0, 80) });
  res.json({ items: items.map((item: any) => ({ id: item.id, contractor: item.companyId ? { id: item.companyId.id, name: item.companyId.name, slug: item.companyId.slug } : null, requestedBy: item.requestedByAdminId ? { id: item.requestedByAdminId.id, name: item.requestedByAdminId.name, email: item.requestedByAdminId.email, role: item.requestedByAdminId.role } : null, permissions: item.permissions, reason: item.reason, durationMinutes: item.durationMinutes, status: item.status, createdAt: item.createdAt.toISOString(), reviewedAt: item.reviewedAt?.toISOString(), reviewedBy: item.reviewedByAdminId ? { name: item.reviewedByAdminId.name, email: item.reviewedByAdminId.email } : null, reviewReason: item.reviewReason, sessionId: item.sessionId ? String(item.sessionId) : null })) });
}));

superAdminSupportRouter.post("/support-access/requests/:id/approve", supportDecisionLimiter, requirePlatformPermission("contractor_support_access.approve"), validate({ params: objectId, body: decisionSchema }), asyncHandler(async (req, res) => {
  if (req.platformAdmin!.role !== "platform_super_admin") throw new AppError(403, "super_admin_approval_required", "Only an active Platform Super Admin may approve contractor workspace access");
  const transaction = await mongoose.startSession();
  let approved: { sessionId: string; expiresAt: Date; permissions: string[] } | undefined;
  try {
    await transaction.withTransaction(async () => {
      const pending = await SupportAccessRequest.findOne({ _id: req.params.id, status: "pending" }).session(transaction);
      if (!pending) throw notFound("Pending workspace access request");
      if (String(pending.requestedByAdminId) === req.platformAdmin!.adminId) throw new AppError(403, "self_approval_denied", "The requester cannot approve their own access request");

      const now = new Date();
      const expiresAt = new Date(now.getTime() + Math.min(pending.durationMinutes, 30) * 60 * 1000);
      const sessionId = new mongoose.Types.ObjectId();
      const claimed = await SupportAccessRequest.findOneAndUpdate(
        { _id: pending._id, status: "pending" },
        { $set: { status: "approved", reviewedByAdminId: req.platformAdmin!.adminId, reviewedAt: now, reviewReason: req.body.reason, sessionId } },
        { new: true, session: transaction },
      );
      if (!claimed) throw notFound("Pending workspace access request");

      const [session] = await SupportAccessSession.create([{
        _id: sessionId,
        requestId: claimed._id,
        companyId: claimed.companyId,
        adminId: claimed.requestedByAdminId,
        approvedByAdminId: req.platformAdmin!.adminId,
        permissions: claimed.permissions,
        reason: claimed.reason,
        expiresAt,
      }], { session: transaction });
      await PlatformAuditLog.create([{
        actorId: req.platformAdmin!.adminId,
        actorRole: req.platformAdmin!.role,
        action: "support_access.approved",
        resourceType: "SupportAccessSession",
        resourceId: String(session._id),
        contractorId: session.companyId,
        reason: req.body.reason,
        supportSessionId: session._id,
        details: { requestId: String(claimed._id), requesterId: String(session.adminId), permissions: session.permissions, expiresAt },
        ip: req.ip?.slice(0, 80),
      }], { session: transaction });
      approved = { sessionId: String(session._id), expiresAt, permissions: session.permissions };
    });
  } finally {
    await transaction.endSession();
  }
  if (!approved) throw new AppError(500, "support_approval_failed", "The workspace access approval could not be completed");
  res.status(201).json({ sessionId: approved.sessionId, status: "active", expiresAt: approved.expiresAt.toISOString(), permissions: approved.permissions, mode: "read_only" });
}));

superAdminSupportRouter.post("/support-access/requests/:id/reject", supportDecisionLimiter, requirePlatformPermission("contractor_support_access.approve"), validate({ params: objectId, body: decisionSchema }), asyncHandler(async (req, res) => {
  if (req.platformAdmin!.role !== "platform_super_admin") throw new AppError(403, "super_admin_approval_required", "Only an active Platform Super Admin may review contractor workspace access");
  const rejected = await withPlatformTransaction(async (session) => {
    const pending = await SupportAccessRequest.findOne({ _id: req.params.id, status: "pending" }).session(session);
    if (!pending) throw notFound("Pending workspace access request");
    if (String(pending.requestedByAdminId) === req.platformAdmin!.adminId) throw new AppError(403, "self_approval_denied", "The requester cannot review their own access request");
    const now = new Date();
    const claimed = await SupportAccessRequest.findOneAndUpdate(
      { _id: pending._id, status: "pending" },
      { $set: { status: "rejected", reviewedByAdminId: req.platformAdmin!.adminId, reviewedAt: now, reviewReason: req.body.reason } },
      { new: true, session },
    );
    if (!claimed) throw notFound("Pending workspace access request");
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "support_access.rejected", resourceType: "SupportAccessRequest", resourceId: claimed.id, contractorId: claimed.companyId, reason: req.body.reason, ip: req.ip?.slice(0, 80) }, session);
    return claimed;
  });
  res.json({ id: rejected.id, status: rejected.status });
}));

superAdminSupportRouter.post("/support-access/sessions/:id/revoke", supportDecisionLimiter, validate({ params: objectId, body: decisionSchema }), asyncHandler(async (req, res) => {
  const revoked = await withPlatformTransaction(async (transaction) => {
    const session = await SupportAccessSession.findById(req.params.id).session(transaction);
    if (!session) throw notFound("Workspace support session");
    if (String(session.adminId) !== req.platformAdmin!.adminId && req.platformAdmin!.role !== "platform_super_admin") throw new AppError(403, "support_session_owner_required", "Only the requester or a Platform Super Admin can revoke this session");
    const now = new Date();
    const claimed = await SupportAccessSession.findOneAndUpdate({ _id: session._id, revokedAt: null }, { $set: { revokedAt: now } }, { new: true, session: transaction });
    if (!claimed) throw new AppError(409, "support_session_unavailable", "This support session is already unavailable");
    await writePlatformAudit({ actorId: req.platformAdmin!.adminId, actorRole: req.platformAdmin!.role, action: "support_access.session_revoked", resourceType: "SupportAccessSession", resourceId: claimed.id, contractorId: claimed.companyId, reason: req.body.reason, supportSessionId: claimed._id, ip: req.ip?.slice(0, 80) }, transaction);
    return claimed;
  });
  res.json({ id: revoked.id, status: "revoked" });
}));

async function touchSupportSession(session: any, transaction: mongoose.ClientSession) {
  if (!session.startedAt) {
    const now = new Date();
    const started = await SupportAccessSession.findOneAndUpdate({ _id: session._id, startedAt: null, revokedAt: null, expiresAt: { $gt: now } }, { $set: { startedAt: now } }, { new: true, session: transaction });
    if (started) await writePlatformAudit({ actorId: started.adminId, actorRole: "platform_admin", action: "support_access.session_started", resourceType: "SupportAccessSession", resourceId: started.id, contractorId: started.companyId, reason: started.reason, supportSessionId: started._id, details: { permissions: started.permissions, expiresAt: started.expiresAt } }, transaction);
  }
}

superAdminSupportRouter.get("/support-access/sessions/:id/overview", validate({ params: objectId }), asyncHandler(async (req, res) => {
  const result = await withApprovedSupportScope(req, undefined, "company.read", async (session, transaction) => {
    await touchSupportSession(session, transaction);
    const company = await Company.findById(session.companyId).session(transaction).select("name slug plan settings.country settings.currency createdAt");
    const jobs = session.permissions.includes("jobs.read")
      ? await Job.find({ companyId: session.companyId }).setOptions(tenantBypassOptions()).session(transaction).select("jobNumber customer.name property.line1 property.locality property.city property.district property.state property.pinCode property.zip property.country type stage assigneeIds createdAt updatedAt").sort({ updatedAt: -1 }).limit(50)
      : [];
    const users = session.permissions.includes("users.read")
      ? await (await import("../../models/User")).User.find({ companyId: session.companyId }).setOptions(tenantBypassOptions()).session(transaction).select("name role status lastLoginAt createdAt").sort({ name: 1 }).limit(100)
      : [];
    const documents = session.permissions.includes("documents.read")
      ? await Document.find({ companyId: session.companyId }).setOptions(tenantBypassOptions()).session(transaction).select("jobId filename contentType sizeBytes kind tags caption uploadedBy createdAt updatedAt").sort({ createdAt: -1 }).limit(100)
      : [];
    if (!company) throw notFound("Contractor");
    await platformAudit(req, "support_access.session_overview_viewed", "Company", company.id, { contractorId: String(company._id), reason: session.reason, supportSessionId: session._id.toString(), details: { projectCount: jobs.length, userCount: users.length, documentCount: documents.length } }, transaction);
    return { mode: "read_only", reason: session.reason, expiresAt: session.expiresAt.toISOString(), permissions: session.permissions, contractor: { id: company.id, name: company.name, slug: company.slug, plan: company.plan, country: company.settings?.country, currency: company.settings?.currency, createdAt: company.createdAt.toISOString() }, projects: jobs.map((j: any) => ({ id: j.id, jobNumber: j.jobNumber, customerName: j.customer?.name, address: [j.property?.line1, j.property?.locality, j.property?.city, j.property?.district, j.property?.state, j.property?.country === "IN" ? j.property?.pinCode : j.property?.zip].filter(Boolean).join(", "), type: j.type, stage: j.stage, assigneeIds: j.assigneeIds.map(String), createdAt: j.createdAt.toISOString(), updatedAt: j.updatedAt.toISOString() })), users: users.map((u: any) => ({ id: u.id, name: u.name, role: u.role, status: u.status, lastLoginAt: u.lastLoginAt?.toISOString(), createdAt: u.createdAt.toISOString() })), documents: documents.map((doc: any) => ({ id: doc.id, jobId: String(doc.jobId), filename: doc.filename, contentType: doc.contentType, sizeBytes: doc.sizeBytes, kind: doc.kind, tags: doc.tags, caption: doc.caption, uploadedBy: doc.uploadedBy ? String(doc.uploadedBy) : null, createdAt: doc.createdAt.toISOString(), updatedAt: doc.updatedAt.toISOString() })) };
  }, req.params.id);
  res.json(result);
}));

superAdminSupportRouter.get("/support-access/sessions/:id/jobs/:jobId", validate({ params: z.object({ id: z.string().regex(/^[a-f\d]{24}$/i), jobId: z.string().regex(/^[a-f\d]{24}$/i) }) }), asyncHandler(async (req, res) => {
  const result = await withApprovedSupportScope(req, undefined, "jobs.read", async (session, transaction) => {
    await touchSupportSession(session, transaction);
    const job = await Job.findOne({ _id: req.params.jobId, companyId: session.companyId }).setOptions(tenantBypassOptions()).session(transaction).select("jobNumber customer.name property type stage assigneeIds notes createdAt updatedAt");
    if (!job) throw notFound("Project");
    const reports = session.permissions.includes("measurements.read") ? await MeasurementReport.find({ companyId: session.companyId, jobId: job._id }).setOptions(tenantBypassOptions()).session(transaction).select("provider status preliminary reviewStatus imageryDate facets linear totals error createdAt updatedAt").sort({ createdAt: -1 }).limit(10) : [];
    await platformAudit(req, "support_access.project_viewed", "Job", job.id, { contractorId: String(session.companyId), reason: session.reason, supportSessionId: session._id.toString() }, transaction);
    return { mode: "read_only", project: { id: job.id, jobNumber: job.jobNumber, customerName: job.customer?.name, property: job.property, type: job.type, stage: job.stage, assigneeIds: job.assigneeIds.map(String), notes: job.notes, createdAt: job.createdAt.toISOString(), updatedAt: job.updatedAt.toISOString() }, measurements: reports.map((r: any) => ({ id: r.id, provider: r.provider, status: r.status, preliminary: r.preliminary, reviewStatus: r.reviewStatus, imageryDate: r.imageryDate?.toISOString(), facets: r.facets, linear: r.linear, totals: r.totals, error: r.error, createdAt: r.createdAt.toISOString() })) };
  }, req.params.id);
  res.json(result);
}));
