/**
 * Authorization Server Discovery Unit Tests
 *
 * Tests metadata discovery, caching, validation, SSRF DNS pinning,
 * streaming size limits, and accessor methods.
 */

import { EventEmitter } from "node:events";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { lookup } from "node:dns/promises";
import {
  AuthorizationServerDiscovery,
  createAuthServerDiscovery,
} from "../../src/auth/authorization-server-discovery.js";
import {
  AuthServerDiscoveryError,
  ConfigurationError,
} from "../../src/auth/errors.js";

const mockHttpsRequest = vi.fn();

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]),
}));

vi.mock("node:https", () => ({
  default: {
    request: (...args: unknown[]) => mockHttpsRequest(...args),
  },
  request: (...args: unknown[]) => mockHttpsRequest(...args),
}));

const mockLookup = lookup as unknown as ReturnType<typeof vi.fn>;

const AUTH_SERVER_URL = "https://auth.example.com";
const VALID_METADATA = {
  issuer: AUTH_SERVER_URL,
  token_endpoint: `${AUTH_SERVER_URL}/oauth/token`,
  jwks_uri: `${AUTH_SERVER_URL}/.well-known/jwks.json`,
  scopes_supported: ["read", "write", "admin"],
  registration_endpoint: `${AUTH_SERVER_URL}/register`,
};

function createDiscovery(overrides?: Record<string, unknown>) {
  return new AuthorizationServerDiscovery({
    authServerUrl: AUTH_SERVER_URL,
    cacheTtl: 60,
    timeout: 1000,
    ...overrides,
  });
}

function stubHttpsJson(
  payload: unknown,
  options: {
    status?: number;
    statusText?: string;
    headers?: Record<string, string>;
    rawChunks?: Buffer[];
  } = {},
): void {
  const status = options.status ?? 200;
  const statusMessage = options.statusText ?? "OK";
  const headers = options.headers ?? { "content-type": "application/json" };
  const chunks = options.rawChunks ?? [
    Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload)),
  ];

  mockHttpsRequest.mockImplementation(
    (
      _reqOpts: unknown,
      callback: (res: EventEmitter & { statusCode: number; statusMessage: string; headers: Record<string, string>; resume: () => void; destroy: () => void }) => void,
    ) => {
      const req = new EventEmitter() as EventEmitter & {
        end: () => void;
        destroy: () => void;
      };
      req.destroy = vi.fn();
      req.end = () => {
        const res = new EventEmitter() as EventEmitter & {
          statusCode: number;
          statusMessage: string;
          headers: Record<string, string>;
          resume: () => void;
          destroy: () => void;
        };
        res.statusCode = status;
        res.statusMessage = statusMessage;
        res.headers = headers;
        res.resume = vi.fn();
        res.destroy = vi.fn();

        queueMicrotask(() => {
          callback(res);
          for (const chunk of chunks) {
            res.emit("data", chunk);
          }
          res.emit("end");
        });
      };
      return req;
    },
  );
}

function stubHttpsNetworkError(error: Error): void {
  mockHttpsRequest.mockImplementation(() => {
    const req = new EventEmitter() as EventEmitter & {
      end: () => void;
      destroy: () => void;
    };
    req.destroy = vi.fn();
    req.end = () => {
      queueMicrotask(() => {
        req.emit("error", error);
      });
    };
    return req;
  });
}

describe("AuthorizationServerDiscovery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockHttpsRequest.mockReset();
    mockLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("constructor", () => {
    it("should normalize trailing slashes", () => {
      const disc = new AuthorizationServerDiscovery({
        authServerUrl: "https://auth.example.com///",
      });
      expect(disc.getAuthServerUrl()).toBe("https://auth.example.com");
    });

    it("should use default cacheTtl and timeout", () => {
      const disc = new AuthorizationServerDiscovery({
        authServerUrl: AUTH_SERVER_URL,
      });
      expect(disc).toBeDefined();
    });

    it("should enforce HTTPS for non-loopback URLs even in development/test unless ALLOW_HTTP_DISCOVERY=true", () => {
      vi.stubEnv("NODE_ENV", "test");
      try {
        expect(
          () =>
            new AuthorizationServerDiscovery({
              authServerUrl: "http://auth.example.com",
            }),
        ).toThrow(ConfigurationError);

        vi.stubEnv("ALLOW_HTTP_DISCOVERY", "true");
        expect(
          () =>
            new AuthorizationServerDiscovery({
              authServerUrl: "http://auth.example.com",
            }),
        ).not.toThrow();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("should accept uppercase HTTPS scheme and wrap malformed URLs in ConfigurationError in production", () => {
      vi.stubEnv("NODE_ENV", "production");
      try {
        expect(
          () =>
            new AuthorizationServerDiscovery({
              authServerUrl: "HTTPS://auth.example.com",
            }),
        ).not.toThrow();

        expect(
          () =>
            new AuthorizationServerDiscovery({
              authServerUrl: "not-a-valid-url",
            }),
        ).toThrow(ConfigurationError);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  describe("discover", () => {
    it("should fetch and cache metadata with pinned DNS lookup", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      const metadata = await disc.discover();

      expect(metadata.issuer).toBe(AUTH_SERVER_URL);
      expect(metadata.token_endpoint).toContain("/oauth/token");
      expect(disc.isCacheValid()).toBe(true);

      const reqOpts = mockHttpsRequest.mock.calls[0]?.[0] as {
        lookup?: (h: string, o: unknown, cb: (err: null, addr: string, fam: number) => void) => void;
        servername?: string;
      };
      expect(typeof reqOpts.lookup).toBe("function");
      expect(reqOpts.servername).toBe("auth.example.com");
      const cb = vi.fn();
      reqOpts.lookup?.("auth.example.com", {}, cb);
      expect(cb).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    });

    it("should return cached metadata on second call", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      await disc.discover();

      expect(mockHttpsRequest).toHaveBeenCalledTimes(1);
    });

    it("should throw AuthServerDiscoveryError on HTTP error", async () => {
      stubHttpsJson({}, { status: 404, statusText: "Not Found" });

      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should throw AuthServerDiscoveryError on network error", async () => {
      stubHttpsNetworkError(new Error("Network error"));

      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should throw on missing issuer", async () => {
      stubHttpsJson({ token_endpoint: "/token" });

      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should throw on missing token_endpoint", async () => {
      stubHttpsJson({ issuer: AUTH_SERVER_URL });

      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should throw on issuer mismatch (RFC 8414 §3.3 — fail closed)", async () => {
      stubHttpsJson({
        ...VALID_METADATA,
        issuer: "https://different-issuer.com",
      });

      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });
  });

  describe("accessor methods", () => {
    it("getMetadata should throw before discover", () => {
      const disc = createDiscovery();
      expect(() => disc.getMetadata()).toThrow("not yet discovered");
    });

    it("getJwksUri should return jwks_uri", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.getJwksUri()).toContain("jwks.json");
    });

    it("getJwksUri should throw when not present", async () => {
      stubHttpsJson({ ...VALID_METADATA, jwks_uri: undefined });

      const disc = createDiscovery();
      await disc.discover();
      expect(() => disc.getJwksUri()).toThrow("does not provide jwks_uri");
    });

    it("getTokenEndpoint should return endpoint", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.getTokenEndpoint()).toContain("/oauth/token");
    });

    it("getIssuer should return issuer", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.getIssuer()).toBe(AUTH_SERVER_URL);
    });

    it("getRegistrationEndpoint should return endpoint", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.getRegistrationEndpoint()).toContain("/register");
    });

    it("getRegistrationEndpoint should return null when not present", async () => {
      stubHttpsJson({ ...VALID_METADATA, registration_endpoint: undefined });

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.getRegistrationEndpoint()).toBeNull();
    });

    it("supportsClientRegistration should check registration endpoint", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.supportsClientRegistration()).toBe(true);
    });

    it("getSupportedScopes should return scopes", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.getSupportedScopes()).toEqual(["read", "write", "admin"]);
    });

    it("isScopeSupported should check scope list", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.isScopeSupported("read")).toBe(true);
      expect(disc.isScopeSupported("unknown")).toBe(false);
    });

    it("isScopeSupported should allow all when no scopes listed", async () => {
      stubHttpsJson({ ...VALID_METADATA, scopes_supported: undefined });

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.isScopeSupported("anything")).toBe(true);
    });
  });

  describe("cache management", () => {
    it("clearCache should invalidate cache", async () => {
      stubHttpsJson(VALID_METADATA);

      const disc = createDiscovery();
      await disc.discover();
      expect(disc.isCacheValid()).toBe(true);

      disc.clearCache();
      expect(disc.isCacheValid()).toBe(false);
    });

    it("isCacheValid should return false before discovery", () => {
      const disc = createDiscovery();
      expect(disc.isCacheValid()).toBe(false);
    });

    it("getAuthServerUrl should return the configured URL", () => {
      const disc = createDiscovery();
      expect(disc.getAuthServerUrl()).toBe(AUTH_SERVER_URL);
    });
  });

  describe("discover — SSRF, redirect, and streaming size guards", () => {
    it("should reject metadata URL resolving to private RFC1918 IP", async () => {
      mockLookup.mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }]);
      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should reject metadata URL resolving to loopback IP in non-development mode", async () => {
      mockLookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should reject metadata URL resolving to loopback IP even in development mode", async () => {
      vi.stubEnv("NODE_ENV", "development");
      try {
        mockLookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
        const disc = createDiscovery();
        await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("should reject remote issuer metadata returning a loopback jwks_uri", async () => {
      stubHttpsJson({
        ...VALID_METADATA,
        jwks_uri: "https://127.0.0.1/.well-known/jwks.json",
      });
      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should allow configured HTTPS loopback and IPv6 [::1] targets in production", async () => {
      vi.stubEnv("NODE_ENV", "production");
      try {
        mockLookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
        const localhostUrl = "https://localhost:8443";
        stubHttpsJson({
          ...VALID_METADATA,
          issuer: localhostUrl,
          token_endpoint: `${localhostUrl}/oauth/token`,
          jwks_uri: `${localhostUrl}/.well-known/jwks.json`,
        });
        const disc = new AuthorizationServerDiscovery({
          authServerUrl: localhostUrl,
          cacheTtl: 60,
          timeout: 1000,
        });
        const meta = await disc.discover();
        expect(meta.issuer).toBe(localhostUrl);

        expect(
          () =>
            new AuthorizationServerDiscovery({
              authServerUrl: "http://[::1]:8080",
            }),
        ).not.toThrow();

        expect(
          () =>
            new AuthorizationServerDiscovery({
              authServerUrl: "ftp://localhost:8080",
            }),
        ).toThrow(ConfigurationError);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("should reject HTTP redirects (SSRF protection)", async () => {
      stubHttpsJson({}, { status: 302, statusText: "Found", headers: { location: "http://127.0.0.1/" } });
      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should reject non-HTTPS, credentialed, or SSRF registration_endpoint and token_endpoint URLs for remote issuers", async () => {
      for (const badUrl of [
        "javascript:alert(1)",
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1:8080/register",
        "https://localhost.localdomain/register",
        "http://auth.example.com/insecure",
        "https://user:pass@auth.example.com/register",
      ]) {
        stubHttpsJson({
          ...VALID_METADATA,
          registration_endpoint: badUrl,
        });
        const discReg = createDiscovery();
        await expect(discReg.discover()).rejects.toThrow(AuthServerDiscoveryError);

        stubHttpsJson({
          ...VALID_METADATA,
          token_endpoint: badUrl,
        });
        const discTok = createDiscovery();
        await expect(discTok.discover()).rejects.toThrow(AuthServerDiscoveryError);
      }
    });

    it("should reject metadata/private-IP endpoints even when authServerUrl is loopback", async () => {
      for (const badUrl of [
        "http://169.254.169.254/latest/meta-data/",
        "https://metadata.google.internal/token",
        "http://10.0.0.1:8080/token",
      ]) {
        stubHttpsJson({
          issuer: "http://127.0.0.1:8080",
          authorization_endpoint: "http://127.0.0.1:8080/authorize",
          token_endpoint: badUrl,
        });
        const disc = createDiscovery({ authServerUrl: "http://127.0.0.1:8080" });
        await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
      }
    });

    it("should reject metadata responses exceeding 1 MB via Content-Length", async () => {
      const oversizedPayload = JSON.stringify({
        ...VALID_METADATA,
        extra: "x".repeat(1_050_000),
      });
      stubHttpsJson(oversizedPayload, {
        headers: {
          "content-length": String(Buffer.byteLength(oversizedPayload)),
        },
      });

      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });

    it("should reject chunked streaming metadata responses exceeding 1 MB without Content-Length", async () => {
      const chunk = Buffer.alloc(400_000, "a");
      stubHttpsJson("", {
        headers: { "transfer-encoding": "chunked" },
        rawChunks: [chunk, chunk, chunk],
      });

      const disc = createDiscovery();
      await expect(disc.discover()).rejects.toThrow(AuthServerDiscoveryError);
    });
  });

  describe("createAuthServerDiscovery", () => {
    it("should create instance with default options", () => {
      const disc = createAuthServerDiscovery(AUTH_SERVER_URL);
      expect(disc).toBeInstanceOf(AuthorizationServerDiscovery);
    });

    it("should create instance with custom options", () => {
      const disc = createAuthServerDiscovery(AUTH_SERVER_URL, {
        cacheTtl: 300,
        timeout: 10000,
      });
      expect(disc).toBeInstanceOf(AuthorizationServerDiscovery);
    });
  });
});
