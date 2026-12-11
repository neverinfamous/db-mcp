/**
 * HTTP Transport OAuth Setup
 *
 * OAuth 2.1 component initialization and auth middleware application.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import {
  createAuthMiddleware,
  extractBearerToken,
  isPublicPath,
} from "../../auth/middleware/index.js";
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
import { setupOAuth } from "./oauth-setup.js";
import type { RequestHandler, Response } from "express";
import { isRecord } from "../../utils/type-guards.js";

const logger = createModuleLogger("HTTP");

interface JsonRpcBody {
  method?: string | undefined;
  params?: Record<string, unknown> | undefined;
}

function parseJsonRpcBody(body: unknown): JsonRpcBody | null {
  if (!isRecord(body)) return null;
  const rawMethod: unknown = body["method"];
  if (rawMethod !== undefined && typeof rawMethod !== "string") {
    return null;
  }
  const rawParams: unknown = body["params"];
  if (rawParams !== undefined && !isRecord(rawParams)) {
    return null;
  }
  return {
    method: rawMethod,
    params: rawParams,
  };
}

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
    const resourceUri = typeof rawUri === "string" ? rawUri.trim() : "";
    const requiresAdmin = isAuditResourceUri(resourceUri);
    const hasAccess = requiresAdmin
      ? hasAdminScope(scopes)
      : hasReadScope(scopes);
    if (!hasAccess) {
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
        error_description: `${rpcMethod} requires '${requiresAdmin ? "admin" : "read"}' scope`,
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

  if (rpcMethod === "resources/read" || rpcMethod === "resources/directory/read") {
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

  if (rpcMethod === "skills/list" || rpcMethod === "skills/get") {
    return enforceSkillMethodScope(res, rpcMethod, scopes);
  }

  return enforceSubscriptionOrPromptScope(res, rpcMethod, body, scopes);
}

function enforceSkillMethodScope(
  res: Response,
  rpcMethod: "skills/list" | "skills/get",
  scopes: string[],
): boolean {
  if (hasReadScope(scopes)) {
    return true;
  }
  const error = new InsufficientScopeError(`Skill access: ${rpcMethod}`, scopes);
  logger.warning(`Insufficient scope for ${rpcMethod}`, {
    code: ERROR_CODES.AUTH.SCOPE_DENIED.full,
    rpcMethod,
    providedScopes: scopes,
  });
  sendScopeDenied(res, error, {
    error: "insufficient_scope",
    error_description: `${rpcMethod} requires 'read' scope`,
  });
  return false;
}

/**
 * Enforce `application/json` Content-Type, reject batch JSON-RPC arrays, and check
 * OAuth scopes in `req.auth` across `tools/call`, `resources/*`, `skills/*`, and `prompts/get`.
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

    const body = parseJsonRpcBody(req.body);
    if (!body) {
      res.status(400).json({
        error: "invalid_request",
        error_description: "Malformed JSON-RPC request payload",
      });
      return;
    }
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
// OAuth Setup (extracted to oauth-setup.ts)
// =============================================================================

export { setupOAuth };
