import type { McpServerConfig } from "../types/index.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { logger } from "../utils/logger/index.js";
import { DbMcpError } from "../utils/errors/base.js";
import { ErrorCategory } from "../utils/errors/categories.js";
import type { HttpTransportConfig } from "../transports/http/types.js";

/**
 * Start the server with the configured transport
 */
export async function startServerTransport(
  config: McpServerConfig,
  server: McpServer,
): Promise<void> {
  switch (config.transport) {
    case "stdio":
      await startStdio(config, server);
      break;
    case "http":
      await startHttp(config, server);
      break;
    default:
      throw new DbMcpError(
        `Unsupported transport: ${config.transport}`,
        "SERVER_START_FAILED",
        ErrorCategory.CONFIGURATION,
      );
  }
}

async function startStdio(
  config: McpServerConfig,
  server: McpServer,
): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info(`db-mcp server started (stdio transport)`, {
    module: "SERVER",
  });

  if (config.metricsExport === "prometheus") {
    const express = await import("express");
    const { metrics } = await import("../observability/metrics.js");
    const app = express.default();
    const port = config.port ?? 3105;
    const host = config.host ?? "0.0.0.0";
    
    app.get("/metrics", (_req, res) => {
      res.set("Content-Type", "text/plain");
      res.send(metrics.toPrometheus());
    });
    
    app.listen(port, host, () => {
      logger.info(`Prometheus metrics exported on http://${host}:${port}/metrics`, {
        module: "SERVER"
      });
    });
  }

  logger.warning(
    "SECURITY WARNING: Running in STDIO mode grants blanket 'admin' access to all tools. " +
      "This implies full trust in the local client/agent. If this server is exposed over SSH " +
      "or used by an untrusted client, consider using HTTP transport with OAuth (--oauth-enabled) " +
      "for granular scope enforcement.",
    { module: "SERVER", code: "STDIO_ADMIN_RISK" },
  );
}

async function startHttp(
  config: McpServerConfig,
  server: McpServer,
): Promise<void> {
  const { HttpTransport } = await import("../transports/http/index.js");

  const oauthConfig: HttpTransportConfig["oauth"] = {
    enabled: config.oauth?.enabled ?? false,
    authorizationServerUrl: config.oauth?.authorizationServerUrl ?? "",
    audience: config.oauth?.audience ?? config.name,
  };

  if (config.oauth?.issuer !== undefined) {
    oauthConfig.issuer = config.oauth.issuer;
  }
  if (config.oauth?.jwksUri !== undefined) {
    oauthConfig.jwksUri = config.oauth.jwksUri;
  }
  if (config.oauth?.clockTolerance !== undefined) {
    oauthConfig.clockTolerance = config.oauth.clockTolerance;
  }
  if (config.oauth?.publicPaths !== undefined) {
    oauthConfig.publicPaths = config.oauth.publicPaths;
  }

  const transport = new HttpTransport({
    port: config.port ?? 3000,
    ...(config.host !== undefined && { host: config.host }),
    ...(config.authToken !== undefined && {
      authToken: config.authToken,
    }),
    ...(config.enableHSTS !== undefined && {
      enableHSTS: config.enableHSTS,
    }),
    oauth: oauthConfig,
    stateless: config.statelessHttp ?? false,
    noAuthEnforcement: config.noAuthEnforcement ?? false,
    ...(config.metricsExport !== undefined && {
      metricsExport: config.metricsExport,
    }),
  });

  await transport.initialize(server);
  await transport.start();

  const mode = config.statelessHttp ? "stateless" : "stateful";
  const host = config.host ?? "127.0.0.1";
  const port = String(config.port ?? 3000);
  logger.info(
    `db-mcp server started (HTTP transport on ${host}:${port}, ${mode} mode)`,
    { module: "TRANSPORT", mode },
  );
}

