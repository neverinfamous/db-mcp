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
} from "../../auth/middleware/index.js";
import { SUPPORTED_SCOPES } from "../../auth/scopes/index.js";
import {
  scopesGrantToolAccess,
  hasAdminScope,
  hasReadScope,
} from "../../auth/scopes/index.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { ConfigurationError } from "../../utils/errors/classes.js";
import { createModuleLogger, ERROR_CODES } from "../../utils/logger/index.js";
import type { HttpTransportState } from "./types.js";
import type { Response } from "express";
import { z } from "zod";

const logger = createModuleLogger("HTTP");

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
  // F-6: Warn when CORS wildcard is combined with auth — risky browser posture
  const corsOrigins = state.config.corsOrigins ?? [];
  const isPubliclyExposed =
    state.config.oauth.enabled ||
    Boolean(state.config.authToken) ||
    state.config.noAuthEnforcement;
  if (corsOrigins.includes("*") && isPubliclyExposed) {
    throw new ConfigurationError(
      "Security: CORS wildcard origin ('*') is forbidden when authentication is enabled or enforcement is explicitly disabled. " +
        "Configure explicit origins via --cors-origins for production deployments.",
    );
  }

  if (
    state.config.oauth.enabled &&
    state.tokenValidator &&
    state.resourceServer &&
    state.app
  ) {
    // Full OAuth 2.1 middleware
    const authMiddleware = createAuthMiddleware({
      tokenValidator: state.tokenValidator,
      resourceServer: state.resourceServer,
      publicPaths: ["/health", ...(state.config.oauth.publicPaths ?? [])],
    });

    state.app.use(authMiddleware);
  } else if (state.config.authToken && state.app) {
    // Constant-time static bearer token authentication
    const expectedDigest = createHash("sha256")
      .update(state.config.authToken)
      .digest();
    const publicPaths = [
      "/health",
      ...(state.config.oauth.publicPaths ?? []),
    ];

    state.app.use((req, res, next) => {
      const isPublic =
        req.path.startsWith("/.well-known/") ||
        publicPaths.some((p) =>
          p === "/"
            ? req.path === "/"
            : req.path === p || req.path.startsWith(`${p}/`),
        );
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
    });
  } else if (state.app) {
    logger.warning(
      "No authentication configured for HTTP transport. " +
        "Set --oauth-enabled or MCP_AUTH_TOKEN for production deployments.",
      { code: "AUTH_NONE" },
    );
  }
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
    const jsonRpcBodySchema = z.object({
      method: z.string().optional(),
      params: z.object({
        name: z.string().optional(),
        uri: z.string().optional(),
      }).catchall(z.unknown()).optional(),
    }).catchall(z.unknown());

    const parsedBody = jsonRpcBodySchema.safeParse(req.body);
    const body = parsedBody.success ? parsedBody.data : null;
    if (req.method !== "POST") {
      next();
      return;
    }

    const contentType = req.headers["content-type"]?.split(";")[0]?.trim();
    if (contentType !== "application/json") {
      res.status(400).json({
        error: "invalid_request",
        error_description: "Content-Type must be exactly application/json",
      });
      return;
    }

    // F-3: Prevent scope enforcement bypass via JSON-RPC batching
    if (Array.isArray(req.body)) {
      res.status(400).json({
        error: "invalid_request",
        error_description: "Batch JSON-RPC requests are not supported",
      });
      return;
    }

    // If req.auth is missing, it means auth is not configured (disabled).
    // Simple bearer auth does set req.auth (with 'admin' scope) so it will bypass this.
    // In the disabled case, scope enforcement does not apply.
    if (!req.auth) {
      next();
      return;
    }

    const rpcMethod = body?.method;

    if (rpcMethod === "tools/list" || rpcMethod === "resources/list" || rpcMethod === "prompts/list") {
      const originalJson = res.json;
      const scopes = req.auth.scopes;

      const isRecord = (val: unknown): val is Record<string, unknown> =>
        typeof val === "object" && val !== null && !Array.isArray(val);

      res.json = function (this: Response, data: unknown): Response {
        if (isRecord(data) && isRecord(data["result"])) {
          if (rpcMethod === "tools/list" && Array.isArray(data["result"]["tools"])) {
            data["result"]["tools"] = data["result"]["tools"].filter(
              (tool: unknown) => {
                if (isRecord(tool) && typeof tool["name"] === "string") {
                  return scopesGrantToolAccess(scopes, tool["name"]);
                }
                return false;
              },
            );
          } else if (rpcMethod === "resources/list" && Array.isArray(data["result"]["resources"])) {
            data["result"]["resources"] = data["result"]["resources"].filter(
              (resItem: unknown) => {
                if (isRecord(resItem) && typeof resItem["uri"] === "string") {
                  const resourceUri = resItem["uri"];
                  const requiredScope = resourceUri.startsWith("sqlite://audit") ? "admin" : "read";
                  return requiredScope === "admin" ? hasAdminScope(scopes) : hasReadScope(scopes);
                }
                return false;
              },
            );
          } else if (rpcMethod === "prompts/list" && Array.isArray(data["result"]["prompts"])) {
            if (!hasReadScope(scopes)) {
              data["result"]["prompts"] = [];
            }
          }
        }
        return originalJson.call(this, data);
      };
      next();
      return;
    }

    // M-2: Enforce scopes on tools/call (existing), resources/read, and prompts/get
    if (rpcMethod === "tools/call") {
      // Tool scope enforcement (existing behavior)
      const toolName = body?.params?.name;
      if (!toolName) {
        next();
        return;
      }

      const hasAccess = scopesGrantToolAccess(req.auth.scopes, toolName);

      if (!hasAccess) {
        const error = new InsufficientScopeError(
          `Tool access: ${toolName}`,
          req.auth.scopes,
        );

        logger.warning(`Insufficient scope for tool: ${toolName}`, {
          code: ERROR_CODES.AUTH.SCOPE_DENIED.full,
          toolName,
          providedScopes: req.auth.scopes,
        });

        res.status(error.httpStatus);
        if (error.wwwAuthenticate) {
          res.setHeader("WWW-Authenticate", error.wwwAuthenticate);
        }
        res.json({
          error: "insufficient_scope",
          error_description: `Access to tool '${toolName}' denied`,
          tool: toolName,
        });
        return;
      }
    } else if (rpcMethod === "resources/read") {
      // M-2: Resource scope enforcement — audit resources require admin, others require read
      const resourceUri = body?.params?.uri ?? "";
      const requiredScope = resourceUri.startsWith("sqlite://audit")
        ? "admin"
        : "read";
      const hasAccess =
        requiredScope === "admin"
          ? hasAdminScope(req.auth.scopes)
          : hasReadScope(req.auth.scopes);

      if (!hasAccess) {
        const error = new InsufficientScopeError(
          `Resource access: ${resourceUri}`,
          req.auth.scopes,
        );

        logger.warning(`Insufficient scope for resource: ${resourceUri}`, {
          code: ERROR_CODES.AUTH.SCOPE_DENIED.full,
          resourceUri,
          requiredScope,
          providedScopes: req.auth.scopes,
        });

        res.status(error.httpStatus);
        if (error.wwwAuthenticate) {
          res.setHeader("WWW-Authenticate", error.wwwAuthenticate);
        }
        res.json({
          error: "insufficient_scope",
          error_description: `Access to resource '${resourceUri}' requires '${requiredScope}' scope`,
        });
        return;
      }
    } else if (rpcMethod === "prompts/get") {
      // M-2: Prompt scope enforcement — prompts require read scope
      const hasAccess = hasReadScope(req.auth.scopes);

      if (!hasAccess) {
        const promptName = body?.params?.name ?? "unknown";
        const error = new InsufficientScopeError(
          `Prompt access: ${promptName}`,
          req.auth.scopes,
        );

        logger.warning(`Insufficient scope for prompt: ${promptName}`, {
          code: ERROR_CODES.AUTH.SCOPE_DENIED.full,
          promptName,
          providedScopes: req.auth.scopes,
        });

        res.status(error.httpStatus);
        if (error.wwwAuthenticate) {
          res.setHeader("WWW-Authenticate", error.wwwAuthenticate);
        }
        res.json({
          error: "insufficient_scope",
          error_description: `Access to prompt '${promptName}' requires 'read' scope`,
        });
        return;
      }
    }

    next();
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

    // Create Token Validator
    state.tokenValidator = new TokenValidator({
      jwksUri: state.config.oauth.jwksUri ?? metadata.jwks_uri ?? "",
      issuer: state.config.oauth.issuer ?? metadata.issuer,
      audience: state.config.oauth.audience,
      clockTolerance: state.config.oauth.clockTolerance,
    });

    logger.info("OAuth 2.1 setup complete", { code: "HTTP_OAUTH_READY" });
  } catch (error: unknown) {
    // F-2: If discovery fails, only proceed if explicit JWKS URI is provided.
    // Never silently accept mismatched metadata — fail closed.
    logger.warning(
      "Authorization server discovery failed. OAuth validation disabled.",
      {
        code: ERROR_CODES.AUTH.DISCOVERY_FAILED.full,
        error: error instanceof Error ? error : undefined,
      },
    );

    if (!state.config.oauth.jwksUri || !state.config.oauth.issuer) {
      logger.error(
        "OAuth discovery failed and explicit jwksUri/issuer were not provided. Hard failing to prevent spoofed token acceptance.",
        { code: ERROR_CODES.AUTH.DISCOVERY_FAILED.full },
      );
      throw error;
    }

    state.tokenValidator = new TokenValidator({
      jwksUri: state.config.oauth.jwksUri,
      issuer: state.config.oauth.issuer,
      audience: state.config.oauth.audience,
      clockTolerance: state.config.oauth.clockTolerance,
    });
  }
}
