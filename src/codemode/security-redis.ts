import { performance } from "node:perf_hooks";
import { metrics } from "../observability/metrics.js";
import { logger } from "../utils/logger/index.js";
import { redactString } from "../utils/redaction.js";

export interface LazyRedisClient {
  readonly isOpen: boolean;
  on(
    event: "error" | "ready" | "end",
    listener: (...args: unknown[]) => void,
  ): unknown;
  incr(key: string): Promise<number>;
  pExpire(key: string, milliseconds: number): Promise<number | boolean>;
  pTTL?: (key: string) => Promise<number>;
  eval?: (
    script: string,
    options?: { keys?: string[]; arguments?: string[] },
  ) => Promise<unknown>;
  get(key: string): Promise<string | null>;
  quit(): Promise<unknown>;
  disconnect?: () => unknown;
}

export function toRedactedError(err: unknown): Error {
  return new Error(redactString(err instanceof Error ? err.message : String(err)));
}

export async function connectCodeModeRedisClient(
  redisUrl: string,
  isClosed: () => boolean,
  onClient: (client: LazyRedisClient | undefined) => void,
): Promise<void> {
  try {
    const { createClient } = await import("redis");
    if (isClosed()) return;
    const client = createClient({
      url: redisUrl,
      socket: {
        connectTimeout: 5000,
        reconnectStrategy: (retries: number) =>
          retries >= 3 ? false : Math.min(retries * 200, 1000),
      },
    });
    client.on("ready", () => {
      if (!isClosed()) {
        metrics.setRedisConnected("codemode", true);
      }
    });
    client.on("end", () => {
      metrics.setRedisConnected("codemode", false);
    });
    client.on("error", (err: unknown) => {
      metrics.setRedisConnected("codemode", false);
      logger.error("Redis client error in CodeModeSecurityManager", {
        module: "CODEMODE",
        error: toRedactedError(err),
      });
    });
    onClient(client);
    try {
      await client.connect();
    } catch (connectErr: unknown) {
      metrics.setRedisConnected("codemode", false);
      onClient(undefined);
      await Promise.resolve(client.disconnect?.()).catch(() => undefined);
      throw connectErr;
    }
    if (isClosed()) {
      metrics.setRedisConnected("codemode", false);
      onClient(undefined);
      await client.quit().catch(() => client.disconnect?.());
      return;
    }
    metrics.setRedisConnected("codemode", client.isOpen);
  } catch (err: unknown) {
    metrics.setRedisConnected("codemode", false);
    onClient(undefined);
    logger.error("Redis connection failed in CodeModeSecurityManager", {
      module: "CODEMODE",
      error: toRedactedError(err),
    });
  }
}

export async function checkRedisRateLimitCount(
  client: LazyRedisClient,
  clientId: string,
  maxExecutionsPerMinute: number,
): Promise<boolean> {
  const windowMs = 60000;
  const key = `codemode:rl:${clientId}`;
  if (typeof client.eval === "function") {
    const start = performance.now();
    const rawCount = await client.eval(
      "local c = redis.call('INCR', KEYS[1]); if c == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end; return c",
      { keys: [key], arguments: [String(windowMs)] },
    );
    metrics.recordRedisLuaEvalLatency(performance.now() - start);
    const parsedCount =
      typeof rawCount === "number" ? rawCount : Number(rawCount);
    if (!Number.isSafeInteger(parsedCount) || parsedCount < 1) {
      throw new Error(
        `Invalid Redis rate-limit counter reply: ${String(rawCount)}`,
      );
    }
    return parsedCount <= maxExecutionsPerMinute;
  }
  const current = await client.incr(key);
  if (current === 1) {
    await client.pExpire(key, windowMs);
  } else if (typeof client.pTTL === "function") {
    const ttl = await client.pTTL(key);
    if (ttl < 0) {
      await client.pExpire(key, windowMs);
    }
  }
  return current <= maxExecutionsPerMinute;
}
