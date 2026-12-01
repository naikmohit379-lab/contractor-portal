import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  MONGODB_URI: z.string().min(1),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  PLATFORM_ADMIN_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  PLATFORM_ADMIN_JWT_SECRET: z.string().optional(),
  PLATFORM_ADMIN_MFA_ENCRYPTION_KEY: z.string().optional(),
  ACCESS_TOKEN_TTL: z.string().default("15m"),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),
  // Payments: "mock" simulates a gateway locally; "stripe" uses hosted Stripe Checkout.
  PAYMENT_PROVIDER: z.enum(["mock", "stripe"]).default("mock"),
  // Enables contractor-owned Razorpay Payment Links for India. No platform collection or API keys.
  RAZORPAY_LINKS_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  // API-created links and per-company encrypted Test credentials remain opt-in and Test Mode only.
  RAZORPAY_API_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  RAZORPAY_CREDENTIALS_ENCRYPTION_KEY: z.string().optional(),
  PUBLIC_API_URL: z.string().url().optional(),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  // Email: "log" prints to the server console (development); "resend" sends through the Resend HTTP API.
  EMAIL_PROVIDER: z.enum(["log", "resend"]).default("log"),
  EMAIL_FROM: z.string().default("Roofora <no-reply@example.com>"),
  RESEND_API_KEY: z.string().optional(),
  // RoofV is opt-in because each new measurement can consume the workspace allowance.
  ROOFV_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  ROOFV_API_KEY: z.string().optional(),
  ROOFV_API_BASE: z.string().url().default("https://roofv.ai/api/public/v1"),
  // RoofV report retrieval runs through QStash so Vercel does not depend on fire-and-forget work.
  MEASUREMENT_QUEUE_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  QSTASH_TOKEN: z.string().optional(),
  QSTASH_CURRENT_SIGNING_KEY: z.string().optional(),
  QSTASH_NEXT_SIGNING_KEY: z.string().optional(),
  MEASUREMENT_QUEUE_CALLBACK_URL: z.string().url().optional(),
  // Vercel injects this selected automation-bypass secret into the server runtime.
  VERCEL_AUTOMATION_BYPASS_SECRET: z.string().optional(),
  VERCEL: z.string().optional(),
  // Vercel Cron uses this bearer secret to authenticate scheduled reminder runs.
  CRON_SECRET: z.string().min(16).optional(),
  // File storage for photos and documents. Blob storage is private and suited to Vercel.
  STORAGE_DRIVER: z.enum(["local", "s3", "vercel-blob"]).default("local"),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  STORAGE_DIR: z.string().default("./storage"),
  S3_ENDPOINT: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default("us-east-1"),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_PATH_STYLE: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
});

export const env = schema.parse(process.env);
export const isProd = env.NODE_ENV === "production";

// Refuse to start in production with settings that would be unsafe. A loud failure at boot beats a quiet hole.
if (isProd) {
  const problems: string[] = [];
  if (/change-me|example|secret/i.test(env.JWT_ACCESS_SECRET)) problems.push("JWT_ACCESS_SECRET is still a placeholder");
  if (!env.WEB_ORIGIN.startsWith("https://")) problems.push("WEB_ORIGIN must be an https:// address in production");
  if (env.PAYMENT_PROVIDER === "stripe" && (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET)) problems.push("Stripe is selected but STRIPE_SECRET_KEY or STRIPE_WEBHOOK_SECRET is missing");
  if (env.RAZORPAY_API_ENABLED && (!env.RAZORPAY_CREDENTIALS_ENCRYPTION_KEY || !/^[A-Za-z0-9+/]{43}=$/.test(env.RAZORPAY_CREDENTIALS_ENCRYPTION_KEY))) problems.push("RAZORPAY_API_ENABLED requires a base64 32-byte RAZORPAY_CREDENTIALS_ENCRYPTION_KEY");
  if (env.EMAIL_PROVIDER === "resend" && !env.RESEND_API_KEY) problems.push("Resend is selected but RESEND_API_KEY is missing");
  if (env.ROOFV_ENABLED && !env.ROOFV_API_KEY) problems.push("ROOFV_API_KEY is required when ROOFV_ENABLED=true");
  if (env.MEASUREMENT_QUEUE_ENABLED && (!env.QSTASH_TOKEN || !env.QSTASH_CURRENT_SIGNING_KEY || !env.QSTASH_NEXT_SIGNING_KEY || !env.MEASUREMENT_QUEUE_CALLBACK_URL?.startsWith("https://"))) problems.push("MEASUREMENT_QUEUE_ENABLED requires QSTASH_TOKEN, both QStash signing keys, and an HTTPS MEASUREMENT_QUEUE_CALLBACK_URL");
  if (env.MEASUREMENT_QUEUE_ENABLED && env.VERCEL === "1" && !env.VERCEL_AUTOMATION_BYPASS_SECRET) problems.push("MEASUREMENT_QUEUE_ENABLED on Vercel requires a Protection Bypass for Automation secret so QStash can reach the protected callback");
  if (env.STORAGE_DRIVER === "local") console.warn("STORAGE_DRIVER=local: files live on this server's disk. Keep STORAGE_DIR on a persistent, backed-up volume, or use s3.");
  if (env.STORAGE_DRIVER === "vercel-blob" && !env.BLOB_READ_WRITE_TOKEN) problems.push("BLOB_READ_WRITE_TOKEN is required when STORAGE_DRIVER=vercel-blob");
  if (problems.length) throw new Error(`Unsafe production configuration:\n - ${problems.join("\n - ")}`);
}

if (env.RAZORPAY_CREDENTIALS_ENCRYPTION_KEY && !/^[A-Za-z0-9+/]{43}=$/.test(env.RAZORPAY_CREDENTIALS_ENCRYPTION_KEY)) {
  throw new Error("RAZORPAY_CREDENTIALS_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
}
if (env.RAZORPAY_API_ENABLED && !env.RAZORPAY_CREDENTIALS_ENCRYPTION_KEY) {
  throw new Error("RAZORPAY_CREDENTIALS_ENCRYPTION_KEY is required when RAZORPAY_API_ENABLED=true");
}
if (env.PLATFORM_ADMIN_ENABLED && (!env.PLATFORM_ADMIN_JWT_SECRET || env.PLATFORM_ADMIN_JWT_SECRET.length < 32)) {
  throw new Error("PLATFORM_ADMIN_ENABLED requires a PLATFORM_ADMIN_JWT_SECRET of at least 32 characters");
}
if (env.PLATFORM_ADMIN_ENABLED && (!env.PLATFORM_ADMIN_MFA_ENCRYPTION_KEY || !/^[A-Za-z0-9+/]{43}=$/.test(env.PLATFORM_ADMIN_MFA_ENCRYPTION_KEY))) {
  throw new Error("PLATFORM_ADMIN_ENABLED requires a base64 32-byte PLATFORM_ADMIN_MFA_ENCRYPTION_KEY");
}
