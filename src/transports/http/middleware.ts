/**
 * HTTP Transport Middleware
 *
 * Security headers, CORS configuration, and rate limiting.
 * These are standalone functions that operate on HttpTransportState.
 */

import cors from "cors";
import rateLimit, { type Options, type Store } from "express-rate-limit";
import type { Request, Response } from "express";
import {
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_HSTS_MAX_AGE,
  type HttpTransportState,
} from "./types.js";
import { logger } from "../../utils/logger/index.js";

// Removed manual getClientIp parsing. We rely natively on Express's req.ip
// which respects the explicit 'trust proxy' configuration in transport.ts.

// =============================================================================
// Security Headers
// =============================================================================

/**
 * Set security headers on all responses
 */
export function setupSecurityHeaders(state: HttpTransportState): void {
  if (!state.app) return;

  state.app.disable("x-powered-by");

  state.app.use((_req: Request, res: Response, next: () => void) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'",
    );
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    );
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");

    // HSTS — only set when explicitly enabled (requires HTTPS)
    if (state.config.enableHSTS) {
      const maxAge = Math.max(
        state.config.hstsMaxAge ?? DEFAULT_HSTS_MAX_AGE,
        31536000,
      );
      res.setHeader(
        "Strict-Transport-Security",
        `max-age=${String(maxAge)}; includeSubDomains`,
      );
    }

    next();
  });
}

// =============================================================================
// Host Validation (DNS Rebinding Protection)
// =============================================================================

/**
 * Strictly extract and lowercase the hostname from an HTTP `Host` header,
 * rejecting missing, malformed, or delimiter-injected values.
 */
export function parseHostHeaderHostname(
  hostHeader: string | undefined,
): string | undefined {
  if (!hostHeader) return undefined;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed === "" || /[@/?#\\\s]/.test(trimmed)) return undefined;
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx <= 1) return undefined;
    const rest = trimmed.slice(closeIdx + 1);
    if (rest !== "" && !/^:\d+$/.test(rest)) return undefined;
    return trimmed.slice(1, closeIdx);
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx === -1) return trimmed;
  if (colonIdx === 0) return undefined;
  const port = trimmed.slice(colonIdx + 1);
  return /^\d+$/.test(port) ? trimmed.slice(0, colonIdx) : undefined;
}

function extractForwardedHostname(req: Request): string | undefined | null {
  const rawForwarded = req.headers["x-forwarded-host"];
  const forwardedHeader = Array.isArray(rawForwarded)
    ? rawForwarded[0]
    : rawForwarded;
  if (forwardedHeader === undefined) return null;
  const firstToken = forwardedHeader.split(",")[0]?.trim();
  return parseHostHeaderHostname(firstToken);
}

function isAllowedHostValue(
  host: string,
  allowedHosts: readonly string[],
): boolean {
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return true;
  }
  return allowedHosts.length > 0 && allowedHosts.includes(host);
}

function isTrustProxyFn(
  fn: unknown,
): fn is (addr: string, hopIndex: number) => boolean {
  return typeof fn === "function";
}

function isTrustedProxyRequest(
  req: Request,
  state: HttpTransportState,
): boolean {
  const reqApp = (req as { app?: { get?: (name: string) => unknown } }).app;
  const getSetting = (key: string): unknown =>
    typeof reqApp?.get === "function"
      ? reqApp.get(key)
      : typeof state.app?.get === "function"
        ? state.app.get(key)
        : undefined;

  const trustProxySetting: unknown =
    getSetting("trust proxy") ?? state.config.trustedProxyIps;
  if (
    trustProxySetting === undefined ||
    trustProxySetting === false ||
    trustProxySetting === 0 ||
    trustProxySetting === "" ||
    (Array.isArray(trustProxySetting) && trustProxySetting.length === 0)
  ) {
    return false;
  }

  const trustProxyFn: unknown = getSetting("trust proxy fn");
  if (!isTrustProxyFn(trustProxyFn)) {
    return false;
  }

  const remoteAddress = req.socket?.remoteAddress;
  if (typeof remoteAddress !== "string" || remoteAddress === "") {
    return false;
  }

  return trustProxyFn(remoteAddress, 0);
}

/**
 * Validates the Host header to prevent DNS rebinding attacks.
 */
export function setupHostValidation(state: HttpTransportState): void {
  if (!state.app) return;

  const allowedHosts = process.env["ALLOWED_HOSTS"]
    ? process.env["ALLOWED_HOSTS"]
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter((h) => h.length > 0)
    : [];

  state.app.use((req: Request, res: Response, next: () => void) => {
    const parsedRawHost = parseHostHeaderHostname(req.headers.host);
    if (parsedRawHost === undefined) {
      logger.warn("Rejected request with missing or malformed Host header", {
        module: "HTTP",
        code: "AUTH_HOST_REJECTED",
      });
      res.status(403).json({
        error: "forbidden",
        error_description: "Missing or malformed Host header.",
      });
      return;
    }

    let host = parsedRawHost;
    if (isTrustedProxyRequest(req, state)) {
      const forwardedHost = extractForwardedHostname(req);
      if (forwardedHost === undefined) {
        logger.warn("Rejected request with malformed X-Forwarded-Host header", {
          module: "HTTP",
          code: "AUTH_HOST_REJECTED",
        });
        res.status(403).json({
          error: "forbidden",
          error_description: "Malformed X-Forwarded-Host header.",
        });
        return;
      }
      if (forwardedHost !== null) {
        host = forwardedHost;
      }
    }

    if (isAllowedHostValue(host, allowedHosts)) {
      next();
      return;
    }

    logger.warn(`Rejected request with unrecognized host: ${host}`, {
      module: "HTTP",
      code: "AUTH_HOST_REJECTED",
    });
    res.status(403).json({
      error: "forbidden",
      error_description:
        "Unrecognized Host header. Configure ALLOWED_HOSTS to allow this domain.",
    });
  });
}

// =============================================================================
// CORS
// =============================================================================

/**
 * Check if an origin matches a CORS pattern.
 * Supports exact matches and wildcard subdomain patterns (e.g., "*.example.com").
 */
export function matchesCorsOrigin(origin: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    // Enforce HTTPS for wildcard subdomain patterns to prevent protocol downgrade,
    // but exempt localhost/127.0.0.1/::1 for development workflows (e.g., Playwright E2E)
    const isLocalDev =
      parsed.protocol === "http:" &&
      (hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname === "[::1]" ||
        hostname === "::1");
    if (!isLocalDev && parsed.protocol !== "https:") return false;

    const domain = pattern.slice(1).toLowerCase(); // ".example.com"
    return hostname.endsWith(domain) && hostname.length > domain.length;
  }
  return origin === pattern;
}

/**
 * Configure CORS with configurable origins
 */
export function setupCors(state: HttpTransportState): void {
  if (!state.app) return;

  const corsOrigins = state.config.corsOrigins ?? [];
  const isWildcard = corsOrigins.includes("*");

  // CORS middleware
  state.app.use((req: Request, res: Response, next: () => void) => {
    const origin = req.headers.origin;

    // Set Access-Control-Allow-Origin
    if (isWildcard) {
      res.setHeader("Access-Control-Allow-Origin", "*");
    } else if (
      origin &&
      corsOrigins.some((pattern) => matchesCorsOrigin(origin, pattern))
    ) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      // Only set credentials for explicit origins (not wildcard)
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }

    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Accept, Authorization, mcp-session-id, Last-Event-ID, mcp-protocol-version",
    );
    res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");

    // Handle OPTIONS preflight requests
    if (req.method === "OPTIONS") {
      // Cache preflight for 24 hours to reduce repeated OPTIONS roundtrips
      res.setHeader("Access-Control-Max-Age", "86400");
      res.status(204).end();
      return;
    }

    next();
  });

  // Additional CORS config if provided
  if (state.config.cors) {
    const corsMiddleware = cors(state.config.cors);
    state.app.use((req, res, next) => corsMiddleware(req, res, next));
  }
}

// =============================================================================
// Rate Limiting
// =============================================================================

/**
 * Set up per-IP sliding-window rate limiting using express-rate-limit
 */
interface LazyRedisClientState {
  isClosed: () => boolean;
  setClient: (
    client: { readonly isOpen: boolean; quit: () => Promise<unknown> } | undefined,
  ) => void;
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
  const redisClient = createClient({ url: redisUrl });
  redisClient.on("error", (err: unknown) => {
    logger.error("Redis rate-limit client error", {
      module: "HTTP",
      error: err instanceof Error ? err : new Error(String(err)),
    });
  });
  state.setClient(redisClient);
  try {
    await redisClient.connect();
  } catch (err: unknown) {
    state.setClient(undefined);
    logger.error("Redis connection failed", {
      module: "HTTP",
      error: err instanceof Error ? err : new Error(String(err)),
    });
    throw err;
  }
  if (state.isClosed()) {
    state.setClient(undefined);
    await redisClient.quit().catch(() => undefined);
    throw new Error("Redis rate-limit store closed");
  }
  const inner: Store = new RedisStore({
    sendCommand: (...args: string[]) => redisClient.sendCommand(args),
  });
  state.onResolved(inner);
  const savedOptions = state.getSavedOptions();
  if (savedOptions !== undefined) {
    void inner.init?.(savedOptions);
  }
  return inner;
}

function createLazyRedisStore(redisUrl: string): {
  store: Store;
  cleanup: () => Promise<void>;
} {
  let savedOptions: Options | undefined;
  let resolvedStore: Store | undefined;
  let closed = false;
  let storePromise: Promise<Store> | undefined;
  let activeClient:
    | { readonly isOpen: boolean; quit: () => Promise<unknown> }
    | undefined;

  const getOrCreateStore = (): Promise<Store> => {
    if (resolvedStore !== undefined) return Promise.resolve(resolvedStore);
    if (closed) return Promise.reject(new Error("Redis rate-limit store closed"));
    if (storePromise !== undefined) return storePromise;
    const pending = connectLazyRedisStore(redisUrl, {
      isClosed: () => closed,
      setClient: (client) => {
        activeClient = client;
      },
      getSavedOptions: () => savedOptions,
      onResolved: (inner) => {
        resolvedStore = inner;
      },
    }).catch((err: unknown) => {
      storePromise = undefined;
      throw err;
    });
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
    const inflight = storePromise;
    if (inflight !== undefined) {
      try {
        await inflight;
      } catch {
        // Connection may already have failed during startup
      }
    }
    if (activeClient?.isOpen) {
      try {
        await activeClient.quit();
      } catch (err: unknown) {
        logger.warn("Error closing Redis rate-limit client", {
          module: "HTTP",
          error: err instanceof Error ? err : new Error(String(err)),
        });
      }
    }
  };

  return { store, cleanup };
}

export function setupRateLimiting(state: HttpTransportState): void {
  if (!state.app) return;

  const windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS;
  const parsedMax = process.env["MCP_RATE_LIMIT_MAX"]
    ? parseInt(process.env["MCP_RATE_LIMIT_MAX"], 10)
    : DEFAULT_RATE_LIMIT_MAX;
  const safeParsedMax = Number.isNaN(parsedMax)
    ? DEFAULT_RATE_LIMIT_MAX
    : parsedMax;
  // L-4: Clamp max requests to a safe range (1 to 10000)
  const maxRequests = Math.max(1, Math.min(safeParsedMax, 10000));
  // M-4: Warning: The default express-rate-limit in-memory store is per-process.
  let store: Store | undefined;
  const redisUrl = process.env["REDIS_URL"];
  if (redisUrl !== undefined && redisUrl !== "") {
    const lazyRedis = createLazyRedisStore(redisUrl);
    store = lazyRedis.store;
    state.cleanupRateLimitStore = lazyRedis.cleanup;
    logger.info("Configured RedisStore for rate limiting", { module: "HTTP" });
  } else if (
    process.env["NODE_ENV"] === "production" &&
    process.env["FORCE_IN_MEMORY_RATE_LIMIT"] !== "true"
  ) {
    throw new Error(
      "CRITICAL: REDIS_URL is required for distributed rate limiting in production to prevent amplification attacks.",
    );
  } else if (process.env["FORCE_IN_MEMORY_RATE_LIMIT"] === "true") {
    logger.warn(
      "SECURITY WARNING: Using in-memory rate limit store due to FORCE_IN_MEMORY_RATE_LIMIT=true. In multi-instance deployments, rate limits will not be synchronized.",
      { module: "HTTP" },
    );
  }

  const limiter = rateLimit({
    windowMs,
    max: maxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    ...(store ? { store } : {}),
    skip: (req) =>
      (req.method === "GET" || req.method === "HEAD") &&
      (req.path === "/health" || req.path === "/metrics"),
    handler: (_req, res, _next, options) => {
      res.status(options.statusCode).json({
        success: false,
        error: "Too Many Requests",
        code: "RATE_LIMIT_ERROR",
        category: "rate_limit",
        suggestion:
          "Wait before retrying. Reduce request frequency or configure MCP_RATE_LIMIT_MAX.",
        recoverable: true,
      });
    },
  });

  state.app.use(limiter);
}
