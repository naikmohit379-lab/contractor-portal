import { hashPassword } from "../../core/password";
import { tenantBypassOptions } from "../../core/tenancyPlugin";
import { User } from "../../models/User";
import { PlatformAdmin } from "../../models/PlatformAdmin";
import { PlatformAdminBootstrapClaim } from "../../models/PlatformAdminBootstrapClaim";
import { withPlatformTransaction, writePlatformAudit } from "./transactions";

export class PlatformBootstrapError extends Error {}

export async function bootstrapInitialPlatformAdmin(email: string, password: string) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) throw new PlatformBootstrapError("PLATFORM_ADMIN_BOOTSTRAP_EMAIL must be a valid email address");
  if (password.length < 16 || password.length > 128) throw new PlatformBootstrapError("PLATFORM_ADMIN_BOOTSTRAP_PASSWORD must be 16 to 128 characters");
  if (Buffer.byteLength(password, "utf8") > 72) throw new PlatformBootstrapError("PLATFORM_ADMIN_BOOTSTRAP_PASSWORD must be at most 72 UTF-8 bytes for the configured password hashing algorithm");

  const passwordHash = await hashPassword(password);
  // Ensure the claim collection exists before opening the transaction. The claim itself
  // is inserted inside the transaction and MongoDB's _id index arbitrates concurrent runs.
  try { await PlatformAdminBootstrapClaim.createCollection(); }
  catch (error: any) { if (error?.code !== 48 && error?.codeName !== "NamespaceExists") throw error; }

  try {
    return await withPlatformTransaction(async (session) => {
      const priorClaim = await PlatformAdminBootstrapClaim.findById("initial-root-admin").session(session);
      const existingRoot = await PlatformAdmin.findOne({ role: "platform_super_admin" }).session(session);
      if (priorClaim || existingRoot) throw new PlatformBootstrapError("Initial Super Admin bootstrap has already been completed; no account was changed");
      if (await PlatformAdmin.exists({ email: normalizedEmail }).session(session)) throw new PlatformBootstrapError("Bootstrap email is already used by a platform administrator; no account was changed");
      if (await User.exists({ email: normalizedEmail }).setOptions(tenantBypassOptions()).session(session)) {
        throw new PlatformBootstrapError("Bootstrap email is already used by a contractor account; choose a separate platform administrator email");
      }

      const [admin] = await PlatformAdmin.create([{
        name: "Roofora Platform Super Admin",
        email: normalizedEmail,
        passwordHash,
        role: "platform_super_admin",
        permissions: [],
        status: "active",
        mfaEnabled: false,
      }], { session });
      await PlatformAdminBootstrapClaim.create([{ _id: "initial-root-admin", adminId: admin._id, createdAt: new Date() }], { session });
      await writePlatformAudit({ actorId: admin._id, actorRole: admin.role, action: "platform_admin.bootstrap_created", resourceType: "PlatformAdmin", resourceId: admin.id }, session);
      return admin;
    });
  } catch (error: any) {
    if (error?.code === 11000) throw new PlatformBootstrapError("Initial Super Admin bootstrap has already been completed; no account was changed");
    throw error;
  }
}
