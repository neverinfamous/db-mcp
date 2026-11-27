/**
 * HTTP Transport OAuth Setup
 *
 * OAuth 2.1 component initialization and auth middleware application.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { OAuthResourceServer } from "../../auth/oauth-resource-server.js";
import { AuthorizationServerDiscovery } from "../../auth/authorization-server-discovery.js";
import { TokenValidator } from "../../auth/token-validator.js";
import {
  createAuthMiddleware,
  extractBearerToken,
  isPublicPath,
} from "../../auth/middleware/index.js";
import { SUPPORTED_SCOPES } from "../../auth/scopes/index.js";
import {
  scopesGrantToolAccess,
  hasAdminScope,
  hasReadScope,
  isAuditResourceUri,
} from "../../auth/scopes/index.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { ConfigurationError } from "../../utils/errors/classes.js";
import { createModuleLogger, ERROR_CODES } from "../../utils/logger/index.js";
import type { HttpTransportState } from "./types.js";
import type { RequestHandler, Response } from "express";
import { z } from "zod";

const logger = createModuleLogger("HTTP");

const JSON_RPC_BODY_SCHEMA = z
  .object({
    method: z.string().optional(),
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .catchall(z.unknown());

type JsonRpcBody = z.infer<typeof JSON_RPC_BODY_SCHEMA>;

function sendInvalidScopeParam(res: Response, paramName: string): void {
  res.status(400).json({
    error: "invalid_request",
    error_description: `Invalid JSON-RPC params.${paramName}: expected string`,
  });
}

export function createStaticBearerMiddleware(
  authToken: string,
  publicPaths: string[],
): RequestHandler {
  const expectedDigest = createHash("sha256").update(authToken).digest();

  return (req, res, next) => {
    const isPublic =
      (req.method === "GET" || req.method === "HEAD") &&
      isPublicPath(req.path, publicPaths);
    if (isPublic) {
      next();
      return;
    }

    const token = extractBearerToken(req.headers.authorization);
    if (token === null) {
      res.setHeader(
        "WWW-Authenticate",
        'Bearer error="unauthorized", error_description="Bearer token required"',
      );
      res.status(401).json({
        error: "unauthorized",
        error_description: "Bearer token required",
      });
      return;
    }

    const actualDigest = createHash("sha256").update(token).digest();
    if (!timingSafeEqual(actualDigest, expectedDigest)) {
      res.setHeader(
        "WWW-Authenticate",
        'Bearer error="invalid_token", error_description="Invalid bearer token"',
      );
      res.status(401).json({
        error: "invalid_token",
        error_description: "Invalid bearer token",
      });
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    req.auth = {
      sub: "bearer-token",
      scopes: ["admin"],
      exp: nowSec + 3600,
      iat: nowSec,
    };
    req.accessToken = token;
    next();
  };
}

// =============================================================================
// Auth Middleware
// =============================================================================

/**
 * Apply authentication middleware if configured.
 *
 * Priority: OAuth 2.1 > simple bearer token > none.
 * Warns if no auth is configured.
 */
export function applyAuthMiddleware(state: HttpTransportState): void {
  const corsOrigins = state.config.corsOrigins ?? [];
  const corsOptOrigin = state.config.cors?.origin;
  const hasWildcardCorsOption =
    corsOptOrigin === "*" ||
    corsOptOrigin === true ||
    (Array.isArray(corsOptOrigin) && corsOptOrigin.includes("*"));
  const isPubliclyExposed =
    state.config.oauth.enabled ||
    Boolean(state.config.authToken) ||
    state.config.noAuthEnforcement;
  if ((corsOrigins.includes("*") || hasWildcardCorsOption) && isPubliclyExposed) {
    throw new ConfigurationError(
      "Security: CORS wildcard origin ('*') is forbidden when authentication is enabled or enforcement is explicitly disabled. " +
        "Configure explicit origins via the corsOrigins config option for production deployments.",
    );
  }

  const defaultPublicPaths = ["/health", "/"];
  if (
    state.config.oauth.enabled &&
    state.tokenValidator &&
    state.resourceServer &&
    state.app
  ) {
    const authMiddleware = createAuthMiddleware({
      tokenValidator: state.tokenValidator,
      resourceServer: state.resourceServer,
      publicPaths: [
        ...defaultPublicPaths,
        ...(state.config.oauth.publicPaths ?? []),
      ],
    });
    state.app.use(authMiddleware);
  } else if (state.config.authToken && state.app) {
    const publicPaths = [
      ...defaultPublicPaths,
      ...(state.config.oauth.publicPaths ?? []),
    ];
    state.app.use(
      createStaticBearerMiddleware(state.config.authToken, publicPaths),
    );
  } else if (state.app) {
    logger.warning(
      "No authentication configured for HTTP transport. " +
        "Set --oauth-enabled or MCP_AUTH_TOKEN for production deployments.",
      { code: "AUTH_NONE" },
    );
  }
}

function sendScopeDenied(
  res: Response,
  error: InsufficientScopeError,
  payload: Record<string, unknown>,
): void {
  res.status(error.httpStatus);
  if (error.wwwAuthenticate) {
    res.setHeader("WWW-Authenticate", error.wwwAuthenticate);
  }
  res.json(payload);
}

function enforceSubscriptionOrPromptScope(
  res: Response,
  rpcMethod: string | undefined,
  body: JsonRpcBody | null,
  scopes: string[],
): boolean {
  if (
    rpcMethod === "resources/subscribe" ||
    rpcMethod === "resources/unsubscribe"
  ) {
    const rawUri = body?.params?.["uri"];
    if (rawUri !== undefined && typeof rawUri !== "string") {
      sendInvalidScopeParam(res, "uri");
      return false;
    }
    if (!hasReadScope(scopes)) {
      const resourceUri = typeof rawUri === "string" ? rawUri.trim() : "";
      const error = new InsufficientScopeError(
        `Resource subscription: ${resourceUri}`,
        scopes,
      );
      logger.warning(`Insufficient scope for ${rpcMethod}: ${resourceUri}`, {
        code: ERROR_CODES.AUTH.SCOPE_DENIED.full,
        resourceUri,
        rpcMethod,
        providedScopes: scopes,
      });
      sendScopeDenied(res, error, {
        error: "insufficient_scope",
        error_description: `${rpcMethod} requires 'read' scope`,
      });
      return false;
    }
    return true;
  }

  if (rpcMethod === "prompts/get") {
    const rawName = body?.params?.["name"];
    if (rawName !== undefined && typeof rawName !== "string") {
      sendInvalidScopeParam(res, "name");
      return false;
    }
    if (!hasReadScope(scopes)) {
      const promptName = typeof rawName === "string" ? rawName : "unknown";
      const error = new InsufficientScopeError(
        `Prompt access: ${promptName}`,
        scopes,
      );
      logger.warning(`Insufficient scope for prompt: ${promptName}`, {
        code: ERROR_CODES.AUTH.SCOPE_DENIED.full,
        promptName,
        providedScopes: scopes,
      });
      sendScopeDenied(res, error, {
        error: "insufficient_scope",
        error_description: `Access to prompt '${promptName}' requires 'read' scope`,
      });
      return false;
    }
  }

  return true;
}

function enforceRpcCallScope(
  res: Response,
  rpcMethod: string | undefined,
  body: JsonRpcBody | null,
  scopes: string[],
): boolean {
  if (rpcMethod === "tools/call") {
    const rawName = body?.params?.["name"];
    if (
      rawName !== undefined &&
      (typeof rawName !== "string" || rawName.trim() === "")
    ) {
      sendInvalidScopeParam(res, "name");
      return false;
    }
    const toolName = typeof rawName === "string" ? rawName : undefined;
    if (!toolName || scopesGrantToolAccess(scopes, toolName)) {
      return true;
    }
    const error = new InsufficientScopeError(`Tool access: ${toolName}`, scopes);
    logger.warning(`Insufficient scope for tool: ${toolName}`, {
      code: ERROR_CODES.AUTH.SCOPE_DENIED.full,
      toolName,
      providedScopes: scopes,
    });
    sendScopeDenied(res, error, {
      error: "insufficient_scope",
      error_description: `Access to tool '${toolName}' denied`,
      tool: toolName,
    });
    return false;
  }

  if (rpcMethod === "resources/read") {
    const rawUri = body?.params?.["uri"];
    if (rawUri !== undefined && typeof rawUri !== "string") {
      sendInvalidScopeParam(res, "uri");
      return false;
    }
    const resourceUri = typeof rawUri === "string" ? rawUri.trim() : "";
    const requiredScope = isAuditResourceUri(resourceUri)
      ? "admin"
      : "read";
    const hasAccess =
      requiredScope === "admin"
        ? hasAdminScope(scopes)
        : hasReadScope(scopes);
    if (hasAccess) return true;

    const error = new InsufficientScopeError(
      `Resource access: ${resourceUri}`,
      scopes,
    );
    logger.warning(`Insufficient scope for resource: ${resourceUri}`, {
      code: ERROR_CODES.AUTH.SCOPE_DENIED.full,
      resourceUri,
      requiredScope,
      providedScopes: scopes,
    });
    sendScopeDenied(res, error, {
      error: "insufficient_scope",
      error_description: `Access to resource '${resourceUri}' requires '${requiredScope}' scope`,
    });
    return false;
  }

  return enforceSubscriptionOrPromptScope(res, rpcMethod, body, scopes);
}

/**
 * Apply per-tool scope enforcement middleware for tools/call requests.
 * Parses the tool name from the JSON-RPC body and checks against the
 * OAuth scopes provided in req.auth.
 */
export function applyScopeEnforcementMiddleware(
  state: HttpTransportState,
): void {
  if (!state.app) return;

  state.app.use((req, res, next) => {
    if (req.method !== "POST") {
      next();
      return;
    }

    const contentType = req.headers["content-type"]
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== "application/json") {
      res.status(400).json({
        error: "invalid_request",
        error_description: "Content-Type must be exactly application/json",
      });
      return;
    }

    if (Array.isArray(req.body)) {
      res.status(400).json({
        error: "invalid_request",
        error_description: "Batch JSON-RPC requests are not supported",
      });
      return;
    }

    if (!req.auth) {
      next();
      return;
    }

    const parsedBody = JSON_RPC_BODY_SCHEMA.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({
        error: "invalid_request",
        error_description: "Malformed JSON-RPC request payload",
      });
      return;
    }
    const body = parsedBody.data;
    const rpcMethod = body.method;

    // List endpoints are filtered fail-closed at the MCP protocol handler layer (applyScopePatches)
    // because @hono/node-server streams directly to ServerResponse without calling res.json.
    if (
      rpcMethod === "tools/list" ||
      rpcMethod === "resources/list" ||
      rpcMethod === "resources/templates/list" ||
      rpcMethod === "prompts/list"
    ) {
      next();
      return;
    }

    if (enforceRpcCallScope(res, rpcMethod, body, req.auth.scopes)) {
      next();
    }
  });
}

// =============================================================================
// OAuth Setup
// =============================================================================

/**
 * Set up OAuth 2.1 components (resource server, discovery, token validator)
 */
export async function setupOAuth(
  state: HttpTransportState,
  resourceUri: string,
): Promise<void> {
  logger.info("Setting up OAuth 2.1...", { code: "HTTP_OAUTH_SETUP" });

  if (state.config.oauth.enabled && !state.config.oauth.audience) {
    throw new ConfigurationError(
      "Security: OAuth audience must be explicitly configured when OAuth is enabled.",
    );
  }

  // Create Resource Server
  state.resourceServer = new OAuthResourceServer({
    resource: resourceUri,
    authorizationServers: [state.config.oauth.authorizationServerUrl],
    scopesSupported: [...SUPPORTED_SCOPES],
  });

  // Serve Protected Resource Metadata endpoint
  state.app?.get(
    "/.well-known/oauth-protected-resource",
    state.resourceServer.getMetadataHandler(),
  );

  // Discover authorization server metadata
  state.authServerDiscovery = new AuthorizationServerDiscovery({
    authServerUrl: state.config.oauth.authorizationServerUrl,
  });

  try {
    const metadata = await state.authServerDiscovery.discover();
    const resolvedJwksUri = state.config.oauth.jwksUri ?? metadata.jwks_uri;
    if (!resolvedJwksUri) {
      throw new ConfigurationError(
        "Authorization server metadata missing jwks_uri and no oauth.jwksUri configured",
      );
    }

    // Create Token Validator
    state.tokenValidator = new TokenValidator({
      jwksUri: resolvedJwksUri,
      issuer: state.config.oauth.issuer ?? metadata.issuer,
      audience: state.config.oauth.audience,
      clockTolerance: state.config.oauth.clockTolerance,
      ...(state.config.oauth.jwksCacheTtl !== undefined && {
        jwksCacheTtl: state.config.oauth.jwksCacheTtl,
      }),
    });

    logger.info("OAuth 2.1 setup complete", { code: "HTTP_OAUTH_READY" });
  } catch (error: unknown) {
    // F-2: If discovery fails, only proceed if explicit JWKS URI is provided.
    // Never silently accept mismatched metadata — fail closed.
    if (!state.config.oauth.jwksUri || !state.config.oauth.issuer) {
      logger.error(
        "OAuth discovery failed and explicit jwksUri/issuer were not provided. Hard failing to prevent spoofed token acceptance.",
        {
          code: ERROR_CODES.AUTH.DISCOVERY_FAILED.full,
          error: error instanceof Error ? error : undefined,
        },
      );
      throw error;
    }

    logger.warning(
      "Authorization server discovery failed; falling back to explicit jwksUri and issuer.",
      {
        code: ERROR_CODES.AUTH.DISCOVERY_FAILED.full,
        error: error instanceof Error ? error : undefined,
      },
    );

    state.tokenValidator = new TokenValidator({
      jwksUri: state.config.oauth.jwksUri,
      issuer: state.config.oauth.issuer,
      audience: state.config.oauth.audience,
      clockTolerance: state.config.oauth.clockTolerance,
      ...(state.config.oauth.jwksCacheTtl !== undefined && {
        jwksCacheTtl: state.config.oauth.jwksCacheTtl,
      }),
    });
  }
}
