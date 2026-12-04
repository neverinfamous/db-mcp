/**
 * HTTP Middleware Unit Tests
 *
 * Tests security headers, CORS configuration, rate limiting,
 * getClientIp extraction, and matchesCorsOrigin.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import {
  matchesCorsOrigin,
  setupSecurityHeaders,
  setupHostValidation,
  setupCors,
  setupRateLimiting,
} from "../../src/transports/http/middleware.js";
import type { HttpTransportState } from "../../src/transports/http/types.js";
import type { Request, Response } from "express";

// =============================================================================
// Helpers
// =============================================================================

function createMockState(
  configOverrides: Record<string, unknown> = {},
): HttpTransportState {
  const middlewares: Function[] = [];
  return {
    app: {
      use: vi.fn((...args: unknown[]) => {
        const fn = args[args.length - 1];
        if (typeof fn === "function") middlewares.push(fn as Function);
      }),
      disable: vi.fn(),
      _middlewares: middlewares,
    } as unknown as HttpTransportState["app"],
    config: {
      corsOrigins: ["*"],
      trustProxy: false,
      enableHSTS: false, port: 3000, oauth: { enabled: false } as any,
      ...configOverrides,
    } as HttpTransportState["config"],
    rateLimitMap: new Map(),
  } as unknown as HttpTransportState;
}

function createMockReq(overrides: Record<string, unknown> = {}) {
  return {
    headers: {},
    method: "GET",
    path: "/api/tools",
    ip: "127.0.0.1",
    socket: { remoteAddress: "127.0.0.1" },
    ...overrides,
  } as unknown as Request;
}

function createMockRes() {
  return {
    setHeader: vi.fn().mockReturnThis(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
  } as unknown as Response & {
    setHeader: ReturnType<typeof vi.fn>;
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  };
}

// =============================================================================
// matchesCorsOrigin
// =============================================================================

describe("matchesCorsOrigin", () => {
  it("should match wildcard", () => {
    expect(matchesCorsOrigin("https://example.com", "*")).toBe(true);
  });

  it("should match exact origin", () => {
    expect(
      matchesCorsOrigin("https://example.com", "https://example.com"),
    ).toBe(true);
  });

  it("should not match different origin", () => {
    expect(matchesCorsOrigin("https://other.com", "https://example.com")).toBe(
      false,
    );
  });

  it("should match wildcard subdomain", () => {
    expect(matchesCorsOrigin("https://app.example.com", "*.example.com")).toBe(
      true,
    );
  });

  it("should not match root domain for wildcard subdomain", () => {
    expect(matchesCorsOrigin("https://example.com", "*.example.com")).toBe(
      false,
    );
  });

  it("should reject spoofed URLs with matching path/query or non-HTTP schemes", () => {
    expect(
      matchesCorsOrigin("https://evil.com/.example.com", "*.example.com"),
    ).toBe(false);
    expect(
      matchesCorsOrigin("https://evil.com?.example.com", "*.example.com"),
    ).toBe(false);
    expect(
      matchesCorsOrigin("javascript://app.example.com", "*.example.com"),
    ).toBe(false);
    expect(matchesCorsOrigin("not a url.example.com", "*.example.com")).toBe(
      false,
    );
  });
});

// =============================================================================
// setupHostValidation
// =============================================================================

describe("setupHostValidation", () => {
  let prevAllowedHosts: string | undefined;

  beforeEach(() => {
    prevAllowedHosts = process.env["ALLOWED_HOSTS"];
  });

  afterEach(() => {
    if (prevAllowedHosts === undefined) {
      delete process.env["ALLOWED_HOSTS"];
    } else {
      process.env["ALLOWED_HOSTS"] = prevAllowedHosts;
    }
  });

  it("should reject missing Host header with 403", () => {
    const state = createMockState();
    setupHostValidation(state);

    const middleware = (state.app as any)._middlewares[0];
    const req = createMockReq({ headers: {}, hostname: undefined });
    const res = createMockRes();
    const next = vi.fn();
    middleware(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("should reject spoofed Host headers containing @, /, ?, #, or backslash", () => {
    const state = createMockState();
    setupHostValidation(state);

    const middleware = (state.app as any)._middlewares[0];
    for (const badHost of [
      "evil.com@localhost",
      "localhost/evil",
      "localhost?evil",
      "localhost#evil",
      "localhost\\evil",
    ]) {
      const res = createMockRes();
      const next = vi.fn();
      middleware(
        createMockReq({ headers: { host: badHost }, hostname: "localhost" }),
        res,
        next,
      );
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it("should allow valid localhost Host header", () => {
    const state = createMockState();
    setupHostValidation(state);

    const middleware = (state.app as any)._middlewares[0];
    const res = createMockRes();
    const next = vi.fn();
    middleware(
      createMockReq({
        headers: { host: "localhost:3000" },
        hostname: "localhost",
      }),
      res,
      next,
    );

    expect(next).toHaveBeenCalled();
  });

  it("should allow Express 5 bracketed IPv6 loopback Host header ([::1]:3100)", () => {
    const state = createMockState();
    setupHostValidation(state);

    const middleware = (state.app as any)._middlewares[0];
    const res = createMockRes();
    const next = vi.fn();
    middleware(
      createMockReq({
        headers: { host: "[::1]:3100" },
        hostname: "[::1]",
      }),
      res,
      next,
    );

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it("should reject malformed IPv6 suffixes and non-numeric ports with 403", () => {
    const state = createMockState();
    setupHostValidation(state);

    const middleware = (state.app as any)._middlewares[0];
    for (const [hostHeader, hostname] of [
      ["[::1]evil.com", "[::1]"],
      ["localhost:abc", "localhost"],
    ]) {
      const res = createMockRes();
      const next = vi.fn();
      middleware(
        createMockReq({
          headers: { host: hostHeader },
          hostname,
        }),
        res,
        next,
      );
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it("should allow configured ALLOWED_HOSTS and reject unrecognized hosts", () => {
    process.env["ALLOWED_HOSTS"] = "api.example.com";
    const state = createMockState();
    setupHostValidation(state);

    const middleware = (state.app as any)._middlewares[0];
    const okRes = createMockRes();
    const okNext = vi.fn();
    middleware(
      createMockReq({
        headers: { host: "api.example.com" },
        hostname: "api.example.com",
      }),
      okRes,
      okNext,
    );
    expect(okNext).toHaveBeenCalled();

    const badRes = createMockRes();
    const badNext = vi.fn();
    middleware(
      createMockReq({
        headers: { host: "attacker.example.net" },
        hostname: "attacker.example.net",
      }),
      badRes,
      badNext,
    );
    expect(badRes.status).toHaveBeenCalledWith(403);
    expect(badNext).not.toHaveBeenCalled();
  });

  it("ignores X-Forwarded-Host when trust proxy is off and validates it strictly when enabled", () => {
    process.env["ALLOWED_HOSTS"] = "api.example.com";

    // trust proxy disabled -> ignores X-Forwarded-Host: localhost, validates Host directly
    const noProxyState = createMockState();
    setupHostValidation(noProxyState);
    const noProxyMw = (noProxyState.app as any)._middlewares[0];
    const noProxyRes = createMockRes();
    const noProxyNext = vi.fn();
    noProxyMw(
      createMockReq({
        headers: { host: "evil.example.net", "x-forwarded-host": "localhost" },
        hostname: "localhost",
      }),
      noProxyRes,
      noProxyNext,
    );
    expect(noProxyRes.status).toHaveBeenCalledWith(403);
    expect(noProxyNext).not.toHaveBeenCalled();

    // trust proxy enabled -> rejects malformed X-Forwarded-Host and allows valid allowlisted value
    const proxyState = createMockState({ trustedProxyIps: ["10.0.0.1"] });
    (proxyState.app as unknown as { get: (k: string) => unknown }).get = (
      key: string,
    ) => {
      if (key === "trust proxy") return ["10.0.0.1"];
      if (key === "trust proxy fn") {
        return (addr: string) => addr === "10.0.0.1";
      }
      return undefined;
    };
    setupHostValidation(proxyState);
    const proxyMw = (proxyState.app as any)._middlewares[0];

    const malformedRes = createMockRes();
    const malformedNext = vi.fn();
    proxyMw(
      createMockReq({
        headers: {
          host: "127.0.0.1:3100",
          "x-forwarded-host": "evil.com@localhost",
        },
        hostname: "localhost",
        socket: { remoteAddress: "10.0.0.1" },
      }),
      malformedRes,
      malformedNext,
    );
    expect(malformedRes.status).toHaveBeenCalledWith(403);
    expect(malformedNext).not.toHaveBeenCalled();

    const okRes = createMockRes();
    const okNext = vi.fn();
    proxyMw(
      createMockReq({
        headers: {
          host: "internal.service:3100",
          "x-forwarded-host": "api.example.com, proxy.internal",
        },
        hostname: "api.example.com",
        socket: { remoteAddress: "10.0.0.1" },
      }),
      okRes,
      okNext,
    );
    expect(okNext).toHaveBeenCalled();
    expect(okRes.status).not.toHaveBeenCalled();
  });
});

// =============================================================================
// setupSecurityHeaders
// =============================================================================

describe("setupSecurityHeaders", () => {
  it("should set security headers on response", () => {
    const state = createMockState();
    setupSecurityHeaders(state);

    const middleware = (state.app as any)._middlewares[0];
    const res = createMockRes();
    const next = vi.fn();

    middleware(createMockReq(), res, next);

    expect(res.setHeader).toHaveBeenCalledWith(
      "X-Content-Type-Options",
      "nosniff",
    );
    expect(res.setHeader).toHaveBeenCalledWith("X-Frame-Options", "DENY");
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Security-Policy",
      expect.stringContaining("default-src"),
    );
    expect(next).toHaveBeenCalled();
  });

  it("should not set HSTS when not enabled", () => {
    const state = createMockState({ enableHSTS: false, port: 3000, oauth: { enabled: false } as any });
    setupSecurityHeaders(state);

    const middleware = (state.app as any)._middlewares[0];
    const res = createMockRes();
    middleware(createMockReq(), res, vi.fn());

    expect(res.setHeader).not.toHaveBeenCalledWith(
      "Strict-Transport-Security",
      expect.any(String),
    );
  });

  it("should set HSTS when enabled", () => {
    const state = createMockState({ enableHSTS: true });
    setupSecurityHeaders(state);

    const middleware = (state.app as any)._middlewares[0];
    const res = createMockRes();
    middleware(createMockReq(), res, vi.fn());

    expect(res.setHeader).toHaveBeenCalledWith(
      "Strict-Transport-Security",
      expect.stringContaining("max-age"),
    );
  });

  it("should not throw when app is null", () => {
    const state = { config: {} } as unknown as HttpTransportState;
    state.app = null as any;
    expect(() => setupSecurityHeaders(state)).not.toThrow();
  });
});

// =============================================================================
// setupCors
// =============================================================================

describe("setupCors", () => {
  it("should set wildcard CORS for wildcard config", () => {
    const state = createMockState({ corsOrigins: ["*"] });
    setupCors(state);

    const middleware = (state.app as any)._middlewares[0];
    const req = createMockReq({ headers: { origin: "https://any.com" } });
    const res = createMockRes();
    middleware(req, res, vi.fn());

    expect(res.setHeader).toHaveBeenCalledWith(
      "Access-Control-Allow-Origin",
      "*",
    );
  });

  it("should set specific origin when matched", () => {
    const state = createMockState({ corsOrigins: ["https://example.com"] });
    setupCors(state);

    const middleware = (state.app as any)._middlewares[0];
    const req = createMockReq({ headers: { origin: "https://example.com" } });
    const res = createMockRes();
    middleware(req, res, vi.fn());

    expect(res.setHeader).toHaveBeenCalledWith(
      "Access-Control-Allow-Origin",
      "https://example.com",
    );
    expect(res.setHeader).toHaveBeenCalledWith("Vary", "Origin");
  });

  it("should respond 204 to OPTIONS preflight", () => {
    const state = createMockState({ corsOrigins: ["*"] });
    setupCors(state);

    const middleware = (state.app as any)._middlewares[0];
    const req = createMockReq({
      method: "OPTIONS",
      headers: { origin: "https://any.com" },
    });
    const res = createMockRes();
    const next = vi.fn();
    middleware(req, res, next);

    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.end).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("should not throw when app is null", () => {
    const state = { config: {} } as unknown as HttpTransportState;
    state.app = null as any;
    expect(() => setupCors(state)).not.toThrow();
  });

  it("applies state.config.cors headers to OPTIONS preflight before early 204 end", () => {
    const state = createMockState({
      corsOrigins: [],
      cors: { origin: "https://app.example.com", credentials: true },
    });
    setupCors(state);

    const corsPkgMiddleware = (state.app as any)._middlewares[0];
    const req = createMockReq({
      method: "OPTIONS",
      headers: { origin: "https://app.example.com" },
    });
    const res = Object.assign(createMockRes(), {
      getHeader: vi.fn(() => undefined),
    });
    const next = vi.fn();
    corsPkgMiddleware(req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.setHeader).toHaveBeenCalledWith(
      "Access-Control-Allow-Origin",
      "https://app.example.com",
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      "Access-Control-Allow-Credentials",
      "true",
    );
  });

  it("does not fall back to wildcard origin when config.cors omits origin and preserves custom CORS headers", () => {
    // 1. Omitted cors.origin must default to false (never '*')
    const noOriginState = createMockState({
      corsOrigins: [],
      cors: { credentials: true },
    });
    setupCors(noOriginState);

    const noOriginPkg = (noOriginState.app as any)._middlewares[0];
    const noOriginCustom = (noOriginState.app as any)._middlewares[1];
    const req1 = createMockReq({
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    });
    const res1 = Object.assign(createMockRes(), {
      getHeader: vi.fn(() => undefined),
    });
    noOriginPkg(req1, res1, vi.fn());
    noOriginCustom(req1, res1, vi.fn());
    expect(res1.setHeader).not.toHaveBeenCalledWith("Access-Control-Allow-Origin", "*");

    // 2. Explicit custom methods/allowedHeaders/exposedHeaders are not overwritten by hardcoded defaults
    const customState = createMockState({
      corsOrigins: [],
      cors: {
        origin: "https://app.example.com",
        methods: ["GET", "POST"],
        allowedHeaders: ["Authorization", "X-Custom"],
        exposedHeaders: ["X-Request-Id"],
      },
    });
    setupCors(customState);

    const customPkg = (customState.app as any)._middlewares[0];
    const customNext = (customState.app as any)._middlewares[1];
    const req2 = createMockReq({
      method: "OPTIONS",
      headers: {
        origin: "https://app.example.com",
        "access-control-request-method": "POST",
      },
    });
    const res2 = Object.assign(createMockRes(), {
      getHeader: vi.fn(() => undefined),
    });

    customPkg(req2, res2, vi.fn());
    customNext(req2, res2, vi.fn());

    expect(res2.setHeader).toHaveBeenCalledWith("Access-Control-Allow-Methods", "GET,POST");
    expect(res2.setHeader).toHaveBeenCalledWith("Access-Control-Allow-Headers", "Authorization,X-Custom");
    expect(res2.setHeader).toHaveBeenCalledWith("Access-Control-Expose-Headers", "X-Request-Id");
    expect(res2.setHeader).not.toHaveBeenCalledWith(
      "Access-Control-Allow-Methods",
      "GET, POST, DELETE, OPTIONS",
    );
    expect(res2.setHeader).not.toHaveBeenCalledWith(
      "Access-Control-Expose-Headers",
      "mcp-session-id",
    );
  });
});

// =============================================================================
// setupRateLimiting
// =============================================================================

describe("setupRateLimiting", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should allow requests under the limit", async () => {
    const state = createMockState();
    setupRateLimiting(state);

    const middleware = (state.app as any)._middlewares[0];
    const req = createMockReq();
    const res = createMockRes();
    const next = vi.fn();

    await middleware(req, res, next);

    expect(next).toHaveBeenCalled();
  });

  it("should bypass rate limit for /health path", async () => {
    const state = createMockState();
    setupRateLimiting(state);

    const middleware = (state.app as any)._middlewares[0];
    const req = createMockReq({ path: "/health" });
    const res = createMockRes();
    const next = vi.fn();

    await middleware(req, res, next);

    expect(next).toHaveBeenCalled();
  });

  it("should not throw when app is null", () => {
    const state = { config: {} } as unknown as HttpTransportState;
    state.app = null as any;
    state.rateLimitMap = new Map();
    expect(() => setupRateLimiting(state)).not.toThrow();
  });
});
