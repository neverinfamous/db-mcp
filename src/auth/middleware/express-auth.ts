import { posix as posixPath } from "node:path";
import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { TokenValidator } from "../token-validator.js";
import type { OAuthResourceServer } from "../oauth-resource-server.js";
import { TokenMissingError } from "../errors.js";
import { createModuleLogger, ERROR_CODES, logger as rootLogger } from "../../utils/logger/index.js";
import { extractBearerToken } from "./extraction.js";

const logger = createModuleLogger("AUTH");

export interface AuthMiddlewareConfig {
  /** Token validator instance */
  tokenValidator: TokenValidator;

  /** Resource server instance (for WWW-Authenticate header) */
  resourceServer: OAuthResourceServer;

  /** Paths that bypass authentication (e.g., '/.well-known/*', '/health') */
  publicPaths?: string[];
}

export function isPublicPath(reqPath: string, publicPaths: string[]): boolean {
  const normalizedPath = posixPath.normalize(reqPath.replace(/\\/g, "/"));
  if (normalizedPath.startsWith("/.well-known/")) {
    return true;
  }

  for (const pattern of publicPaths) {
    if (pattern === normalizedPath) {
      return true;
    }

    if (pattern.endsWith("/*")) {
      const prefix = pattern.slice(0, -2);
      if (normalizedPath === prefix || normalizedPath.startsWith(prefix + "/")) {
        return true;
      }
    }
  }

  return false;
}

function sendMissingTokenResponse(
  res: Response,
  resourceServer: OAuthResourceServer,
  requestId: string,
  path: string,
): void {
  const error = new TokenMissingError(resourceServer.getResourceUri());
  logger.warning("No access token provided", {
    code: ERROR_CODES.AUTH.TOKEN_MISSING.full,
    requestId,
    path,
  });

  res.status(error.httpStatus);
  res.setHeader("WWW-Authenticate", error.wwwAuthenticate ?? "");
  res.json({
    error: "unauthorized",
    error_description: error.message,
  });
}

function sendInvalidTokenResponse(
  res: Response,
  resourceServer: OAuthResourceServer,
  requestId: string,
  path: string,
  errorMsg?: string,
  errorCode?: string,
): void {
  logger.warning(`Token validation failed: ${errorMsg ?? "Unknown error"}`, {
    code: errorCode ?? ERROR_CODES.AUTH.TOKEN_INVALID.full,
    requestId,
    path,
  });

  res.status(401);
  res.setHeader(
    "WWW-Authenticate",
    resourceServer.getWWWAuthenticateHeader(
      "invalid_token",
      "Token validation failed",
    ),
  );
  res.json({
    error: "invalid_token",
    error_description: "Token validation failed",
  });
}

export function createAuthMiddleware(
  config: AuthMiddlewareConfig,
): RequestHandler {
  const { tokenValidator, resourceServer, publicPaths = [] } = config;

  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const requestId = crypto.randomUUID();
    req.requestId = requestId;
    res.setHeader("X-Request-ID", requestId);

    const method = (req.method ?? "").toUpperCase();
    if (
      (method === "GET" || method === "HEAD") &&
      isPublicPath(req.path, publicPaths)
    ) {
      if (rootLogger.isLevelEnabled("debug")) {
        logger.debug(`Public path accessed: ${req.path}`, {
          code: "AUTH_PUBLIC_PATH",
          requestId,
          path: req.path,
        });
      }
      next();
      return;
    }

    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      sendMissingTokenResponse(res, resourceServer, requestId, req.path);
      return;
    }

    const result = await tokenValidator.validate(token);
    if (!result.valid) {
      sendInvalidTokenResponse(
        res,
        resourceServer,
        requestId,
        req.path,
        result.error,
        result.errorCode,
      );
      return;
    }

    const claims = result.claims;
    if (!claims) {
      res.status(500).json({ error: "internal_error" });
      return;
    }
    req.auth = claims;
    req.accessToken = token;

    if (rootLogger.isLevelEnabled("debug")) {
      logger.debug(`Request authenticated: ${claims.sub}`, {
        code: "AUTH_SUCCESS",
        requestId,
        sub: claims.sub,
        scopes: claims.scopes.length,
        path: req.path,
      });
    }

    next();
  };
}
