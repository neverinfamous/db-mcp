import { describe, it, expect, afterEach } from "vitest";
import * as dns from "node:dns/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { createSsrfSafeFetch } from "../../src/auth/jwks-ssrf-guard.js";

describe("jwks-ssrf-guard hostname lookup (Node autoSelectFamily compatibility)", () => {
  let server: http.Server | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => {
        server?.close(() => resolve());
      });
      server = null;
    }
  });

  it("fetches http://localhost:<port> using DNS-pinned lookup without ERR_INVALID_IP_ADDRESS", async () => {
    const resolved = await dns.lookup("localhost");
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [{ kty: "RSA", kid: "test-1" }] }));
    });

    await new Promise<void>((resolve) => {
      server?.listen(0, resolved.address, () => resolve());
    });

    const address = server.address() as AddressInfo;
    const safeFetch = createSsrfSafeFetch({ allowLoopback: true });
    const response = await safeFetch(
      `http://localhost:${String(address.port)}/.well-known/jwks.json`,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { keys: { kid: string }[] };
    expect(body.keys[0]?.kid).toBe("test-1");
  });

  it("supports dual-stack autoSelectFamily fallback via { all: true } when ::1 fails and 127.0.0.1 succeeds", async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [{ kty: "RSA", kid: "v4-fallback" }] }));
    });

    await new Promise<void>((resolve) => {
      server?.listen(0, "127.0.0.1", () => resolve());
    });

    const address = server.address() as AddressInfo;
    const safeFetch = createSsrfSafeFetch({ allowLoopback: true });
    const response = await safeFetch(
      `http://localhost:${String(address.port)}/.well-known/jwks.json`,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { keys: { kid: string }[] };
    expect(body.keys[0]?.kid).toBe("v4-fallback");
  });
});
