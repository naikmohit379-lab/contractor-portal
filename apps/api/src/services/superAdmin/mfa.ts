import crypto from "node:crypto";
import QRCode from "qrcode";
import { env } from "../../config/env";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const key = () => {
  if (!env.PLATFORM_ADMIN_MFA_ENCRYPTION_KEY) throw new Error("Platform MFA encryption is not configured");
  const decoded = Buffer.from(env.PLATFORM_ADMIN_MFA_ENCRYPTION_KEY, "base64");
  if (decoded.length !== 32) throw new Error("Platform MFA encryption key must decode to 32 bytes");
  return decoded;
};

export function encryptTotpSecret(value: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64url")).join(".");
}

export function decryptTotpSecret(value: string) {
  const [ivText, tagText, dataText] = value.split(".");
  if (!ivText || !tagText || !dataText) throw new Error("Encrypted MFA secret is malformed");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(dataText, "base64url")), decipher.final()]).toString("utf8");
}

function toBase32(bytes: Buffer) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { output += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

function fromBase32(text: string) {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of text.replace(/=+$/g, "").toUpperCase()) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error("Invalid TOTP secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes);
}

function codeFor(secret: string, counter: number) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", fromBase32(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24) | ((digest[offset + 1] & 255) << 16) | ((digest[offset + 2] & 255) << 8) | (digest[offset + 3] & 255);
  return String(binary % 1_000_000).padStart(6, "0");
}

export function createTotpSecret() { return toBase32(crypto.randomBytes(20)); }

export function matchedTotpStep(secret: string, submitted: string, now = Date.now()) {
  if (!/^\d{6}$/.test(submitted)) return undefined;
  const counter = Math.floor(now / 30_000);
  for (const drift of [-1, 0, 1]) {
    const expected = Buffer.from(codeFor(secret, counter + drift));
    const actual = Buffer.from(submitted);
    if (expected.length === actual.length && crypto.timingSafeEqual(expected, actual)) return counter + drift;
  }
  return undefined;
}

export function createTotpCode(secret: string, now = Date.now()) {
  return codeFor(secret, Math.floor(now / 30_000));
}

export const verifyTotp = (secret: string, submitted: string, now = Date.now()) => matchedTotpStep(secret, submitted, now) !== undefined;

export function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => crypto.randomBytes(12).toString("base64url").toUpperCase());
}

export const hashRecoveryCode = (code: string) => crypto.createHash("sha256").update(code.replace(/[-\s]/g, "").toUpperCase()).digest("hex");

export async function buildTotpEnrollment(email: string, secret: string) {
  const label = encodeURIComponent(`Roofora:${email}`);
  const issuer = encodeURIComponent("Roofora");
  const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
  const qrDataUrl = await QRCode.toDataURL(uri, { errorCorrectionLevel: "M", margin: 2, width: 256 });
  return { uri, qrDataUrl };
}
