import { describe, expect, it, vi } from "vitest";

vi.mock("../../config/env", () => ({ env: { PLATFORM_ADMIN_MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") } }));

import { decryptTotpSecret, encryptTotpSecret, hashRecoveryCode, matchedTotpStep } from "./mfa";

describe("platform MFA helpers", () => {
  it("matches the RFC 6238 SHA-1 test vector and permits only the short clock-drift window", () => {
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    expect(matchedTotpStep(secret, "287082", 59_000)).toBe(1);
    expect(matchedTotpStep(secret, "287082", 120_000)).toBeUndefined();
    expect(matchedTotpStep(secret, "abc123", 59_000)).toBeUndefined();
  });

  it("encrypts TOTP secrets with authenticated encryption and hashes normalized recovery codes", () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const encrypted = encryptTotpSecret(secret);
    expect(encrypted).not.toContain(secret);
    expect(decryptTotpSecret(encrypted)).toBe(secret);
    expect(hashRecoveryCode("abc-def 123")).toBe(hashRecoveryCode("ABCDEF123"));
    expect(hashRecoveryCode("ABCDEF123")).not.toBe("ABCDEF123");
  });
});
