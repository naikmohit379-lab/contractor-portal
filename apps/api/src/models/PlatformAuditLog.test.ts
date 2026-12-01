import { describe, expect, it } from "vitest";
import { PlatformAuditLog } from "./PlatformAuditLog";

describe("platform audit append-only protection", () => {
  it("rejects query updates and document deletion", async () => {
    await expect(PlatformAuditLog.updateOne({}, { $set: { action: "changed" } }).exec()).rejects.toThrow(/append-only/);
    const record = new PlatformAuditLog({ actorRole: "platform_super_admin", action: "test.event", resourceType: "Test" });
    await expect(record.deleteOne()).rejects.toThrow(/append-only/);
  });
});
