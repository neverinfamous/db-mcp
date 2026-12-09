/**
 * Security Regression Tests: Pass 157 Security Audit (`B-M1`, `A-M1`, `A-L1`, `A-L2`)
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import express from "express";
import type { Request, Response } from "express";
import { CodeModeSandbox } from "../../src/codemode/sandbox.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { redactString } from "../../src/utils/redaction.js";
import { sanitizeErrorMessage } from "../../src/utils/errors/format.js";
import {
  sanitizeWhereClause,
  UnsafeWhereClauseError,
} from "../../src/utils/where-clause.js";
import { setupRateLimiting } from "../../src/transports/http/middleware.js";
import type { HttpTransportState } from "../../src/transports/http/types.js";

describe("Security Audit Pass 157 Regressions", () => {
  const originalRateLimitMax = process.env["MCP_RATE_LIMIT_MAX"];

  afterEach(() => {
    if (originalRateLimitMax === undefined) {
      delete process.env["MCP_RATE_LIMIT_MAX"];
    } else {
      process.env["MCP_RATE_LIMIT_MAX"] = originalRateLimitMax;
    }
    vi.restoreAllMocks();
  });

  describe("B-M1: Code Mode isolate pre-sanitization truncation & redaction", () => {
    it("does not leak unredacted secrets in oversized isolate truncation previews", async () => {
      const sandbox = CodeModeSandbox.create({ timeoutMs: 5000 });
      const security = new CodeModeSecurityManager();
      try {
        const res1 = await sandbox.execute(
          `return { password: "super_secret_password_" + "a".repeat(10_500_000) };`,
          {},
        );
        expect(res1.success).toBe(true);
        const sanitized1 = security.sanitizeResult(res1.result) as Record<
          string,
          unknown
        >;
        expect(sanitized1["_truncated"]).toBe(true);
        expect(sanitized1["preview"]).toBe(
          "[Truncated: result exceeded maximum size before host sanitization]",
        );
        expect(JSON.stringify(sanitized1)).not.toContain("super_secret_password_");

        const res2 = await sandbox.execute(
          `return { credentials: ["db_user:super_secret_pass_123"], pad: "a".repeat(10_500_000) };`,
          {},
        );
        expect(res2.success).toBe(true);
        const sanitized2 = security.sanitizeResult(res2.result) as Record<
          string,
          unknown
        >;
        expect(sanitized2["_truncated"]).toBe(true);
        expect(JSON.stringify(sanitized2)).not.toContain("super_secret_pass_123");
      } finally {
        sandbox.dispose();
      }
    });

    it("redacts truncated unclosed quoted secret values in redactString and sanitizeErrorMessage", () => {
      const truncated = '{"password":"super_secret_truncated_value';
      const out = redactString(truncated);
      expect(out).not.toContain("super_secret_truncated_value");
      expect(out).toContain("[REDACTED]");

      const errOut = sanitizeErrorMessage("password='my-secret-value");
      expect(errOut).not.toContain("my-secret-value");
      expect(errOut).toContain("<redacted_credential>");

      const multilineRedact = redactString('password="my_multiline_secret\nmore context');
      expect(multilineRedact).not.toContain("my_multiline_secret");
      expect(multilineRedact).toContain("[REDACTED]");
      expect(multilineRedact).toContain("\nmore context");

      const multilineErr = sanitizeErrorMessage("password='my_multiline_secret\nmore context");
      expect(multilineErr).not.toContain("my_multiline_secret");
      expect(multilineErr).toContain("<redacted_credential>");
      expect(multilineErr).toContain("\nmore context");
    });
  });

  describe("A-M1: Quoted-identifier function calls in sanitizeWhereClause", () => {
    it("blocks double-quoted, bracketed, and backticked blind-oracle and unsafe function calls", () => {
      const attacks = [
        '"unicode"("substr"(secret_col, 1, 1)) > 64',
        "[iif](1=1, 1, 0) = 1",
        "`coalesce`(secret_col, 'x') = 'x'",
        '"load_extension"(\'/tmp/evil.so\') = 1',
        '"substr" (secret_col, 1, 1) = \'a\'',
        '"" "" || "hex"(secret_col) = \'41\'',
      ];
      for (const clause of attacks) {
        expect(
          () => sanitizeWhereClause(clause),
          `Expected rejection for: ${clause}`,
        ).toThrow(UnsafeWhereClauseError);
      }
    });

    it("preserves legitimate quoted column names not followed by parenthesis", () => {
      expect(sanitizeWhereClause('"substr" = \'ok\'')).toBe('"substr" = \'ok\'');
      expect(sanitizeWhereClause("[length] > 10")).toBe("[length] > 10");
      expect(sanitizeWhereClause("`format` = 'json'")).toBe("`format` = 'json'");
      expect(sanitizeWhereClause("note = '\"substr\"(1)'")).toBe(
        "note = '\"substr\"(1)'",
      );
    });
  });

  describe("A-L1: Simple CASE <expr> WHEN in sanitizeWhereClause", () => {
    it("blocks simple CASE expr WHEN forms while allowing quoted/literal 'case'", () => {
      expect(() =>
        sanitizeWhereClause("CASE secret_col WHEN 'admin' THEN 1 ELSE 0 END = 1"),
      ).toThrow(UnsafeWhereClauseError);
      expect(() =>
        sanitizeWhereClause("CASE (id = 1) WHEN 1 THEN 1 ELSE 0 END = 1"),
      ).toThrow(UnsafeWhereClauseError);

      expect(sanitizeWhereClause("status = 'case'")).toBe("status = 'case'");
      expect(sanitizeWhereClause('"case" = 1')).toBe('"case" = 1');
    });
  });

  describe("A-L2: Rate-limit /metrics skip gating", () => {
    function createLimiterMiddleware(metricsExport?: "prometheus" | "none") {
      const middlewares: Array<
        (req: Request, res: Response, next: () => void) => Promise<void> | void
      > = [];
      const app = {
        use: vi.fn((...args: unknown[]) => {
          const fn = args[args.length - 1];
          if (typeof fn === "function") {
            middlewares.push(
              fn as (
                req: Request,
                res: Response,
                next: () => void,
              ) => Promise<void> | void,
            );
          }
        }),
        disable: vi.fn(),
      } as unknown as express.Express;

      const state = {
        app,
        config: {
          corsOrigins: ["*"],
          trustProxy: false,
          enableHSTS: false,
          port: 3000,
          oauth: { enabled: false },
          ...(metricsExport !== undefined ? { metricsExport } : {}),
        },
        rateLimitMap: new Map(),
      } as unknown as HttpTransportState;

      setupRateLimiting(state);
      const mw = middlewares[0];
      if (!mw) throw new Error("Expected rate limiter middleware");
      return mw;
    }

    function createReqRes(path: string) {
      const req = {
        headers: {},
        method: "GET",
        path,
        ip: "127.0.0.1",
        socket: { remoteAddress: "127.0.0.1" },
        app: { get: () => false },
      } as unknown as Request;
      const res = {
        setHeader: vi.fn().mockReturnThis(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        end: vi.fn().mockReturnThis(),
      } as unknown as Response & {
        status: ReturnType<typeof vi.fn>;
        json: ReturnType<typeof vi.fn>;
      };
      return { req, res };
    }

    it("rate-limits GET /metrics when prometheus metrics are disabled", async () => {
      process.env["MCP_RATE_LIMIT_MAX"] = "1";
      const mw = createLimiterMiddleware("none");

      const first = createReqRes("/metrics");
      const next1 = vi.fn();
      await mw(first.req, first.res, next1);
      expect(next1).toHaveBeenCalledTimes(1);

      const second = createReqRes("/metrics");
      const next2 = vi.fn();
      await mw(second.req, second.res, next2);
      expect(next2).not.toHaveBeenCalled();
      expect(second.res.status).toHaveBeenCalledWith(429);
    });

    it("skips rate-limit on GET /metrics when prometheus metrics are enabled", async () => {
      process.env["MCP_RATE_LIMIT_MAX"] = "1";
      const mw = createLimiterMiddleware("prometheus");

      for (let i = 0; i < 3; i++) {
        const { req, res } = createReqRes("/metrics");
        const next = vi.fn();
        await mw(req, res, next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(res.status).not.toHaveBeenCalledWith(429);
      }
    });
  });
});
