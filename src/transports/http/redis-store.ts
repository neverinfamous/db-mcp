/**
 * HTTP Transport Lazy Redis Rate-Limit Store
 *
 * Defers Redis client connection until rate-limit store usage, bounds socket
 * timeouts and reconnect retries, redacts errors, and cleans up cleanly.
 */

import { performance } from "node:perf_hooks";
import type { Options, Store } from "express-rate-limit";
import type { RedisReply } from "rate-limit-redis";
import { metrics } from "../../observability/metrics.js";
import { logger } from "../../utils/logger/index.js";
import { redactString } from "../../utils/redaction.js";

interface LazyRedisClient {
  readonly isOpen: boolean;
  quit: () => Promise<unknown>;
  disconnect?: () => unknown;
}

interface LazyRedisClientState {
  isClosed: () => boolean;
  setClient: (client: LazyRedisClient | undefined) => void;
  getSavedOptions: () => Options | undefined;
  onResolved: (store: Store) => void;
}

async function connectLazyRedisStore(
  redisUrl: string,
  state: LazyRedisClientState,
): Promise<Store> {
  const [{ createClient }, { default: RedisStore }] = await Promise.all([
    import("redis"),
    import("rate-limit-redis"),
  ]);
  if (state.isClosed()) {
    throw new Error("Redis rate-limit store closed");
  }
  const redisClient = createClient({
    url: redisUrl,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: (retries: number) =>
        retries >= 3 ? false : Math.min(retries * 200, 1000),
    },
  });
  redisClient.on("ready", () => {
    if (!state.isClosed()) {
      metrics.setRedisConnected("http", true);
    }
  });
  redisClient.on("end", () => {
    metrics.setRedisConnected("http", false);
  });
  redisClient.on("error", (err: unknown) => {
    metrics.setRedisConnected("http", false);
    logger.error("Redis rate-limit client error", {
      module: "HTTP",
      error: new Error(
        redactString(err instanceof Error ? err.message : String(err)),
      ),
    });
  });
  state.setClient(redisClient);
  try {
    await redisClient.connect();
  } catch (err: unknown) {
    metrics.setRedisConnected("http", false);
    state.setClient(undefined);
    await Promise.resolve(redisClient.disconnect?.()).catch(() => undefined);
    const safeMsg = redactString(
      err instanceof Error ? err.message : String(err),
    );
    logger.error("Redis connection failed", {
      module: "HTTP",
      error: new Error(safeMsg),
    });
    throw new Error(safeMsg, { cause: err });
  }
  if (state.isClosed()) {
    metrics.setRedisConnected("http", false);
    state.setClient(undefined);
    await redisClient.quit().catch(() => redisClient.disconnect?.());
    throw new Error("Redis rate-limit store closed");
  }
  metrics.setRedisConnected("http", redisClient.isOpen);
  const inner: Store = new RedisStore({
    sendCommand: async (...args: string[]): Promise<RedisReply> => {
      const cmd = args[0]?.toUpperCase();
      if (cmd === "EVAL" || cmd === "EVALSHA") {
        const start = performance.now();
        const reply = await redisClient.sendCommand<RedisReply>(args);
        metrics.recordRedisLuaEvalLatency(performance.now() - start);
        return reply;
      }
      return redisClient.sendCommand<RedisReply>(args);
    },
  });
  state.onResolved(inner);
  const savedOptions = state.getSavedOptions();
  if (savedOptions !== undefined) {
    void inner.init?.(savedOptions);
  }
  return inner;
}

const REDIS_RETRY_COOLDOWN_MS = 10_000;
const REDIS_COOLDOWN_ERR =
  "Redis rate-limit store unavailable (retry cooldown active)";

async function closeLazyRedisClient(client: LazyRedisClient): Promise<void> {
  if (!client.isOpen) {
    await Promise.resolve(client.disconnect?.()).catch(() => undefined);
    return;
  }
  try {
    await client.quit();
  } catch (err: unknown) {
    logger.warn("Error closing Redis rate-limit client", {
      module: "HTTP",
      error: new Error(
        redactString(err instanceof Error ? err.message : String(err)),
      ),
    });
    await Promise.resolve(client.disconnect?.()).catch(() => undefined);
  }
}

/**
 * Create an express-rate-limit RedisStore wrapper that connects lazily, retries
 * transient startup failures, and closes gracefully on transport shutdown.
 */
export function createLazyRedisStore(redisUrl: string): {
  store: Store;
  cleanup: () => Promise<void>;
} {
  let savedOptions: Options | undefined;
  let resolvedStore: Store | undefined;
  let closed = false;
  let storePromise: Promise<Store> | undefined;
  let activeClient: LazyRedisClient | undefined;
  let lastRetryAt = 0;

  const getOrCreateStore = (): Promise<Store> => {
    if (closed) return Promise.reject(new Error("Redis rate-limit store closed"));
    if (resolvedStore !== undefined && (activeClient === undefined || activeClient.isOpen)) {
      return Promise.resolve(resolvedStore);
    }
    if (storePromise !== undefined) return storePromise;
    if (lastRetryAt > 0 && Date.now() - lastRetryAt < REDIS_RETRY_COOLDOWN_MS) {
      return Promise.reject(new Error(REDIS_COOLDOWN_ERR));
    }
    if (resolvedStore !== undefined && activeClient !== undefined) {
      resolvedStore = undefined;
      const stale = activeClient;
      activeClient = undefined;
      void Promise.resolve(stale.disconnect?.()).catch(() => undefined);
    }
    lastRetryAt = Date.now();
    const pending = connectLazyRedisStore(redisUrl, {
      isClosed: () => closed,
      setClient: (client) => {
        activeClient = client;
      },
      getSavedOptions: () => savedOptions,
      onResolved: (inner) => {
        resolvedStore = inner;
      },
    }).then(
      (inner) => {
        storePromise = undefined;
        return inner;
      },
      (err: unknown) => {
        storePromise = undefined;
        throw err;
      },
    );
    storePromise = pending;
    return pending;
  };

  void getOrCreateStore().catch(() => undefined);

  const store: Store = {
    localKeys: false,
    init(options: Options): void {
      savedOptions = options;
      if (resolvedStore !== undefined) void resolvedStore.init?.(options);
    },
    increment: async (key: string) => (await getOrCreateStore()).increment(key),
    decrement: async (key: string) => (await getOrCreateStore()).decrement(key),
    resetKey: async (key: string) => (await getOrCreateStore()).resetKey(key),
    get: async (key: string) => (await getOrCreateStore()).get?.(key),
  };

  const cleanup = async (): Promise<void> => {
    closed = true;
    metrics.setRedisConnected("http", false);
    const inflight = storePromise;
    if (inflight !== undefined) {
      try {
        await inflight;
      } catch {
        // Connection may already have failed during startup
      }
    }
    if (activeClient !== undefined) {
      const client = activeClient;
      activeClient = undefined;
      await closeLazyRedisClient(client);
    }
  };

  return { store, cleanup };
}
