/**
 * db-mcp - Token Validator
 *
 * JWT access token validation using JWKS for signature verification.
 * Supports RSA and EC algorithms commonly used with OAuth 2.1.
 */

import * as jose from "jose";
import type {
  TokenValidationResult,
  TokenClaims,
  TokenValidatorConfig,
} from "./types.js";
import {
  InvalidTokenError,
  TokenExpiredError,
  InvalidSignatureError,
  JwksFetchError,
} from "./errors.js";
import { parseScopes } from "./scopes/index.js";
import { createSsrfSafeFetch, isLoopbackHost } from "./jwks-ssrf-guard.js";

const ALLOWED_JWT_TYPES: ReadonlySet<string> = new Set([
  "jwt",
  "at+jwt",
  "application/at+jwt",
]);
import {
  createModuleLogger,
  ERROR_CODES,
  logger as rootLogger,
} from "../utils/logger/index.js";
import { ConfigurationError } from "../utils/errors/classes.js";

const logger = createModuleLogger("AUTH");

// =============================================================================
// Token Validator
// =============================================================================

/**
 * JWT Token Validator
 *
 * Validates OAuth 2.1 access tokens using JWKS for signature verification.
 */
export class TokenValidator {
  /** Default algorithms accepted when none are explicitly configured */
  private static readonly DEFAULT_ALGORITHMS = [
    "RS256",
    "RS384",
    "RS512",
    "ES256",
    "ES384",
    "ES512",
  ];

  /** Resolved configuration with all defaults applied */
  private readonly jwksUri: string;
  private readonly issuer: string;
  private readonly audience: string;
  private readonly clockTolerance: number;
  private readonly jwksCacheTtl: number;
  private readonly algorithms: string[];

  private jwks: jose.JWTVerifyGetKey | null = null;
  private jwksExpiry = 0;

  constructor(config: TokenValidatorConfig) {
    // [BOUNDARY]: Reject non-HTTPS JWKS URIs in production to prevent MITM.
    // Allow http:// only with explicit ALLOW_HTTP_JWKS=true flag to prevent
    // accidental bypasses if NODE_ENV=development leaks into production.
    if (config.jwksUri && process.env["ALLOW_HTTP_JWKS"] !== "true") {
      let url: URL;
      try {
        url = new URL(config.jwksUri);
      } catch {
        throw new ConfigurationError(
          `Security: Invalid JWKS URI: ${config.jwksUri}.`,
        );
      }
      if (
        url.protocol !== "https:" &&
        (url.protocol !== "http:" || !isLoopbackHost(url.hostname))
      ) {
        throw new ConfigurationError(
          `Security: JWKS URI must use HTTPS in production. ` +
            `Got: ${config.jwksUri}. ` +
            `Set ALLOW_HTTP_JWKS=true to allow HTTP for local testing.`,
        );
      }
    }

    this.jwksUri = config.jwksUri;
    this.issuer = config.issuer;
    this.audience = config.audience;
    this.clockTolerance = config.clockTolerance ?? 30; // Default 30s tolerance
    this.jwksCacheTtl = config.jwksCacheTtl ?? 3600;
    this.algorithms = config.algorithms ?? TokenValidator.DEFAULT_ALGORITHMS;

    logger.info(`Token Validator initialized for issuer: ${this.issuer}`, {
      code: "AUTH_INIT",
    });
  }

  /**
   * Validate an access token
   *
   * @param token - The JWT access token
   * @returns Validation result with claims or error
   */
  async validate(token: string): Promise<TokenValidationResult> {
    try {
      // Get or refresh JWKS
      const jwks = this.getJwks();

      // Verify the token
      const { payload, protectedHeader } = await jose.jwtVerify(token, jwks, {
        issuer: this.issuer,
        audience: this.audience,
        clockTolerance: this.clockTolerance,
        algorithms: this.algorithms,
      });

      if (protectedHeader.typ !== undefined) {
        const normalizedTyp = protectedHeader.typ.toLowerCase().trim();
        if (!ALLOWED_JWT_TYPES.has(normalizedTyp)) {
          throw new InvalidTokenError(
            `Token has unsupported JWT type (${protectedHeader.typ})`,
          );
        }
      }

      // Extract and normalize claims
      const claims = this.extractClaims(payload);

      if (rootLogger.isLevelEnabled("debug")) {
        logger.debug(`Token validated for subject: ${claims.sub}`, {
          code: "AUTH_TOKEN_VALID",
          sub: claims.sub,
          scopes: claims.scopes.length,
          exp: new Date(claims.exp * 1000).toISOString(),
        });
      }

      return {
        valid: true,
        claims,
      };
    } catch (error: unknown) {
      return this.handleValidationError(error);
    }
  }

  /**
   * Get or refresh the JWKS
   */
  private getJwks(): jose.JWTVerifyGetKey {
    // Check if JWKS is cached and valid
    if (this.jwks && Date.now() < this.jwksExpiry) {
      return this.jwks;
    }

    logger.debug(`Fetching JWKS from: ${this.jwksUri}`, {
      code: "AUTH_JWKS_FETCH",
    });

    try {
      const parsedJwks = new URL(this.jwksUri);
      const isConfiguredLoopback = isLoopbackHost(parsedJwks.hostname);
      const allowLoopback = isConfiguredLoopback;

      // Create JWKS remote key set with SSRF-guarded fetch
      this.jwks = jose.createRemoteJWKSet(parsedJwks, {
        cooldownDuration: 30000, // 30 seconds between retries
        cacheMaxAge: this.jwksCacheTtl * 1000,
        [jose.customFetch]: createSsrfSafeFetch({
          allowLoopback,
          allowHttp: process.env["ALLOW_HTTP_JWKS"] === "true",
        }),
      });

      this.jwksExpiry = Date.now() + this.jwksCacheTtl * 1000;

      logger.info(`JWKS cached for ${String(this.jwksCacheTtl)}s`, {
        code: "AUTH_JWKS_CACHED",
      });

      return this.jwks;
    } catch (error: unknown) {
      const cause = error instanceof Error ? error : new Error(String(error));

      logger.error(`Failed to fetch JWKS: ${this.jwksUri}`, {
        code: ERROR_CODES.AUTH.JWKS_FETCH_FAILED.full,
        error: cause,
      });

      throw new JwksFetchError(this.jwksUri, cause);
    }
  }

  /**
   * Extract and normalize token claims
   */
  private extractClaims(payload: jose.JWTPayload): TokenClaims {
    // Get scopes from 'scope' claim (space-delimited) or 'scopes' claim (array)
    let scopes: string[] = [];

    if (typeof payload["scope"] === "string") {
      scopes = parseScopes(payload["scope"]);
    } else if (Array.isArray(payload["scopes"])) {
      scopes = payload["scopes"].filter(
        (s): s is string => typeof s === "string",
      );
    } else if (Array.isArray(payload["scope"])) {
      scopes = payload["scope"].filter(
        (s): s is string => typeof s === "string",
      );
    }

    // Filter prototype-polluting keys from the payload before spreading.
    // A compromised authorization server could issue JWTs with __proto__
    // or constructor claims that would pollute the returned object's prototype.
    const safePayload: jose.JWTPayload = {};
    for (const key of Object.keys(payload)) {
      if (
        key !== "__proto__" &&
        key !== "constructor" &&
        key !== "prototype" &&
        key !== "valueOf" &&
        key !== "toString" &&
        key !== "hasOwnProperty"
      ) {
        safePayload[key] = payload[key];
      }
    }

    if (
      typeof safePayload.exp !== "number" ||
      !Number.isFinite(safePayload.exp) ||
      safePayload.exp <= 0
    ) {
      throw new InvalidTokenError(
        "Token is missing a valid expiration (exp) claim",
      );
    }

    const rawSub =
      typeof safePayload.sub === "string" && safePayload.sub.trim().length > 0
        ? safePayload.sub
        : undefined;
    const clientId =
      typeof safePayload["client_id"] === "string" &&
      safePayload["client_id"].trim().length > 0
        ? safePayload["client_id"]
        : undefined;
    const azp =
      typeof safePayload["azp"] === "string" &&
      safePayload["azp"].trim().length > 0
        ? safePayload["azp"]
        : undefined;
    const principalSub =
      rawSub ??
      (clientId !== undefined
        ? `client:${clientId}`
        : azp !== undefined
          ? `azp:${azp}`
          : undefined);
    if (principalSub === undefined) {
      throw new InvalidTokenError("Token is missing a valid subject claim");
    }

    return {
      // Include all other claims (prototype-polluting keys filtered above)
      ...safePayload,
      // Explicitly set authoritative fields last to prevent override via safePayload
      sub: principalSub,
      scopes,
      exp: safePayload.exp,
      iat: safePayload.iat ?? 0,
      iss: safePayload.iss,
      aud: safePayload.aud,
      nbf: safePayload.nbf ?? undefined,
      jti: safePayload.jti,
      client_id: clientId,
    };
  }

  /**
   * Handle validation errors and convert to TokenValidationResult
   */
  private handleValidationError(error: unknown): TokenValidationResult {
    if (error instanceof InvalidTokenError) {
      logger.warning(`Token invalid: ${error.message}`, {
        code: ERROR_CODES.AUTH.TOKEN_INVALID.full,
        error,
      });

      return {
        valid: false,
        error: error.message,
        errorCode: ERROR_CODES.AUTH.TOKEN_INVALID.full,
      };
    }

    // Handle jose-specific errors
    if (error instanceof jose.errors.JWTExpired) {
      logger.warning("Token has expired", {
        code: ERROR_CODES.AUTH.TOKEN_EXPIRED.full,
        error: error,
      });

      return {
        valid: false,
        error: "Token has expired",
        errorCode: ERROR_CODES.AUTH.TOKEN_EXPIRED.full,
      };
    }

    if (error instanceof jose.errors.JWTClaimValidationFailed) {
      // [BOUNDARY]: Use generic message to avoid echoing jose internals
      // that could reveal expected issuer, audience, or clock tolerance.
      // The original error.message is logged server-side for debugging.
      logger.warning(`Token claim validation failed: ${error.message}`, {
        code: ERROR_CODES.AUTH.TOKEN_INVALID.full,
        error,
      });

      return {
        valid: false,
        error: "Token claim validation failed",
        errorCode: ERROR_CODES.AUTH.TOKEN_INVALID.full,
      };
    }

    if (error instanceof jose.errors.JWSSignatureVerificationFailed) {
      logger.warning("Token signature verification failed", {
        code: ERROR_CODES.AUTH.SIGNATURE_INVALID.full,
        error,
      });

      return {
        valid: false,
        error: "Token signature verification failed",
        errorCode: ERROR_CODES.AUTH.SIGNATURE_INVALID.full,
      };
    }

    if (error instanceof jose.errors.JWKSNoMatchingKey) {
      logger.warning("No matching key found in JWKS", {
        code: ERROR_CODES.AUTH.TOKEN_INVALID.full,
        error,
      });

      return {
        valid: false,
        error: "No matching key found in JWKS",
        errorCode: ERROR_CODES.AUTH.TOKEN_INVALID.full,
      };
    }

    // Handle other errors — use generic message to avoid leaking internal
    // details (e.g., JWKS fetch failure URLs). Full message logged server-side.
    const message = error instanceof Error ? error.message : String(error);

    logger.error(`Token validation failed: ${message}`, {
      code: ERROR_CODES.AUTH.TOKEN_INVALID.full,
      error: error instanceof Error ? error : undefined,
    });

    return {
      valid: false,
      error: "Token validation failed",
      errorCode: ERROR_CODES.AUTH.TOKEN_INVALID.full,
    };
  }

  /**
   * Refresh the JWKS cache
   */
  refreshJwks(): void {
    this.jwks = null;
    this.jwksExpiry = 0;
    this.getJwks();
    logger.info("JWKS cache refreshed", { code: "AUTH_JWKS_REFRESHED" });
  }

  /**
   * Clear the JWKS cache
   */
  clearCache(): void {
    this.jwks = null;
    this.jwksExpiry = 0;
    logger.info("Token validator cache cleared", {
      code: "AUTH_CACHE_CLEARED",
    });
  }

  /**
   * Convert a validation error to the appropriate OAuth error class
   */
  static toOAuthError(
    result: TokenValidationResult,
  ): InvalidTokenError | TokenExpiredError | InvalidSignatureError {
    if (result.errorCode === ERROR_CODES.AUTH.TOKEN_EXPIRED.full) {
      return new TokenExpiredError();
    }

    if (result.errorCode === ERROR_CODES.AUTH.SIGNATURE_INVALID.full) {
      return new InvalidSignatureError();
    }

    return new InvalidTokenError(result.error);
  }
}

// =============================================================================
// Factory Function
// =============================================================================

/**
 * Create a Token Validator instance
 */
export function createTokenValidator(
  config: TokenValidatorConfig,
): TokenValidator {
  return new TokenValidator(config);
}
