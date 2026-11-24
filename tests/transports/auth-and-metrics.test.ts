/**
 * HTTP Bearer Auth, Host Validation, Rate Limit & Stdio /metrics Tests
 */

import { describe, it, expect, vi } from "vitest";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { applyAuthMiddleware } from "../../src/transports/http/oauth.js";
import {
  setupHostValidation,
  setupRateLimiting,
} from "../../src/transports/http/middleware.js";
import type { HttpTransportState } from "../../src/transports/http/types.js";
import { startServerTransport } from "../../src/server/transports.js";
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
      setupRateLimiting(createHttpState(app));
    } finally {
      if (prevMax === undefined) delete process.env["MCP_RATE_LIMIT_MAX"];
      else process.env["MCP_RATE_LIMIT_MAX"] = prevMax;
      if (prevNodeEnv === undefined) delete process.env["NODE_ENV"];
      else process.env["NODE_ENV"] = prevNodeEnv;
    }
    app.get("/health", (_req, res) => res.json({ ok: true }));
    app.get("/metrics", (_req, res) => res.send("ok"));
    app.get("/limited", (_req, res) => res.json({ ok: true }));

    await withServer(app, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/metrics`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/metrics`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/limited`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/limited`)).status).toBe(429);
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
      expect(metricsRes.headers.get("x-powered-by")).toBeNull();

      const notFoundRes = await fetch(`http://127.0.0.1:${String(port)}/unknown`);
      expect(notFoundRes.status).toBe(404);

      const forbiddenStatus = await new Promise<number>((resolve, reject) => {
        const req = http.get(
          {
            hostname: "127.0.0.1",
            port,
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
      expect(forbiddenStatus).toBe(403);

      await vi.waitFor(() => {
        expect(metrics.getHttpErrorSnapshot().get(404) ?? 0).toBeGreaterThanOrEqual(
          before404 + 1,
        );
        expect(metrics.getHttpErrorSnapshot().get(403) ?? 0).toBeGreaterThanOrEqual(
          before403 + 1,
        );
      });
    } finally {
      await handle?.close();
    }
  });
});
