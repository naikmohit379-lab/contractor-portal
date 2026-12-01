import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ adminFindOne: vi.fn(), sessionFindOneAndUpdate: vi.fn(), requestFindOne: vi.fn() }));
vi.mock("../../models/PlatformAdmin", () => ({ PlatformAdmin: { findOne: mocks.adminFindOne } }));
vi.mock("../../models/SupportAccessSession", () => ({ SupportAccessSession: { findOneAndUpdate: mocks.sessionFindOneAndUpdate } }));
vi.mock("../../models/SupportAccessRequest", () => ({ SupportAccessRequest: { findOne: mocks.requestFindOne } }));

import { requireApprovedSupportScope } from "./supportScope";

const adminId = "507f1f77bcf86cd799439011";
const sessionId = "507f1f77bcf86cd799439012";
const requestId = "507f1f77bcf86cd799439015";
const companyId = "507f1f77bcf86cd799439013";
const transaction = {} as any;
const query = (value: unknown) => ({ session: () => query(value), then: (resolve: (result: unknown) => void) => Promise.resolve(value).then(resolve) });
const setup = (options: { company?: string; permissions?: string[]; role?: string; requestStatus?: string; active?: boolean } = {}) => {
  mocks.adminFindOne.mockReturnValue(query({ _id: adminId, role: options.role ?? "platform_admin", permissions: ["contractors.read", "projects.read", "users.read", "measurements.read", "payments.read", "contractor_support_access.request"], authorizedCompanyIds: options.company === undefined ? [companyId] : [options.company], ...(options.active === false ? { status: "disabled" } : { status: "active" }), mfaEnabled: true }));
  const session = { _id: sessionId, requestId, companyId, adminId, permissions: options.permissions ?? ["jobs.read"], reason: "Approved scoped access" };
  mocks.sessionFindOneAndUpdate.mockReturnValue(query(session));
  mocks.requestFindOne.mockReturnValue(query({ status: options.requestStatus ?? "approved", sessionId, companyId, requestedByAdminId: adminId }));
  return session;
};

describe("approved support data scope", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rechecks the active requester, assignment, request state, and permission while conditionally touching the session", async () => {
    const session = setup();
    const req: any = { query: { supportSessionId: sessionId }, platformAdmin: { adminId } };
    await expect(requireApprovedSupportScope(req, companyId, "jobs.read", transaction)).resolves.toBe(session);
    expect(mocks.adminFindOne).toHaveBeenCalledWith(expect.objectContaining({ _id: adminId, status: "active", mfaEnabled: true }));
    expect(mocks.sessionFindOneAndUpdate).toHaveBeenCalledWith(expect.objectContaining({ _id: sessionId, adminId, revokedAt: null, permissions: { $all: ["jobs.read"] } }), expect.objectContaining({ $set: { lastAccessAt: expect.any(Date) } }), expect.objectContaining({ session: transaction }));
    expect(mocks.requestFindOne).toHaveBeenCalledWith(expect.objectContaining({ _id: requestId, status: "approved", sessionId, companyId, requestedByAdminId: adminId }));
    expect(req.supportAccessSession).toBe(session);
  });

  it("denies missing, expired, revoked, other-admin, cross-company, or under-permissioned sessions", async () => {
    await expect(requireApprovedSupportScope({ query: {}, platformAdmin: { adminId } } as any, companyId, "jobs.read", transaction)).rejects.toMatchObject({ status: 403 });
    setup();
    mocks.sessionFindOneAndUpdate.mockReturnValue(query(null));
    await expect(requireApprovedSupportScope({ query: { supportSessionId: sessionId }, platformAdmin: { adminId } } as any, companyId, "jobs.read", transaction)).rejects.toMatchObject({ status: 403 });
    setup({ company: "507f1f77bcf86cd799439014" });
    await expect(requireApprovedSupportScope({ query: { supportSessionId: sessionId }, platformAdmin: { adminId } } as any, companyId, "jobs.read", transaction)).rejects.toMatchObject({ status: 403 });
    setup({ active: false });
    await expect(requireApprovedSupportScope({ query: { supportSessionId: sessionId }, platformAdmin: { adminId } } as any, companyId, "jobs.read", transaction)).rejects.toMatchObject({ status: 403 });
  });

  it("denies support data when the request is no longer approved or requester permissions were removed", async () => {
    setup({ requestStatus: "rejected" });
    await expect(requireApprovedSupportScope({ query: { supportSessionId: sessionId }, platformAdmin: { adminId } } as any, companyId, "jobs.read", transaction)).rejects.toMatchObject({ status: 403 });
    setup();
    mocks.adminFindOne.mockReturnValue(query({ _id: adminId, role: "platform_admin", permissions: ["contractors.read"], authorizedCompanyIds: [companyId], status: "active", mfaEnabled: true }));
    await expect(requireApprovedSupportScope({ query: { supportSessionId: sessionId }, platformAdmin: { adminId } } as any, companyId, "jobs.read", transaction)).rejects.toMatchObject({ status: 403 });
  });
});
