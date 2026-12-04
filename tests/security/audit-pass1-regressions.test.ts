import { describe, it, expect, vi } from "vitest";
import { redactSensitiveKeys } from "../../src/audit/interceptor-helpers.js";
import { applyCommonPragmas } from "../../src/adapters/sqlite-helpers.js";
import { ensureDirectory } from "../../src/audit/backup-storage.js";
import { translateRegexVmError } from "../../src/adapters/sqlite/tools/text/regex-vm-helpers.js";
import { createMigrationPrompt } from "../../src/adapters/sqlite/prompts/query.js";
import { logger } from "../../src/utils/logger/index.js";
import { ConfigurationError, TimeoutError } from "../../src/utils/errors/index.js";
import { isRecord } from "../../src/utils/type-guards.js";

describe("Audit Pass 1 Regressions", () => {
  it("redactSensitiveKeys handles invalid Date, RegExp secret redaction, and shared DAG objects", () => {
    const sharedNode = { label: "shared", value: 42 };
    const cyclicNode: Record<string, unknown> = { name: "root" };
    cyclicNode["self"] = cyclicNode;

    const input = {
      badDate: new Date(Number.NaN),
      goodDate: new Date("2026-11-30T12:00:00.000Z"),
      pattern: /Bearer super-secret-token/i,
      first: sharedNode,
      second: sharedNode,
      cyclic: cyclicNode,
    };

    const sanitized = redactSensitiveKeys(input);
    expect(isRecord(sanitized)).toBe(true);
    if (!isRecord(sanitized)) return;
    expect(sanitized["badDate"]).toBe("Invalid Date");
    expect(sanitized["goodDate"]).toBe("2026-11-30T12:00:00.000Z");
    expect(String(sanitized["pattern"])).not.toContain("super-secret-token");
    expect(sanitized["first"]).toEqual({ label: "shared", value: 42 });
    expect(sanitized["second"]).toEqual({ label: "shared", value: 42 });

    const outCyclic = sanitized["cyclic"];
    expect(isRecord(outCyclic)).toBe(true);
    if (!isRecord(outCyclic)) return;
    expect(outCyclic["self"]).toBe("[Circular]");
  });

  it("applyCommonPragmas validates busyTimeout and cacheSize as safe integers", () => {
    const pragmas: string[] = [];
    const executor = {
      runPragma: (p: string) => {
        pragmas.push(p);
      },
    };

    applyCommonPragmas(executor, { busyTimeout: 5000, cacheSize: -2000 });
    expect(pragmas).toEqual(["busy_timeout = 5000", "cache_size = -2000"]);

    expect(() => applyCommonPragmas(executor, { busyTimeout: -1 })).toThrow(
      ConfigurationError,
    );
    expect(() =>
      applyCommonPragmas(executor, { busyTimeout: Number.NaN }),
    ).toThrow(ConfigurationError);
    expect(() => applyCommonPragmas(executor, { cacheSize: 1.5 })).toThrow(
      ConfigurationError,
    );
  });

  it("ensureDirectory logs warning on non-EEXIST mkdir errors", async () => {
    const warnSpy = vi.spyOn(logger, "warning").mockImplementation(() => {});
    try {
      await ensureDirectory("bad\0snapshot-dir");
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("translateRegexVmError forwards dynamic timeoutMs into TimeoutError", () => {
    try {
      translateRegexVmError(new Error("Script execution timed out."), "a+", 0, 275);
      expect.unreachable("Expected TimeoutError");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(TimeoutError);
      if (err instanceof TimeoutError) {
        expect(err.details).toEqual({ timeoutMs: 275 });
      }
    }
  });

  it("sqlite_migration prompt normalizes reversible='FALSE' case-insensitively", async () => {
    const migrationPrompt = createMigrationPrompt();
    const ctx = { requestId: "test-req", timestamp: new Date() };
    const resultFalse = await migrationPrompt.handler(
      { change: "Add index", reversible: " FALSE " },
      ctx,
    );
    const serializedFalse = JSON.stringify(resultFalse);
    expect(serializedFalse).not.toContain("DOWN migration (rollback)");
    expect(serializedFalse).toContain("No rollback needed");

    const resultTrue = await migrationPrompt.handler(
      { change: "Add index", reversible: "true" },
      ctx,
    );
    expect(JSON.stringify(resultTrue)).toContain("DOWN migration (rollback)");
  });
});
