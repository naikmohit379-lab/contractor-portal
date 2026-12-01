import { describe, expect, it } from "vitest";
import { assertTenantBypassApproved, hasExplicitCompanyScope, tenantBypassOptions } from "./tenancyPlugin";

describe("tenant bypass guard", () => {
  it("rejects raw or unscoped bypass options and allows only the server helper", () => {
    expect(() => assertTenantBypassApproved({ skipTenant: true })).toThrow(/tenantBypassOptions/);
    expect(() => assertTenantBypassApproved({ skipTenant: true, __rooforaTenantBypassApproved: false })).toThrow(/tenantBypassOptions/);
    expect(() => assertTenantBypassApproved(tenantBypassOptions())).not.toThrow();
  });

  it("requires an explicit company match for bypassed aggregates", () => {
    expect(hasExplicitCompanyScope({})).toBe(false);
    expect(hasExplicitCompanyScope({ companyId: {} })).toBe(false);
    expect(hasExplicitCompanyScope({ companyId: { $ne: null } })).toBe(false);
    expect(hasExplicitCompanyScope({ companyId: "company-a" })).toBe(true);
    expect(hasExplicitCompanyScope({ companyId: { $in: ["company-a"] } })).toBe(true);
    expect(hasExplicitCompanyScope({ companyId: { $in: [] } })).toBe(true);
  });
});
