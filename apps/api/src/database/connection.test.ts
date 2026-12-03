import type { Request, Response } from "express";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
