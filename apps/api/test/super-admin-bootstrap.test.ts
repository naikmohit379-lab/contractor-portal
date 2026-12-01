import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformAdmin } from "../src/models/PlatformAdmin";
import { PlatformAdminBootstrapClaim } from "../src/models/PlatformAdminBootstrapClaim";
import { PlatformAuditLog } from "../src/models/PlatformAuditLog";
import { tenantBypassOptions } from "../src/core/tenancyPlugin";
import { bootstrapInitialPlatformAdmin, PlatformBootstrapError } from "../src/services/superAdmin/bootstrap";
import { registerCompany, startTestApp, type TestApp } from "./helpers";

let app: TestApp;

beforeAll(async () => { app = await startTestApp({ platformAdminEnabled: true }); });
beforeEach(async () => {
  await PlatformAdmin.deleteMany({});
  await PlatformAdminBootstrapClaim.deleteMany({});
  await PlatformAuditLog.collection.deleteMany({});
});
afterAll(async () => { await app?.close(); });

describe("one-time platform Super Admin bootstrap", () => {
  it("creates the first Super Admin, singleton claim, and audit record", async () => {
    const admin = await bootstrapInitialPlatformAdmin(" ROOT@roofora.example ", "a sufficiently long bootstrap password");
    expect(admin.email).toBe("root@roofora.example");
    expect(admin.role).toBe("platform_super_admin");
    expect(await PlatformAdminBootstrapClaim.countDocuments({ _id: "initial-root-admin", adminId: admin._id })).toBe(1);
    expect(await PlatformAuditLog.countDocuments({ action: "platform_admin.bootstrap_created", resourceId: admin.id })).toBe(1);
  });

  it("rejects repeated and different-email bootstrap without changing the existing account", async () => {
    const admin = await bootstrapInitialPlatformAdmin("preserve@roofora.example", "a sufficiently long bootstrap password");
    const original = { email: admin!.email, name: admin!.name, status: admin!.status, permissions: [...admin!.permissions] };
    await expect(bootstrapInitialPlatformAdmin(admin.email, "a sufficiently long bootstrap password")).rejects.toBeInstanceOf(PlatformBootstrapError);
    await expect(bootstrapInitialPlatformAdmin("second-root@roofora.example", "a sufficiently long bootstrap password")).rejects.toThrow(/already been completed/);
    const unchanged = await PlatformAdmin.findById(admin._id);
    expect({ email: unchanged!.email, name: unchanged!.name, status: unchanged!.status, permissions: unchanged!.permissions }).toEqual(original);
    expect(await PlatformAdmin.countDocuments({ role: "platform_super_admin" })).toBe(1);
  });

  it("allows only one winner when different concurrent bootstrap attempts race", async () => {
    const [first, second] = await Promise.allSettled([
      bootstrapInitialPlatformAdmin("race-one@roofora.example", "a sufficiently long bootstrap password"),
      bootstrapInitialPlatformAdmin("race-two@roofora.example", "a sufficiently long bootstrap password"),
    ]);
    expect([first, second].filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect([first, second].filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(await PlatformAdmin.countDocuments({ role: "platform_super_admin" })).toBe(1);
    expect(await PlatformAdminBootstrapClaim.countDocuments({ _id: "initial-root-admin" })).toBe(1);
    expect(await PlatformAuditLog.countDocuments({ action: "platform_admin.bootstrap_created" })).toBe(1);
  });

  it("does not promote or modify a contractor account whose email is requested", async () => {
    const owner = await registerCompany(app, "Bootstrap Email Collision");
    await expect(bootstrapInitialPlatformAdmin(owner.email, "a sufficiently long bootstrap password")).rejects.toThrow(/contractor account/);
    expect(await PlatformAdmin.countDocuments({ role: "platform_super_admin" })).toBe(0);
    expect(await app.models.User.exists({ _id: owner.userId, email: owner.email, role: "owner" }).setOptions(tenantBypassOptions())).toBeTruthy();
  });

  it("rolls back the initial account and singleton claim if the bootstrap audit insert fails", async () => {
    const failAudit = vi.spyOn(PlatformAuditLog, "create").mockRejectedValueOnce(new Error("synthetic audit failure"));
    try {
      await expect(bootstrapInitialPlatformAdmin("audit-failure@roofora.example", "a sufficiently long bootstrap password")).rejects.toThrow("synthetic audit failure");
      expect(await PlatformAdmin.countDocuments({ role: "platform_super_admin" })).toBe(0);
      expect(await PlatformAdminBootstrapClaim.countDocuments({ _id: "initial-root-admin" })).toBe(0);
      expect(await PlatformAuditLog.countDocuments({ action: "platform_admin.bootstrap_created" })).toBe(0);
    } finally { failAudit.mockRestore(); }
  });
});
