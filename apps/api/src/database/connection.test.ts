import type { Request, Response } from "express";
import { beforeAll, describe, expect, it, vi } from "vitest";

const { loggerError } = vi.hoisted(() => ({ loggerError: vi.fn() }));
vi.mock("../core/logger", () => ({ logger: { error: loggerError } }));

let connectionModule!: typeof import("./connection");

beforeAll(async () => {
  vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27017/roofdesk_test");
  vi.stubEnv("JWT_ACCESS_SECRET", "test-only-secret-value-32-characters");
  connectionModule = await import("./connection");
});

describe("MongoDB connection lifecycle", () => {
  it("reuses an already established connection", async () => {
    const connect = vi.fn(async () => undefined);
    const ensureConnected = connectionModule.createMongoConnectionManager(connect, () => true);

    await ensureConnected();

    expect(connect).not.toHaveBeenCalled();
  });

  it("starts a fresh connection attempt after an established connection drops", async () => {
    let connected = false;
    const connect = vi.fn(async () => {
      connected = true;
    });
    const ensureConnected = connectionModule.createMongoConnectionManager(connect, () => connected);

    await ensureConnected();
    connected = false;
    await ensureConnected();

    expect(connect).toHaveBeenCalledTimes(2);
  });
  it("shares one connection attempt between concurrent requests", async () => {
    let finishConnection!: () => void;
    const connection = new Promise<void>((resolve) => {
      finishConnection = resolve;
    });
    const connect = vi.fn(() => connection);
    const ensureConnected = connectionModule.createMongoConnectionManager(connect, () => false);

    const first = ensureConnected();
    const second = ensureConnected();
    await Promise.resolve();
    expect(connect).toHaveBeenCalledTimes(1);

    finishConnection();
    await Promise.all([first, second]);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("clears a failed attempt so a later request can retry", async () => {
    const connect = vi.fn()
      .mockRejectedValueOnce(new Error("connection unavailable"))
      .mockResolvedValueOnce(undefined);
    const ensureConnected = connectionModule.createMongoConnectionManager(connect, () => false);

    await expect(ensureConnected()).rejects.toThrow("connection unavailable");
    await expect(ensureConnected()).resolves.toBeUndefined();
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("waits for MongoDB before passing a request to the API", async () => {
    let finishConnection!: () => void;
    const connection = new Promise<void>((resolve) => {
      finishConnection = resolve;
    });
    const ensureConnected = vi.fn(() => connection);
    const middleware = connectionModule.createMongoConnectionMiddleware(ensureConnected);
    const next = vi.fn();
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;

    middleware({} as Request, response, next);
    await Promise.resolve();
    expect(next).not.toHaveBeenCalled();

    finishConnection();
    await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
    expect(ensureConnected).toHaveBeenCalledOnce();
  });

  it("keeps liveness probes available without waiting for MongoDB", () => {
    const ensureConnected = vi.fn(async () => undefined);
    const middleware = connectionModule.createMongoConnectionMiddleware(ensureConnected);
    const next = vi.fn();
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;

    middleware({ path: "/health" } as Request, response, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ensureConnected).not.toHaveBeenCalled();
  });

  it("classifies DNS resolution errors from nested driver errors", () => {
    const error = {
      name: "MongooseServerSelectionError",
      cause: {
        type: "Unknown",
        servers: new Map([["hidden.example", { error: { name: "MongoNetworkError", code: "ENOTFOUND" } }]]),
      },
    };

    expect(connectionModule.classifyMongoConnectionFailure(error).categories).toEqual(["dns_resolution"]);
  });

  it("classifies TCP/network connectivity errors", () => {
    expect(
      connectionModule.classifyMongoConnectionFailure({ name: "MongoNetworkError", code: "ECONNREFUSED" })
        .categories,
    ).toEqual(["tcp_network"]);
  });

  it("classifies TLS and certificate errors", () => {
    expect(
      connectionModule.classifyMongoConnectionFailure({
        name: "MongoNetworkError",
        code: "ERR_TLS_CERT_ALTNAME_INVALID",
      }).categories,
    ).toEqual(["tls_certificate"]);
  });

  it("classifies MongoDB authentication errors by safe driver codes", () => {
    expect(
      connectionModule.classifyMongoConnectionFailure({
        name: "MongoServerError",
        code: 18,
        codeName: "AuthenticationFailed",
      }).categories,
    ).toEqual(["authentication"]);
  });

  it("classifies server-selection timeout when topology has no primary", () => {
    expect(
      connectionModule.classifyMongoConnectionFailure({
        name: "MongooseServerSelectionError",
        cause: { type: "ReplicaSetNoPrimary", servers: new Map() },
      }).categories,
    ).toEqual(["server_selection_timeout"]);
  });

  it("does not treat a generic timeout code alone as a TCP diagnosis", () => {
    const diagnostic = connectionModule.classifyMongoConnectionFailure({
      name: "MongooseServerSelectionError",
      cause: {
        type: "Unknown",
        servers: new Map([
          ["hidden.example", { error: { name: "MongoNetworkTimeoutError", code: "ETIMEDOUT" } }],
        ]),
      },
    });

    expect(diagnostic.categories).toEqual(["topology_discovery"]);
    expect(diagnostic.categories).not.toContain("tcp_network");
  });

  it("classifies unknown topology as discovery without inferring a network cause", () => {
    expect(
      connectionModule.classifyMongoConnectionFailure({
        name: "MongoServerSelectionError",
        cause: { type: "Unknown", servers: new Map() },
      }).categories,
    ).toEqual(["topology_discovery"]);
  });

  it("uses an unknown category for unrecognized errors", () => {
    expect(
      connectionModule.classifyMongoConnectionFailure({
        name: "UnexpectedError",
        message: "do not inspect this message",
      }),
    ).toEqual({
      errorName: "UnknownError",
      categories: ["unknown"],
      errorCodes: [],
      topologyType: "Unavailable",
      serverCount: 0,
    });
  });

  it("follows nested causes for classification", () => {
    expect(
      connectionModule.classifyMongoConnectionFailure({
        name: "Error",
        cause: { name: "MongoNetworkError", code: "ECONNRESET" },
      }).categories,
    ).toEqual(["tcp_network"]);
  });

  it("logs only approved diagnostic fields and redacts secret-like driver details", async () => {
    const error = {
      name: "MongooseServerSelectionError",
      message: "mongodb://fake-user:fake-password@fake-host.invalid/fake-db",
      cause: {
        type: "Unknown",
        servers: new Map([
          [
            "fake-host.invalid",
            {
              error: {
                name: "MongoNetworkError",
                code: "ENOTFOUND",
                message: "fake-user fake-password fake-host.invalid",
                stack: "mongodb://fake-user:fake-password@fake-host.invalid/fake-db",
              },
            },
          ],
        ]),
      },
    };
    const middleware = connectionModule.createMongoConnectionMiddleware(async () => {
      throw error;
    });
    const json = vi.fn();
    const response = { status: vi.fn().mockReturnThis(), json } as unknown as Response;

    middleware({ path: "/api/v1/ready" } as Request, response, vi.fn());
    await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());

    const loggedFields = loggerError.mock.calls.at(-1)?.[0];
    expect(loggerError).toHaveBeenLastCalledWith(
      {
        errorName: "MongooseServerSelectionError",
        categories: ["dns_resolution"],
        errorCodes: ["ENOTFOUND"],
        topologyType: "Unknown",
        serverCount: 1,
      },
      "MongoDB connection unavailable",
    );
    expect(JSON.stringify(loggedFields ?? null)).not.toMatch(
      /fake-user|fake-password|fake-host|fake-db|mongodb:\/\//,
    );
  });

  it("returns a generic 503 when MongoDB initialization fails", async () => {
    const middleware = connectionModule.createMongoConnectionMiddleware(async () => {
      throw new Error("connection unavailable");
    });
    const next = vi.fn();
    const status = vi.fn().mockReturnThis();
    const json = vi.fn();
    const response = { status, json } as unknown as Response;

    middleware({} as Request, response, next);
    await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      error: { code: "service_unavailable", message: "Service temporarily unavailable" },
    });
    expect(next).not.toHaveBeenCalled();
  });
});
