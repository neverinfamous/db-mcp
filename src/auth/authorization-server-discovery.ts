/**
 * db-mcp - Authorization Server Discovery (RFC 8414)
 *
 * Discovers and caches OAuth 2.1 Authorization Server Metadata
 * as specified in RFC 8414.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc8414
 */

import { isIP } from "node:net";
import { z } from "zod";
import type {
  AuthorizationServerMetadata,
  AuthServerDiscoveryConfig,
} from "./types.js";
import { AuthServerDiscoveryError } from "./errors.js";
import {
  createSsrfSafeFetch,
  isLoopbackHost,
  isPrivateOrReservedIp,
} from "./jwks-ssrf-guard.js";
import { stripIpv6Decorations } from "./ssrf-ip-classifier.js";
import { createModuleLogger, ERROR_CODES } from "../utils/logger/index.js";
import { DbMcpError, ErrorCategory } from "../utils/errors/index.js";
import { ConfigurationError } from "../utils/errors/classes.js";

const logger = createModuleLogger("AUTH");

const AuthorizationServerMetadataSchema = z
  .object({
    issuer: z.string().min(1),
    token_endpoint: z.string().min(1),
    jwks_uri: z.string().min(1).optional(),
    registration_endpoint: z.string().min(1).optional(),
    scopes_supported: z.array(z.string()).optional(),
  })
  .loose();

type ParsedAuthorizationServerMetadata = z.infer<
  typeof AuthorizationServerMetadataSchema
>;

// =============================================================================
// Authorization Server Discovery
// =============================================================================

const METADATA_RECORD_SCHEMA = z.record(z.string(), z.unknown());
const STRING_ARRAY_SCHEMA = z.array(z.string());

/**
 * Authorization Server Metadata Discovery
 *
 * Fetches and caches OAuth 2.1 authorization server metadata
 * from the /.well-known/oauth-authorization-server endpoint.
 */
export class AuthorizationServerDiscovery {
  private readonly authServerUrl: string;
  private readonly cacheTtl: number;
  private readonly timeout: number;

  private cachedMetadata: AuthorizationServerMetadata | null = null;
  private cacheExpiry = 0;
  private discoverInFlight: Promise<AuthorizationServerMetadata> | null = null;

  constructor(config: AuthServerDiscoveryConfig) {
    // Normalize URL (remove trailing slash)
    this.authServerUrl = config.authServerUrl.replace(/\/+$/, "");
    this.cacheTtl = config.cacheTtl ?? 3600;
    this.timeout = config.timeout ?? 5000;

    // F-5: Reject non-HTTPS discovery URLs in production to prevent MITM.
    // Allow non-loopback http:// only with explicit ALLOW_HTTP_DISCOVERY=true flag
    // to prevent accidental bypasses if NODE_ENV=development leaks into production.
    if (process.env["ALLOW_HTTP_DISCOVERY"] !== "true") {
      let url: URL;
      try {
        url = new URL(this.authServerUrl);
      } catch {
        throw new ConfigurationError(
          `Security: Invalid authorization server URL: ${this.authServerUrl}.`,
        );
      }
      if (
        url.protocol !== "https:" &&
        (url.protocol !== "http:" || !isLoopbackHost(url.hostname))
      ) {
        throw new ConfigurationError(
          `Security: Authorization server URL must use HTTPS in production. ` +
            `Got: ${this.authServerUrl}. ` +
            `Set ALLOW_HTTP_DISCOVERY=true to allow HTTP for local testing.`,
        );
      }
    }

    logger.info(
      `Authorization Server Discovery initialized for: ${this.authServerUrl}`,
      { code: "AUTH_INIT" },
    );
  }

  /**
   * Discover authorization server metadata
   *
   * Fetches from /.well-known/oauth-authorization-server
   * Results are cached for cacheTtl seconds.
   *
   * @returns Authorization server metadata
   * @throws AuthServerDiscoveryError if discovery fails
   */
  async discover(): Promise<AuthorizationServerMetadata> {
    if (this.cachedMetadata && Date.now() < this.cacheExpiry) {
      logger.info("Using cached authorization server metadata", {
        code: "AUTH_CACHE_HIT",
      });
      return this.cachedMetadata;
    }

    if (this.discoverInFlight !== null) {
      return this.discoverInFlight;
    }

    const promise = this.performDiscovery().finally(() => {
      if (this.discoverInFlight === promise) {
        this.discoverInFlight = null;
      }
    });
    this.discoverInFlight = promise;
    return promise;
  }

  private async performDiscovery(): Promise<AuthorizationServerMetadata> {
    const metadataUrl = `${this.authServerUrl}/.well-known/oauth-authorization-server`;
    logger.info(`Fetching authorization server metadata from: ${metadataUrl}`, {
      code: "AUTH_DISCOVERY",
    });

    try {
      const metadata = await this.fetchMetadataJson(metadataUrl);
      this.validateMetadata(metadata);

      this.cachedMetadata = metadata;
      this.cacheExpiry = Date.now() + this.cacheTtl * 1000;

      logger.info(
        `Authorization server metadata cached for ${String(this.cacheTtl)}s`,
        { code: "AUTH_DISCOVERY_SUCCESS" },
      );

      return metadata;
    } catch (error: unknown) {
      const cause = error instanceof Error ? error : new Error(String(error));

      logger.error(
        `Failed to discover authorization server: ${this.authServerUrl}`,
        {
          code: ERROR_CODES.AUTH.DISCOVERY_FAILED.full,
          operation: "discover",
          entityId: this.authServerUrl,
          error: cause,
        },
      );

      throw new AuthServerDiscoveryError(this.authServerUrl, cause);
    }
  }

  private async fetchMetadataJson(metadataUrl: string): Promise<unknown> {
    const MAX_METADATA_BYTES = 1_048_576; // 1 MB
    const parsedUrl = new URL(metadataUrl);
    const isConfiguredLoopback = isLoopbackHost(parsedUrl.hostname);
    const allowLoopback = isConfiguredLoopback;
    const allowHttp = process.env["ALLOW_HTTP_DISCOVERY"] === "true";
    const safeFetch = createSsrfSafeFetch({
      allowLoopback,
      allowHttp,
      timeoutMs: this.timeout,
      maxBytes: MAX_METADATA_BYTES,
    });

    const response = await safeFetch(metadataUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      throw new DbMcpError(
        `HTTP ${String(response.status)}: ${response.statusText}`,
        ERROR_CODES.AUTH.DISCOVERY_FAILED.full,
        ErrorCategory.CONNECTION,
      );
    }

    return await response.json();
  }

  private validateMetadataEndpointUrl(
    rawUrl: string,
    fieldName: string,
    allowHttpEnv?: "ALLOW_HTTP_JWKS",
  ): void {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new DbMcpError(
        `Invalid ${fieldName} URL format in authorization server metadata`,
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    if (parsed.username !== "" || parsed.password !== "") {
      throw new DbMcpError(
        `Metadata ${fieldName} must not contain credentials`,
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new DbMcpError(
        `Metadata ${fieldName} must use HTTPS or HTTP (got ${parsed.protocol})`,
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    const authServerIsLoopback = isLoopbackHost(
      new URL(this.authServerUrl).hostname,
    );
    const targetIsLoopback = isLoopbackHost(parsed.hostname);
    const cleanHost = stripIpv6Decorations(parsed.hostname.toLowerCase()).replace(
      /\.+$/,
      "",
    );
    const isRestrictedRemoteHost =
      cleanHost === "metadata" ||
      cleanHost === "metadata.google.internal" ||
      cleanHost.endsWith(".local") ||
      cleanHost.endsWith(".internal") ||
      (!targetIsLoopback && isIP(cleanHost) !== 0 && isPrivateOrReservedIp(cleanHost));
    const isLoopbackLikeHost =
      targetIsLoopback ||
      cleanHost === "localhost" ||
      cleanHost === "localhost.localdomain" ||
      cleanHost.endsWith(".localhost");

    if (isRestrictedRemoteHost || (!authServerIsLoopback && isLoopbackLikeHost)) {
      throw new DbMcpError(
        `Authorization server metadata cannot advertise a restricted or loopback ${fieldName}`,
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    if (
      parsed.protocol !== "https:" &&
      !targetIsLoopback &&
      process.env["ALLOW_HTTP_DISCOVERY"] !== "true" &&
      (allowHttpEnv === undefined || process.env[allowHttpEnv] !== "true")
    ) {
      throw new DbMcpError(
        `Metadata ${fieldName} must use HTTPS (got ${parsed.protocol})`,
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
  }

  private validateOptionalMetadataFields(
    m: ParsedAuthorizationServerMetadata,
  ): void {
    if (m.registration_endpoint !== undefined) {
      if (m.registration_endpoint.trim() === "") {
        throw new DbMcpError(
          "Invalid field: registration_endpoint must be a non-empty string URL",
          "AUTH_DISCOVERY_INVALID",
          ErrorCategory.VALIDATION,
        );
      }
      this.validateMetadataEndpointUrl(
        m.registration_endpoint,
        "registration_endpoint",
      );
    }
  }

  private parseMetadataRecord(
    metadata: unknown,
  ): ParsedAuthorizationServerMetadata {
    const rawRecParsed = METADATA_RECORD_SCHEMA.safeParse(metadata);
    if (!rawRecParsed.success) {
      throw new DbMcpError(
        "Invalid metadata payload",
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    const raw = rawRecParsed.data;
    if (typeof raw["issuer"] !== "string" || raw["issuer"] === "") {
      throw new DbMcpError(
        "Missing required field: issuer",
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    if (typeof raw["token_endpoint"] !== "string" || raw["token_endpoint"] === "") {
      throw new DbMcpError(
        "Missing required field: token_endpoint",
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    if (
      raw["scopes_supported"] !== undefined &&
      !STRING_ARRAY_SCHEMA.safeParse(raw["scopes_supported"]).success
    ) {
      throw new DbMcpError(
        "Invalid field: scopes_supported must be a string array",
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    if (
      raw["registration_endpoint"] !== undefined &&
      (typeof raw["registration_endpoint"] !== "string" ||
        raw["registration_endpoint"].trim() === "")
    ) {
      throw new DbMcpError(
        "Invalid field: registration_endpoint must be a non-empty string URL",
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    const parsed = AuthorizationServerMetadataSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DbMcpError(
        "Invalid metadata payload",
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    return parsed.data;
  }

  /**
   * Validate required metadata fields per RFC 8414
   */
  private validateMetadata(
    metadata: unknown,
  ): asserts metadata is AuthorizationServerMetadata {
    const m = this.parseMetadataRecord(metadata);
    this.validateOptionalMetadataFields(m);

    try {
      new URL(m.issuer);
    } catch {
      throw new DbMcpError(
        "Invalid URL format in metadata fields",
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    this.validateMetadataEndpointUrl(m.token_endpoint, "token_endpoint");

    // Validate issuer matches the expected URL
    // Per RFC 8414 §3.3, issuer MUST be identical to the authorization server URL
    // F-2: Fail closed on mismatch to prevent key set swapping via DNS spoofing
    if (m.issuer !== this.authServerUrl) {
      throw new DbMcpError(
        `Issuer validation failed. Per RFC 8414 §3.3, the issuer MUST be identical to the authorization server URL.`,
        "AUTH_ISSUER_MISMATCH",
        ErrorCategory.VALIDATION,
      );
    }

    if (m.jwks_uri !== undefined) {
      this.validateMetadataEndpointUrl(
        m.jwks_uri,
        "jwks_uri",
        "ALLOW_HTTP_JWKS",
      );
    }
  }

  /**
   * Get cached metadata (throws if not discovered)
   */
  getMetadata(): AuthorizationServerMetadata {
    if (!this.cachedMetadata) {
      throw new DbMcpError(
        "Authorization server metadata not yet discovered. Call discover() first.",
        "AUTH_DISCOVERY_REQUIRED",
        ErrorCategory.INTERNAL,
      );
    }
    return this.cachedMetadata;
  }

  /**
   * Get JWKS URI from metadata
   *
   * @throws Error if metadata not discovered or jwks_uri not present
   */
  getJwksUri(): string {
    const metadata = this.getMetadata();

    if (!metadata.jwks_uri) {
      throw new DbMcpError(
        "Authorization server does not provide jwks_uri",
        "AUTH_DISCOVERY_INVALID",
        ErrorCategory.VALIDATION,
      );
    }

    return metadata.jwks_uri;
  }

  /**
   * Get token endpoint from metadata
   */
  getTokenEndpoint(): string {
    return this.getMetadata().token_endpoint;
  }

  /**
   * Get issuer from metadata
   */
  getIssuer(): string {
    return this.getMetadata().issuer;
  }

  /**
   * Get registration endpoint from metadata (RFC 7591)
   *
   * @returns Registration endpoint or null if not supported
   */
  getRegistrationEndpoint(): string | null {
    return this.getMetadata().registration_endpoint ?? null;
  }

  /**
   * Check if dynamic client registration is supported
   */
  supportsClientRegistration(): boolean {
    return this.getRegistrationEndpoint() !== null;
  }

  /**
   * Get supported scopes from metadata
   */
  getSupportedScopes(): string[] {
    return this.getMetadata().scopes_supported ?? [];
  }

  /**
   * Check if a specific scope is supported
   */
  isScopeSupported(scope: string): boolean {
    const supportedScopes = this.getSupportedScopes();
    // If no scopes are listed, assume all scopes are supported
    return supportedScopes.length === 0 || supportedScopes.includes(scope);
  }

  /**
   * Clear cached metadata
   */
  clearCache(): void {
    this.cachedMetadata = null;
    this.cacheExpiry = 0;
    logger.info("Authorization server metadata cache cleared", {
      code: "AUTH_CACHE_CLEARED",
    });
  }

  /**
   * Check if cache is valid
   */
  isCacheValid(): boolean {
    return this.cachedMetadata !== null && Date.now() < this.cacheExpiry;
  }

  /**
   * Get the authorization server URL
   */
  getAuthServerUrl(): string {
    return this.authServerUrl;
  }
}

export function createAuthServerDiscovery(
  authServerUrl: string,
  options?: Partial<Omit<AuthServerDiscoveryConfig, "authServerUrl">>,
): AuthorizationServerDiscovery {
  return new AuthorizationServerDiscovery({
    authServerUrl,
    cacheTtl: options?.cacheTtl,
    timeout: options?.timeout,
  });
}
