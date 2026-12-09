/**
 * HTTP Bearer Auth, Host Validation, Rate Limit & Stdio /metrics Tests
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import express from "express";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/server";
import { clearToolScopes } from "../../src/auth/scopes/enforcement.js";
import { clearToolScopeMap } from "../../src/auth/scope-map.js";
import {
  applyAuthMiddleware,
  applyScopeEnforcementMiddleware,
} from "../../src/transports/http/oauth.js";
import {
  registerPrometheusMetricsEndpoint,
  assertHttpBindIsSafe,
  HttpTransport,
} from "../../src/transports/http/transport.js";
import { createServer } from "../../src/server/mcp-server.js";
import {
  setupHostValidation,
  setupRateLimiting,
} from "../../src/transports/http/middleware.js";
import type { HttpTransportState } from "../../src/transports/http/types.js";
import {
  parseHostHeaderHostname,
  startServerTransport,
} from "../../src/server/transports.js";
import { metrics } from "../../src/observability/metrics.js";

function createHttpState(
  app: express.Express,
  configOverrides: Partial<HttpTransportState["config"]> = {},
): HttpTransportState {
  return {
    config: {
      port: 0,
      corsOrigins: ["https://allowed.example"],
      oauth: {
        enabled: false,
        authorizationServerUrl: "",
        audience: "db-mcp",
      },
      ...configOverrides,
    },
    app,
    httpServer: null,
    transports: new Map(),
    statelessTransport: null,
    sessionOwners: new Map(),
    sessionLastActivity: new Map(),
    sessionCreatedAt: new Map(),
    sessionLocks: new Map(),
    resourceServer: null,
    authServerDiscovery: null,
    tokenValidator: null,
    mcpServer: null,
  };
}

async function withServer<T>(
  app: express.Express,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${String(addr.port)}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe("HTTP Auth, Host Validation, Rate Limit & Stdio /metrics", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearToolScopes();
    clearToolScopeMap();
  });

  it("enforces constant-time MCP_AUTH_TOKEN bearer auth with /health and /.well-known exempt", async () => {
    const token = "test-secret-token-at-least-32-chars";
    const app = express();
    const state = createHttpState(app, { authToken: token });
    applyAuthMiddleware(state);

    app.get("/health", (_req, res) => {
      res.json({ status: "healthy" });
    });
    app.get("/.well-known/oauth-protected-resource", (_req, res) => {
      res.json({ resource: "http://localhost" });
    });
    app.get("/metrics", (_req, res) => {
      res.send("# metrics");
    });
    app.post("/mcp", (req, res) => {
      res.json({ sub: req.auth?.sub, scopes: req.auth?.scopes });
    });

    await withServer(app, async (baseUrl) => {
      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);

      const postHealthRes = await fetch(`${baseUrl}/health`, {
        method: "POST",
      });
      expect(postHealthRes.status).toBe(401);

      const wkRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
      expect(wkRes.status).toBe(200);

      const unauthMetrics = await fetch(`${baseUrl}/metrics`);
      expect(unauthMetrics.status).toBe(401);
      expect(unauthMetrics.headers.get("www-authenticate")).toContain("Bearer");

      const wrongToken = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
      });
      expect(wrongToken.status).toBe(401);
      expect(wrongToken.headers.get("www-authenticate")).toContain("invalid_token");

      const validMetrics = await fetch(`${baseUrl}/metrics`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(validMetrics.status).toBe(200);

      const validMcp = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(validMcp.status).toBe(200);
      const body = (await validMcp.json()) as { sub: string; scopes: string[] };
      expect(body.sub).toBe("bearer-token");
      expect(body.scopes).toEqual(["admin"]);
    });
  });

  it("rejects wildcard CORS when static authToken is configured", () => {
    const app = express();
    const state = createHttpState(app, {
      authToken: "test-secret-token-at-least-32-chars",
      corsOrigins: ["*"],
    });
    expect(() => applyAuthMiddleware(state)).toThrow(/CORS wildcard/);
  });

  it("allows ALLOWED_HOSTS and rejects unrecognized Host headers", async () => {
    const prev = process.env["ALLOWED_HOSTS"];
    process.env["ALLOWED_HOSTS"] = "db-mcp,metrics.internal";
    const app = express();
    try {
      setupHostValidation(createHttpState(app));
    } finally {
      if (prev === undefined) {
        delete process.env["ALLOWED_HOSTS"];
      } else {
        process.env["ALLOWED_HOSTS"] = prev;
      }
    }
    app.get("/metrics", (_req, res) => {
      res.status(200).send("ok");
    });

    await withServer(app, async (baseUrl) => {
      const addr = new URL(baseUrl);
      const allowedRes = await new Promise<number>((resolve, reject) => {
        const req = http.get(
          {
            hostname: "127.0.0.1",
            port: Number(addr.port),
            path: "/metrics",
            headers: { Host: "db-mcp" },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
      });
      expect(allowedRes).toBe(200);

      const rejectedRes = await new Promise<number>((resolve, reject) => {
        const req = http.get(
          {
            hostname: "127.0.0.1",
            port: Number(addr.port),
            path: "/metrics",
            headers: { Host: "evil.example" },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
      });
      expect(rejectedRes).toBe(403);
    });
  });

  it("exempts /metrics and /health from HTTP rate limiting", async () => {
    const prevMax = process.env["MCP_RATE_LIMIT_MAX"];
    const prevNodeEnv = process.env["NODE_ENV"];
    process.env["MCP_RATE_LIMIT_MAX"] = "1";
    process.env["NODE_ENV"] = "test";
    const app = express();
    try {
      setupRateLimiting(createHttpState(app, { metricsExport: "prometheus" }));
    } finally {
      if (prevMax === undefined) delete process.env["MCP_RATE_LIMIT_MAX"];
      else process.env["MCP_RATE_LIMIT_MAX"] = prevMax;
      if (prevNodeEnv === undefined) delete process.env["NODE_ENV"];
      else process.env["NODE_ENV"] = prevNodeEnv;
    }
    app.get("/health", (_req, res) => res.json({ ok: true }));
    app.get("/metrics", (_req, res) => res.send("ok"));
    app.post("/metrics", (_req, res) => res.send("ok"));
    app.get("/limited", (_req, res) => res.json({ ok: true }));

    await withServer(app, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/metrics`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/metrics`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/limited`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/limited`)).status).toBe(429);
      // Non-GET/HEAD requests to /metrics must NOT bypass rate limiting
      expect((await fetch(`${baseUrl}/metrics`, { method: "POST" })).status).toBe(429);
    });
  });

  it("serves stdio /metrics with 0.0.4 Content-Type, no X-Powered-By, and HTTP error tracking", async () => {
    const fakeServer = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as McpServer;

    const before403 = metrics.getHttpErrorSnapshot().get(403) ?? 0;
    const before404 = metrics.getHttpErrorSnapshot().get(404) ?? 0;

    const handle = await startServerTransport(
      {
        name: "db-mcp-test",
        version: "0.0.0-test",
        transport: "stdio",
        port: 0,
        host: "127.0.0.1",
        metricsExport: "prometheus",
        databases: [],
      },
      fakeServer,
    );

    try {
      let port = 0;
      await vi.waitFor(() => {
        const addr = handle?.address?.();
        if (typeof addr === "object" && addr !== null) {
          port = addr.port;
        }
        expect(port).toBeGreaterThan(0);
      });

      const metricsRes = await fetch(`http://127.0.0.1:${String(port)}/metrics`);
      expect(metricsRes.status).toBe(200);
      expect(metricsRes.headers.get("content-type")).toBe(
        "text/plain; version=0.0.4; charset=utf-8",
      );
      expect(metricsRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(metricsRes.headers.get("cache-control")).toBe("no-store");
      expect(metricsRes.headers.get("x-powered-by")).toBeNull();

      const notFoundRes = await fetch(`http://127.0.0.1:${String(port)}/unknown`);
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(notFoundRes.headers.get("cache-control")).toBe("no-store");

      const forbiddenRes = await new Promise<{
        status: number;
        headers: http.IncomingHttpHeaders;
      }>((resolve, reject) => {
        const req = http.get(
          {
            hostname: "127.0.0.1",
            port,
            path: "/metrics",
            headers: { Host: "evil.example" },
          },
          (res) => {
            res.resume();
            resolve({ status: res.statusCode ?? 0, headers: res.headers });
          },
        );
        req.on("error", reject);
      });
      expect(forbiddenRes.status).toBe(403);
      expect(forbiddenRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(forbiddenRes.headers["cache-control"]).toBe("no-store");

      const missingHostStatus = await new Promise<number>((resolve, reject) => {
        const sock = net.connect({ host: "127.0.0.1", port }, () => {
          sock.write("GET /metrics HTTP/1.0\r\n\r\n");
        });
        let raw = "";
        sock.setEncoding("utf8");
        sock.on("data", (chunk) => {
          raw += chunk;
        });
        sock.on("end", () => {
          const match = /^HTTP\/\d\.\d\s+(\d{3})/.exec(raw);
          resolve(match ? Number(match[1]) : 0);
        });
        sock.on("error", reject);
      });
      expect(missingHostStatus).toBe(403);

      const bracketBypassStatus = await new Promise<number>((resolve, reject) => {
        const sock = net.connect({ host: "127.0.0.1", port }, () => {
          sock.write("GET /metrics HTTP/1.1\r\nHost: [::1]evil.com\r\nConnection: close\r\n\r\n");
        });
        let raw = "";
        sock.setEncoding("utf8");
        sock.on("data", (chunk) => {
          raw += chunk;
        });
        sock.on("end", () => {
          const match = /^HTTP\/\d\.\d\s+(\d{3})/.exec(raw);
          resolve(match ? Number(match[1]) : 0);
        });
        sock.on("error", reject);
      });
      expect(bracketBypassStatus).toBe(403);

      await vi.waitFor(() => {
        expect(metrics.getHttpErrorSnapshot().get(404) ?? 0).toBeGreaterThanOrEqual(
          before404 + 1,
        );
        expect(metrics.getHttpErrorSnapshot().get(403) ?? 0).toBeGreaterThanOrEqual(
          before403 + 3,
        );
      });
    } finally {
      await handle?.close();
    }
  });

  it("parses valid Host headers strictly and rejects malformed or delimiter-injected values", () => {
    expect(parseHostHeaderHostname("localhost:3130")).toBe("localhost");
    expect(parseHostHeaderHostname("192.168.1.10:3130")).toBe("192.168.1.10");
    expect(parseHostHeaderHostname("[::1]:3130")).toBe("::1");
    expect(parseHostHeaderHostname("[::1]")).toBe("::1");
    expect(parseHostHeaderHostname(undefined)).toBeUndefined();
    expect(parseHostHeaderHostname("   ")).toBeUndefined();
    expect(parseHostHeaderHostname("[::1]evil.com")).toBeUndefined();
    expect(parseHostHeaderHostname("[::1]:abc")).toBeUndefined();
    expect(parseHostHeaderHostname("[]:3130")).toBeUndefined();
    expect(parseHostHeaderHostname("evil.com@localhost")).toBeUndefined();
    expect(parseHostHeaderHostname("localhost/metrics")).toBeUndefined();
    expect(parseHostHeaderHostname("localhost?x=1")).toBeUndefined();
    expect(parseHostHeaderHostname("localhost\\evil")).toBeUndefined();
    expect(parseHostHeaderHostname("localhost:abc")).toBeUndefined();
    expect(parseHostHeaderHostname(":3130")).toBeUndefined();
  });

  it("allows host.docker.internal on stdio /metrics bound to 0.0.0.0 when explicitly opted in and ALLOWED_HOSTS is unset, but rejects on 127.0.0.1", async () => {
    const prevAllowed = process.env["ALLOWED_HOSTS"];
    const prevAllowUnauth = process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"];
    delete process.env["ALLOWED_HOSTS"];
    process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"] = "true";
    const fakeServer = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as McpServer;

    const handleAllIfaces = await startServerTransport(
      {
        name: "db-mcp-test",
        version: "0.0.0-test",
        transport: "stdio",
        port: 0,
        host: "0.0.0.0",
        metricsExport: "prometheus",
        databases: [],
      },
      fakeServer,
    );
    const handleLoopback = await startServerTransport(
      {
        name: "db-mcp-test",
        version: "0.0.0-test",
        transport: "stdio",
        port: 0,
        host: "127.0.0.1",
        metricsExport: "prometheus",
        databases: [],
      },
      fakeServer,
    );

    try {
      const getPort = async (
        h: Awaited<ReturnType<typeof startServerTransport>>,
      ): Promise<number> => {
        let p = 0;
        await vi.waitFor(() => {
          const addr = h?.address?.();
          if (typeof addr === "object" && addr !== null) p = addr.port;
          expect(p).toBeGreaterThan(0);
        });
        return p;
      };

      const portAll = await getPort(handleAllIfaces);
      const portLoopback = await getPort(handleLoopback);

      const probe = (port: number, hostHeader: string): Promise<number> =>
        new Promise<number>((resolve, reject) => {
          const req = http.get(
            {
              hostname: "127.0.0.1",
              port,
              path: "/metrics",
              headers: { Host: hostHeader },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
            },
          );
          req.on("error", reject);
        });

      expect(await probe(portAll, `host.docker.internal:${String(portAll)}`)).toBe(200);
      expect(await probe(portAll, `10.0.0.5:${String(portAll)}`)).toBe(200);
      expect(await probe(portAll, `172.16.0.5:${String(portAll)}`)).toBe(200);
      expect(await probe(portAll, `192.168.10.5:${String(portAll)}`)).toBe(200);
      expect(await probe(portAll, `8.8.8.8:${String(portAll)}`)).toBe(403);
      expect(await probe(portAll, "evil.example")).toBe(403);
      expect(
        await probe(portLoopback, `host.docker.internal:${String(portLoopback)}`),
      ).toBe(403);
      expect(
        await probe(portLoopback, `192.168.10.5:${String(portLoopback)}`),
      ).toBe(403);
    } finally {
      await handleAllIfaces?.close();
      await handleLoopback?.close();
      if (prevAllowed !== undefined) {
        process.env["ALLOWED_HOSTS"] = prevAllowed;
      }
      if (prevAllowUnauth === undefined) {
        delete process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"];
      } else {
        process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"] = prevAllowUnauth;
      }
    }
  });

  it("refuses non-loopback stdio /metrics without opt-in and defaults stdio /metrics host to 127.0.0.1", async () => {
    const prevAllowUnauth = process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"];
    delete process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"];
    const fakeServer = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as McpServer;

    try {
      await expect(
        startServerTransport(
          {
            name: "db-mcp-test",
            version: "0.0.0-test",
            transport: "stdio",
            port: 0,
            host: "0.0.0.0",
            metricsExport: "prometheus",
            databases: [],
          },
          fakeServer,
        ),
      ).rejects.toThrow(/non-loopback/);

      const handleDefault = await startServerTransport(
        {
          name: "db-mcp-test",
          version: "0.0.0-test",
          transport: "stdio",
          port: 0,
          metricsExport: "prometheus",
          databases: [],
        },
        fakeServer,
      );
      try {
        const addr = handleDefault?.address?.();
        expect(typeof addr === "object" && addr !== null).toBe(true);
        if (typeof addr === "object" && addr !== null && "address" in addr) {
          expect(addr.address).toBe("127.0.0.1");
        }
      } finally {
        await handleDefault?.close();
      }
    } finally {
      if (prevAllowUnauth === undefined) {
        delete process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"];
      } else {
        process.env["MCP_ALLOW_UNAUTHENTICATED_METRICS"] = prevAllowUnauth;
      }
    }
  });

  it("continues stdio MCP startup when Prometheus metrics port is already in use (EADDRINUSE)", async () => {
    const fakeServer1 = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as McpServer;
    const fakeServer2 = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as McpServer;

    const handle1 = await startServerTransport(
      {
        name: "db-mcp-test-1",
        version: "0.0.0-test",
        transport: "stdio",
        port: 0,
        host: "127.0.0.1",
        metricsExport: "prometheus",
        databases: [],
      },
      fakeServer1,
    );

    try {
      const addr = handle1?.address?.();
      expect(typeof addr === "object" && addr !== null).toBe(true);
      const boundPort =
        typeof addr === "object" && addr !== null ? addr.port : 0;
      expect(boundPort).toBeGreaterThan(0);

      const handle2 = await startServerTransport(
        {
          name: "db-mcp-test-2",
          version: "0.0.0-test",
          transport: "stdio",
          port: boundPort,
          host: "127.0.0.1",
          metricsExport: "prometheus",
          databases: [],
        },
        fakeServer2,
      );

      expect(handle2).toBeUndefined();
      expect(fakeServer2.connect).toHaveBeenCalledTimes(1);

      const res = await fetch(`http://127.0.0.1:${String(boundPort)}/metrics`);
      expect(res.status).toBe(200);
    } finally {
      await handle1?.close();
    }
  });

  it("assertHttpBindIsSafe blocks unauthenticated non-loopback HTTP binds unless opted in", () => {
    const prevAllow = process.env["MCP_ALLOW_INSECURE_NON_LOOPBACK"];
    delete process.env["MCP_ALLOW_INSECURE_NON_LOOPBACK"];
    try {
      expect(() => assertHttpBindIsSafe("127.0.0.1", false)).not.toThrow();
      expect(() => assertHttpBindIsSafe("localhost", false)).not.toThrow();
      expect(() => assertHttpBindIsSafe("0.0.0.0", true)).not.toThrow();
      expect(() => assertHttpBindIsSafe("0.0.0.0", false)).toThrow(/non-loopback/);
      process.env["MCP_ALLOW_INSECURE_NON_LOOPBACK"] = "true";
      expect(() => assertHttpBindIsSafe("0.0.0.0", false)).not.toThrow();
    } finally {
      if (prevAllow === undefined) {
        delete process.env["MCP_ALLOW_INSECURE_NON_LOOPBACK"];
      } else {
        process.env["MCP_ALLOW_INSECURE_NON_LOOPBACK"] = prevAllow;
      }
    }
  });

  it("validates X-Forwarded-Host when trust proxy is enabled", async () => {
    const prev = process.env["ALLOWED_HOSTS"];
    process.env["ALLOWED_HOSTS"] = "db-mcp.internal";
    const app = express();
    app.set("trust proxy", 1);
    try {
      setupHostValidation(createHttpState(app));
    } finally {
      if (prev === undefined) delete process.env["ALLOWED_HOSTS"];
      else process.env["ALLOWED_HOSTS"] = prev;
    }
    app.get("/metrics", (_req, res) => res.status(200).send("ok"));

    await withServer(app, async (baseUrl) => {
      const allowed = await fetch(`${baseUrl}/metrics`, {
        headers: { "X-Forwarded-Host": "db-mcp.internal" },
      });
      expect(allowed.status).toBe(200);

      const rejected = await fetch(`${baseUrl}/metrics`, {
        headers: { "X-Forwarded-Host": "evil.example" },
      });
      expect(rejected.status).toBe(403);

      const malformed = await fetch(`${baseUrl}/metrics`, {
        headers: { "X-Forwarded-Host": "evil.example@db-mcp.internal" },
      });
      expect(malformed.status).toBe(403);
    });
  });

  it("ignores spoofed X-Forwarded-Host from untrusted peers when trustedProxyIps is restricted", async () => {
    const prev = process.env["ALLOWED_HOSTS"];
    process.env["ALLOWED_HOSTS"] = "db-mcp.internal";
    const app = express();
    app.set("trust proxy", ["10.0.0.1"]);
    try {
      setupHostValidation(createHttpState(app, { trustedProxyIps: ["10.0.0.1"] }));
    } finally {
      if (prev === undefined) delete process.env["ALLOWED_HOSTS"];
      else process.env["ALLOWED_HOSTS"] = prev;
    }
    app.get("/metrics", (_req, res) => res.status(200).send("ok"));

    await withServer(app, async (baseUrl) => {
      const addr = new URL(baseUrl);
      const spoofedStatus = await new Promise<number>((resolve, reject) => {
        const req = http.get(
          {
            hostname: "127.0.0.1",
            port: Number(addr.port),
            path: "/metrics",
            headers: {
              Host: "evil.example",
              "X-Forwarded-Host": "localhost",
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
      });
      expect(spoofedStatus).toBe(403);
    });
  });

  it("accepts case-insensitive application/json Content-Type with charset in scope middleware", async () => {
    const app = express();
    app.use(express.json());
    const state = createHttpState(app);
    applyScopeEnforcementMiddleware(state);
    app.post("/mcp", (_req, res) => res.json({ ok: true }));

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "APPLICATION/JSON; charset=utf-8" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(res.status).toBe(200);
    });
  });

  it("enforces read scope on GET /metrics when req.auth is present", async () => {
    const app = express();
    app.use((req, _res, next) => {
      const scopeHeader = req.headers["x-test-scopes"];
      if (typeof scopeHeader === "string") {
        req.auth = {
          sub: "test-user",
          scopes: scopeHeader === "" ? [] : scopeHeader.split(","),
          exp: Math.floor(Date.now() / 1000) + 60,
          iat: Math.floor(Date.now() / 1000),
        };
      }
      next();
    });
    registerPrometheusMetricsEndpoint(
      createHttpState(app, { metricsExport: "prometheus" }),
    );

    await withServer(app, async (baseUrl) => {
      const denied = await fetch(`${baseUrl}/metrics`, {
        headers: { "x-test-scopes": "" },
      });
      expect(denied.status).toBe(403);
      expect(denied.headers.get("www-authenticate")).toContain("insufficient_scope");

      const allowed = await fetch(`${baseUrl}/metrics`, {
        headers: { "x-test-scopes": "read" },
      });
      expect(allowed.status).toBe(200);
    });
  });

  it("uses exact / /* public-path matching in static bearer middleware", async () => {
    const app = express();
    applyAuthMiddleware(createHttpState(app, { authToken: "secret-bearer-token" }));
    app.get("/health", (_req, res) => res.json({ ok: true }));
    app.get("/health/extra", (_req, res) => res.json({ ok: true }));

    await withServer(app, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/health/extra`)).status).toBe(401);
    });
  });

  it("enforces admin scope case-insensitively on SQLITE://audit in HTTP scope middleware", async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = {
        sub: "read-user",
        scopes: ["read"],
        exp: Math.floor(Date.now() / 1000) + 60,
        iat: Math.floor(Date.now() / 1000),
      };
      next();
    });
    applyScopeEnforcementMiddleware(createHttpState(app));
    app.post("/mcp", (_req, res) => res.json({ ok: true }));

    await withServer(app, async (baseUrl) => {
      const denied = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "resources/read",
          params: { uri: "SQLITE://audit" },
        }),
      });
      expect(denied.status).toBe(403);
      expect(denied.headers.get("www-authenticate")).toContain("insufficient_scope");

      const leadingSpaceAudit = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "resources/read",
          params: { uri: " sqlite://audit" },
        }),
      });
      expect(leadingSpaceAudit.status).toBe(403);

      const controlCharAudit = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "resources/read",
          params: { uri: "sqlite://au\tdit" },
        }),
      });
      expect(controlCharAudit.status).toBe(403);

      const extraNonStringUri = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "sqlite_drop_table", uri: 123 },
        }),
      });
      expect(extraNonStringUri.status).toBe(403);

      const nonStringToolName = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: 123 },
        }),
      });
      expect(nonStringToolName.status).toBe(400);
    });
  });

  it("enforces read scope on skills/list, skills/get, and resources/directory/read in HTTP scope middleware", async () => {
    const app = express();
    app.use(express.json());
    let scopes: string[] = [];
    app.use((req, _res, next) => {
      req.auth = {
        sub: "scoped-user",
        scopes,
        exp: Math.floor(Date.now() / 1000) + 60,
        iat: Math.floor(Date.now() / 1000),
      };
      next();
    });
    applyScopeEnforcementMiddleware(createHttpState(app));
    app.post("/mcp", (_req, res) => res.json({ ok: true }));

    await withServer(app, async (baseUrl) => {
      for (const reqBody of [
        { jsonrpc: "2.0", id: 1, method: "skills/list", params: {} },
        { jsonrpc: "2.0", id: 2, method: "skills/get", params: { uri: "skill://sqlite/SKILL.md" } },
        { jsonrpc: "2.0", id: 3, method: "resources/directory/read", params: { uri: "skill://sqlite/" } },
      ]) {
        const denied = await fetch(`${baseUrl}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reqBody),
        });
        expect(denied.status).toBe(403);
      }

      scopes = ["read"];
      const allowed = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "skills/list",
          params: {},
        }),
      });
      expect(allowed.status).toBe(200);
    });
  });

  it("rejects deprecated sse transport with Streamable HTTP guidance", async () => {
    await expect(
      startServerTransport(
        {
          name: "test",
          version: "1.0.0",
          transport: "sse",
          databases: [{ type: "sqlite", connectionString: ":memory:" }],
        },
        {} as McpServer,
      ),
    ).rejects.toThrow("Unsupported transport: sse (use 'http' for Streamable HTTP)");
  });

  it("fails closed when OAuth is enabled on HTTP transport without an explicit audience", async () => {
    await expect(
      startServerTransport(
        {
          name: "db-mcp",
          version: "1.0.0",
          transport: "http",
          port: 0,
          oauth: {
            enabled: true,
            authorizationServerUrl: "https://auth.example.com",
          },
          databases: [{ type: "sqlite", connectionString: ":memory:" }],
        },
        {} as McpServer,
      ),
    ).rejects.toThrow("OAuth audience must be explicitly configured");
  });

  it("deduplicates concurrent HttpTransport.stop() and DbMcpServer.shutdown() calls without ERR_SERVER_NOT_RUNNING", async () => {
    const dbServer = createServer({
      name: "test",
      version: "1.0.0",
      transport: "stdio",
      databases: [],
    });
    await expect(Promise.all([dbServer.shutdown(), dbServer.shutdown()])).resolves.toBeDefined();

    const transport = new HttpTransport({
      port: 0,
      host: "127.0.0.1",
      noAuthEnforcement: true,
      oauth: {
        enabled: false,
        authorizationServerUrl: "",
        audience: "",
      },
    });
    await transport.initialize({} as McpServer);
    await transport.start();
    await expect(Promise.all([transport.stop(), transport.stop()])).resolves.toBeDefined();
  });

  it("rejects wildcard cors.origin in applyAuthMiddleware when auth or noAuthEnforcement is set", () => {
    const badOrigins: (string | boolean | string[])[] = [
      "*",
      true,
      ["https://allowed.example", "*"],
    ];
    for (const origin of badOrigins) {
      const app = express();
      const state = createHttpState(app, {
        authToken: "secret-bearer-token-at-least-32-chars",
        corsOrigins: ["https://allowed.example"],
        cors: { origin },
      });
      expect(() => applyAuthMiddleware(state)).toThrow(/CORS wildcard/);
    }
  });

  it("returns 401 unauthorized before parsing malformed JSON bodies and keeps / public", async () => {
    const transport = new HttpTransport({
      port: 0,
      host: "127.0.0.1",
      stateless: true,
      authToken: "secret-bearer-token-at-least-32-chars",
      oauth: {
        enabled: false,
        authorizationServerUrl: "",
        audience: "",
      },
    });
    await transport.initialize({} as McpServer);
    const app = transport.getApp();
    expect(app).not.toBeNull();
    try {
      await withServer(app!, async (baseUrl) => {
        expect((await fetch(`${baseUrl}/`)).status).toBe(200);
        const malformedUnauth = await fetch(`${baseUrl}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{not-valid-json",
        });
        expect(malformedUnauth.status).toBe(401);
      });
    } finally {
      await transport.stop();
    }
  });

  it("completes remaining DbMcpServer.shutdown() cleanup steps if transportHandle.close() rejects", async () => {
    const dbServer = createServer({
      name: "test",
      version: "1.0.0",
      transport: "stdio",
      databases: [],
    });
    const fakeClose = vi.fn().mockRejectedValue(new Error("close failed"));
    const closeSpy = vi.spyOn(
      (dbServer as unknown as { server: McpServer }).server,
      "close",
    );
    (dbServer as unknown as { transportHandle: { close: () => Promise<void> } }).transportHandle = {
      close: fakeClose,
    };

    await expect(dbServer.shutdown()).rejects.toThrow("close failed");
    expect(fakeClose).toHaveBeenCalledOnce();
    expect(closeSpy).toHaveBeenCalledOnce();
  });
});
