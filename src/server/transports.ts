import type { Server as HttpServer } from "node:http";
import type { McpServerConfig } from "../types/index.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { logger } from "../utils/logger/index.js";
import { DbMcpError } from "../utils/errors/base.js";
import { ErrorCategory } from "../utils/errors/categories.js";
import { isLoopbackHost } from "../auth/jwks-ssrf-guard.js";
import {
  HTTP_REQUEST_TIMEOUT_MS,
  HTTP_KEEP_ALIVE_TIMEOUT_MS,
  HTTP_HEADERS_TIMEOUT_MS,
  type HttpTransportConfig,
} from "../transports/http/types.js";
import { parseHostHeaderHostname } from "../transports/http/middleware.js";

export { parseHostHeaderHostname };

export interface ServerTransportHandle {
  close: () => Promise<void>;
  address?: () => string | { port: number } | null;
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
  serverFactory?: () => McpServer,
): Promise<ServerTransportHandle | undefined> {
  switch (config.transport) {
    case "stdio":
      return await startStdio(config, server);
    case "http":
      return await startHttp(config, server, serverFactory);
    case "sse":
      throw new DbMcpError(
        "Unsupported transport: sse (use 'http' for Streamable HTTP)",
        "SERVER_START_FAILED",
        ErrorCategory.CONFIGURATION,
      );
    default:
      throw new DbMcpError(
        `Unsupported transport: ${String(config.transport)}`,
        "SERVER_START_FAILED",
        ErrorCategory.CONFIGURATION,
      );
  }
}

function isAllowedStdioMetricsHost(
  hostname: string | undefined,
  bindHost: string,
  allowedHosts: readonly string[],
): boolean {
  if (hostname === undefined) return false;
  if (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    allowedHosts.includes(hostname)
  ) {
    return true;
  }
  return (
    bindHost === "0.0.0.0" &&
    process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"] === "true" &&
    allowedHosts.length === 0 &&
    (hostname === "host.docker.internal" || isPrivateIpv4Literal(hostname))
  );
}

function isAddrInUseError(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "EADDRINUSE";
}

function awaitMetricsServerListening(
  metricsServer: HttpServer,
  host: string,
  port: number,
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const onListening = (): void => {
      metricsServer.off("error", onStartupError);
      logger.info(
        `Prometheus metrics exported on http://${host}:${String(port)}/metrics`,
        { module: "SERVER" },
      );
      resolve(true);
    };
    const onStartupError = (err: Error): void => {
      metricsServer.off("listening", onListening);
      if (isAddrInUseError(err)) {
        metricsServer.removeAllListeners();
        logger.warning(
          `Prometheus metrics port ${host}:${String(port)} is already in use by another instance; continuing stdio MCP without binding /metrics`,
          { module: "SERVER", code: "METRICS_PORT_IN_USE" },
        );
        resolve(false);
        return;
      }
      logger.error("Stdio Prometheus metrics server failed to start", {
        module: "SERVER",
        error: err,
      });
      reject(err);
    };
    metricsServer.once("listening", onListening);
    metricsServer.once("error", onStartupError);
  });
}

function assertSafeStdioMetricsBind(host: string): void {
  if (
    !isLoopbackHost(host) &&
    process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"] !== "true"
  ) {
    throw new DbMcpError(
      `Security: Refusing to bind unauthenticated stdio /metrics server to non-loopback address '${host}'. ` +
        `Bind to 127.0.0.1/localhost or set MCP_ALLOW_UNAUTHENTICATED_METRICS=true to explicitly allow.`,
      "AUTH_REQUIRED",
      ErrorCategory.CONFIGURATION,
    );
  }
}

async function startStdioMetricsServer(
  config: McpServerConfig,
): Promise<ServerTransportHandle | undefined> {
  const port = config.port ?? 3105;
  const host = config.host ?? "127.0.0.1";
  assertSafeStdioMetricsBind(host);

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

  const allowedHosts = process.env["ALLOWED_HOSTS"]
    ? process.env["ALLOWED_HOSTS"]
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter((h) => h.length > 0)
    : [];

  // Protect stdio /metrics endpoint from DNS rebinding attacks (fail closed)
  app.use((req, res, next) => {
    const hostname = parseHostHeaderHostname(req.headers.host);
    if (isAllowedStdioMetricsHost(hostname, host, allowedHosts)) {
      next();
      return;
    }

    logger.warning(
      `Rejected stdio metrics request with unrecognized host: ${hostname ?? "<missing>"}`,
      { module: "SERVER", code: "AUTH_HOST_REJECTED" },
    );
    res.status(403).json({
      error: "forbidden",
      error_description:
        "Unrecognized Host header. Configure ALLOWED_HOSTS to allow this domain.",
    });
  });

  app.get("/metrics", (_req, res) => {
    res.set("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "no-store");
    res.send(metrics.toPrometheus());
  });

  const metricsServer = app.listen(port, host);
  metricsServer.setTimeout(HTTP_REQUEST_TIMEOUT_MS);
  metricsServer.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;
  metricsServer.keepAliveTimeout = HTTP_KEEP_ALIVE_TIMEOUT_MS;
  metricsServer.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;

  const started = await awaitMetricsServerListening(metricsServer, host, port);
  if (!started) return undefined;

  metricsServer.on("error", (err) => {
    logger.error("Stdio Prometheus metrics server error", {
      module: "SERVER",
      error: err instanceof Error ? err : new Error(String(err)),
    });
  });

  return {
    close: () =>
      new Promise<void>((resolve) => {
        if (!metricsServer.listening) {
          resolve();
          return;
        }
        metricsServer.close(() => resolve());
        metricsServer.closeIdleConnections();
      }),
    address: () => metricsServer.address(),
  };
}

async function startStdio(
  config: McpServerConfig,
  server: McpServer,
): Promise<ServerTransportHandle | undefined> {
  const handle =
    config.metricsExport === "prometheus"
      ? await startStdioMetricsServer(config)
      : undefined;

  const transport = new StdioServerTransport();
  try {
    await server.connect(transport);
  } catch (error: unknown) {
    if (handle) {
      await handle.close().catch(() => undefined);
    }
    throw error;
  }

  logger.info(`db-mcp server started (stdio transport)`, {
    module: "SERVER",
  });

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
  serverFactory?: () => McpServer,
): Promise<ServerTransportHandle> {
  const { HttpTransport } = await import("../transports/http/index.js");

  const oauthConfig: HttpTransportConfig["oauth"] = {
    enabled: config.oauth?.enabled ?? false,
    authorizationServerUrl: config.oauth?.authorizationServerUrl ?? "",
    audience: config.oauth?.audience ?? "",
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
  if (config.oauth?.jwksCacheTtl !== undefined) {
    oauthConfig.jwksCacheTtl = config.oauth.jwksCacheTtl;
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
    ...(serverFactory !== undefined && { serverFactory }),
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

