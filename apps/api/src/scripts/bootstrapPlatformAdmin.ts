import mongoose from "mongoose";
import { env } from "../config/env";
import { bootstrapInitialPlatformAdmin, PlatformBootstrapError } from "../services/superAdmin/bootstrap";

async function main() {
  const email = process.env.PLATFORM_ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const password = process.env.PLATFORM_ADMIN_BOOTSTRAP_PASSWORD;
  if (!env.PLATFORM_ADMIN_ENABLED) throw new Error("Enable PLATFORM_ADMIN_ENABLED and configure its separate JWT and MFA encryption keys before bootstrap");
  if (!email) throw new Error("PLATFORM_ADMIN_BOOTSTRAP_EMAIL must be a valid email address");
  if (!password) throw new Error("PLATFORM_ADMIN_BOOTSTRAP_PASSWORD must be 16 to 128 characters");
  await mongoose.connect(env.MONGODB_URI);
  await bootstrapInitialPlatformAdmin(email, password);
  console.info("Initial Super Admin created. Sign in to enroll MFA before accessing protected features.");
}

main().catch((error) => {
  console.error(error instanceof PlatformBootstrapError || (error instanceof Error && error.message.startsWith("PLATFORM_ADMIN_")) ? error.message : "Platform administrator bootstrap failed; inspect protected server logs for details.");
  process.exitCode = 1;
}).finally(async () => { await mongoose.disconnect().catch(() => undefined); });
