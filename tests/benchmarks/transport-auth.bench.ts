/**
 * db-mcp - HTTP Transport & Auth Middleware Performance Benchmarks
 *
 * Measures request pipeline overhead, real Code Mode / OAuth rate limiting,
 * scope authorization, and OAuth error handling.
 *
 * Run: pnpm run bench
 */

import { test, beforeAll } from "vitest";
import { extractBearerToken } from "../../src/auth/middleware/index.js";
import {
  TokenMissingError,
  InvalidTokenError,
  InsufficientScopeError,
  isOAuthError,
  getWWWAuthenticateHeader,
} from "../../src/auth/errors.js";
import {
  hasAdminScope,
  hasWriteScope,
  hasReadScope,
  scopeGrantsToolAccess,
  scopesGrantToolAccess,
  isValidScope,
  getRequiredScopeForTool,
  getAccessibleTools,
} from "../../src/auth/scopes/index.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { logger } from "../../src/utils/logger/index.js";

beforeAll(() => {
  logger.setLevel("emergency");
  return () => {
    logger.setLevel("info");
  };
});

const validScopes = ["read", "write", "admin", "db:mydb", "table:mydb:users"];

// ---------------------------------------------------------------------------
// 1. Token Extraction
// ---------------------------------------------------------------------------
test("Token Extraction", async ({ bench }) => {
  const validHeader =
    "Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiYXVkIjoiZGItbWNwLWNsaWVudCIsImlzcyI6Imh0dHA6Ly9sb2NhbGhvc3Q6ODA4MC9yZWFsbXMvZGItbWNwIiwic2NvcGUiOiJyZWFkIHdyaXRlIGFkbWluIn0.signature";

  await bench.compare(
    bench("extractBearerToken(valid)", () => {
      extractBearerToken(validHeader);
    }),
    bench("extractBearerToken(undefined)", () => {
      extractBearerToken(undefined);
    }),
    bench("extractBearerToken(Basic — malformed)", () => {
      extractBearerToken("Basic dXNlcjpwYXNz");
    }),
    { iterations: 10000, warmupIterations: 100, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 2. Scope Checking
// ---------------------------------------------------------------------------
test("Scope Checking", async ({ bench }) => {
  await bench.compare(
    bench("hasReadScope()", () => {
      hasReadScope(validScopes);
    }),
    bench("hasWriteScope()", () => {
      hasWriteScope(validScopes);
    }),
    bench("hasAdminScope()", () => {
      hasAdminScope(validScopes);
    }),
    bench('scopeGrantsToolAccess("admin", "read_query")', () => {
      scopeGrantsToolAccess("admin", "read_query");
    }),
    bench("scopesGrantToolAccess(5 scopes, tool)", () => {
      scopesGrantToolAccess(validScopes, "read_query");
    }),
    bench("isValidScope() x5 patterns", () => {
      isValidScope("read");
      isValidScope("write");
      isValidScope("admin");
      isValidScope("db:mydb");
      isValidScope("table:mydb:users");
    }),
    bench("getRequiredScopeForTool() x3", () => {
      getRequiredScopeForTool("read_query");
      getRequiredScopeForTool("write_query");
      getRequiredScopeForTool("vacuum_database");
    }),
    bench("getAccessibleTools(admin scopes)", () => {
      getAccessibleTools(["admin"]);
    }),
    { iterations: 1000, warmupIterations: 10, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 3. Error Construction & Formatting
// ---------------------------------------------------------------------------
test("Error Construction & Formatting", async ({ bench }) => {
  const errors = [
    new TokenMissingError(),
    new InvalidTokenError("Token expired"),
    new InsufficientScopeError(["admin"]),
    new Error("Generic error"),
  ];

  await bench.compare(
    bench("TokenMissingError creation", () => {
      void new TokenMissingError();
    }),
    bench("InvalidTokenError creation", () => {
      void new InvalidTokenError("Token expired");
    }),
    bench("InsufficientScopeError creation", () => {
      void new InsufficientScopeError(["admin"], ["read"]);
    }),
    bench("isOAuthError() x4 error types", () => {
      for (const err of errors) isOAuthError(err);
    }),
    bench("getWWWAuthenticateHeader()", () => {
      for (const err of errors) {
        if (isOAuthError(err)) {
          getWWWAuthenticateHeader(err);
        }
      }
    }),
    { iterations: 5000, warmupIterations: 50, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 4. Rate Limiting & Concurrent Multi-Scope Checks (Real)
// ---------------------------------------------------------------------------
test("Rate Limiting & Multi-Scope Evaluation", async ({ bench }) => {
  const secManager = new CodeModeSecurityManager({
    maxExecutionsPerMinute: 1_000_000,
  });
  if (!(await secManager.checkRateLimit("192.168.1.1"))) {
    throw new Error("Pre-flight rate limit check failed");
  }
  let idx = 0;

  await bench.compare(
    bench("CodeModeSecurityManager.checkRateLimit (single client)", async () => {
      const allowed = await secManager.checkRateLimit("192.168.1.1");
      if (!allowed) throw new Error("Unexpected rate limit denial");
    }),
    bench("CodeModeSecurityManager.checkRateLimit (100 clients rotation)", async () => {
      idx = (idx + 1) % 100;
      const allowed = await secManager.checkRateLimit(`192.168.1.${String(idx)}`);
      if (!allowed) throw new Error("Unexpected rate limit denial");
    }),
    bench("getRateLimitRemaining() lookup", async () => {
      await secManager.getRateLimitRemaining("192.168.1.1");
    }),
    { iterations: 2000, warmupIterations: 50, time: 100, warmupTime: 20 },
  );
});
