/**
 * HTTP Transport OAuth Component Setup
 *
 * Resource server, authorization server metadata discovery, and
 * TokenValidator initialization for Streamable HTTP OAuth 2.1.
 */

import { AuthorizationServerDiscovery } from "../../auth/authorization-server-discovery.js";
import { OAuthResourceServer } from "../../auth/oauth-resource-server.js";
import { SUPPORTED_SCOPES } from "../../auth/scopes/index.js";
import { TokenValidator } from "../../auth/token-validator.js";
import { ConfigurationError } from "../../utils/errors/classes.js";
import { createModuleLogger, ERROR_CODES } from "../../utils/logger/index.js";
import type { HttpTransportState } from "./types.js";

const logger = createModuleLogger("HTTP");

function createTokenValidator(
  state: HttpTransportState,
  jwksUri: string,
  issuer: string,
): TokenValidator {
  return new TokenValidator({
    jwksUri,
    issuer,
    audience: state.config.oauth.audience,
    clockTolerance: state.config.oauth.clockTolerance,
    ...(state.config.oauth.jwksCacheTtl !== undefined && {
      jwksCacheTtl: state.config.oauth.jwksCacheTtl,
    }),
  });
}

function initOAuthResourceServer(
  state: HttpTransportState,
  resourceUri: string,
): void {
  const hasExplicitJwksAndIssuer =
    Boolean(state.config.oauth.jwksUri) && Boolean(state.config.oauth.issuer);
  if (!state.config.oauth.authorizationServerUrl && !hasExplicitJwksAndIssuer) {
    throw new ConfigurationError(
      "Security: OAuth authorizationServerUrl is required when oauth.jwksUri or oauth.issuer is omitted.",
    );
  }

  const fallbackAuthServers = state.config.oauth.authorizationServerUrl
    ? [state.config.oauth.authorizationServerUrl]
    : state.config.oauth.issuer
      ? [state.config.oauth.issuer]
      : [];

  state.resourceServer = new OAuthResourceServer({
    resource: resourceUri,
    authorizationServers: fallbackAuthServers,
    scopesSupported: [...SUPPORTED_SCOPES],
  });

  state.app?.get(
    "/.well-known/oauth-protected-resource",
    state.resourceServer.getMetadataHandler(),
  );
}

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

  initOAuthResourceServer(state, resourceUri);

  if (!state.config.oauth.authorizationServerUrl) {
    state.tokenValidator = createTokenValidator(
      state,
      state.config.oauth.jwksUri ?? "",
      state.config.oauth.issuer ?? "",
    );
    logger.info("OAuth 2.1 setup complete (explicit jwksUri/issuer)", {
      code: "HTTP_OAUTH_READY",
    });
    return;
  }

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

    state.tokenValidator = createTokenValidator(
      state,
      resolvedJwksUri,
      state.config.oauth.issuer ?? metadata.issuer,
    );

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

    state.tokenValidator = createTokenValidator(
      state,
      state.config.oauth.jwksUri,
      state.config.oauth.issuer,
    );
  }
}
