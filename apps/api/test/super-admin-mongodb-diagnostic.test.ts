import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApp, type TestApp } from "./helpers";

let app: TestApp;
let superAdminCookie = "";
let limitedAdminCookie = "";
let envModule: typeof import("../src/config/env");
let originalVercel: string | undefined;
let originalVercelEnvironment: string | undefined;
let originalGitBranch: string | undefined;

const cookieValue = (headers: Headers) => headers.getSetCookie().find((value) => value.startsWith("roofora_platform_session="))?.split(";")[0] ?? "";
let requestCounter = 0;
const headers = () => ({ Origin: "http://localhost:3000", "X-Forwarded-For": `198.51.100.${(requestCounter++ % 200) + 1}` });

async function createAuthenticatedAdmin(input: { email: string; role: "platform_super_admin" | "platform_admin"; permissions: string[] }) {
  const { PlatformAdmin } = await import("../src/models/PlatformAdmin");
  const { hashPassword } = await import("../src/core/password");
  const { createTotpCode } = await import("../src/services/superAdmin/mfa");
  const password = "strong diagnostic test password 2026";
  await PlatformAdmin.create({
    name: "Diagnostic Test Admin",
    email: input.email,
    role: input.role,
    permissions: input.permissions,
    passwordHash: await hashPassword(password),
    status: "active",
    mfaEnabled: false,
  });

  const login = await app.call("POST", "/super-admin/auth/login", { headers: headers(), body: { email: input.email, password } });
  expect(login.status).toBe(200);
  let cookie = cookieValue(login.headers);
  const enrollment = await app.call("POST", "/super-admin/auth/mfa/enroll", { cookie, headers: headers() });
  expect(enrollment.status).toBe(200);
  const confirmed = await app.call("POST", "/super-admin/auth/mfa/confirm", {
    cookie,
    headers: headers(),
    body: { code: createTotpCode(enrollment.body.manualEntryKey) },
  });
  expect(confirmed.status).toBe(200);
  cookie = cookieValue(confirmed.headers);
  return cookie;
}

beforeAll(async () => {
  app = await startTestApp({ platformAdminEnabled: true });
  envModule = await import("../src/config/env");
  originalVercel = process.env.VERCEL;
  originalVercelEnvironment = process.env.VERCEL_ENV;
  originalGitBranch = process.env.VERCEL_GIT_COMMIT_REF;
  superAdminCookie = await createAuthenticatedAdmin({ email: "mongodb-diagnostic-super@roofora.example", role: "platform_super_admin", permissions: [] });
  limitedAdminCookie = await createAuthenticatedAdmin({ email: "mongodb-diagnostic-limited@roofora.example", role: "platform_admin", permissions: ["contractors.read"] });
});

afterAll(async () => {
  envModule.env.PLATFORM_ADMIN_ENABLED = true;
  if (originalVercel === undefined) delete process.env.VERCEL;
  else process.env.VERCEL = originalVercel;
  if (originalVercelEnvironment === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = originalVercelEnvironment;
  if (originalGitBranch === undefined) delete process.env.VERCEL_GIT_COMMIT_REF;
  else process.env.VERCEL_GIT_COMMIT_REF = originalGitBranch;
  await app?.close();
});

describe("temporary Super Admin MongoDB database-name diagnostic", () => {
  it("rejects requests without an authenticated platform administrator", async () => {
    const response = await app.call("GET", "/super-admin/diagnostics/mongodb-name", { headers: headers() });
    expect(response.status).toBe(401);
  });

  it("requires the platform settings permission", async () => {
    const response = await app.call("GET", "/super-admin/diagnostics/mongodb-name", { cookie: limitedAdminCookie, headers: headers() });
    expect(response.status).toBe(403);
  });

  it("remains unavailable while the Super Admin feature flag is disabled", async () => {
    envModule.env.PLATFORM_ADMIN_ENABLED = false;
    try {
      const response = await app.call("GET", "/super-admin/diagnostics/mongodb-name", { cookie: superAdminCookie, headers: headers() });
      expect(response.status).toBe(401);
    } finally {
      envModule.env.PLATFORM_ADMIN_ENABLED = true;
    }
  });

  it("rejects requests unless Vercel identifies the Preview staging branch", async () => {
    process.env.VERCEL = "1";
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "main";
    const response = await app.call("GET", "/super-admin/diagnostics/mongodb-name", { cookie: superAdminCookie, headers: headers() });
    expect(response.status).toBe(404);
    expect(response.body).toBeNull();
  });

  it("returns only the connected database name for an authorized staging Preview request", async () => {
    process.env.VERCEL = "1";
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "staging";
    const { PlatformAdmin } = await import("../src/models/PlatformAdmin");
    const { PlatformAdminSession } = await import("../src/models/PlatformAdminSession");
    const admin = await PlatformAdmin.findOne({ email: "mongodb-diagnostic-super@roofora.example" });
    const session = await PlatformAdminSession.findOne({ adminId: admin?._id, stage: "authenticated" });
    const lastActivityBefore = session?.lastActivityAt?.getTime();
    const response = await app.call("GET", "/super-admin/diagnostics/mongodb-name", { cookie: superAdminCookie, headers: headers() });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.body).toBe("roofdesk_test");
    const sessionAfter = await PlatformAdminSession.findById(session?._id);
    expect(sessionAfter?.lastActivityAt?.getTime()).toBe(lastActivityBefore);
  });

  it("fails closed outside staging Preview and when the database connection is missing", async () => {
    const { resolveMongoDatabaseNameDiagnostic } = await import("../src/services/superAdmin/superAdmin.routes");
    expect(resolveMongoDatabaseNameDiagnostic({ platformAdminEnabled: true, vercel: "1", vercelEnvironment: "production", gitBranch: "staging", readyState: 1, databaseName: "roofdesk_test" })).toEqual({ status: 404 });
    expect(resolveMongoDatabaseNameDiagnostic({ platformAdminEnabled: true, vercel: "1", vercelEnvironment: "preview", gitBranch: "main", readyState: 1, databaseName: "roofdesk_test" })).toEqual({ status: 404 });
    expect(resolveMongoDatabaseNameDiagnostic({ platformAdminEnabled: true, vercel: "1", vercelEnvironment: "preview", gitBranch: "staging", readyState: 0, databaseName: "roofdesk_test" })).toEqual({ status: 503 });
    expect(resolveMongoDatabaseNameDiagnostic({ platformAdminEnabled: true, vercel: "1", vercelEnvironment: "preview", gitBranch: "staging", readyState: 1 })).toEqual({ status: 503 });
    expect(resolveMongoDatabaseNameDiagnostic({ platformAdminEnabled: true, vercelEnvironment: "preview", gitBranch: "staging", readyState: 1, databaseName: "roofdesk_test" })).toEqual({ status: 404 });
  });
});
