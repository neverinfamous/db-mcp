/**
 * E2E Tests: OAuth 2.1 Scope Enforcement
 *
 * Verifies that the adapter-level scope enforcement (database-adapter.ts)
 * correctly blocks tool calls when the JWT lacks the required scope.
 *
 * Representative tools per scope level:
 *   read:  sqlite_list_tables      (core group → read scope)
 *   write: sqlite_transaction_begin (transactions group → write scope)
 *   admin: sqlite_integrity_check   (admin group → admin scope)
 *
 * Ports: 3157 (MCP server), ephemeral 127.0.0.1:0 (mock JWKS)
 */

import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { Buffer } from "node:buffer";
import * as jose from "jose";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { startServer, stopServer } from "./helpers.js";

const MCP_PORT = 3157;
let JWKS_PORT = 0;
const ISSUER = "https://auth.example.com/sqlite-scope-test";
const AUDIENCE = "db-mcp-server";

let jwksServer: Server | undefined;
let readToken: string;
let writeToken: string;
let adminToken: string;
let expiredToken: string;

test.describe.configure({ mode: "serial" });

test.describe.serial("OAuth 2.1 Scope Enforcement E2E", () => {
  test.beforeAll(async () => {
    // 1. Generate RS256 keypair
    const keypair = await jose.generateKeyPair("RS256");
    const publicJwk = await jose.exportJWK(keypair.publicKey);
    publicJwk.kid = "scope-test-kid-1";
    publicJwk.use = "sig";
    publicJwk.alg = "RS256";

    // 2. Start mock JWKS HTTP server
    await new Promise<void>((resolve) => {
      jwksServer = createServer((req, res) => {
        try {
          if (req.url === "/jwks") {
            const body = JSON.stringify({ keys: [publicJwk] });
            res.writeHead(200, {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
              "Connection": "close"
            });
            res.end(body);
          } else {
            res.writeHead(404, { "Connection": "close" });
            res.end();
          }
        } catch (e) {
          console.error("JWKS Server error:", e);
        }
      });
      jwksServer.listen(0, "127.0.0.1", () => {
        JWKS_PORT = (jwksServer!.address() as any).port;
        resolve();
      });
    });

    // 3. Generate tokens with varying scopes
    const makeToken = async (scope: string): Promise<string> =>
      await new jose.SignJWT({ scope })
        .setProtectedHeader({ alg: "RS256", kid: "scope-test-kid-1" })
        .setSubject("e2e-scope-test-user")
        .setIssuedAt()
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setExpirationTime("1h")
        .sign(keypair.privateKey);

    readToken = await makeToken("read");
    writeToken = await makeToken("read write");
    adminToken = await makeToken("read write admin");

    // Token that expired 1 hour ago
    expiredToken = await new jose.SignJWT({ scope: "read" })
      .setProtectedHeader({ alg: "RS256", kid: "scope-test-kid-1" })
      .setSubject("e2e-scope-test-user")
      .setIssuedAt()
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(keypair.privateKey);

    // 4. Start db-mcp with OAuth enabled in-process
    await startServer(MCP_PORT, [
      "--tool-filter",
      "+all",
      "--oauth-enabled",
      "--oauth-issuer",
      ISSUER,
      "--oauth-audience",
      AUDIENCE,
      "--oauth-jwks-uri",
      `http://127.0.0.1:${JWKS_PORT}/jwks`,
    ]);
  });

  test.afterAll(async () => {
    await stopServer(MCP_PORT);
    if (jwksServer) {
      await new Promise<void>((resolve) => jwksServer!.close(() => resolve()));
      jwksServer = undefined;
    }
  });

  // ─── Helpers ────────────────────────────────────────────────────────────────

  async function createClient(token: string) {
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${MCP_PORT}/mcp`), {
      requestInit: {
        headers: { Authorization: `Bearer ${token}` }
      }
    });
    const client = new Client(
      { name: "scope-test-client", version: "1.0" },
      { capabilities: {} }
    );
    await client.connect(transport);
    const originalClose = client.close.bind(client);
    client.close = async () => {
      try {
        await transport.terminateSession();
      } catch {
        // Ignore termination errors
      }
      await originalClose();
    };
    return { client, transport };
  }

  // ─── Tests ──────────────────────────────────────────────────────────────────

  test("read token can call read-scoped tools but is blocked from write and admin tools", async () => {
    const { client } = await createClient(readToken);
    try {
      // ✅ ALLOWED: sqlite_list_tables (core group → read scope)
      const listResult = await client.callTool({ name: "sqlite_list_tables", arguments: {} });
      expect(listResult.isError).toBeUndefined();

      // ❌ DENIED: sqlite_write_query (core group → write scope)
      let caughtError;
      try {
        await client.callTool({ name: "sqlite_write_query", arguments: { query: "INSERT INTO test_table (id) VALUES (1)" } });
      } catch (e) {
        caughtError = e;
      }
      expect(caughtError).toBeDefined();
      expect(String(caughtError).toLowerCase()).toMatch(/insufficient[_ ]scope/);

      // ❌ DENIED: sqlite_integrity_check (admin group → admin scope)
      caughtError = undefined;
      try {
        await client.callTool({ name: "sqlite_integrity_check", arguments: {} });
      } catch (e) {
        caughtError = e;
      }
      expect(caughtError).toBeDefined();
      expect(String(caughtError).toLowerCase()).toMatch(/insufficient[_ ]scope/);
    } finally {
      await client.close();
    }
  });

  test("write token can call read and write tools but is blocked from admin tools", async () => {
    const { client } = await createClient(writeToken);
    try {
      // ✅ ALLOWED: read tools
      const listResult = await client.callTool({ name: "sqlite_list_tables", arguments: {} });
      expect(listResult.isError).toBeUndefined();

      // ✅ ALLOWED: write tools (should execute even if syntax is wrong, showing it passed scope check)
      const txResult = await client.callTool({ name: "sqlite_write_query", arguments: { query: "SELECT 1" } });
      expect(txResult.isError).toBeUndefined();

      // ❌ DENIED: admin tools
      let caughtError;
      try {
        await client.callTool({ name: "sqlite_integrity_check", arguments: {} });
      } catch (e) {
        caughtError = e;
      }
      expect(caughtError).toBeDefined();
      expect(String(caughtError).toLowerCase()).toMatch(/insufficient[_ ]scope/);
    } finally {
      await client.close();
    }
  });

  test("admin token can call admin-scoped tools", async () => {
    const { client } = await createClient(adminToken);
    try {
      // ✅ ALLOWED: admin tools
      const result = await client.callTool({ name: "sqlite_integrity_check", arguments: {} });
      expect(result.isError).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  test("read token is blocked from core write tools", async () => {
    const { client } = await createClient(readToken);
    try {
      let caughtError;
      try {
        await client.callTool({ name: "sqlite_create_table", arguments: { tableName: "test", columns: [] } });
      } catch (e) {
        caughtError = e;
      }
      expect(caughtError).toBeDefined();
      expect(String(caughtError).toLowerCase()).toMatch(/insufficient[_ ]scope/);
    } finally {
      await client.close();
    }
  });

  test("write token is blocked from core destructive tools but allowed core write tools", async () => {
    const { client } = await createClient(writeToken);
    try {
      // ✅ ALLOWED: write tool
      const createResult = await client.callTool({ name: "sqlite_create_table", arguments: { tableName: "test_write", columns: [{ name: "id", type: "INTEGER" }], ifNotExists: true } });
      expect(createResult.isError).toBeUndefined();

      // ❌ DENIED: destructive tool (admin scope)
      let caughtError;
      try {
        await client.callTool({ name: "sqlite_drop_table", arguments: { tableName: "test_write" } });
      } catch (e) {
        caughtError = e;
      }
      expect(caughtError).toBeDefined();
      expect(String(caughtError).toLowerCase()).toMatch(/insufficient[_ ]scope/);
    } finally {
      await client.close();
    }
  });

  test("expired or invalid tokens are rejected at connection time", async () => {
    // We expect `client.connect(transport)` to fail because the /mcp endpoint will return HTTP 401
    let connectError;
    try {
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${MCP_PORT}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${expiredToken}` } }
      });
      const client = new Client({ name: "test", version: "1.0" }, { capabilities: {} });
      await client.connect(transport);
    } catch (e) {
      connectError = e;
    }
    expect(connectError).toBeDefined();
    expect(String(connectError)).toContain("invalid_token"); // HTTP error
  });
});
