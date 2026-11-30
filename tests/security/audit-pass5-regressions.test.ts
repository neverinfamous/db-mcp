import { describe, it, expect, vi } from "vitest";
import { CodeModeSandbox } from "../../src/codemode/sandbox.js";
import { redactObject } from "../../src/utils/redaction.js";
import { sanitizePromptInjection } from "../../src/utils/security-utils.js";

describe("Audit Pass 5 Regressions", () => {
  it("B5-H1: rejects array and object DAG-bomb RPC arguments quickly with QuotaExceededError inside isolate", async () => {
    const sb = CodeModeSandbox.create();
    const pingFn = vi.fn().mockResolvedValue({ ok: true });
    try {
      const dagRes = await sb.execute(
        `
        let a = { k: "x" };
        for (let i = 0; i < 30; i++) a = [a, a];
        return await sqlite.core.ping(a);
        `,
        { core: { ping: pingFn } },
      );
      expect(dagRes.success).toBe(false);
      expect(dagRes.error).toContain("QuotaExceededError");

      const objDagRes = await sb.execute(
        `
        let o = { k: "x" };
        for (let i = 0; i < 30; i++) o = { l: o, r: o };
        return await sqlite.core.ping(o);
        `,
        { core: { ping: pingFn } },
      );
      expect(objDagRes.success).toBe(false);
      expect(objDagRes.error).toContain("QuotaExceededError");

      expect(pingFn).not.toHaveBeenCalled();
    } finally {
      sb.dispose();
    }
  });

  it("B5-H1: bounds host redactObject and sanitizePromptInjection traversal against 4-ary DAG bombs", () => {
    let dag: unknown = { token: "super-secret" };
    for (let i = 0; i < 15; i++) {
      dag = [dag, dag, dag, dag];
    }

    const startRedact = performance.now();
    const redacted = redactObject(dag);
    expect(performance.now() - startRedact).toBeLessThan(1000);
    expect(JSON.stringify(redacted)).toContain("[REDACTED_BUDGET]");

    const startSanitize = performance.now();
    const sanitized = sanitizePromptInjection(dag);
    expect(performance.now() - startSanitize).toBeLessThan(1000);
    expect(JSON.stringify(sanitized)).toContain("[TRUNCATED_BUDGET]");
  });

  it("B5-M1: shadows Error.prototype.name with own name on thrown isolate Errors", async () => {
    const sb = CodeModeSandbox.create();
    try {
      const res = await sb.execute(
        `
        Error.prototype.name = "A".repeat(5000000);
        throw new Error("boom");
        `,
        {},
      );
      expect(res.success).toBe(false);
      expect(res.error).toBe("boom");
    } finally {
      sb.dispose();
    }
  });

  it("B5-L1: uses captured __ivmError in result serialization replacer when global Error is nulled", async () => {
    const sb = CodeModeSandbox.create();
    try {
      const res = await sb.execute(
        `
        Error = null;
        return { ok: true };
        `,
        {},
      );
      expect(res.success).toBe(true);
      expect(res.result).toEqual({ ok: true });
    } finally {
      sb.dispose();
    }
  });
});
