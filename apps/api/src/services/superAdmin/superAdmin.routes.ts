import { Router } from "express";
import { z } from "zod";
import { asyncHandler, validate } from "../../core/http";
import { Payment } from "../../models/Payment";
import { Company } from "../../models/Company";
import { Job } from "../../models/Job";
import { MeasurementReport } from "../../models/MeasurementReport";
import { PlatformAdmin } from "../../models/PlatformAdmin";
import { PlatformAuditLog } from "../../models/PlatformAuditLog";
import { User } from "../../models/User";
import { env } from "../../config/env";
import { requirePlatformAdmin, requirePlatformAdminReadOnly, requirePlatformPermission, requirePlatformSameOrigin } from "./platformAuth";
import { companyScope } from "./scope";
import { tenantBypassOptions } from "../../core/tenancyPlugin";
import { platformAudit } from "./platformAudit";
import { withApprovedSupportScope } from "./supportScope";
import mongoose from "mongoose";

export const superAdminRouter = Router();
const pageSchema = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25), search: z.string().trim().max(100).optional(), status: z.string().trim().max(40).optional(), companyId: z.string().regex(/^[a-f\d]{24}$/i).optional(), supportSessionId: z.string().regex(/^[a-f\d]{24}$/i).optional() });

/** Pure decision helper so the fail-closed environment and connection cases are testable. */
export function resolveMongoDatabaseNameDiagnostic(input: {
  platformAdminEnabled: boolean;
  vercel?: string;
  vercelEnvironment?: string;
  gitBranch?: string;
  readyState: number;
  databaseName?: string;
}): { status: 200; databaseName: string } | { status: 404 | 503 } {
  if (!input.platformAdminEnabled || input.vercel !== "1" || input.vercelEnvironment !== "preview" || input.gitBranch !== "staging") {
    return { status: 404 };
  }
  if (input.readyState !== 1 || !input.databaseName?.trim()) return { status: 503 };
  return { status: 200, databaseName: input.databaseName };
}

// Register before the standard router middleware so this GET uses authenticated checks without writing session activity metadata.
superAdminRouter.get("/diagnostics/mongodb-name", requirePlatformSameOrigin, requirePlatformAdminReadOnly, requirePlatformPermission("platform_settings.manage"), asyncHandler(async (_req, res) => {
  const result = resolveMongoDatabaseNameDiagnostic({
    platformAdminEnabled: env.PLATFORM_ADMIN_ENABLED,
    vercel: process.env.VERCEL,
    vercelEnvironment: process.env.VERCEL_ENV,
    gitBranch: process.env.VERCEL_GIT_COMMIT_REF,
    readyState: mongoose.connection.readyState,
    databaseName: mongoose.connection.name,
  });
  if (result.status !== 200) return res.status(result.status).end();
  return res.status(200).type("text/plain").send(result.databaseName);
}));

superAdminRouter.use(requirePlatformSameOrigin, requirePlatformAdmin);

superAdminRouter.get("/dashboard", requirePlatformPermission("contractors.read"), asyncHandler(async (_req, res) => {
  const scoped = companyScope(_req.platformAdmin!);
  const [contractors, users, projects, scopedCompanies] = await Promise.all([
    Company.countDocuments(companyScope(_req.platformAdmin!, undefined, "_id")),
    User.countDocuments(scoped).setOptions(tenantBypassOptions()),
    Job.countDocuments(scoped).setOptions(tenantBypassOptions()),
    Company.find(companyScope(_req.platformAdmin!, undefined, "_id")).select("_id").lean(),
  ]);
  const companyIds = scopedCompanies.map((company: any) => company._id);
  const measurementStatuses = await MeasurementReport.aggregate([{ $match: { companyId: { $in: companyIds } } }, { $group: { _id: "$status", count: { $sum: 1 } } }]).option(tenantBypassOptions());
  const statuses = Object.fromEntries(measurementStatuses.map((row: any) => [row._id, row.count]));
  await platformAudit(_req, "platform_data.dashboard_viewed", "PlatformDashboard");
  res.json({ generatedAt: new Date().toISOString(), counts: { contractors, users, projects, activeContractors: null, pendingVerification: null, suspendedContractors: null, pendingSupportTickets: null, subscriptions: null, platformRevenue: null }, measurements: { total: Object.values(statuses).reduce((a: any, b: any) => a + b, 0), byStatus: statuses }, recentContractors: [], recentActivity: [], note: "Dashboard values are aggregate counts only. Contractor details require an approved support session." });
}));

superAdminRouter.get("/users", requirePlatformPermission("users.read"), validate({ query: pageSchema }), asyncHandler(async (req, res) => {
  const { page, pageSize, search, companyId } = req.query as unknown as z.infer<typeof pageSchema>;
  const result = await withApprovedSupportScope(req, companyId, "users.read", async (support, transaction) => {
    const filter: Record<string, any> = { companyId: support.companyId };
    if (search) filter.$or = [{ name: { $regex: search, $options: "i" } }, { email: { $regex: search, $options: "i" } }];
    const items = await User.find(filter).setOptions(tenantBypassOptions()).session(transaction).select("name email role status lastLoginAt companyId createdAt").sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize);
    const total = await User.countDocuments(filter).setOptions(tenantBypassOptions()).session(transaction);
    const companies = await Company.find({ _id: { $in: [...new Set(items.map((u) => String(u.companyId)))] } }).session(transaction).select("name slug");
    const companyById = new Map(companies.map((c) => [c.id, c]));
    await platformAudit(req, "platform_data.users_viewed", "User", undefined, { contractorId: String(support.companyId), supportSessionId: support._id.toString(), details: { page, pageSize, resultCount: items.length, companyId: String(support.companyId) } }, transaction);
    return { items: items.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, lastLoginAt: u.lastLoginAt?.toISOString(), createdAt: u.createdAt.toISOString(), company: companyById.get(String(u.companyId)) ? { id: String(u.companyId), name: companyById.get(String(u.companyId))!.name, slug: companyById.get(String(u.companyId))!.slug } : null })), page, pageSize, total };
  });
  res.json(result);
}));

superAdminRouter.get("/projects", requirePlatformPermission("projects.read"), validate({ query: pageSchema }), asyncHandler(async (req, res) => {
  const { page, pageSize, search, companyId, status } = req.query as unknown as z.infer<typeof pageSchema>;
  const result = await withApprovedSupportScope(req, companyId, "jobs.read", async (support, transaction) => {
    const filter: Record<string, any> = { companyId: support.companyId };
    if (status) filter.stage = status;
    if (search) filter.$or = [{ jobNumber: { $regex: search, $options: "i" } }, { "customer.name": { $regex: search, $options: "i" } }, { "property.city": { $regex: search, $options: "i" } }];
    const items = await Job.find(filter).setOptions(tenantBypassOptions()).session(transaction).select("jobNumber customer.name property.line1 property.locality property.city property.district property.state property.zip property.pinCode property.country type stage assigneeIds createdAt updatedAt companyId").sort({ updatedAt: -1 }).skip((page - 1) * pageSize).limit(pageSize);
    const total = await Job.countDocuments(filter).setOptions(tenantBypassOptions()).session(transaction);
    const companies = await Company.find({ _id: { $in: [...new Set(items.map((j) => String(j.companyId)))] } }).session(transaction).select("name slug");
    const byCompany = new Map(companies.map((c) => [c.id, c]));
    await platformAudit(req, "platform_data.projects_viewed", "Job", undefined, { contractorId: String(support.companyId), supportSessionId: support._id.toString(), details: { page, pageSize, resultCount: items.length, companyId: String(support.companyId) } }, transaction);
    return { items: items.map((j: any) => ({ id: j.id, jobNumber: j.jobNumber, customerName: j.customer?.name, propertyAddress: [j.property?.line1, j.property?.locality, j.property?.city, j.property?.district, j.property?.state, j.property?.country === "IN" ? j.property?.pinCode : j.property?.zip].filter(Boolean).join(", "), type: j.type, stage: j.stage, assigneeIds: j.assigneeIds.map(String), createdAt: j.createdAt.toISOString(), updatedAt: j.updatedAt.toISOString(), contractor: byCompany.get(String(j.companyId)) ? { id: String(j.companyId), name: byCompany.get(String(j.companyId))!.name, slug: byCompany.get(String(j.companyId))!.slug } : null })), page, pageSize, total };
  });
  res.json(result);
}));

superAdminRouter.get("/measurements", requirePlatformPermission("measurements.read"), validate({ query: pageSchema }), asyncHandler(async (req, res) => {
  const { page, pageSize, companyId, status } = req.query as unknown as z.infer<typeof pageSchema>;
  const result = await withApprovedSupportScope(req, companyId, "measurements.read", async (support, transaction) => {
    const filter: Record<string, any> = { companyId: support.companyId };
    if (status) filter.status = status;
    const items = await MeasurementReport.find(filter).setOptions(tenantBypassOptions()).session(transaction).select("jobId companyId provider status preliminary reviewStatus error createdAt updatedAt addressSnapshot").sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize);
    const total = await MeasurementReport.countDocuments(filter).setOptions(tenantBypassOptions()).session(transaction);
    const jobs = await Job.find({ _id: { $in: [...new Set(items.map((r) => String(r.jobId)))] } }).setOptions(tenantBypassOptions()).session(transaction).select("jobNumber companyId");
    const companies = await Company.find({ _id: { $in: [...new Set(items.map((r) => String(r.companyId)))] } }).session(transaction).select("name slug");
    const jobById = new Map(jobs.map((j: any) => [j.id, j]));
    const companyById = new Map(companies.map((c) => [c.id, c]));
    await platformAudit(req, "platform_data.measurements_viewed", "MeasurementReport", undefined, { contractorId: String(support.companyId), supportSessionId: support._id.toString(), details: { page, pageSize, resultCount: items.length, companyId: String(support.companyId), status } }, transaction);
    return { items: items.map((r: any) => {
      const job = jobById.get(String(r.jobId));
      const company = companyById.get(String(r.companyId));
      return { id: r.id, status: r.status, provider: r.provider, preliminary: r.preliminary, reviewStatus: r.reviewStatus, error: r.error, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(), project: job ? { id: String(r.jobId), jobNumber: job.jobNumber } : null, contractor: company ? { id: String(r.companyId), name: company.name, slug: company.slug } : null };
    }), page, pageSize, total };
  });
  res.json(result);
}));

superAdminRouter.get("/payments", requirePlatformPermission("payments.read"), validate({ query: pageSchema }), asyncHandler(async (req, res) => {
  const { page, pageSize, companyId, status } = req.query as unknown as z.infer<typeof pageSchema>;
  const result = await withApprovedSupportScope(req, companyId, "payments.read", async (support, transaction) => {
    const filter: Record<string, any> = { companyId: support.companyId };
    if (status) filter.status = status;
    const items = await Payment.find(filter).setOptions(tenantBypassOptions()).session(transaction).select("jobId companyId description amountCents currency status provider providerPaymentIntentId paidAt createdAt").sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize);
    const total = await Payment.countDocuments(filter).setOptions(tenantBypassOptions()).session(transaction);
    const jobs = await Job.find({ _id: { $in: [...new Set(items.map((p) => String(p.jobId)))] } }).setOptions(tenantBypassOptions()).session(transaction).select("jobNumber");
    const companies = await Company.find({ _id: { $in: [...new Set(items.map((p) => String(p.companyId)))] } }).session(transaction).select("name slug");
    const jobById = new Map(jobs.map((j) => [j.id, j]));
    const companyById = new Map(companies.map((c) => [c.id, c]));
    await platformAudit(req, "platform_data.payments_viewed", "Payment", undefined, { contractorId: String(support.companyId), supportSessionId: support._id.toString(), details: { page, pageSize, resultCount: items.length, companyId: String(support.companyId), status } }, transaction);
    return { items: items.map((p: any) => ({ id: p.id, description: p.description, amountMinor: p.amountCents, currency: p.currency, status: p.status, provider: p.provider, providerReference: p.providerPaymentIntentId, paidAt: p.paidAt?.toISOString(), createdAt: p.createdAt.toISOString(), project: jobById.has(String(p.jobId)) ? { id: String(p.jobId), jobNumber: jobById.get(String(p.jobId))!.jobNumber } : null, contractor: companyById.has(String(p.companyId)) ? { id: String(p.companyId), name: companyById.get(String(p.companyId))!.name, slug: companyById.get(String(p.companyId))!.slug } : null })), page, pageSize, total, note: "Contractor payment records are not Roofora platform revenue." };
  });
  res.json(result);
}));

superAdminRouter.get("/integrations", requirePlatformPermission("integrations.read"), asyncHandler(async (_req, res) => {
  const result = await withApprovedSupportScope(_req, typeof _req.query.companyId === "string" ? _req.query.companyId : undefined, "company.read", async (support, transaction) => {
    const razorpayCompanies = await Company.countDocuments({ _id: support.companyId, "settings.razorpayTest.keyId": { $exists: true, $ne: "" } }).session(transaction);
    await platformAudit(_req, "platform_data.integrations_viewed", "IntegrationStatus", undefined, { contractorId: String(support.companyId), supportSessionId: support._id.toString() }, transaction);
    return { items: [
    { id: "roofv", name: "RoofV", configured: Boolean(env.ROOFV_API_KEY), enabled: env.ROOFV_ENABLED, health: "not_checked", lastCheckedAt: null },
    { id: "razorpay", name: "Razorpay Test API", configured: razorpayCompanies > 0, enabled: env.RAZORPAY_API_ENABLED, configuredContractorAccounts: razorpayCompanies, health: "not_checked", lastCheckedAt: null },
    { id: "email", name: "Transactional email", configured: env.EMAIL_PROVIDER === "resend" && Boolean(env.RESEND_API_KEY), enabled: env.EMAIL_PROVIDER === "resend", health: "not_checked", lastCheckedAt: null },
    { id: "mongodb", name: "MongoDB", configured: true, enabled: true, health: "connected", lastCheckedAt: new Date().toISOString() },
    ], note: "Health checks are not run by this view; no provider secrets are returned." };
  });
  res.json(result);
}));

superAdminRouter.get("/audit-logs", requirePlatformPermission("audit_logs.read"), validate({ query: pageSchema.extend({ actorId: z.string().regex(/^[a-f\d]{24}$/i).optional(), action: z.string().trim().max(120).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }) }), asyncHandler(async (req, res) => {
  const query = req.query as unknown as z.infer<typeof pageSchema> & { actorId?: string; action?: string; from?: Date; to?: Date };
  const filter: Record<string, any> = {};
  if (query.actorId) filter.actorId = query.actorId;
  if (req.platformAdmin!.role !== "platform_super_admin") Object.assign(filter, companyScope(req.platformAdmin!, undefined, "contractorId"));
  if (query.action) filter.action = { $regex: query.action, $options: "i" };
  if (query.from || query.to) filter.at = { ...(query.from ? { $gte: query.from } : {}), ...(query.to ? { $lte: query.to } : {}) };
  const [items, total] = await Promise.all([PlatformAuditLog.find(filter).sort({ at: -1 }).skip((query.page - 1) * query.pageSize).limit(query.pageSize).select("actorId actorRole action resourceType resourceId contractorId reason supportSessionId ip userAgent at").populate("actorId", "name email"), PlatformAuditLog.countDocuments(filter)]);
  await platformAudit(req, "platform_data.audit_logs_viewed", "PlatformAuditLog", undefined, { details: { page: query.page, pageSize: query.pageSize, resultCount: items.length, from: query.from, to: query.to } });
  res.json({ items: items.map((entry: any) => ({ id: entry.id, actor: entry.actorId ? { id: entry.actorId.id, name: entry.actorId.name, email: entry.actorId.email } : null, actorRole: entry.actorRole, action: entry.action, resourceType: entry.resourceType, resourceId: entry.resourceId, contractorId: entry.contractorId ? String(entry.contractorId) : null, reason: entry.reason, supportSessionId: entry.supportSessionId ? String(entry.supportSessionId) : null, ip: entry.ip, userAgent: entry.userAgent, at: entry.at.toISOString() })), page: query.page, pageSize: query.pageSize, total });
}));

superAdminRouter.get("/settings", requirePlatformPermission("platform_settings.manage"), asyncHandler(async (_req, res) => {
  await platformAudit(_req, "platform_data.settings_viewed", "PlatformSettings");
  res.json({ settings: { platformName: "Roofora", country: "IN", currency: "INR", timezone: "Asia/Kolkata", languages: ["en", "hi"], measurementSystem: "metric", configurable: false }, note: "Global mutable settings are not persisted yet; contractor-specific settings are unchanged." });
}));

superAdminRouter.get("/subscriptions", requirePlatformPermission("platform_settings.manage"), asyncHandler(async (req, res) => {
  await platformAudit(req, "platform_data.subscriptions_viewed", "SubscriptionCapabilities");
  res.json({
    status: "not_configured",
    available: false,
    note: "Roofora platform subscription billing is not implemented or configured. Contractor payment links and collections are separate and are not Roofora subscription revenue.",
  });
}));
