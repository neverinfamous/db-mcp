import type { McpServerConfig } from "../types/index.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { logger } from "../utils/logger/index.js";
import { DbMcpError } from "../utils/errors/base.js";
import { ErrorCategory } from "../utils/errors/categories.js";
import type { HttpTransportConfig } from "../transports/http/types.js";

export interface ServerTransportHandle {
  close: () => Promise<void>;
  address?: () => string | { port: number } | null;
}

export function parseHostHeaderHostname(
  hostHeader: string | undefined,
): string | undefined {
  if (!hostHeader) return undefined;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed === "" || /[@/?#\\\s]/.test(trimmed)) return undefined;
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx <= 1) return undefined;
    const rest = trimmed.slice(closeIdx + 1);
    if (rest !== "" && !/^:\d+$/.test(rest)) return undefined;
    return trimmed.slice(1, closeIdx);
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx === -1) return trimmed;
  if (colonIdx === 0) return undefined;
  const port = trimmed.slice(colonIdx + 1);
  return /^\d+$/.test(port) ? trimmed.slice(0, colonIdx) : undefined;
}

function isPrivateIpv4Literal(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  const [a, b, c, d] = nums;
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined ||
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return false;
  }
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Start the server with the configured transport
 */
export async function startServerTransport(
  config: McpServerConfig,
  server: McpServer,
): Promise<ServerTransportHandle | undefined> {
  switch (config.transport) {
    case "stdio":
      return await startStdio(config, server);
    case "http":
      return await startHttp(config, server);
    case "sse":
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
): Promise<ServerTransportHandle | undefined> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info(`db-mcp server started (stdio transport)`, {
    module: "SERVER",
  });

  let handle: ServerTransportHandle | undefined;
  if (config.metricsExport === "prometheus") {
    const express = await import("express");
    const { metrics } = await import("../observability/metrics.js");
    const app = express.default();
    app.disable("x-powered-by");
    app.use((_req, res, next) => {
      res.on("finish", () => {
        if (res.statusCode >= 400) {
          metrics.recordHttpError(res.statusCode);
        }
      });
      next();
    });
    const port = config.port ?? 3105;
    const host = config.host ?? "0.0.0.0";
    const allowedHosts = process.env["ALLOWED_HOSTS"]
      ? process.env["ALLOWED_HOSTS"]
          .split(",")
          .map((h) => h.trim().toLowerCase())
          .filter((h) => h.length > 0)
      : [];

    // Protect stdio /metrics endpoint from DNS rebinding attacks (fail closed)
    app.use((req, res, next) => {
      const hostname = parseHostHeaderHostname(req.headers.host);
      if (
        hostname !== undefined &&
        (hostname === "localhost" ||
          hostname === "127.0.0.1" ||
          hostname === "::1" ||
          allowedHosts.includes(hostname) ||
          (host === "0.0.0.0" &&
            allowedHosts.length === 0 &&
            (hostname === "host.docker.internal" ||
              isPrivateIpv4Literal(hostname))))
      ) {
        next();
        return;
      }

      logger.warning(
        `Rejected stdio metrics request with unrecognized host: ${hostname ?? "<missing>"}`,
        {
          module: "SERVER",
          code: "AUTH_HOST_REJECTED",
        },
      );
      res.status(403).json({
        error: "forbidden",
        error_description:
          "Unrecognized Host header. Configure ALLOWED_HOSTS to allow this domain.",
      });
    });

    app.get("/metrics", (_req, res) => {
      res.set("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
      res.send(metrics.toPrometheus());
    });

    const metricsServer = app.listen(port, host, () => {
      logger.info(
        `Prometheus metrics exported on http://${host}:${String(port)}/metrics`,
        {
          module: "SERVER",
        },
      );
    });
    metricsServer.on("error", (err) => {
      logger.error("Stdio Prometheus metrics server error", {
        module: "SERVER",
        error: err instanceof Error ? err : new Error(String(err)),
      });
    });

    handle = {
      close: () =>
        new Promise<void>((resolve) => {
          if (!metricsServer.listening) {
            resolve();
            return;
          }
          metricsServer.close(() => resolve());
        }),
      address: () => metricsServer.address(),
    };
  }

  logger.warning(
    "SECURITY WARNING: Running in STDIO mode grants blanket 'admin' access to all tools. " +
      "This implies full trust in the local client/agent. If this server is exposed over SSH " +
      "or used by an untrusted client, consider using HTTP transport with OAuth (--oauth-enabled) " +
      "for granular scope enforcement.",
    { module: "SERVER", code: "STDIO_ADMIN_RISK" },
  );

  return handle;
}

async function startHttp(
  config: McpServerConfig,
  server: McpServer,
): Promise<ServerTransportHandle> {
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

  return {
    close: () => transport.stop(),
  };
}

