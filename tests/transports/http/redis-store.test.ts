import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Options } from "express-rate-limit";

describe("createLazyRedisStore", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock("redis");
    vi.doUnmock("rate-limit-redis");
  });

  it("fast-fails during 10s cooldown after failed connect and retries cleanly afterward", async () => {
    const disconnect1 = vi.fn().mockResolvedValue(undefined);
    const client1 = {
      isOpen: false,
      on: vi.fn(),
      connect: vi
        .fn()
        .mockRejectedValue(
          new Error("ECONNREFUSED redis://user:initPass@localhost:6379"),
        ),
      sendCommand: vi.fn(),
      quit: vi.fn().mockResolvedValue("OK"),
      disconnect: disconnect1,
    };

    const client2 = {
      isOpen: true,
      on: vi.fn(),
      connect: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn().mockResolvedValue([1, 60000]),
      quit: vi.fn().mockResolvedValue("OK"),
      disconnect: vi.fn().mockResolvedValue(undefined),
    };

    let clientIdx = 0;
    const createClient = vi.fn(() => {
      clientIdx += 1;
      return clientIdx === 1 ? client1 : client2;
    });

    const incrementMock = vi.fn().mockResolvedValue({
      totalHits: 1,
      resetTime: new Date(Date.now() + 60_000),
    });
    const initMock = vi.fn();
    class MockRedisStore {
      init = initMock;
      increment = incrementMock;
      decrement = vi.fn().mockResolvedValue(undefined);
      resetKey = vi.fn().mockResolvedValue(undefined);
      get = vi.fn().mockResolvedValue(undefined);
    }

    vi.doMock("redis", () => ({ createClient }));
    vi.doMock("rate-limit-redis", () => ({ default: MockRedisStore }));

    const { logger } = await import("../../../src/utils/logger/index.js");
    const { createLazyRedisStore } = await import(
      "../../../src/transports/http/redis-store.js"
    );

    const errSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    let nowMs = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    const { store, cleanup } = createLazyRedisStore(
      "redis://user:initPass@localhost:6379",
    );
    try {
      store.init?.({ windowMs: 60_000 } as unknown as Options);

      await vi.waitFor(() => {
        expect(disconnect1).toHaveBeenCalledTimes(1);
      });
      expect(createClient).toHaveBeenCalledTimes(1);
      expect(errSpy).toHaveBeenCalled();

      // Within 10s cooldown: fast-fails without calling createClient again
      nowMs += 4_000;
      await expect(store.increment("127.0.0.1")).rejects.toThrow(
        /retry cooldown active/,
      );
      expect(createClient).toHaveBeenCalledTimes(1);

      // After 10s cooldown: reconnects cleanly
      nowMs += 7_000;
      const res = await store.increment("127.0.0.1");
      expect(res.totalHits).toBe(1);
      expect(createClient).toHaveBeenCalledTimes(2);
      expect(client2.connect).toHaveBeenCalledTimes(1);
      expect(initMock).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
      errSpy.mockRestore();
      await cleanup();
    }
  });

  it("recovers from post-connect permanent disconnect after 10s cooldown", async () => {
    const disconnect1 = vi.fn().mockResolvedValue(undefined);
    const client1 = {
      isOpen: true,
      on: vi.fn(),
      connect: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn(),
      quit: vi.fn().mockResolvedValue("OK"),
      disconnect: disconnect1,
    };

    const client2 = {
      isOpen: true,
      on: vi.fn(),
      connect: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn(),
      quit: vi.fn().mockResolvedValue("OK"),
      disconnect: vi.fn().mockResolvedValue(undefined),
    };

    let clientIdx = 0;
    const createClient = vi.fn(() => {
      clientIdx += 1;
      return clientIdx === 1 ? client1 : client2;
    });

    const incrementMock = vi.fn().mockResolvedValue({
      totalHits: 2,
      resetTime: new Date(Date.now() + 60_000),
    });
    class MockRedisStore {
      init = vi.fn();
      increment = incrementMock;
      decrement = vi.fn().mockResolvedValue(undefined);
      resetKey = vi.fn().mockResolvedValue(undefined);
      get = vi.fn().mockResolvedValue(undefined);
    }

    vi.doMock("redis", () => ({ createClient }));
    vi.doMock("rate-limit-redis", () => ({ default: MockRedisStore }));

    const { createLazyRedisStore } = await import(
      "../../../src/transports/http/redis-store.js"
    );

    let nowMs = 2_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    const { store, cleanup } = createLazyRedisStore("redis://localhost:6379");
    try {
      await vi.waitFor(() => {
        expect(client1.connect).toHaveBeenCalledTimes(1);
      });
      await expect(store.increment("10.0.0.1")).resolves.toMatchObject({
        totalHits: 2,
      });

      // Simulate permanent disconnect after initial connect
      client1.isOpen = false;

      // During cooldown: fast-fails without spawning a new client
      nowMs += 3_000;
      await expect(store.increment("10.0.0.1")).rejects.toThrow(
        /retry cooldown active/,
      );
      expect(createClient).toHaveBeenCalledTimes(1);
      expect(disconnect1).not.toHaveBeenCalled();

      // After 10s cooldown: disconnects stale client and connects fresh client
      nowMs += 8_000;
      await expect(store.increment("10.0.0.1")).resolves.toMatchObject({
        totalHits: 2,
      });
      expect(disconnect1).toHaveBeenCalledTimes(1);
      expect(createClient).toHaveBeenCalledTimes(2);
      expect(client2.connect).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
      await cleanup();
    }
  });
});
