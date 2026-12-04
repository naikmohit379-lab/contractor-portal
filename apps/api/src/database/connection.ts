import type { RequestHandler } from "express";
import mongoose from "mongoose";
import { env } from "../config/env";
import { logger } from "../core/logger";

export type EnsureMongoConnection = () => Promise<void>;

export type MongoConnectionFailureCategory =
  | "dns_resolution"
  | "tcp_network"
  | "tls_certificate"
  | "authentication"
  | "server_selection_timeout"
  | "topology_discovery"
  | "unknown";

export interface MongoConnectionDiagnostics {
  errorName: string;
  categories: MongoConnectionFailureCategory[];
  errorCodes: string[];
  topologyType: string;
  serverCount: number;
}

const SAFE_ERROR_NAMES = new Set([
  "MongooseServerSelectionError",
  "MongoServerSelectionError",
  "MongoServerError",
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoTopologyClosedError",
  "MongoNotConnectedError",
]);

const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ESERVFAIL", "ENODATA"]);
const TCP_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "EHOSTDOWN",
]);
const TLS_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_SSL_TLSV1_ALERT_UNKNOWN_CA",
]);
const SAFE_ERROR_CODES = new Set([...DNS_CODES, ...TCP_CODES, ...TLS_CODES]);
const TOPOLOGY_TYPES = new Set([
  "Single",
  "ReplicaSetNoPrimary",
  "ReplicaSetWithPrimary",
  "Sharded",
  "LoadBalanced",
  "Unknown",
]);
const MAX_ERROR_NODES = 32;
const MAX_LOGGED_ERROR_CODES = 8;

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | undefined {
  return typeof value === "object" && value !== null ? (value as UnknownRecord) : undefined;
}

function safeErrorName(value: unknown): string {
  return typeof value === "string" && SAFE_ERROR_NAMES.has(value) ? value : "UnknownError";
}

function collectMongoErrorDetails(root: unknown): {
  nodes: UnknownRecord[];
  topologyType: string;
  serverCount: number;
} {
  const nodes: UnknownRecord[] = [];
  const pending: unknown[] = [root];
  const seen = new Set<object>();
  let topologyType = "Unavailable";
  let serverCount = 0;

  while (pending.length > 0 && nodes.length < MAX_ERROR_NODES) {
    const record = asRecord(pending.shift());
    if (!record || seen.has(record)) continue;
    seen.add(record);
    nodes.push(record);

    if (typeof record.type === "string" && TOPOLOGY_TYPES.has(record.type)) {
      topologyType = record.type;
      if (record.servers instanceof Map) {
        serverCount = Math.min(record.servers.size, 1000);
        for (const server of record.servers.values()) {
          if (nodes.length + pending.length >= MAX_ERROR_NODES) break;
          const serverRecord = asRecord(server);
          if (serverRecord?.error) pending.push(serverRecord.error);
        }
      }
    }

    if (record.cause) pending.push(record.cause);
    if (record.reason) pending.push(record.reason);
    if (Array.isArray(record.errors)) pending.push(...record.errors.slice(0, MAX_ERROR_NODES));
  }

  return { nodes, topologyType, serverCount };
}

/**
 * Extracts only allowlisted MongoDB failure metadata. Driver messages, stacks,
 * server addresses, and connection strings are never read or returned.
 */
export function classifyMongoConnectionFailure(error: unknown): MongoConnectionDiagnostics {
  const { nodes, topologyType, serverCount } = collectMongoErrorDetails(error);
  const root = asRecord(error);
  const categories = new Set<MongoConnectionFailureCategory>();
  const errorCodes = new Set<string>();

  for (const node of nodes) {
    const code = node.code;
    const codeName = node.codeName;
    let hasSpecificCode = false;

    if (typeof code === "string") {
      if (DNS_CODES.has(code)) {
        categories.add("dns_resolution");
        errorCodes.add(code);
        hasSpecificCode = true;
      } else if (TCP_CODES.has(code)) {
        categories.add("tcp_network");
        errorCodes.add(code);
        hasSpecificCode = true;
      } else if (TLS_CODES.has(code) || code.startsWith("ERR_TLS_") || code.startsWith("ERR_SSL_")) {
        categories.add("tls_certificate");
        if (SAFE_ERROR_CODES.has(code)) errorCodes.add(code);
        hasSpecificCode = true;
      }
    }

    if (code === 18 || code === 8000 || codeName === "AuthenticationFailed") {
      categories.add("authentication");
      if (code === 18 || code === 8000) errorCodes.add(String(code));
      hasSpecificCode = true;
    }

    // A MongoNetworkError class is useful evidence only when no more specific
    // allowlisted code is available. A timeout class alone is not enough.
    if (node.name === "MongoNetworkError" && !hasSpecificCode) {
      categories.add("tcp_network");
    }
  }

  if (categories.size === 0) {
    const isServerSelectionFailure =
      root?.name === "MongooseServerSelectionError" || root?.name === "MongoServerSelectionError";
    if (isServerSelectionFailure && topologyType === "Unknown") {
      categories.add("topology_discovery");
    } else if (isServerSelectionFailure) {
      categories.add("server_selection_timeout");
    } else if (topologyType !== "Unavailable") {
      categories.add("topology_discovery");
    } else {
      categories.add("unknown");
    }
  }

  return {
    errorName: safeErrorName(root?.name),
    categories: [...categories],
    errorCodes: [...errorCodes].slice(0, MAX_LOGGED_ERROR_CODES),
    topologyType,
    serverCount,
  };
}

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
          // Driver errors can contain connection details; log only classified,
          // allowlisted metadata and keep the API response generic.
          logger.error(
            classifyMongoConnectionFailure(error),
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
