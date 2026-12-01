import { beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";

const mocks = vi.hoisted(() => ({ sessionFindOne: vi.fn(), adminFindOne: vi.fn() }));
vi.mock("../../config/env", () => ({ env: { PLATFORM_ADMIN_ENABLED: true, PLATFORM_ADMIN_JWT_SECRET: "test-only-platform-jwt-secret-with-32-bytes", WEB_ORIGIN: "https://roofora.example" }, isProd: true }));
vi.mock("../../models/PlatformAdminSession", () => ({ PlatformAdminSession: { findOne: mocks.sessionFindOne } }));
vi.mock("../../models/PlatformAdmin", () => ({ PlatformAdmin: { findOne: mocks.adminFindOne } }));

import { requirePlatformAdmin, requirePlatformPermission } from "./platformAuth";

const secret = "test-only-platform-jwt-secret-with-32-bytes";
const adminId = "507f1f77bcf86cd799439011";
const sessionId = "507f1f77bcf86cd799439012";

function run(middleware: any, req: any) {
  return new Promise<void>((resolve, reject) => middleware(req, {}, (error?: unknown) => error ? reject(error) : resolve()));
}

function token() {
  return jwt.sign({ sid: sessionId, jti: "one-time-session-id", aud: "roofora-platform-admin" }, secret, { subject: adminId, issuer: "roofora", expiresIn: "5m", algorithm: "HS256" });
}

function query(value: any) { return { select() { return this; }, then(resolve: (result: any) => void) { return Promise.resolve(value).then(resolve); } }; }

function request(cookie?: string) { return { cookies: cookie ? { roofora_platform_session: cookie } : {}, method: "GET", get: () => undefined }; }

describe("platform authentication boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessionFindOne.mockReturnValue(query({ id: sessionId, adminId, tokenHash: "unused", stage: "authenticated", save: vi.fn() }));
    mocks.adminFindOne.mockReturnValue(query({ id: adminId, name: "Platform Admin", email: "admin@roofora.example", role: "platform_admin", permissions: ["projects.read"], authorizedCompanyIds: [], status: "active", mfaEnabled: true }));
  });

  it("does not accept contractor bearer tokens in the platform session boundary", async () => {
    const req = { ...request(), headers: { authorization: `Bearer ${token()}` } };
    await expect(run(requirePlatformAdmin, req)).rejects.toMatchObject({ status: 401 });
    expect(mocks.sessionFindOne).not.toHaveBeenCalled();
  });

  it("requires a current active account and completed MFA for authenticated platform access", async () => {
    const req = request(token());
    mocks.adminFindOne.mockReturnValue(query(null));
    await expect(run(requirePlatformAdmin, req)).rejects.toMatchObject({ status: 401 });
    expect(mocks.sessionFindOne).toHaveBeenCalledWith(expect.objectContaining({ adminId, revokedAt: null, expiresAt: expect.any(Object) }));
    expect(mocks.adminFindOne).toHaveBeenCalledWith({ _id: adminId, status: "active", mfaEnabled: true });
  });

  it("enforces backend permission checks after authentication", async () => {
    const req = request(token());
    await run(requirePlatformAdmin, req);
    await expect(run(requirePlatformPermission("platform_settings.manage"), req)).rejects.toMatchObject({ status: 403 });
  });
});
