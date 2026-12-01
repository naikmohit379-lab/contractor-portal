import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ClientSession } from "mongoose";
import { env, isProd } from "../../config/env";
import { forbidden, unauthenticated } from "../../core/errors";
import { PlatformAdmin } from "../../models/PlatformAdmin";
import { PlatformAdminSession } from "../../models/PlatformAdminSession";
import { hasPlatformPermission, type PlatformPermission, type PlatformRole } from "./permissions";

export const PLATFORM_COOKIE = "roofora_platform_session";
const hash = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

type SessionStage = "enrollment" | "challenge" | "authenticated";
export interface PlatformPrincipal {
  adminId: string;
  sessionId: string;
  role: PlatformRole;
  permissions: string[];
  authorizedCompanyIds: string[];
  name: string;
  email: string;
}
declare global {
  namespace Express { interface Request { platformAdmin?: PlatformPrincipal; platformSession?: any } }
}

const jwtSecret = () => {
  if (!env.PLATFORM_ADMIN_JWT_SECRET || env.PLATFORM_ADMIN_JWT_SECRET.length < 32) throw new Error("Platform admin authentication is not configured");
  return env.PLATFORM_ADMIN_JWT_SECRET;
};

export function setPlatformCookie(res: Response, token: string, maxAgeMs: number) {
  res.cookie(PLATFORM_COOKIE, token, { httpOnly: true, secure: isProd, sameSite: "strict", path: "/api/v1/super-admin", maxAge: maxAgeMs });
}
export function clearPlatformCookie(res: Response) { res.clearCookie(PLATFORM_COOKIE, { httpOnly: true, secure: isProd, sameSite: "strict", path: "/api/v1/super-admin" }); }

export async function createPlatformSession(res: Response, adminId: string, stage: SessionStage, options: { transaction?: ClientSession; deferCookie?: boolean } = {}) {
  const tokenId = crypto.randomUUID();
  const lifetimeMs = stage === "authenticated" ? 8 * 60 * 60 * 1000 : 10 * 60 * 1000;
  const expiresAt = new Date(Date.now() + lifetimeMs);
  const session = options.transaction
    ? (await PlatformAdminSession.create([{ adminId, tokenHash: hash(tokenId), stage, expiresAt }], { session: options.transaction }))[0]
    : await PlatformAdminSession.create({ adminId, tokenHash: hash(tokenId), stage, expiresAt });
  const token = jwt.sign({ sid: session.id, jti: tokenId, aud: "roofora-platform-admin" }, jwtSecret(), { subject: adminId, issuer: "roofora", expiresIn: Math.floor(lifetimeMs / 1000), algorithm: "HS256" });
  if (!options.deferCookie) setPlatformCookie(res, token, lifetimeMs);
  return { session, token, lifetimeMs };
}

async function readPlatformSession(req: Request, allowedStages: SessionStage[], updateActivity = true) {
  if (!env.PLATFORM_ADMIN_ENABLED) throw unauthenticated();
  const token = req.cookies?.[PLATFORM_COOKIE];
  if (!token) throw unauthenticated();
  let claims: jwt.JwtPayload;
  try { claims = jwt.verify(token, jwtSecret(), { audience: "roofora-platform-admin", issuer: "roofora", algorithms: ["HS256"] }) as jwt.JwtPayload; }
  catch { throw unauthenticated(); }
  if (typeof claims.sub !== "string" || typeof claims.sid !== "string" || typeof claims.jti !== "string") throw unauthenticated();
  const session = await PlatformAdminSession.findOne({ _id: claims.sid, adminId: claims.sub, tokenHash: hash(claims.jti), revokedAt: null, expiresAt: { $gt: new Date() } });
  if (!session || !allowedStages.includes(session.stage as SessionStage)) throw unauthenticated();
  const admin = await PlatformAdmin.findOne({ _id: claims.sub, status: "active", ...(session.stage === "authenticated" ? { mfaEnabled: true } : {}) });
  if (!admin) throw unauthenticated();
  if (updateActivity) {
    session.lastActivityAt = new Date();
    await session.save();
  }
  return { session, admin };
}

export function requirePlatformStage(...stages: SessionStage[]): RequestHandler {
  return (req, _res, next) => {
    void readPlatformSession(req, stages).then(({ session, admin }) => {
      req.platformSession = session;
      if (session.stage === "authenticated") {
        req.platformAdmin = { adminId: admin.id, sessionId: session.id, role: admin.role as PlatformRole, permissions: admin.permissions, authorizedCompanyIds: admin.authorizedCompanyIds.map(String), name: admin.name, email: admin.email };
      }
      next();
    }).catch(next);
  };
}

export const requirePlatformAdmin = requirePlatformStage("authenticated");

/** Authenticates an MFA-complete platform session without persisting last-activity metadata. */
export const requirePlatformAdminReadOnly: RequestHandler = (req, _res, next) => {
  void readPlatformSession(req, ["authenticated"], false).then(({ session, admin }) => {
    req.platformSession = session;
    req.platformAdmin = { adminId: admin.id, sessionId: session.id, role: admin.role as PlatformRole, permissions: admin.permissions, authorizedCompanyIds: admin.authorizedCompanyIds.map(String), name: admin.name, email: admin.email };
    next();
  }).catch(next);
};

export function requirePlatformPermission(permission: PlatformPermission): RequestHandler {
  return (req, _res, next) => {
    if (!req.platformAdmin || !hasPlatformPermission(req.platformAdmin, permission)) return next(forbidden());
    next();
  };
}

export const requirePlatformSameOrigin: RequestHandler = (req, _res, next) => {
  const origin = req.get("origin");
  if (origin && origin !== env.WEB_ORIGIN) return next(forbidden("Cross-origin platform request denied"));
  if (!origin && !["GET", "HEAD", "OPTIONS"].includes(req.method)) return next(forbidden("Origin header required"));
  next();
};
