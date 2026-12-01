import { describe, expect, it } from "vitest";
import { hasPlatformPermission, permissionAllowedForRole, PLATFORM_ROLES } from "./permissions";

describe("platform administrator permissions", () => {
  it("grants Super Admin the approved platform permissions", () => {
    expect(hasPlatformPermission({ role: "platform_super_admin", permissions: [] }, "platform_settings.manage")).toBe(true);
  });

  it("requires explicit permissions for Platform Admin", () => {
    expect(hasPlatformPermission({ role: "platform_admin", permissions: [] }, "projects.read")).toBe(false);
    expect(hasPlatformPermission({ role: "platform_admin", permissions: ["projects.read"] }, "projects.read")).toBe(true);
  });

  it("always denies platform security management to delegated roles", () => {
    expect(permissionAllowedForRole("platform_admin", "platform_admins.manage")).toBe(false);
    expect(hasPlatformPermission({ role: "platform_admin", permissions: ["platform_settings.manage"] }, "platform_settings.manage")).toBe(false);
    expect(permissionAllowedForRole("support_admin", "payments.read")).toBe(false);
    expect(hasPlatformPermission({ role: "support_admin", permissions: ["platform_settings.manage"] }, "platform_settings.manage")).toBe(false);
    expect(permissionAllowedForRole("platform_admin", "contractors.suspend")).toBe(false);
    expect(permissionAllowedForRole("support_admin", "support_tickets.manage")).toBe(false);
  });

  it("keeps contractor records read-only for every platform role", () => {
    for (const role of PLATFORM_ROLES) {
      for (const permission of ["contractors.update", "contractors.suspend", "contractors.verify"] as const) {
        expect(permissionAllowedForRole(role, permission)).toBe(false);
        expect(hasPlatformPermission({ role, permissions: [permission] }, permission)).toBe(false);
      }
    }
  });
});
