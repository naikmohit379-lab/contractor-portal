import type { RequestHandler } from "express";
import mongoose from "mongoose";
import { env } from "../config/env";
import { logger } from "../core/logger";

export type EnsureMongoConnection = () => Promise<void>;

/**
 * Shares one in-flight connection attempt across requests in this Node process.
 * Failed attempts are cleared so a later invocation can retry.
 */
export function createMongoConnectionManager(
  connect: () => Promise<unknown>,
  isConnected: () => boolean,
): EnsureMongoConnection {
  let connectionAttempt: Promise<void> | undefined;

  return async () => {
    if (isConnected()) return;

    if (!connectionAttempt) {
      connectionAttempt = Promise.resolve().then(connect).then(() => undefined);
    }

    const currentAttempt = connectionAttempt;
    try {
      await currentAttempt;
    } finally {
      // Do not keep a resolved promise after success; if the socket drops later,
      // the next request must be able to establish a fresh connection.
      if (connectionAttempt === currentAttempt) connectionAttempt = undefined;
    }
  };
}

export const ensureMongoConnection = createMongoConnectionManager(
  () => mongoose.connect(env.MONGODB_URI),
  () => mongoose.connection.readyState === 1,
);

export function createMongoConnectionMiddleware(
  ensureConnection: EnsureMongoConnection = ensureMongoConnection,
): RequestHandler {
  return (req, res, next) => {
    // Keep liveness probes independent of database readiness.
    if (req.path === "/health" || req.path === "/api/v1/health") {
      next();
      return;
    }

    void Promise.resolve()
      .then(ensureConnection)
      .then(
        () => next(),
        (error: unknown) => {
          // MongoDB errors can contain connection details; log only the class.
          logger.error(
            { errorName: error instanceof Error ? error.name : "UnknownError" },
            "MongoDB connection unavailable",
          );
          res.status(503).json({
            error: { code: "service_unavailable", message: "Service temporarily unavailable" },
          });
        },
      );
  };
}

export const mongoConnectionMiddleware = createMongoConnectionMiddleware();
