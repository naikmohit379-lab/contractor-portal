import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword, verifyPassword } from "../src/core/password";
import { PlatformAdmin } from "../src/models/PlatformAdmin";
import { PlatformAdminInvite } from "../src/models/PlatformAdminInvite";
import { PlatformAdminSession } from "../src/models/PlatformAdminSession";
import { PlatformAuditLog } from "../src/models/PlatformAuditLog";
import { PlatformMfaResetRequest } from "../src/models/PlatformMfaResetRequest";
import { SupportAccessRequest } from "../src/models/SupportAccessRequest";
import { SupportAccessSession } from "../src/models/SupportAccessSession";
import { addUser, createJob, registerCompany, startTestApp, type Session, type TestApp } from "./helpers";

let app: TestApp;
let ownerA: Session;
let ownerB: Session;
let jobB: string;
let superCookie: string;
let supportCookie: string;
let scopedAdminId: string;
let adminModule: typeof import("../src/services/superAdmin/mfa");
let testIp = 1;
const testHeaders = () => ({ Origin: "http://localhost:3000", "X-Forwarded-For": `198.51.100.${testIp++}` });
const cookieValue = (headers: Headers) => headers.getSetCookie().find((value) => value.startsWith("roofora_platform_session="))?.split(";")[0] ?? "";

async function createAdmin(input: { name: string; email: string; role: "platform_super_admin" | "platform_admin" | "support_admin"; permissions: string[]; authorizedCompanyIds?: string[] }) {
  return PlatformAdmin.create({ ...input, passwordHash: await hashPassword("strong test admin password 2026"), status: "active", mfaEnabled: false });
}

async function authenticateAdmin(email: string) {
  const stored = await PlatformAdmin.findOne({ email }).select("+passwordHash");
  expect(stored?.status).toBe("active");
  expect(await verifyPassword(stored!.passwordHash, "strong test admin password 2026")).toBe(true);
  const login = await app.call("POST", "/super-admin/auth/login", { body: { email, password: "strong test admin password 2026" }, headers: testHeaders() });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  let cookie = cookieValue(login.headers);
  expect(cookie).toContain("roofora_platform_session=");
  const enrollment = await app.call("POST", "/super-admin/auth/mfa/enroll", { cookie, headers: testHeaders() });
  expect(enrollment.status).toBe(200);
  const code = adminModule.createTotpCode(enrollment.body.manualEntryKey);
  const confirmed = await app.call("POST", "/super-admin/auth/mfa/confirm", { cookie, headers: testHeaders(), body: { code } });
  expect(confirmed.status).toBe(200);
  cookie = cookieValue(confirmed.headers);
  return cookie;
}

beforeAll(async () => {
  app = await startTestApp({ platformAdminEnabled: true });
  ownerA = await registerCompany(app, "Support Scope A");
  ownerB = await registerCompany(app, "Support Scope B");
  jobB = await createJob(app, ownerB, "Private Contractor B Customer");
  await createAdmin({ name: "Roofora Super Admin", email: "platform-super@roofora.example", role: "platform_super_admin", permissions: [] });
  await createAdmin({ name: "Support Admin", email: "platform-support@roofora.example", role: "support_admin", permissions: ["contractors.read", "projects.read", "contractor_support_access.request"], authorizedCompanyIds: [ownerA.companyId] });
  scopedAdminId = (await createAdmin({ name: "Scoped Platform Admin", email: "platform-scoped@roofora.example", role: "platform_admin", permissions: ["contractors.read"], authorizedCompanyIds: [ownerA.companyId] })).id;
  adminModule = await import("../src/services/superAdmin/mfa");
  superCookie = await authenticateAdmin("platform-super@roofora.example");
  supportCookie = await authenticateAdmin("platform-support@roofora.example");
});

afterAll(async () => { await app?.close(); });

describe("separate Roofora platform administration", () => {
  it("keeps contractor sessions out of the privileged login boundary", async () => {
    const result = await app.call("GET", "/super-admin/dashboard", { token: ownerA.token });
    expect(result.status).toBe(401);
  });

  it("returns aggregate dashboard counts without identifiable contractor records", async () => {
    await createJob(app, ownerA, "Synthetic Dashboard Customer");
    const result = await app.call("GET", "/super-admin/dashboard", { cookie: superCookie });
    expect(result.status).toBe(200);
    expect(result.body.counts.contractors).toBe(2);
    expect(result.body.counts.projects).toBeGreaterThanOrEqual(2);
    expect(result.body.recentContractors).toEqual([]);
    expect(result.body.recentActivity).toEqual([]);
    expect(JSON.stringify(result.body)).not.toContain("Synthetic Dashboard Customer");
    expect(JSON.stringify(result.body)).not.toContain(ownerA.email);
  });

  it("reports platform subscriptions as unavailable and reserves the view to Super Admins", async () => {
    const denied = await app.call("GET", "/super-admin/subscriptions", { cookie: supportCookie });
    expect(denied.status).toBe(403);

    const result = await app.call("GET", "/super-admin/subscriptions", { cookie: superCookie });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      status: "not_configured",
      available: false,
      note: expect.stringContaining("Contractor payment links and collections are separate"),
    });
    expect(await PlatformAuditLog.exists({ action: "platform_data.subscriptions_viewed" })).toBeTruthy();
  });

  it("rejects revoked and expired platform administrator sessions", async () => {
    const revokedAdmin = await createAdmin({ name: "Revoked Session Admin", email: "revoked-session@roofora.example", role: "platform_admin", permissions: ["contractors.read"] });
    const revokedCookie = await authenticateAdmin(revokedAdmin.email);
    const revokedToken = revokedCookie.slice(revokedCookie.indexOf("=") + 1);
    const revokedSessionId = (jwt.decode(revokedToken) as jwt.JwtPayload).sid;
    await PlatformAdminSession.updateOne({ _id: revokedSessionId }, { $set: { revokedAt: new Date() } });
    const revokedAccess = await app.call("GET", "/super-admin/dashboard", { cookie: revokedCookie });
    expect(revokedAccess.status).toBe(401);

    const expiredAdmin = await createAdmin({ name: "Expired Session Admin", email: "expired-session@roofora.example", role: "platform_admin", permissions: ["contractors.read"] });
    const expiredCookie = await authenticateAdmin(expiredAdmin.email);
    const expiredToken = expiredCookie.slice(expiredCookie.indexOf("=") + 1);
    const expiredSessionId = (jwt.decode(expiredToken) as jwt.JwtPayload).sid;
    await PlatformAdminSession.updateOne({ _id: expiredSessionId }, { $set: { expiresAt: new Date(Date.now() - 1_000) } });
    const expiredAccess = await app.call("GET", "/super-admin/dashboard", { cookie: expiredCookie });
    expect(expiredAccess.status).toBe(401);
  });

  it("limits delegated platform administrators to their assigned companies", async () => {
    const cookie = await authenticateAdmin("platform-scoped@roofora.example");
    const result = await app.call("GET", "/super-admin/contractors?page=1&pageSize=100", { cookie });
    expect(result.status).toBe(403);
    const outside = await app.call("GET", `/super-admin/users?page=1&pageSize=25&companyId=${ownerB.companyId}`, { cookie });
    expect(outside.status).toBe(403);
    const disable = await app.call("PATCH", `/super-admin/administrators/${scopedAdminId}/status`, { cookie: superCookie, headers: testHeaders(), body: { status: "disabled", reason: "Access review completed" } });
    expect(disable.status).toBe(200);
    const disabledAccess = await app.call("GET", "/super-admin/contractors?page=1&pageSize=100", { cookie });
    expect(disabledAccess.status).toBe(401);
    const disabledLogin = await app.call("POST", "/super-admin/auth/login", { headers: testHeaders(), body: { email: "platform-scoped@roofora.example", password: "strong test admin password 2026" } });
    expect(disabledLogin.status).toBe(401);
    expect(await PlatformAuditLog.exists({ action: "platform_admin.disabled", resourceId: scopedAdminId })).toBeTruthy();
    const unauthorizedRole = await app.call("GET", "/super-admin/administrators?page=1&pageSize=25", { cookie: supportCookie });
    expect(unauthorizedRole.status).toBe(403);
  });

  it("accepts an invitation once, requires MFA enrollment, and rejects expired invitations", async () => {
    const rawToken = crypto.randomBytes(32).toString("base64url");
    await PlatformAdminInvite.create({ name: "Invited Admin", email: "invited-admin@roofora.example", role: "platform_admin", permissions: ["contractors.read"], authorizedCompanyIds: [ownerA.companyId], tokenHash: crypto.createHash("sha256").update(rawToken).digest("hex"), createdByAdminId: (await PlatformAdmin.findOne({ role: "platform_super_admin" }))!._id, expiresAt: new Date(Date.now() + 60_000) });
    const accepted = await app.call("POST", "/super-admin/auth/accept-invite", { headers: testHeaders(), body: { token: rawToken, password: "new secure invite password 2026" } });
    expect(accepted.status).toBe(201);
    expect(accepted.body).toMatchObject({ activated: true, mfaEnrollmentRequired: true });
    expect(JSON.stringify(accepted.body)).not.toContain(rawToken);
    const activatedAdmin = await PlatformAdmin.findOne({ email: "invited-admin@roofora.example" });
    expect(activatedAdmin).not.toBeNull();
    const reuse = await app.call("POST", "/super-admin/auth/accept-invite", { headers: testHeaders(), body: { token: rawToken, password: "new secure invite password 2026" } });
    expect(reuse.status).toBe(400);
    const login = await app.call("POST", "/super-admin/auth/login", { headers: testHeaders(), body: { email: "invited-admin@roofora.example", password: "new secure invite password 2026" } });
    expect(login.status).toBe(200);
    expect(login.body.stage).toBe("enrollment");
    expect(await PlatformAuditLog.exists({ action: "platform_admin.account_activated", resourceId: activatedAdmin!.id, actorRole: "platform_admin" })).toBeTruthy();

    const expiredToken = crypto.randomBytes(32).toString("base64url");
    await PlatformAdminInvite.create({ name: "Expired Admin", email: "expired-admin@roofora.example", role: "support_admin", permissions: ["contractors.read"], authorizedCompanyIds: [], tokenHash: crypto.createHash("sha256").update(expiredToken).digest("hex"), createdByAdminId: (await PlatformAdmin.findOne({ role: "platform_super_admin" }))!._id, expiresAt: new Date(Date.now() - 60_000) });
    const expired = await app.call("POST", "/super-admin/auth/accept-invite", { headers: testHeaders(), body: { token: expiredToken, password: "new secure invite password 2026" } });
    expect(expired.status).toBe(400);
    expect(reuse.body).toEqual(expired.body);
    expect(await PlatformAdmin.exists({ email: "expired-admin@roofora.example" })).toBeFalsy();

    const accountConflictToken = crypto.randomBytes(32).toString("base64url");
    await PlatformAdminInvite.create({ name: "Existing Contractor", email: ownerA.email, role: "support_admin", permissions: ["contractors.read"], authorizedCompanyIds: [], tokenHash: crypto.createHash("sha256").update(accountConflictToken).digest("hex"), createdByAdminId: (await PlatformAdmin.findOne({ role: "platform_super_admin" }))!._id, expiresAt: new Date(Date.now() + 60_000) });
    const accountConflict = await app.call("POST", "/super-admin/auth/accept-invite", { headers: testHeaders(), body: { token: accountConflictToken, password: "new secure invite password 2026" } });
    expect(accountConflict.status).toBe(400);
    expect(accountConflict.body).toEqual(expired.body);
    expect(JSON.stringify(accountConflict.body)).not.toContain(ownerA.email);
  });

  it("resends invitations with a fresh hashed token, invalidates the old link, and enforces cooldown", async () => {
    const { env } = await import("../src/config/env");
    const originalProvider = env.EMAIL_PROVIDER;
    const originalKey = env.RESEND_API_KEY;
    const originalFetch = globalThis.fetch;
    const deliveredTokens: string[] = [];
    const deliveredUrls: string[] = [];
    env.EMAIL_PROVIDER = "resend";
    env.RESEND_API_KEY = "test-resend-key";
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).includes("api.resend.com")) return originalFetch(url, init);
      const payload = JSON.parse(String(init?.body));
      const match = String(payload.text).match(/https?:\/\/[^\s]+\/super-admin\/activate#token=[^\s]+/);
      if (match) {
        deliveredUrls.push(match[0]);
        const url = new URL(match[0]);
        deliveredTokens.push(new URLSearchParams(url.hash.slice(1)).get("token") ?? "");
      }
      return new Response("{}", { status: 200 });
    }));
    try {
      const created = await app.call("POST", "/super-admin/administrators", { cookie: superCookie, headers: testHeaders(), body: { name: "Resend Admin", email: "resend-admin@roofora.example", role: "platform_admin", permissions: ["contractors.read"], authorizedCompanyIds: [ownerA.companyId] } });
      expect(created.status).toBe(201);
      expect(created.body.deliveryStatus).toBe("sent");
      expect(deliveredTokens).toHaveLength(1);
      expect(JSON.stringify(created.body)).not.toContain(deliveredTokens[0]);
      const originalUrl = new URL(deliveredUrls[0]);
      expect(originalUrl.pathname).toBe("/super-admin/activate");
      expect(originalUrl.search).toBe("");
      expect(originalUrl.hash).toBe(`#token=${encodeURIComponent(deliveredTokens[0])}`);
      const invite = await PlatformAdminInvite.findById(created.body.id).select("+tokenHash");
      const initialHash = invite!.tokenHash;

      const resent = await app.call("POST", `/super-admin/administrators/invitations/${created.body.id}/resend`, { cookie: superCookie, headers: testHeaders() });
      expect(resent.status).toBe(200);
      expect(resent.body).toMatchObject({ deliveryStatus: "sent", resendCount: 1 });
      expect(deliveredTokens).toHaveLength(2);
      expect(deliveredTokens[0]).not.toBe(deliveredTokens[1]);
      const rotated = await PlatformAdminInvite.findById(created.body.id).select("+tokenHash");
      expect(rotated!.tokenHash).not.toBe(initialHash);
      expect(rotated!.tokenHash).toBe(crypto.createHash("sha256").update(deliveredTokens[1]).digest("hex"));

      const oldToken = await app.call("POST", "/super-admin/auth/accept-invite", { headers: testHeaders(), body: { token: deliveredTokens[0], password: "new secure invite password 2026" } });
      expect(oldToken.status).toBe(400);
      const reused = await app.call("POST", `/super-admin/administrators/invitations/${created.body.id}/resend`, { cookie: superCookie, headers: testHeaders() });
      expect(reused.status).toBe(429);
      const activated = await app.call("POST", "/super-admin/auth/accept-invite", { headers: testHeaders(), body: { token: deliveredTokens[1], password: "new secure invite password 2026" } });
      expect(activated.status).toBe(201);
      expect(JSON.stringify(activated.body)).not.toContain(deliveredTokens[1]);

      const audit = await PlatformAuditLog.find({ action: { $in: ["platform_admin.invited", "platform_admin.invitation_resent"] }, resourceId: created.body.id }).select("+details");
      expect(JSON.stringify(audit.map((entry) => entry.details))).not.toContain(deliveredTokens[0]);
      expect(JSON.stringify(audit.map((entry) => entry.details))).not.toContain(deliveredTokens[1]);
    } finally {
      vi.unstubAllGlobals();
      env.EMAIL_PROVIDER = originalProvider;
      env.RESEND_API_KEY = originalKey;
    }
  });

  it("reports invitation delivery failure and rejects resend or acceptance after expiry", async () => {
    const { env } = await import("../src/config/env");
    const created = await app.call("POST", "/super-admin/administrators", { cookie: superCookie, headers: testHeaders(), body: { name: "Failed Delivery Admin", email: "failed-delivery@roofora.example", role: "support_admin", permissions: ["contractors.read"], authorizedCompanyIds: [ownerA.companyId] } });
    expect(created.status).toBe(201);
    expect(created.body.deliveryStatus).toBe("email_not_configured");
    const invite = await PlatformAdminInvite.findById(created.body.id);
    expect(invite?.tokenHash).toMatch(/^[a-f\d]{64}$/);
    expect(JSON.stringify(created.body)).not.toContain(invite!.tokenHash);

    const originalProvider = env.EMAIL_PROVIDER;
    const originalKey = env.RESEND_API_KEY;
    const originalFetch = globalThis.fetch;
    env.EMAIL_PROVIDER = "resend";
    env.RESEND_API_KEY = "test-resend-key";
    vi.stubGlobal("fetch", vi.fn((url: string | URL | Request, init?: RequestInit) => {
      return String(url).includes("api.resend.com") ? Promise.reject(new Error("synthetic provider outage")) : originalFetch(url, init);
    }));
    try {
      const failedDelivery = await app.call("POST", `/super-admin/administrators/invitations/${created.body.id}/resend`, { cookie: superCookie, headers: testHeaders() });
      expect(failedDelivery.status).toBe(200);
      expect(failedDelivery.body.deliveryStatus).toBe("delivery_failed");
      expect((await PlatformAdminInvite.findById(created.body.id))?.deliveryStatus).toBe("delivery_failed");
    } finally {
      vi.unstubAllGlobals();
      env.EMAIL_PROVIDER = originalProvider;
      env.RESEND_API_KEY = originalKey;
    }

    const expiredToken = crypto.randomBytes(32).toString("base64url");
    const expired = await PlatformAdminInvite.create({ name: "Expired Resend Admin", email: "expired-resend@roofora.example", role: "support_admin", permissions: ["contractors.read"], authorizedCompanyIds: [], tokenHash: crypto.createHash("sha256").update(expiredToken).digest("hex"), createdByAdminId: (await PlatformAdmin.findOne({ role: "platform_super_admin" }))!._id, expiresAt: new Date(Date.now() - 60_000) });
    const resendExpired = await app.call("POST", `/super-admin/administrators/invitations/${expired.id}/resend`, { cookie: superCookie, headers: testHeaders() });
    expect(resendExpired.status).toBe(410);
    const acceptExpired = await app.call("POST", "/super-admin/auth/accept-invite", { headers: testHeaders(), body: { token: expiredToken, password: "new secure invite password 2026" } });
    expect(acceptExpired.status).toBe(400);
  });

  it("requires a fresh TOTP step and consumes recovery codes once", async () => {
    const email = "mfa-review@roofora.example";
    const secret = "JBSWY3DPEHPK3PXP";
    const recoveryCode = "ROOFORA-RECOVERY-ONE-2026";
    const admin = await createAdmin({ name: "MFA Review Admin", email, role: "platform_admin", permissions: ["contractors.read"] });
    admin.mfaEnabled = true;
    admin.mfaSecretEncrypted = adminModule.encryptTotpSecret(secret);
    admin.recoveryCodeHashes = [adminModule.hashRecoveryCode(recoveryCode)];
    await admin.save();

    const login = await app.call("POST", "/super-admin/auth/login", { headers: testHeaders(), body: { email, password: "strong test admin password 2026" } });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    expect(login.body.stage).toBe("challenge");
    const challengeCookie = cookieValue(login.headers);
    const invalidCode = await app.call("POST", "/super-admin/auth/mfa/verify", { cookie: challengeCookie, headers: testHeaders(), body: { code: adminModule.createTotpCode(secret, Date.now() + 24 * 60 * 60 * 1000) } });
    expect(invalidCode.status).toBe(422);
    const validCode = adminModule.createTotpCode(secret);
    const verified = await app.call("POST", "/super-admin/auth/mfa/verify", { cookie: challengeCookie, headers: testHeaders(), body: { code: validCode } });
    expect(verified.status).toBe(200);
    expect(await PlatformAuditLog.exists({ action: "platform_admin.login_succeeded", actorId: admin._id })).toBeTruthy();

    const replayLogin = await app.call("POST", "/super-admin/auth/login", { headers: testHeaders(), body: { email, password: "strong test admin password 2026" } });
    const replay = await app.call("POST", "/super-admin/auth/mfa/verify", { cookie: cookieValue(replayLogin.headers), headers: testHeaders(), body: { code: validCode } });
    expect(replay.status).toBe(422);

    const badRecovery = await app.call("POST", "/super-admin/auth/mfa/recovery", { cookie: cookieValue(replayLogin.headers), headers: testHeaders(), body: { code: "NOT-A-RECOVERY-CODE" } });
    expect(badRecovery.status).toBe(422);
    const recovered = await app.call("POST", "/super-admin/auth/mfa/recovery", { cookie: cookieValue(replayLogin.headers), headers: testHeaders(), body: { code: recoveryCode } });
    expect(recovered.status).toBe(200);
    expect(recovered.body.remainingRecoveryCodes).toBe(0);
    const reuseLogin = await app.call("POST", "/super-admin/auth/login", { headers: testHeaders(), body: { email, password: "strong test admin password 2026" } });
    const reusedRecovery = await app.call("POST", "/super-admin/auth/mfa/recovery", { cookie: cookieValue(reuseLogin.headers), headers: testHeaders(), body: { code: recoveryCode } });
    expect(reusedRecovery.status).toBe(422);
  });

  it("requires independent approval and enforces support scope, revocation, expiry, and contractor history", async () => {
    const selfRequest = await app.call("POST", "/super-admin/support-access/requests", { cookie: superCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Investigate a reported workspace issue", permissions: ["company.read"], durationMinutes: 20 } });
    expect(selfRequest.status).toBe(201);
    const selfApprove = await app.call("POST", `/super-admin/support-access/requests/${selfRequest.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Independent approval required" } });
    expect(selfApprove.status).toBe(403);

    const unassignedRequest = await app.call("POST", "/super-admin/support-access/requests", { cookie: supportCookie, headers: testHeaders(), body: { companyId: ownerB.companyId, reason: "Try to access a company outside scope", permissions: ["company.read"], durationMinutes: 20 } });
    expect(unassignedRequest.status).toBe(403);

    const request = await app.call("POST", "/super-admin/support-access/requests", { cookie: supportCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Review contractor company details", permissions: ["company.read"], durationMinutes: 20 } });
    expect(request.status).toBe(201);
    const approved = await app.call("POST", `/super-admin/support-access/requests/${request.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Approved for this support case" } });
    expect(approved.status).toBe(201);
    expect(await PlatformAuditLog.exists({ action: "support_access.approved", resourceId: approved.body.sessionId, contractorId: ownerA.companyId })).toBeTruthy();
    const view = await app.call("GET", `/super-admin/support-access/sessions/${approved.body.sessionId}/overview`, { cookie: supportCookie });
    expect(view.status).toBe(200);
    expect(view.body.contractor.id).toBe(ownerA.companyId);
    const noApproval = await app.call("GET", `/super-admin/projects?companyId=${ownerA.companyId}`, { cookie: superCookie });
    expect(noApproval.status).toBe(403);
    const financialWrite = await app.call("POST", `/jobs/${jobB}/payments`, { cookie: supportCookie, headers: testHeaders(), body: { description: "Should not be allowed", amountCents: 100 } });
    expect(financialWrite.status).toBe(401);
    const jobWithoutPermission = await app.call("GET", `/super-admin/support-access/sessions/${approved.body.sessionId}/jobs/${jobB}`, { cookie: supportCookie });
    expect(jobWithoutPermission.status).toBe(403);

    const revoked = await app.call("POST", `/super-admin/support-access/sessions/${approved.body.sessionId}/revoke`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Support review is complete" } });
    expect(revoked.status).toBe(200);
    const revokedAccess = await app.call("GET", `/super-admin/support-access/sessions/${approved.body.sessionId}/overview`, { cookie: supportCookie });
    expect(revokedAccess.status).toBe(403);
    const deniedAccessAudit = await PlatformAuditLog.findOne({ action: "support_access.data_access_denied", resourceId: approved.body.sessionId }).select("+details");
    expect(deniedAccessAudit).toMatchObject({ actorRole: "support_admin", resourceType: "SupportAccessSession", details: { requestedPermission: "company.read", denialCode: "support_session_unavailable" } });
    expect(deniedAccessAudit?.contractorId).toBeUndefined();
    const revokedListAccess = await app.call("GET", `/super-admin/projects?companyId=${ownerA.companyId}&supportSessionId=${approved.body.sessionId}`, { cookie: superCookie });
    expect(revokedListAccess.status).toBe(403);

    const expiringRequest = await app.call("POST", "/super-admin/support-access/requests", { cookie: supportCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Review one additional support issue", permissions: ["company.read"], durationMinutes: 20 } });
    const expiringApproval = await app.call("POST", `/super-admin/support-access/requests/${expiringRequest.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Approved for the requested short review" } });
    await SupportAccessSession.updateOne({ _id: expiringApproval.body.sessionId }, { $set: { expiresAt: new Date(Date.now() - 1_000) } });
    const expiredAccess = await app.call("GET", `/super-admin/support-access/sessions/${expiringApproval.body.sessionId}/overview`, { cookie: supportCookie });
    expect(expiredAccess.status).toBe(403);
    const expiredListAccess = await app.call("GET", `/super-admin/contractors?companyId=${ownerA.companyId}&supportSessionId=${expiringApproval.body.sessionId}`, { cookie: superCookie });
    expect(expiredListAccess.status).toBe(403);

    const companyHistory = await app.call("GET", "/contractor/staff-access-history?page=1&pageSize=100", { token: ownerA.token });
    expect(companyHistory.status).toBe(200);
    expect(companyHistory.body.supportEvents.some((event: any) => event.action === "support_access.session_started")).toBe(true);
    expect(companyHistory.body.supportEvents.some((event: any) => event.action === "support_access.session_revoked")).toBe(true);
    expect(companyHistory.body.supportEvents.some((event: any) => event.action === "support_access.session_expired")).toBe(true);

    const otherCompanyHistory = await app.call("GET", "/contractor/staff-access-history?page=1&pageSize=100", { token: ownerB.token });
    expect(otherCompanyHistory.status).toBe(200);
    expect(otherCompanyHistory.body.supportEvents).toHaveLength(0);
    const automaticExpiry = await PlatformAuditLog.findOne({ action: "support_access.session_expired", resourceId: expiringApproval.body.sessionId }).select("+details");
    expect(automaticExpiry?.actorRole).toBe("system");
    expect(automaticExpiry?.actorId).toBeFalsy();
    expect((automaticExpiry?.details as any)?.requesterAdminId).toBeTruthy();
    expect((automaticExpiry?.details as any)?.approvedByAdminId).toBeTruthy();
  });

  it("requires a matching approved support session for identifiable list data and audits request-list reads", async () => {
    await createJob(app, ownerA, "Private Contractor A Customer");
    const requester = await createAdmin({ name: "Data Supporter", email: "data-supporter@roofora.example", role: "platform_admin", permissions: ["projects.read", "contractors.read", "contractor_support_access.request"], authorizedCompanyIds: [ownerA.companyId] });
    const requesterCookie = await authenticateAdmin(requester.email);
    const requestList = await app.call("GET", "/super-admin/support-access/requests", { cookie: requesterCookie });
    expect(requestList.status).toBe(200);
    const supportListAudit = await PlatformAuditLog.findOne({ actorId: requester.id, action: "support_access.requests_viewed" }).select("+details");
    expect(supportListAudit).toBeTruthy();
    expect(JSON.stringify(supportListAudit?.details)).not.toMatch(/password|totp|recovery.?code|invitation.?token|session.?token|secret/i);

    const request = await app.call("POST", "/super-admin/support-access/requests", { cookie: requesterCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Inspect the approved contractor workspace", permissions: ["company.read", "jobs.read"], durationMinutes: 20 } });
    const approval = await app.call("POST", `/super-admin/support-access/requests/${request.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Approved for this scoped support review" } });
    expect(approval.status).toBe(201);

    const list = await app.call("GET", `/super-admin/projects?companyId=${ownerA.companyId}&supportSessionId=${approval.body.sessionId}`, { cookie: requesterCookie });
    expect(list.status).toBe(200);
    expect(list.body.items.map((item: any) => item.customerName)).toContain("Private Contractor A Customer");
    const crossCompany = await app.call("GET", `/super-admin/projects?companyId=${ownerB.companyId}&supportSessionId=${approval.body.sessionId}`, { cookie: requesterCookie });
    expect(crossCompany.status).toBe(403);
    const anotherAdmin = await app.call("GET", `/super-admin/projects?companyId=${ownerA.companyId}&supportSessionId=${approval.body.sessionId}`, { cookie: superCookie });
    expect(anotherAdmin.status).toBe(403);
    const writeAttempt = await app.call("PATCH", `/jobs/${jobB}`, { cookie: requesterCookie, headers: testHeaders(), body: { stage: "quoted" } });
    expect(writeAttempt.status).toBe(401);
  });

  it("reads each support-scoped platform list within its authorized company", async () => {
    const email = "support-list-reader@roofora.example";
    const requester = await createAdmin({ name: "Scoped Data Reader", email, role: "platform_admin", permissions: ["contractors.read", "users.read", "projects.read", "measurements.read", "payments.read", "integrations.read", "contractor_support_access.request"], authorizedCompanyIds: [ownerA.companyId] });
    const cookie = await authenticateAdmin(email);
    const request = await app.call("POST", "/super-admin/support-access/requests", { cookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Verify scoped list reads", permissions: ["company.read", "users.read", "jobs.read", "measurements.read", "payments.read"], durationMinutes: 15 } });
    expect(request.status).toBe(201);
    const approval = await app.call("POST", `/super-admin/support-access/requests/${request.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Independent approval for scoped list verification" } });
    expect(approval.status).toBe(201);
    const query = `page=1&pageSize=25&companyId=${ownerA.companyId}&supportSessionId=${approval.body.sessionId}`;
    for (const path of ["users", "projects", "measurements", "payments", "contractors"]) {
      const response = await app.call("GET", `/super-admin/${path}?${query}`, { cookie });
      expect(response.status, `${path} list: ${JSON.stringify(response.body)}`).toBe(200);
      expect(response.body.items).toBeDefined();
    }
    const integrations = await app.call("GET", `/super-admin/integrations?companyId=${ownerA.companyId}&supportSessionId=${approval.body.sessionId}`, { cookie });
    expect(integrations.status).toBe(200);
    expect(integrations.body.items).toBeDefined();
    const payments = await app.call("GET", `/super-admin/payments?${query}`, { cookie });
    expect(payments.body.note).toContain("not Roofora platform revenue");
    expect((await PlatformAdmin.findById(requester.id))?.status).toBe("active");
  });

  it("revokes active support sessions when company authorization or the required permission is removed", async () => {
    const makeApprovedSession = async (email: string) => {
      const requester = await createAdmin({ name: "Revocable Support Admin", email, role: "platform_admin", permissions: ["contractors.read", "projects.read", "contractor_support_access.request"], authorizedCompanyIds: [ownerA.companyId] });
      const cookie = await authenticateAdmin(email);
      const created = await app.call("POST", "/super-admin/support-access/requests", { cookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Review an authorized contractor support case", permissions: ["company.read", "jobs.read"], durationMinutes: 15 } });
      expect(created.status).toBe(201);
      const approved = await app.call("POST", `/super-admin/support-access/requests/${created.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Independent approval for requested case" } });
      expect(approved.status).toBe(201);
      return { requester, cookie, sessionId: approved.body.sessionId };
    };

    const assignmentCase = await makeApprovedSession("support-assignment-revoked@roofora.example");
    const removedAssignment = await app.call("PATCH", `/super-admin/administrators/${assignmentCase.requester.id}`, { cookie: superCookie, headers: testHeaders(), body: { authorizedCompanyIds: [] } });
    expect(removedAssignment.status).toBe(200);
    const assignmentSession = await SupportAccessSession.findById(assignmentCase.sessionId);
    expect(assignmentSession?.revokedAt).toBeTruthy();
    expect(await PlatformAuditLog.exists({ action: "support_access.session_revoked_authorization_changed", supportSessionId: assignmentSession!._id })).toBeTruthy();
    const assignmentData = await app.call("GET", `/super-admin/support-access/sessions/${assignmentCase.sessionId}/overview`, { cookie: assignmentCase.cookie });
    expect(assignmentData.status).toBe(403);

    const permissionCase = await makeApprovedSession("support-permission-revoked@roofora.example");
    const removedPermission = await app.call("PATCH", `/super-admin/administrators/${permissionCase.requester.id}`, { cookie: superCookie, headers: testHeaders(), body: { permissions: ["contractors.read", "contractor_support_access.request"] } });
    expect(removedPermission.status).toBe(200);
    expect((await SupportAccessSession.findById(permissionCase.sessionId))?.revokedAt).toBeTruthy();
    const permissionData = await app.call("GET", `/super-admin/projects?page=1&pageSize=25&companyId=${ownerA.companyId}&supportSessionId=${permissionCase.sessionId}`, { cookie: permissionCase.cookie });
    expect(permissionData.status).toBe(403);
  });

  it("revokes support sessions on administrator deactivation and serializes concurrent reads with authorization removal", async () => {
    const requester = await createAdmin({ name: "Concurrent Support Admin", email: "support-concurrent-revoke@roofora.example", role: "platform_admin", permissions: ["contractors.read", "projects.read", "contractor_support_access.request"], authorizedCompanyIds: [ownerA.companyId] });
    const cookie = await authenticateAdmin(requester.email);
    const request = await app.call("POST", "/super-admin/support-access/requests", { cookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Check support authorization race behavior", permissions: ["company.read", "jobs.read"], durationMinutes: 15 } });
    const approval = await app.call("POST", `/super-admin/support-access/requests/${request.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Independent approval for concurrency check" } });
    const dataPath = `/super-admin/projects?page=1&pageSize=25&companyId=${ownerA.companyId}&supportSessionId=${approval.body.sessionId}`;
    const [read, disable] = await Promise.all([
      app.call("GET", dataPath, { cookie }),
      app.call("PATCH", `/super-admin/administrators/${requester.id}/status`, { cookie: superCookie, headers: testHeaders(), body: { status: "disabled", reason: "Disable requester and revoke active support" } }),
    ]);
    expect(disable.status).toBe(200);
    expect([200, 401, 403]).toContain(read.status);
    expect((await SupportAccessSession.findById(approval.body.sessionId))?.revokedAt).toBeTruthy();
    const afterDisable = await app.call("GET", `/super-admin/support-access/sessions/${approval.body.sessionId}/overview`, { cookie });
    expect(afterDisable.status).toBe(401);
    expect(await PlatformAuditLog.exists({ action: "support_access.session_revoked_admin_disabled", supportSessionId: approval.body.sessionId })).toBeTruthy();
  });

  it("audits MFA reset list reads and applies an atomic reset once", async () => {
    const list = await app.call("GET", "/super-admin/mfa-reset-requests", { cookie: superCookie });
    expect(list.status).toBe(200);
    const mfaListAudit = await PlatformAuditLog.findOne({ action: "platform_admin.mfa_reset_requests_viewed" }).select("+details");
    expect(mfaListAudit).toBeTruthy();
    expect(JSON.stringify(mfaListAudit?.details)).not.toMatch(/password|totp|recovery.?code|invitation.?token|session.?token|secret/i);

    const target = await PlatformAdmin.findOne({ email: "platform-support@roofora.example" });
    const targetSessionToken = supportCookie.slice(supportCookie.indexOf("=") + 1);
    const targetSessionId = (jwt.decode(targetSessionToken) as jwt.JwtPayload).sid;
    await PlatformAdmin.updateOne({ _id: target!._id }, { $set: { mfaEnabled: true, mfaSecretEncrypted: "encrypted-test-secret", recoveryCodeHashes: ["hashed-code"] } });
    const reset = await PlatformMfaResetRequest.create({ adminId: target!._id, reviewReason: "Administrator lost access to their authenticator" });
    const path = `/super-admin/mfa-reset-requests/${reset.id}/approve`;
    const [one, two] = await Promise.all([
      app.call("POST", path, { cookie: superCookie, headers: testHeaders(), body: { reason: "Independent identity check completed" } }),
      app.call("POST", path, { cookie: superCookie, headers: testHeaders(), body: { reason: "Second concurrent approval attempt" } }),
    ]);
    expect([one.status, two.status].filter((status) => status === 200)).toHaveLength(1);
    expect(await PlatformMfaResetRequest.countDocuments({ _id: reset._id, status: "approved" })).toBe(1);
    const updated = await PlatformAdmin.findById(target!._id).select("+mfaSecretEncrypted +recoveryCodeHashes");
    expect(updated?.mfaEnabled).toBe(false);
    expect(updated?.mfaSecretEncrypted).toBeFalsy();
    expect(updated?.recoveryCodeHashes).toEqual([]);
    expect(await PlatformAdminSession.exists({ _id: targetSessionId, revokedAt: { $ne: null } })).toBeTruthy();
    expect(await PlatformAuditLog.countDocuments({ action: "platform_admin.mfa_reset_approved", resourceId: target!.id })).toBe(1);
  });

  it("allows only one pending MFA reset request during concurrent submissions", async () => {
    const targetEmail = "concurrent-reset@roofora.example";
    await createAdmin({ name: "Concurrent Reset Admin", email: targetEmail, role: "platform_admin", permissions: [] });
    await authenticateAdmin(targetEmail);
    await PlatformMfaResetRequest.init();
    const login = await app.call("POST", "/super-admin/auth/login", { headers: testHeaders(), body: { email: targetEmail, password: "strong test admin password 2026" } });
    expect(login.status).toBe(200);
    expect(login.body.stage).toBe("challenge");
    const cookie = cookieValue(login.headers);
    const [first, second] = await Promise.all([
      app.call("POST", "/super-admin/auth/mfa/reset-request", { cookie, headers: testHeaders(), body: { reason: "Authenticator device was lost during travel" } }),
      app.call("POST", "/super-admin/auth/mfa/reset-request", { cookie, headers: testHeaders(), body: { reason: "Authenticator device was lost during travel" } }),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    expect(await PlatformMfaResetRequest.countDocuments({ adminId: (await PlatformAdmin.findOne({ email: targetEmail }))!._id, status: "pending" })).toBe(1);
  });

  it("rejects self-approval and rolls an MFA reset back if audit insertion fails", async () => {
    const superAdmin = await PlatformAdmin.findOne({ email: "platform-super@roofora.example" });
    const selfReset = await PlatformMfaResetRequest.create({ adminId: superAdmin!._id, reviewReason: "Super Admin lost their MFA device" });
    const self = await app.call("POST", `/super-admin/mfa-reset-requests/${selfReset.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Attempt self approval" } });
    expect(self.status).toBe(403);

    const target = await createAdmin({ name: "Rollback Target", email: "mfa-rollback@roofora.example", role: "platform_admin", permissions: [] });
    target.mfaEnabled = true;
    target.mfaSecretEncrypted = "encrypted-rollback-secret";
    target.recoveryCodeHashes = ["rollback-hash"];
    await target.save();
    const reset = await PlatformMfaResetRequest.create({ adminId: target._id, reviewReason: "Authenticator recovery requires review" });
    const createAudit = vi.spyOn(PlatformAuditLog, "create").mockRejectedValueOnce(new Error("synthetic audit failure"));
    try {
      const failed = await app.call("POST", `/super-admin/mfa-reset-requests/${reset.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Rollback must preserve the pending reset" } });
      expect(failed.status).toBe(500);
      expect((await PlatformMfaResetRequest.findById(reset.id))?.status).toBe("pending");
      const unchanged = await PlatformAdmin.findById(target.id).select("+mfaSecretEncrypted +recoveryCodeHashes");
      expect(unchanged?.mfaEnabled).toBe(true);
      expect(unchanged?.mfaSecretEncrypted).toBe("encrypted-rollback-secret");
      expect(unchanged?.recoveryCodeHashes).toEqual(["rollback-hash"]);
    } finally { createAudit.mockRestore(); }
  });

  it("allows only one concurrent approval and prevents repeated approval sessions", async () => {
    supportCookie = await authenticateAdmin("platform-support@roofora.example");
    const request = await app.call("POST", "/super-admin/support-access/requests", { cookie: supportCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Validate concurrent approval handling", permissions: ["company.read"], durationMinutes: 15 } });
    expect(request.status).toBe(201);
    const path = `/super-admin/support-access/requests/${request.body.id}/approve`;
    const results = await Promise.all([
      app.call("POST", path, { cookie: superCookie, headers: testHeaders(), body: { reason: "Independent approval attempt one" } }),
      app.call("POST", path, { cookie: superCookie, headers: testHeaders(), body: { reason: "Independent approval attempt two" } }),
    ]);
    expect(results.filter((result) => result.status === 201)).toHaveLength(1);
    expect(results.filter((result) => result.status === 404)).toHaveLength(1);
    expect(await SupportAccessSession.countDocuments({ requestId: request.body.id })).toBe(1);
    const repeated = await app.call("POST", path, { cookie: superCookie, headers: testHeaders(), body: { reason: "Repeated approval attempt" } });
    expect(repeated.status).toBe(404);
    expect(await SupportAccessSession.countDocuments({ requestId: request.body.id })).toBe(1);
  });

  it("serializes competing support approval and rejection transitions", async () => {
    for (const order of ["approve-first", "reject-first"] as const) {
      const request = await app.call("POST", "/super-admin/support-access/requests", { cookie: supportCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: `Check competing ${order} decision operations`, permissions: ["company.read"], durationMinutes: 15 } });
      expect(request.status).toBe(201);
      const approve = () => app.call("POST", `/super-admin/support-access/requests/${request.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Approved through independent review" } });
      const reject = () => app.call("POST", `/super-admin/support-access/requests/${request.body.id}/reject`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Rejected after independent review" } });
      const decisions = order === "approve-first" ? await Promise.all([approve(), reject()]) : await Promise.all([reject(), approve()]);
      expect(decisions.filter((result) => result.status === 201 || result.status === 200)).toHaveLength(1);
      expect(decisions.filter((result) => result.status === 404)).toHaveLength(1);
      const stored = await SupportAccessRequest.findById(request.body.id);
      const sessions = await SupportAccessSession.find({ requestId: request.body.id });
      expect(stored?.status).toMatch(/^(approved|rejected)$/);
      expect(sessions).toHaveLength(stored?.status === "approved" ? 1 : 0);
      expect(await PlatformAuditLog.countDocuments({ action: stored?.status === "approved" ? "support_access.approved" : "support_access.rejected", resourceId: stored?.status === "approved" ? String(stored.sessionId) : stored?.id })).toBe(1);
    }
  });

  it("allows only one of two simultaneous support rejections", async () => {
    const request = await app.call("POST", "/super-admin/support-access/requests", { cookie: supportCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Check concurrent support rejection behavior", permissions: ["company.read"], durationMinutes: 15 } });
    const path = `/super-admin/support-access/requests/${request.body.id}/reject`;
    const decisions = await Promise.all([
      app.call("POST", path, { cookie: superCookie, headers: testHeaders(), body: { reason: "First independent rejection decision" } }),
      app.call("POST", path, { cookie: superCookie, headers: testHeaders(), body: { reason: "Second independent rejection decision" } }),
    ]);
    expect(decisions.map((result) => result.status).sort()).toEqual([200, 404]);
    expect(await SupportAccessRequest.countDocuments({ _id: request.body.id, status: "rejected" })).toBe(1);
    expect(await SupportAccessSession.countDocuments({ requestId: request.body.id })).toBe(0);
    expect(await PlatformAuditLog.countDocuments({ action: "support_access.rejected", resourceId: request.body.id })).toBe(1);
  });

  it("rolls back support rejection when its audit insert fails", async () => {
    const request = await app.call("POST", "/super-admin/support-access/requests", { cookie: supportCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Check atomic rejection audit rollback", permissions: ["company.read"], durationMinutes: 15 } });
    const createAudit = vi.spyOn(PlatformAuditLog, "create").mockRejectedValueOnce(new Error("synthetic audit failure"));
    try {
      const failed = await app.call("POST", `/super-admin/support-access/requests/${request.body.id}/reject`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Audit must be part of rejection commit" } });
      expect(failed.status).toBe(500);
      expect((await SupportAccessRequest.findById(request.body.id))?.status).toBe("pending");
      expect(await SupportAccessSession.countDocuments({ requestId: request.body.id })).toBe(0);
      expect(await PlatformAuditLog.countDocuments({ action: "support_access.rejected", resourceId: request.body.id })).toBe(0);
    } finally { createAudit.mockRestore(); }
  });

  it("rolls back administrator changes when audit insertion fails", async () => {
    const target = await createAdmin({ name: "Audit Rollback Target", email: "audit-rollback-admin@roofora.example", role: "platform_admin", permissions: ["contractors.read"], authorizedCompanyIds: [ownerA.companyId] });
    const auditFailure = vi.spyOn(PlatformAuditLog, "create").mockRejectedValueOnce(new Error("synthetic audit failure"));
    try {
      const failedUpdate = await app.call("PATCH", `/super-admin/administrators/${target.id}`, { cookie: superCookie, headers: testHeaders(), body: { name: "Should Roll Back Name" } });
      expect(failedUpdate.status).toBe(500);
      expect((await PlatformAdmin.findById(target.id))?.name).toBe("Audit Rollback Target");
    } finally { auditFailure.mockRestore(); }

    const statusAuditFailure = vi.spyOn(PlatformAuditLog, "create").mockRejectedValueOnce(new Error("synthetic audit failure"));
    try {
      const failedDisable = await app.call("PATCH", `/super-admin/administrators/${target.id}/status`, { cookie: superCookie, headers: testHeaders(), body: { status: "disabled", reason: "Verify atomic status audit rollback" } });
      expect(failedDisable.status).toBe(500);
      expect((await PlatformAdmin.findById(target.id))?.status).toBe("active");
    } finally { statusAuditFailure.mockRestore(); }
  });

  it("does not persist a new invitation when its audit insert fails", async () => {
    const auditFailure = vi.spyOn(PlatformAuditLog, "create").mockRejectedValueOnce(new Error("synthetic audit failure"));
    try {
      const failed = await app.call("POST", "/super-admin/administrators", { cookie: superCookie, headers: testHeaders(), body: { name: "Audit Failure Invite", email: "audit-failure-invite@roofora.example", role: "platform_admin", permissions: ["contractors.read"], authorizedCompanyIds: [ownerA.companyId] } });
      expect(failed.status).toBe(500);
      expect(await PlatformAdminInvite.exists({ email: "audit-failure-invite@roofora.example" })).toBeFalsy();
    } finally { auditFailure.mockRestore(); }
  });

  it("rolls back a support approval when session creation fails inside the transaction", async () => {
    const request = await app.call("POST", "/super-admin/support-access/requests", { cookie: supportCookie, headers: testHeaders(), body: { companyId: ownerA.companyId, reason: "Verify transaction rollback handling", permissions: ["company.read"], durationMinutes: 15 } });
    expect(request.status).toBe(201);
    const create = vi.spyOn(SupportAccessSession, "create").mockRejectedValueOnce(new Error("synthetic session insert failure"));
    try {
      const failed = await app.call("POST", `/super-admin/support-access/requests/${request.body.id}/approve`, { cookie: superCookie, headers: testHeaders(), body: { reason: "Approval must roll back safely" } });
      expect(failed.status).toBe(500);
      expect((await SupportAccessRequest.findById(request.body.id))?.status).toBe("pending");
      expect(await SupportAccessSession.countDocuments({ requestId: request.body.id })).toBe(0);
    } finally {
      create.mockRestore();
    }
  });
});
