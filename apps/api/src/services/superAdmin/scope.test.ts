import { describe, expect, it } from "vitest";
import { companyScope } from "./scope";

describe("platform contractor scope", () => {
  it("limits delegated administrators to their explicit contractor assignments", () => {
    expect(companyScope({ role: "platform_admin", authorizedCompanyIds: ["company-a"] } as any)).toEqual({ companyId: { $in: ["company-a"] } });
    expect(companyScope({ role: "platform_admin", authorizedCompanyIds: ["company-a"] } as any, "company-a")).toEqual({ companyId: "company-a" });
  });

  it("denies an unassigned company and lets Super Admins use platform-wide scope", () => {
    expect(() => companyScope({ role: "platform_admin", authorizedCompanyIds: ["company-a"] } as any, "company-b")).toThrowError(/not assigned/);
    expect(companyScope({ role: "platform_super_admin", authorizedCompanyIds: [] } as any)).toEqual({});
  });
});
