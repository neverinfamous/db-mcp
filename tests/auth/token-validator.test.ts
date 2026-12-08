/**
 * TokenValidator Unit Tests
 *
 * Tests JWT token validation, claims extraction, error handling,
 * cache management, and static factory methods.
 *
 * Uses vi.mock("jose") because ESM module exports are non-configurable
 * and cannot be mocked with vi.spyOn.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Must mock jose BEFORE importing TokenValidator (hoisted by vitest)
vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jose")>();
  return {
    ...actual,
    createRemoteJWKSet: vi.fn().mockReturnValue(() => {}),
    jwtVerify: vi.fn(),
  };
});

import * as jose from "jose";
import * as ssrfGuard from "../../src/auth/jwks-ssrf-guard.js";
import {
  TokenValidator,
  createTokenValidator,
} from "../../src/auth/token-validator.js";
import { ConfigurationError } from "../../src/auth/errors.js";
import { ERROR_CODES } from "../../src/utils/logger/index.js";

const mockJwtVerify = jose.jwtVerify as unknown as ReturnType<typeof vi.fn>;
const mockCreateRemoteJWKSet = jose.createRemoteJWKSet as unknown as ReturnType<
  typeof vi.fn
>;

// =============================================================================
// TokenValidator
// =============================================================================

describe("TokenValidator", () => {
  const config = {
    jwksUri: "https://auth.example.com/.well-known/jwks.json",
    issuer: "https://auth.example.com",
    audience: "db-mcp",
  };

  let validator: TokenValidator;

  beforeEach(() => {
    validator = new TokenValidator(config);
    mockCreateRemoteJWKSet.mockReturnValue(() => {});
    mockJwtVerify.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // Constructor
  // ===========================================================================

  describe("constructor", () => {
    it("should create an instance with required config", () => {
      expect(validator).toBeInstanceOf(TokenValidator);
    });

    it("should accept custom clockTolerance and cacheTtl", () => {
      const custom = new TokenValidator({
        ...config,
        clockTolerance: 30,
        jwksCacheTtl: 1800,
      });
      expect(custom).toBeInstanceOf(TokenValidator);
    });

    it("should allow configured IPv6 [::1] HTTP and HTTPS localhost JWKS in production", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("ALLOW_HTTP_JWKS", "false");
      try {
        expect(
          () =>
            new TokenValidator({
              jwksUri: "http://[::1]:8080/.well-known/jwks.json",
              issuer: "http://[::1]:8080",
              audience: "db-mcp",
            }),
        ).not.toThrow();

        expect(
          () =>
            new TokenValidator({
              jwksUri: "ftp://localhost:8080/.well-known/jwks.json",
              issuer: "ftp://localhost:8080",
              audience: "db-mcp",
            }),
        ).toThrow(ConfigurationError);

        const httpsLocalValidator = new TokenValidator({
          jwksUri: "https://localhost:8443/.well-known/jwks.json",
          issuer: "https://localhost:8443",
          audience: "db-mcp",
        });
        mockJwtVerify.mockResolvedValueOnce({
          payload: {
            sub: "user-local",
            scope: "read",
            exp: Math.floor(Date.now() / 1000) + 3600,
            iat: Math.floor(Date.now() / 1000),
            iss: "https://localhost:8443",
            aud: "db-mcp",
          },
          protectedHeader: { alg: "RS256" },
        });
        const res = await httpsLocalValidator.validate("local.jwt.token");
        expect(res.valid).toBe(true);
        const jwksOpts = mockCreateRemoteJWKSet.mock.calls.at(-1)?.[1] as
          | Record<symbol, unknown>
          | undefined;
        expect(typeof jwksOpts?.[jose.customFetch]).toBe("function");

        expect(
          () =>
            new TokenValidator({
              jwksUri: "HTTPS://auth.example.com/.well-known/jwks.json",
              issuer: "https://auth.example.com",
              audience: "db-mcp",
            }),
        ).not.toThrow();

        expect(
          () =>
            new TokenValidator({
              jwksUri: "not-a-valid-url",
              issuer: "https://auth.example.com",
              audience: "db-mcp",
            }),
        ).toThrow(ConfigurationError);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  // ===========================================================================
  // validate
  // ===========================================================================

  describe("validate", () => {
    it("should return valid result for a good token", async () => {
      const mockPayload = {
        sub: "user-123",
        scope: "read write",
        exp: Math.floor(Date.now() / 1000) + 3600,
        iat: Math.floor(Date.now() / 1000),
        iss: config.issuer,
        aud: config.audience,
      };

      mockJwtVerify.mockResolvedValueOnce({
        payload: mockPayload,
        protectedHeader: { alg: "RS256" },
      });

      const result = await validator.validate("valid.jwt.token");

      expect(result.valid).toBe(true);
      expect(result.claims?.sub).toBe("user-123");
      expect(result.claims?.scopes).toEqual(["read", "write"]);
    });

    it("should handle expired token", async () => {
      const expiredError = new jose.errors.JWTExpired("Token expired");
      mockJwtVerify.mockRejectedValueOnce(expiredError);

      const result = await validator.validate("expired.jwt.token");

      expect(result.valid).toBe(false);
      expect(result.error).toBe("Token has expired");
      expect(result.errorCode).toBe(ERROR_CODES.AUTH.TOKEN_EXPIRED.full);
    });

    it("should handle claim validation failure", async () => {
      const claimError = new jose.errors.JWTClaimValidationFailed(
        "audience mismatch",
      );
      mockJwtVerify.mockRejectedValueOnce(claimError);

      const result = await validator.validate("bad-claims.jwt.token");

      expect(result.valid).toBe(false);
      expect(result.error).toContain("Token claim validation failed");
      expect(result.errorCode).toBe(ERROR_CODES.AUTH.TOKEN_INVALID.full);
    });

    it("should handle signature verification failure", async () => {
      const sigError = new jose.errors.JWSSignatureVerificationFailed(
        "bad signature",
      );
      mockJwtVerify.mockRejectedValueOnce(sigError);

      const result = await validator.validate("bad-sig.jwt.token");

      expect(result.valid).toBe(false);
      expect(result.error).toBe("Token signature verification failed");
      expect(result.errorCode).toBe(ERROR_CODES.AUTH.SIGNATURE_INVALID.full);
    });

    it("should handle no matching JWKS key", async () => {
      const noKeyError = new jose.errors.JWKSNoMatchingKey();
      mockJwtVerify.mockRejectedValueOnce(noKeyError);

      const result = await validator.validate("no-key.jwt.token");

      expect(result.valid).toBe(false);
      expect(result.error).toBe("No matching key found in JWKS");
      expect(result.errorCode).toBe(ERROR_CODES.AUTH.TOKEN_INVALID.full);
    });

    it("should handle generic errors with generic message (no internal leak)", async () => {
      mockJwtVerify.mockRejectedValueOnce(new Error("unexpected error"));

      const result = await validator.validate("bad.jwt.token");

      expect(result.valid).toBe(false);
      // M-4/L-5: generic message returned to prevent leaking internal details
      expect(result.error).toBe("Token validation failed");
      expect(result.errorCode).toBe(ERROR_CODES.AUTH.TOKEN_INVALID.full);
    });

    it("should extract scopes from 'scopes' array claim", async () => {
      const payload = {
        sub: "user-1",
        scopes: ["read", "write", "admin"],
        exp: Math.floor(Date.now() / 1000) + 3600,
        iat: Math.floor(Date.now() / 1000),
      };

      mockJwtVerify.mockResolvedValueOnce({
        payload,
        protectedHeader: { alg: "RS256" },
      });

      const result = await validator.validate("array-scopes.jwt.token");

      expect(result.valid).toBe(true);
      expect(result.claims?.scopes).toEqual(["read", "write", "admin"]);
    });

    it("should extract scopes from 'scope' array claim", async () => {
      const payload = {
        sub: "user-1",
        scope: ["read", "full"],
        exp: Math.floor(Date.now() / 1000) + 3600,
        iat: Math.floor(Date.now() / 1000),
      };

      mockJwtVerify.mockResolvedValueOnce({
        payload,
        protectedHeader: { alg: "RS256" },
      });

      const result = await validator.validate("scope-array.jwt.token");

      expect(result.valid).toBe(true);
      expect(result.claims?.scopes).toEqual(["read", "full"]);
    });

    it("should reject tokens missing a valid exp claim", async () => {
      const payload = {}; // no sub, exp, iat

      mockJwtVerify.mockResolvedValueOnce({
        payload,
        protectedHeader: { alg: "RS256" },
      });

      const result = await validator.validate("minimal.jwt.token");

      expect(result.valid).toBe(false);
      expect(result.error).toContain("exp");
    });

    it("should reject tokens missing sub, client_id, and azp (M1)", async () => {
      const futureExp = Math.floor(Date.now() / 1000) + 3600;
      const payload = { exp: futureExp };

      mockJwtVerify.mockResolvedValueOnce({
        payload,
        protectedHeader: { alg: "RS256" },
      });

      const result = await validator.validate("valid-exp-minimal.jwt.token");

      expect(result.valid).toBe(false);
      expect(result.error).toContain("subject");
    });

    it("should reject non-access JWT typ headers such as id+jwt (M2)", async () => {
      const futureExp = Math.floor(Date.now() / 1000) + 3600;
      mockJwtVerify.mockResolvedValueOnce({
        payload: { exp: futureExp, sub: "user-1" },
        protectedHeader: { alg: "RS256", typ: "id+jwt" },
      });

      const result = await validator.validate("id-token.jwt");

      expect(result.valid).toBe(false);
      expect(result.error).toContain("JWT type");
    });

    it("isolates principal sub for M2M client_credentials tokens without sub via client_id / azp", async () => {
      const futureExp = Math.floor(Date.now() / 1000) + 3600;
      mockJwtVerify.mockResolvedValueOnce({
        payload: { exp: futureExp, client_id: "svc-alpha" },
        protectedHeader: { alg: "RS256" },
      });
      const resClient = await validator.validate("m2m-client-token");
      expect(resClient.valid).toBe(true);
      expect(resClient.claims?.sub).toBe("client:svc-alpha");

      mockJwtVerify.mockResolvedValueOnce({
        payload: { exp: futureExp, azp: "svc-beta" },
        protectedHeader: { alg: "RS256" },
      });
      const resAzp = await validator.validate("m2m-azp-token");
      expect(resAzp.valid).toBe(true);
      expect(resAzp.claims?.sub).toBe("azp:svc-beta");
    });
  });

  // ===========================================================================
  // Cache Management
  // ===========================================================================

  describe("clearCache", () => {
    it("should clear cache without throwing", () => {
      expect(() => validator.clearCache()).not.toThrow();
    });
  });

  // ===========================================================================
  // toOAuthError (static)
  // ===========================================================================

  describe("toOAuthError", () => {
    it("should return TokenExpiredError for expired token code", () => {
      const error = TokenValidator.toOAuthError({
        valid: false,
        error: "Token has expired",
        errorCode: ERROR_CODES.AUTH.TOKEN_EXPIRED.full,
      });
      expect(error.name).toBe("TokenExpiredError");
    });

    it("should return InvalidSignatureError for signature code", () => {
      const error = TokenValidator.toOAuthError({
        valid: false,
        error: "Bad sig",
        errorCode: ERROR_CODES.AUTH.SIGNATURE_INVALID.full,
      });
      expect(error.name).toBe("InvalidSignatureError");
    });

    it("should return InvalidTokenError for other codes", () => {
      const error = TokenValidator.toOAuthError({
        valid: false,
        error: "unknown",
        errorCode: ERROR_CODES.AUTH.TOKEN_INVALID.full,
      });
      expect(error.name).toBe("InvalidTokenError");
    });

    it("should return InvalidTokenError when no errorCode", () => {
      const error = TokenValidator.toOAuthError({
        valid: false,
        error: "generic",
      });
      expect(error.name).toBe("InvalidTokenError");
    });
  });

  // ===========================================================================
  // createTokenValidator (factory)
  // ===========================================================================

  describe("createTokenValidator", () => {
    it("should create a TokenValidator instance", () => {
      const tv = createTokenValidator(config);
      expect(tv).toBeInstanceOf(TokenValidator);
    });

    it("does not enable loopback SSRF bypass for remote JWKS URLs even when NODE_ENV=development or ALLOW_HTTP_JWKS=true", async () => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("ALLOW_HTTP_JWKS", "true");
      const safeFetchSpy = vi.spyOn(ssrfGuard, "createSsrfSafeFetch");
      try {
        const remoteValidator = new TokenValidator({
          jwksUri: "https://remote.example.com/.well-known/jwks.json",
          issuer: "https://remote.example.com",
          audience: "db-mcp",
        });
        mockJwtVerify.mockResolvedValueOnce({
          payload: {
            sub: "user-remote",
            scope: "read",
            exp: Math.floor(Date.now() / 1000) + 3600,
            iat: Math.floor(Date.now() / 1000),
            iss: "https://remote.example.com",
            aud: "db-mcp",
          },
          protectedHeader: { alg: "RS256" },
        });
        const res = await remoteValidator.validate("remote.jwt.token");
        expect(res.valid).toBe(true);
        expect(safeFetchSpy).toHaveBeenCalledWith(
          expect.objectContaining({ allowLoopback: false }),
        );
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});
