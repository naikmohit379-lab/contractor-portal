import { expect, test, type Page, type Route } from "@playwright/test";
import { overflowsHorizontally } from "./helpers";

const admin = {
  id: "507f1f77bcf86cd799439011",
  name: "Synthetic Super Admin",
  email: "super-admin@example.test",
  role: "platform_super_admin",
  permissions: [],
  mfaEnabled: true,
};

async function stubPlatformApi(page: Page, overrides: Record<string, (route: Route) => Promise<void>> = {}) {
  await page.route("http://localhost:4000/api/v1/super-admin/**", async (route) => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname.replace("/api/v1/super-admin", "")}`;
    const override = overrides[key];
    if (override) return override(route);
    if (key === "GET /auth/me") return route.fulfill({ status: 200, json: { stage: "authenticated", admin } });
    if (key === "GET /dashboard") return route.fulfill({ status: 200, json: { generatedAt: "2026-11-18T12:00:00.000Z", counts: { contractors: 0, users: 0, projects: 0, activeContractors: null, pendingVerification: null, suspendedContractors: null, pendingSupportTickets: null, subscriptions: null, platformRevenue: null }, measurements: { total: 0, byStatus: {} }, recentContractors: [], recentActivity: [] } });
    if (key === "GET /subscriptions") return route.fulfill({ status: 200, json: { status: "not_configured", available: false, note: "Roofora platform subscription billing is not implemented or configured. Contractor payment links and collections are separate and are not Roofora subscription revenue." } });
    if (key === "GET /administrators") return route.fulfill({ status: 200, json: { items: [], invites: [], page: 1, pageSize: 25, total: 0 } });
    if (key === "GET /mfa-reset-requests") return route.fulfill({ status: 200, json: { items: [] } });
    if (key.startsWith("GET /contractors")) return route.fulfill({ status: 200, json: { items: [], page: 1, pageSize: 100, total: 0 } });
    if (key.startsWith("GET /audit-logs")) return route.fulfill({ status: 200, json: { items: [], page: 1, pageSize: 25, total: 0 } });
    if (key.startsWith("POST /auth/login")) return route.fulfill({ status: 200, json: { stage: "challenge", sessionId: "synthetic-session" } });
    if (key.startsWith("POST /auth/mfa/verify")) return route.fulfill({ status: 422, json: { error: { message: "Synthetic invalid authenticator code" } } });
    return route.fulfill({ status: 200, json: {} });
  });
}

test.describe("Super Admin UI (synthetic API responses)", () => {
  test("activates from a fragment, strips it immediately, and never persists the token", async ({ page }) => {
    const token = "synthetic-fragment-invitation-token-1234567890";
    let submitted: Record<string, string> | undefined;
    const urlsWithToken: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes(token)) urlsWithToken.push(request.url());
    });
    await stubPlatformApi(page, {
      ["POST /auth/accept-invite"]: async (route) => {
        submitted = route.request().postDataJSON();
        return route.fulfill({ status: 201, json: { activated: true, mfaEnrollmentRequired: true } });
      },
    });

    await page.goto(`/super-admin/activate#token=${encodeURIComponent(token)}`);
    await expect(page).toHaveURL(/\/super-admin\/activate$/);
    await expect(page.getByLabel("Create password")).toBeVisible();
    expect(await page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) }))).toEqual({ local: [], session: [] });
    expect(urlsWithToken).toEqual([]);
    await page.getByLabel("Create password").fill("new secure invite password 2026");
    await page.getByLabel("Confirm password").fill("new secure invite password 2026");
    await page.getByRole("button", { name: "Activate account" }).click();
    await expect(page.getByText("Account activated. Sign in next; you will be asked to enroll MFA before opening the platform console.")).toBeVisible();
    expect(submitted).toEqual({ token, password: "new secure invite password 2026" });
    expect(await page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) }))).toEqual({ local: [], session: [] });
  });

  test("rejects a legacy path-token link and does not submit the path token", async ({ page }) => {
    const token = "synthetic-legacy-path-token-1234567890";
    let accepted = false;
    await stubPlatformApi(page, {
      ["POST /auth/accept-invite"]: async (route) => {
        accepted = true;
        return route.fulfill({ status: 201, json: { activated: true } });
      },
    });

    await page.goto(`/super-admin/activate/${token}`);
    await expect(page).toHaveURL(/\/super-admin\/activate\?legacy=1$/);
    await expect(page.getByText("This invitation link format is no longer accepted. Ask a platform administrator to resend your invitation.", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Create password")).toHaveCount(0);
    expect(accepted).toBe(false);
    expect(await page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) }))).toEqual({ local: [], session: [] });
  });

  test("login and MFA screens show challenge and errors", async ({ page }) => {
    await stubPlatformApi(page, {
      ["GET /auth/me"]: (route) => route.fulfill({ status: 401, json: { error: { message: "Not signed in" } } }),
    });
    await page.goto("/super-admin/login");
    await expect(page.getByRole("heading", { name: "Platform Admin" })).toBeVisible();
    await page.getByLabel("Email").fill("operator@example.test");
    await page.getByLabel("Password").fill("not-a-real-password");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/super-admin\/mfa/);
    await expect(page.getByRole("heading", { name: "Verify your identity" })).toBeVisible();
    await page.getByLabel("6-digit authenticator code").fill("123456");
    await page.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(page.getByText("Synthetic invalid authenticator code", { exact: true })).toBeVisible();
  });

  test("dashboard and administrator management show truthful empty states", async ({ page, isMobile }) => {
    await stubPlatformApi(page);
    await page.goto("/super-admin/dashboard");
    await expect(page.getByRole("heading", { name: "Roofora Super Admin" })).toBeVisible();
    await expect(page.getByText("No contractor accounts yet.")).toBeVisible();
    await expect(page.getByText("No platform admin actions recorded.")).toBeVisible();
    await expect(page.getByText("Roofora revenue", { exact: true })).toBeVisible();
    expect(await overflowsHorizontally(page)).toBe(false);

    await page.getByRole("link", { name: "Administrators" }).click();
    await expect(page.getByRole("heading", { name: "Platform administrators" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Invite an administrator" })).toBeVisible();
    await expect(page.getByText("No administrator accounts found.")).toBeVisible();
    await expect(page.getByText("No pending invitations.")).toBeVisible();
    if (isMobile) expect(await overflowsHorizontally(page)).toBe(false);
  });

  test("dashboard renders only aggregate counts and no identifiable contractor records", async ({ page }) => {
    await stubPlatformApi(page, {
      ["GET /dashboard"]: (route) => route.fulfill({ status: 200, json: { generatedAt: "2026-11-20T12:00:00.000Z", counts: { contractors: 2, users: 7, projects: 4, activeContractors: null, pendingVerification: null, suspendedContractors: null, pendingSupportTickets: null, subscriptions: null, platformRevenue: null }, measurements: { total: 3, byStatus: { delivered: 3 } }, recentContractors: [], recentActivity: [] } }),
    });
    await page.goto("/super-admin/dashboard");
    await expect(page.getByRole("main").getByText("Contractors", { exact: true })).toBeVisible();
    await expect(page.getByText("Registered users", { exact: true }).locator("..")).toContainText("7");
    await expect(page.getByRole("main").getByText("Projects", { exact: true }).locator("..")).toContainText("4");
    await expect(page.getByText("No contractor accounts yet.")).toBeVisible();
    await expect(page.getByText("No platform admin actions recorded.")).toBeVisible();
    await expect(page.getByText("Identifiable Example Contractor")).toHaveCount(0);
  });

  test("analytics uses aggregate records and subscriptions report the unconfigured capability", async ({ page, isMobile }) => {
    await stubPlatformApi(page, {
      ["GET /dashboard"]: (route) => route.fulfill({ status: 200, json: { generatedAt: "2026-11-27T12:00:00.000Z", counts: { contractors: 2, users: 7, projects: 4, activeContractors: null, pendingVerification: null, suspendedContractors: null, pendingSupportTickets: null, subscriptions: null, platformRevenue: null }, measurements: { total: 3, byStatus: { delivered: 2, failed: 1 } }, recentContractors: [], recentActivity: [] } }),
    });

    await page.goto("/super-admin/analytics");
    await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
    await expect(page.getByText("Registered users", { exact: true }).locator("..")).toContainText("7");
    await expect(page.getByText("delivered", { exact: true }).locator("..")).toContainText("2");
    await expect(page.getByText(/No platform revenue, subscriptions, or contractor payment totals are inferred/)).toBeVisible();
    expect(await overflowsHorizontally(page)).toBe(false);

    await page.getByRole("link", { name: "Subscriptions" }).click();
    await expect(page.getByRole("heading", { name: "Subscriptions" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Not configured" })).toBeVisible();
    await expect(page.getByText(/Contractor payment links and collections are separate/)).toBeVisible();
    if (isMobile) expect(await overflowsHorizontally(page)).toBe(false);
  });

  test("project records stay hidden until an approved session is supplied", async ({ page }) => {
    await stubPlatformApi(page, {
      ["GET /projects"]: (route) => route.fulfill({ status: 403, json: { error: { message: "An approved support session is required to view contractor data" } } }),
    });
    await page.goto("/super-admin/projects");
    await expect(page.locator("main [role=alert]").filter({ hasText: "approved support session is required" })).toBeVisible();
    await expect(page.getByText("Private Contractor Customer")).toHaveCount(0);
  });

  test("support request starts from the company ID in the case details", async ({ page }) => {
    const companyId = "507f1f77bcf86cd799439013";
    let submitted: Record<string, unknown> | undefined;
    await stubPlatformApi(page, {
      ["GET /contractors"]: (route) => route.fulfill({ status: 403, json: { error: { message: "An approved support session is required to view contractor data" } } }),
      ["POST /support-access/requests"]: async (route) => {
        submitted = route.request().postDataJSON();
        return route.fulfill({ status: 201, json: { id: "synthetic-request-id" } });
      },
    });
    await page.goto("/super-admin/contractors");
    await page.getByLabel("Company ID").fill(companyId);
    await page.getByRole("button", { name: "Request support access" }).click();
    await expect(page.getByText("Approval required", { exact: true })).toBeVisible();
    await expect(page.getByText(/Access is read-only and expires within 30 minutes/)).toBeVisible();
    await page.getByLabel("Reason").fill("Review the contractor issue reported in the support case");
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.getByRole("status")).toContainText("No workspace access is active yet");
    expect(submitted).toMatchObject({ companyId, permissions: ["company.read", "jobs.read"] });
  });

  test("approved support scope is carried to project reads and remains read-only", async ({ page }) => {
    const companyId = "507f1f77bcf86cd799439013";
    const sessionId = "synthetic-support-session";
    let requestedScope: URL | undefined;
    await stubPlatformApi(page, {
      [`GET /support-access/sessions/${sessionId}/overview`]: (route) => route.fulfill({ status: 200, json: { mode: "read_only", reason: "Review reported issue", expiresAt: "2026-11-20T13:00:00.000Z", permissions: ["company.read", "jobs.read"], contractor: { id: companyId, name: "Synthetic Contractor A", slug: "synthetic-a" }, projects: [], users: [], documents: [] } }),
      ["GET /projects"]: async (route) => {
        requestedScope = new URL(route.request().url());
        return route.fulfill({ status: 200, json: { items: [{ id: "synthetic-job-a", jobNumber: "JOB-A", customerName: "Synthetic Customer A", propertyAddress: "Bengaluru", type: "residential", stage: "new_lead", contractor: { name: "Synthetic Contractor A" }, updatedAt: "2026-11-20T12:00:00.000Z" }], page: 1, pageSize: 25, total: 1 } });
      },
    });
    await page.goto(`/super-admin/support-access/sessions/${sessionId}`);
    await expect(page.getByRole("heading", { name: "Synthetic Contractor A" })).toBeVisible();
    await expect(page.getByText("Financial edits, credentials, and mutations are unavailable.")).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Read-only support scope");
    await page.getByRole("link", { name: "Projects" }).click();
    await expect(page.getByText("Synthetic Customer A")).toBeVisible();
    expect(requestedScope?.searchParams.get("companyId")).toBe(companyId);
    expect(requestedScope?.searchParams.get("supportSessionId")).toBe(sessionId);
    await expect(page.getByRole("button", { name: /edit|update|delete/i })).toHaveCount(0);
  });

  test("expired or revoked support sessions show a safe error and no company data", async ({ page }) => {
    const sessionId = "synthetic-expired-session";
    await stubPlatformApi(page, {
      [`GET /support-access/sessions/${sessionId}/overview`]: (route) => route.fulfill({ status: 403, json: { error: { message: "This support session is expired, revoked, or unavailable" } } }),
    });
    await page.goto(`/super-admin/support-access/sessions/${sessionId}`);
    await expect(page.locator("main [role=alert]").filter({ hasText: "expired, revoked, or unavailable" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Synthetic Contractor A" })).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveCount(0);
  });

  test("contractor directory and audit log handle empty and recoverable error states", async ({ page, isMobile }) => {
    let auditRequests = 0;
    await stubPlatformApi(page, {
      ["GET /audit-logs"]: async (route) => {
        auditRequests += 1;
        // Next dev's React Strict Mode runs mount effects twice; fail both initial loads.
        if (auditRequests <= 2) return route.fulfill({ status: 503, json: { error: { message: "Synthetic audit service unavailable" } } });
        return route.fulfill({ status: 200, json: { items: [], page: 1, pageSize: 25, total: 0 } });
      },
    });
    await page.goto("/super-admin/contractors");
    await expect(page.getByRole("heading", { name: "Contractors", exact: true })).toBeVisible();
    await expect(page.getByText("No contractors found.")).toBeVisible();
    expect(await overflowsHorizontally(page)).toBe(false);

    await page.getByRole("link", { name: "Audit logs" }).click();
    await expect(page.getByRole("heading", { name: "Platform audit logs" })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "Synthetic audit service unavailable" })).toBeVisible();
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("No audit events match this filter.")).toBeVisible();
    if (isMobile) expect(await overflowsHorizontally(page)).toBe(false);
  });
});
