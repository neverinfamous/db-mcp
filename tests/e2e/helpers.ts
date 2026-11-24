/**
 * Shared E2E Test Helpers
 *
 * Common utilities for Playwright payload contract tests.
 * Creates MCP SDK clients and parses tool responses.
 * Provides managed server lifecycle for dedicated-port tests.
 */

import { expect } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { TestInfo } from "@playwright/test";
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Check if isolated-vm is available on this system.
 */
export function hasIsolatedVm(): boolean {
  return true; // Bypass to test node:vm fallback
}

interface PooledClientEntry {
  rawClient: Client;
  transport: StreamableHTTPClientTransport;
  proxyClient: Client;
}

const clientPool = new Map<string, PooledClientEntry>();

async function connectRawClient(
  baseURL: string,
): Promise<{ rawClient: Client; transport: StreamableHTTPClientTransport }> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const transport = new StreamableHTTPClientTransport(
        new URL(`${baseURL}/mcp`),
      );
      const rawClient = new Client(
        { name: "playwright-payload-test", version: "1.0.0" },
        { capabilities: {} },
      );
      await rawClient.connect(transport);
      return { rawClient, transport };
    } catch (error) {
      if (attempt === maxAttempts) throw error;
      const backoffMs = attempt * 500;
      await delay(backoffMs);
    }
  }
  throw new Error("unreachable");
}

/**
 * Create (or reuse) an MCP SDK client connected via Streamable HTTP transport.
 * Reuses a pooled session per baseURL to eliminate redundant session handshakes
 * across consecutive tests, automatically reconnecting if a raw HTTP test
 * invalidated the active server transport.
 */
export async function createClient(baseURL: string): Promise<Client> {
  const existing = clientPool.get(baseURL);
  if (existing !== undefined) {
    return existing.proxyClient;
  }

  let { rawClient, transport } = await connectRawClient(baseURL);

  const proxyClient = new Proxy(rawClient, {
    get(_target, prop, _receiver) {
      if (prop === "close") {
        // Keep pooled session alive across tests; stopServer cleans up dedicated servers
        return async () => {};
      }
      const value = Reflect.get(rawClient, prop, rawClient) as unknown;
      if (
        typeof value === "function" &&
        (prop === "callTool" ||
          prop === "listTools" ||
          prop === "readResource" ||
          prop === "listResources" ||
          prop === "listResourceTemplates" ||
          prop === "getPrompt" ||
          prop === "listPrompts")
      ) {
        return async (...fnArgs: unknown[]) => {
          try {
            return await (
              value as (...a: unknown[]) => Promise<unknown>
            ).apply(rawClient, fnArgs);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const isTransportDisconnect =
              msg.includes("No valid session ID") ||
              msg.includes("Session not found") ||
              msg.includes("Not connected") ||
              msg.includes("fetch failed") ||
              msg.includes("SSE error");
            if (!isTransportDisconnect) {
              throw err;
            }
            // Reconnect once if a previous raw HTTP test closed the server's active transport
            await transport.terminateSession().catch(() => {});
            await rawClient.close().catch(() => {});
            const reconnected = await connectRawClient(baseURL);
            rawClient = reconnected.rawClient;
            transport = reconnected.transport;
            const entry = clientPool.get(baseURL);
            if (entry !== undefined) {
              entry.rawClient = rawClient;
              entry.transport = transport;
            }
            const retryFn = Reflect.get(rawClient, prop, rawClient) as (
              ...a: unknown[]
            ) => Promise<unknown>;
            return await retryFn.apply(rawClient, fnArgs);
          }
        };
      }
      if (typeof value === "function") {
        return value.bind(rawClient);
      }
      return value;
    },
  });

  clientPool.set(baseURL, { rawClient, transport, proxyClient });
  return proxyClient;
}

/**
 * Resolve the baseURL from Playwright test info.
 */
export function getBaseURL(testInfo: TestInfo): string {
  return testInfo.project.use.baseURL as string;
}

/**
 * Call a tool and JSON-parse the first text content block.
 * Returns the parsed payload object.
 */
export async function callToolAndParse(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await client.callTool({ name, arguments: args });
  const text = (response.content as { type: string; text: string }[])[0].text;
  const jsonStr = text.replace(
    /[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/,
    "$1",
  );
  return JSON.parse(jsonStr) as Record<string, unknown>;
}

/**
 * Assert that a tool response has success: true.
 * Includes the full error payload in the assertion message on failure.
 */
export function expectSuccess(payload: Record<string, unknown>): void {
  const msg =
    payload.success === false
      ? `Tool error: ${JSON.stringify(payload, null, 2)}`
      : "";
  expect(payload.success, msg).toBe(true);
}

/**
 * Assert that a tool response is a structured handler error.
 * Must have success: false and an error message.
 * Must NOT be a raw MCP error (isError: true with no success field).
 */
export function expectHandlerError(payload: Record<string, unknown>): void {
  expect(
    payload.success,
    `Expected handler error, got: ${JSON.stringify(payload, null, 2)}`,
  ).toBe(false);
  expect(
    typeof payload.error,
    `Missing error message: ${JSON.stringify(payload, null, 2)}`,
  ).toBe("string");
}

/**
 * Call a tool and return the raw MCP response (for tests that need isError check).
 */
export async function callToolRaw(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError?: boolean; content: { type: string; text: string }[] }> {
  const response = await client.callTool({ name, arguments: args });
  return response as {
    isError?: boolean;
    content: { type: string; text: string }[];
  };
}

// =============================================================================
// In-Process Server Management (Pre-Bundled dist/ Loader)
// =============================================================================

let lastStartedHttpServer: http.Server | undefined;
const origListen = http.Server.prototype.listen;
http.Server.prototype.listen = function (
  this: http.Server,
  ...listenArgs: unknown[]
) {
  lastStartedHttpServer = this;
  return origListen.apply(this, listenArgs as Parameters<typeof origListen>);
};

interface DbMcpServerLike {
  registerAdapter(adapter: unknown, config: Record<string, unknown>): Promise<void>;
  start(): Promise<void>;
  shutdown(): Promise<void>;
}

interface ManagedServer {
  dbMcpServer: DbMcpServerLike;
  httpServer?: http.Server;
  port: number;
}

const managedServers = new Map<number, ManagedServer>();
let startMutex: Promise<void> = Promise.resolve();

let cachedDistModules:
  | {
      createServer: (config: Record<string, unknown>) => DbMcpServerLike;
      NativeSqliteAdapter: new () => unknown;
    }
  | undefined;

async function getDistModules(): Promise<{
  createServer: (config: Record<string, unknown>) => DbMcpServerLike;
  NativeSqliteAdapter: new () => unknown;
}> {
  if (cachedDistModules !== undefined) {
    return cachedDistModules;
  }
  process.env["LOG_LEVEL"] = "error";
  const distDir = path.join(process.cwd(), "dist");
  const indexUrl = pathToFileURL(path.join(distDir, "index.js")).href;
  const nativeChunk = fs
    .readdirSync(distDir)
    .find((f) => f.startsWith("sqlite-native-") && f.endsWith(".js"));
  if (nativeChunk === undefined) {
    throw new Error("Could not find sqlite-native-*.js chunk in dist/");
  }
  const nativeUrl = pathToFileURL(path.join(distDir, nativeChunk)).href;

  const [indexMod, nativeMod] = await Promise.all([
    import(indexUrl) as Promise<{
      createServer: (config: Record<string, unknown>) => DbMcpServerLike;
    }>,
    import(nativeUrl) as Promise<{
      NativeSqliteAdapter: new () => unknown;
    }>,
  ]);

  cachedDistModules = {
    createServer: indexMod.createServer,
    NativeSqliteAdapter: nativeMod.NativeSqliteAdapter,
  };
  return cachedDistModules;
}

function buildServerConfig(
  port: number,
  args: string[],
): { config: Record<string, unknown>; rateLimitMax: string } {
  const dbConfig: Record<string, unknown> = {
    type: "sqlite",
    connectionString: ":memory:",
    options: { backend: "better-sqlite3" },
  };
  const config: Record<string, unknown> = {
    name: "db-mcp",
    version: "5.0.1",
    transport: "http",
    port,
    host: "127.0.0.1",
    databases: [dbConfig],
    toolFilter: "starter",
    allowedIoRoots: [process.cwd(), os.tmpdir()],
    statelessHttp: false,
    enableHSTS: false,
    noAuthEnforcement: true,
  };

  let rateLimitMax = "10000";
  let hasExplicitAuth = false;
  let oauthConfig: Record<string, unknown> | undefined;
  let auditConfig: Record<string, unknown> | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];
    switch (arg) {
      case "--stateless":
        config["statelessHttp"] = true;
        break;
      case "--enable-hsts":
        config["enableHSTS"] = true;
        break;
      case "--no-auth-enforcement":
        config["noAuthEnforcement"] = true;
        hasExplicitAuth = true;
        break;
      case "--oauth-enabled":
      case "-o":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        hasExplicitAuth = true;
        break;
      case "--oauth-issuer":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        oauthConfig["issuer"] = next;
        oauthConfig["authorizationServerUrl"] = next;
        hasExplicitAuth = true;
        i++;
        break;
      case "--oauth-audience":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        oauthConfig["audience"] = next;
        hasExplicitAuth = true;
        i++;
        break;
      case "--oauth-jwks-uri":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        oauthConfig["jwksUri"] = next;
        hasExplicitAuth = true;
        i++;
        break;
      case "--oauth-clock-tolerance":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        oauthConfig["clockTolerance"] = Number(next);
        i++;
        break;
      case "--audit-log":
        auditConfig ??= {
          enabled: true,
          redact: true,
          auditReads: false,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["logPath"] = next;
        i++;
        break;
      case "--audit-redact":
        auditConfig ??= {
          enabled: true,
          redact: true,
          auditReads: false,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["redact"] = true;
        break;
      case "--audit-no-redact":
        auditConfig ??= {
          enabled: true,
          redact: false,
          auditReads: false,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["redact"] = false;
        break;
      case "--audit-reads":
        auditConfig ??= {
          enabled: true,
          redact: true,
          auditReads: true,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["auditReads"] = true;
        break;
      case "--audit-backup":
        auditConfig ??= {
          enabled: true,
          redact: true,
          auditReads: false,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["backup"] = {
          enabled: true,
          includeData: false,
          maxAgeDays: 30,
          maxCount: 100,
          maxDataSizeBytes: 1024 * 1024,
        };
        break;
      case "--tool-filter":
        config["toolFilter"] = next;
        i++;
        break;
      case "--sqlite-native":
        dbConfig["connectionString"] = next ?? ":memory:";
        i++;
        break;
      case "--rate-limit-max":
        if (next !== undefined) rateLimitMax = next;
        i++;
        break;
      default:
        break;
    }
  }

  if (oauthConfig !== undefined) {
    config["oauth"] = oauthConfig;
    config["noAuthEnforcement"] = false;
  } else if (!hasExplicitAuth) {
    config["noAuthEnforcement"] = true;
  }

  if (auditConfig !== undefined) {
    config["audit"] = auditConfig;
  }

  return { config, rateLimitMax };
}

/**
 * Start a db-mcp server in-process using pre-bundled dist/ chunks.
 */
export async function startServer(
  port: number,
  args: string[] = [],
  _dbSuffix?: string,
): Promise<void> {
  const run = async (): Promise<void> => {
    if (managedServers.has(port)) {
      await stopServer(port, true);
    }

    const { createServer, NativeSqliteAdapter } = await getDistModules();
    const { config, rateLimitMax } = buildServerConfig(port, args);

    const prevRateLimit = process.env["MCP_RATE_LIMIT_MAX"];
    const prevForceInMem = process.env["FORCE_IN_MEMORY_RATE_LIMIT"];
    process.env["MCP_RATE_LIMIT_MAX"] = rateLimitMax;
    process.env["FORCE_IN_MEMORY_RATE_LIMIT"] = "true";

    try {
      const dbMcpServer = createServer(config);
      const dbConfigs = config["databases"] as Record<string, unknown>[];
      for (const dbCfg of dbConfigs) {
        await dbMcpServer.registerAdapter(new NativeSqliteAdapter(), dbCfg);
      }
      lastStartedHttpServer = undefined;
      await dbMcpServer.start();
      managedServers.set(port, {
        dbMcpServer,
        httpServer: lastStartedHttpServer,
        port,
      });
    } finally {
      if (prevRateLimit === undefined) {
        delete process.env["MCP_RATE_LIMIT_MAX"];
      } else {
        process.env["MCP_RATE_LIMIT_MAX"] = prevRateLimit;
      }
      if (prevForceInMem === undefined) {
        delete process.env["FORCE_IN_MEMORY_RATE_LIMIT"];
      } else {
        process.env["FORCE_IN_MEMORY_RATE_LIMIT"] = prevForceInMem;
      }
    }
  };

  const next = startMutex.then(run, run);
  startMutex = next.catch(() => {});
  await next;
}

/**
 * Stop a managed server by port number.
 */
export async function stopServer(port: number, _force = true): Promise<void> {
  for (const url of [`http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
    const entry = clientPool.get(url);
    if (entry !== undefined) {
      clientPool.delete(url);
      await entry.transport.terminateSession().catch(() => {});
      await entry.rawClient.close().catch(() => {});
    }
  }
  const server = managedServers.get(port);
  if (server !== undefined) {
    managedServers.delete(port);
    // Destroy keep-alive sockets without closing the listening server so
    // dbMcpServer.shutdown() -> HttpTransport.stop() -> httpServer.close()
    // resolves immediately and finishes closing adapters, AuditLogger, and SystemDb.
    server.httpServer?.closeAllConnections();
    await server.dbMcpServer.shutdown().catch(() => {});
    if (server.httpServer?.listening) {
      await new Promise<void>((resolve) => {
        server.httpServer?.close(() => resolve());
      });
    }
  }
}
