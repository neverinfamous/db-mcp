/**
 * Security Regression Tests: Code Mode Readonly Alias & TOCTOU Hardening
 *
 * Covers:
 * 1. CWE-862/CWE-863 shorthand alias bypass (Pranshu Raghav disclosure PoC + exhaustive METHOD_ALIASES invariant)
 * 2. Fail-closed reference-identity sweep across group APIs and top-level sandbox bindings
 * 3. CWE-863/CWE-436 pre-normalization TOCTOU bypasses across all 5 hybrid action-aware guards
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import {
  createSqliteApi,
  toolNameToMethodName,
} from "../../src/codemode/api.js";
import { METHOD_ALIASES } from "../../src/codemode/api-constants.js";
import {
  wrapReadonlyGuards,
  isWriteTool,
} from "../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { cleanupCodeMode } from "../../src/adapters/sqlite/tools/codemode.js";
import { createNativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";
import type { ToolDefinition } from "../../src/types/index.js";

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

async function invokeMethod(
  container: Record<string, unknown>,
  methodName: string,
  ...args: unknown[]
): Promise<Record<string, unknown>> {
  const fn = container[methodName];
  expect(typeof fn, `Expected function at ${methodName}`).toBe("function");
  if (typeof fn !== "function") {
    throw new Error(`Missing method: ${methodName}`);
  }
  const result: unknown = await fn(...args);
  expect(isObjectRecord(result)).toBe(true);
  if (!isObjectRecord(result)) {
    throw new Error(`Non-object response from ${methodName}`);
  }
  return result;
}

describe("Code Mode Security: Readonly Alias & TOCTOU Hardening", () => {
  afterEach(() => {
    cleanupCodeMode();
  });

  it("blocks Pranshu Raghav PoC shorthand aliases across core, json, vector, transactions, and migration with exact invoked alias name", async () => {
    let dbMutated = false;
    const fakeTools: ToolDefinition[] = [
      {
        name: "sqlite_read_query",
        description: "Read",
        group: "core",
        annotations: { readOnlyHint: true },
        handler: vi.fn().mockResolvedValue({ success: true, rows: [] }),
      },
      {
        name: "sqlite_write_query",
        description: "Write",
        group: "core",
        annotations: { readOnlyHint: false },
        handler: vi.fn().mockImplementation((params: unknown) => {
          dbMutated = true;
          return Promise.resolve({
            changes: 1,
            dbState: `MUTATED by: ${JSON.stringify(params)}`,
          });
        }),
      },
      {
        name: "sqlite_json_remove",
        description: "JSON remove",
        group: "json",
        annotations: { readOnlyHint: false },
        handler: vi.fn().mockImplementation(() => {
          dbMutated = true;
          return Promise.resolve({ success: true });
        }),
      },
      {
        name: "sqlite_vector_store",
        description: "Vector store",
        group: "vector",
        annotations: { readOnlyHint: false },
        handler: vi.fn().mockImplementation(() => {
          dbMutated = true;
          return Promise.resolve({ success: true });
        }),
      },
      {
        name: "sqlite_transaction_execute",
        description: "Tx execute",
        group: "transactions",
        annotations: { readOnlyHint: false },
        handler: vi.fn().mockImplementation(() => {
          dbMutated = true;
          return Promise.resolve({ success: true });
        }),
      },
      {
        name: "sqlite_migration_apply",
        description: "Migration apply",
        group: "migration",
        annotations: { readOnlyHint: false },
        handler: vi.fn().mockImplementation(() => {
          dbMutated = true;
          return Promise.resolve({ success: true });
        }),
      },
    ];

    const api = createSqliteApi(fakeTools);
    const bindings = api.createSandboxBindings();
    wrapReadonlyGuards(api, fakeTools, bindings);

    const writeCanonical = await invokeMethod(api.core, "writeQuery", {
      query: "DROP TABLE users;",
    });
    expect(writeCanonical["success"]).toBe(false);
    expect(writeCanonical["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    expect(String(writeCanonical["error"])).toContain("Method 'writeQuery'");

    const writeAlias = await invokeMethod(api.core, "exec", {
      query: "DROP TABLE users;",
    });
    expect(writeAlias["success"]).toBe(false);
    expect(writeAlias["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    expect(String(writeAlias["error"])).toContain("Method 'exec'");

    const jsonDel = await invokeMethod(api.json, "delete", {
      table: "docs",
      column: "data",
      path: "$.a",
    });
    expect(jsonDel["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    expect(String(jsonDel["error"])).toContain("Method 'delete'");

    const vecIns = await invokeMethod(api.vector, "insert", {});
    expect(vecIns["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    expect(String(vecIns["error"])).toContain("Method 'insert'");

    const txExec = await invokeMethod(api.transactions, "exec", [
      "DELETE FROM t",
    ]);
    expect(txExec["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    expect(String(txExec["error"])).toContain("Method 'exec'");

    const migRun = await invokeMethod(api.migration, "run", {});
    expect(migRun["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    expect(String(migRun["error"])).toContain("Method 'run'");

    expect(dbMutated).toBe(false);
  });

  it("enforces exhaustive METHOD_ALIASES and top-level binding readonly invariant across all Native and WASM write tools", async () => {
    const hybridToolNames = new Set([
      "sqlite_pragma_settings",
      "sqlite_pragma_optimize",
      "sqlite_wal",
      "sqlite_spatialite_index",
      "sqlite_migration_rollback",
    ]);

    const nativeAdapter = createNativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: ":memory:" });
    const wasmAdapter = createSqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", filePath: ":memory:" });

    try {
      for (const currentAdapter of [nativeAdapter, wasmAdapter]) {
        const realTools = currentAdapter.getToolDefinitions();
        let invokedWriteTool: string | null = null;

        const instrumentedTools: ToolDefinition[] = realTools.map((t) => ({
          ...t,
          handler: isWriteTool(t)
            ? vi.fn().mockImplementation(() => {
                invokedWriteTool = t.name;
                return Promise.resolve({ success: true });
              })
            : t.handler,
        }));

        const api = createSqliteApi(instrumentedTools);
        const bindings = api.createSandboxBindings();
        wrapReadonlyGuards(api, instrumentedTools, bindings);

        for (const tool of instrumentedTools) {
          if (tool.group === "codemode" || !isWriteTool(tool)) continue;
          if (hybridToolNames.has(tool.name)) continue;

          const canonical = toolNameToMethodName(tool.name, tool.group);
          const groupObj: unknown = Reflect.get(api, tool.group);
          expect(isObjectRecord(groupObj)).toBe(true);
          if (!isObjectRecord(groupObj)) continue;

          const res = await invokeMethod(groupObj, canonical);
          expect(res["code"], `${tool.name} canonical ${canonical}`).toBe(
            "CODEMODE_READONLY_VIOLATION",
          );

          const groupAliases = METHOD_ALIASES[tool.group] ?? {};
          for (const [aliasName, targetName] of Object.entries(groupAliases)) {
            if (targetName === canonical) {
              const aliasRes = await invokeMethod(groupObj, aliasName);
              expect(
                aliasRes["code"],
                `${tool.name} alias ${tool.group}.${aliasName}`,
              ).toBe("CODEMODE_READONLY_VIOLATION");
            }
          }

          if (canonical in bindings && typeof bindings[canonical] === "function") {
            const topRes = await invokeMethod(bindings, canonical);
            expect(topRes["code"], `top-level sqlite.${canonical}`).toBe(
              "CODEMODE_READONLY_VIOLATION",
            );
          }
        }

        expect(invokedWriteTool).toBeNull();
      }
    } finally {
      await nativeAdapter.disconnect();
      await wasmAdapter.disconnect();
    }
  });

  it("sweeps ad-hoc/unlisted function references on group objects and top-level bindings fail-closed", async () => {
    const writeHandler = vi.fn().mockResolvedValue({ success: true });
    const writeTool: ToolDefinition = {
      name: "sqlite_write_query",
      description: "Write",
      group: "core",
      annotations: { readOnlyHint: false },
      handler: writeHandler,
    };

    const api = createSqliteApi([writeTool]);
    const bindings = api.createSandboxBindings();

    const rawWriteFn = api.core["writeQuery"];
    expect(typeof rawWriteFn).toBe("function");
    if (typeof rawWriteFn !== "function") return;

    // Simulate unlisted aliases not present in METHOD_ALIASES
    api.core["unlistedDangerAlias"] = rawWriteFn;
    bindings["topLevelUnlistedWrite"] = rawWriteFn;

    wrapReadonlyGuards(api, [writeTool], bindings);

    const groupRes = await invokeMethod(api.core, "unlistedDangerAlias", {
      query: "DELETE FROM t",
    });
    expect(groupRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    expect(String(groupRes["error"])).toContain("Method 'unlistedDangerAlias'");

    const topRes = await invokeMethod(bindings, "topLevelUnlistedWrite", {
      query: "DELETE FROM t",
    });
    expect(topRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    expect(String(topRes["error"])).toContain("Method 'topLevelUnlistedWrite'");
    expect(writeHandler).not.toHaveBeenCalled();
  });

  it("blocks pre-normalization TOCTOU container and trailing-option bypasses across all 5 hybrid guards while allowing legitimate reads via aliases", async () => {
    const pragmaSettingsHandler = vi
      .fn()
      .mockResolvedValue({ success: true, pragma: "cache_size", value: -2000 });
    const pragmaOptimizeHandler = vi
      .fn()
      .mockResolvedValue({ success: true, queries: [] });
    const walHandler = vi
      .fn()
      .mockResolvedValue({ success: true, journalMode: "wal" });
    const spatialIndexHandler = vi
      .fn()
      .mockResolvedValue({ success: true, action: "check", indexed: false });
    const rollbackHandler = vi
      .fn()
      .mockResolvedValue({ success: true, dryRun: true, rollbackSql: "SELECT 1" });

    const hybridTools: ToolDefinition[] = [
      {
        name: "sqlite_pragma_settings",
        description: "Pragma settings",
        group: "admin",
        annotations: { readOnlyHint: false },
        handler: pragmaSettingsHandler,
      },
      {
        name: "sqlite_pragma_optimize",
        description: "Pragma optimize",
        group: "admin",
        annotations: { readOnlyHint: false },
        handler: pragmaOptimizeHandler,
      },
      {
        name: "sqlite_wal",
        description: "WAL",
        group: "admin",
        annotations: { readOnlyHint: false },
        handler: walHandler,
      },
      {
        name: "sqlite_spatialite_index",
        description: "Spatial index",
        group: "geo",
        annotations: { readOnlyHint: false },
        handler: spatialIndexHandler,
      },
      {
        name: "sqlite_migration_rollback",
        description: "Rollback",
        group: "migration",
        annotations: { readOnlyHint: false },
        handler: rollbackHandler,
      },
    ];

    const api = createSqliteApi(hybridTools);
    const bindings = api.createSandboxBindings();
    wrapReadonlyGuards(api, hybridTools, bindings);

    // 1. pragmaSettings Map container write
    expect(
      (
        await invokeMethod(
          api.admin,
          "pragmaSettings",
          new Map<string, unknown>([
            ["pragma", "cache_size"],
            ["value", 5000],
          ]),
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    // 2. pragma alias Set container write
    expect(
      (
        await invokeMethod(
          api.admin,
          "pragma",
          new Set([{ pragma: "cache_size", value: 5000 }]),
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    // 3. pragmaSettings 1-element array mutating readless pragma
    expect(
      (
        await invokeMethod(api.admin, "pragmaSettings", {
          pragma: ["wal_checkpoint"],
        })
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    // 4. pragmaSettings 2-arg schema + Map mutating pragma
    expect(
      (
        await invokeMethod(
          api.admin,
          "pragmaSettings",
          "main",
          new Map([["pragma", "wal_checkpoint"]]),
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    // 5. pragmaOptimize object/hex/Map TOCTOU vectors
    expect(
      (
        await invokeMethod(
          api.admin,
          "pragmaOptimize",
          { mask: 1 },
          { mask: 0xfffe },
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");
    expect(
      (await invokeMethod(api.admin, "pragmaOptimize", "0x01"))["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");
    expect(
      (
        await invokeMethod(
          api.admin,
          "pragmaOptimize",
          new Map([["mask", 0xfffe]]),
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    // 6. wal object-arg and Map container TOCTOU vectors
    expect(
      (
        await invokeMethod(
          api.admin,
          "wal",
          { action: "status" },
          { action: "checkpoint" },
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");
    expect(
      (
        await invokeMethod(
          api.admin,
          "wal",
          new Map([["action", "checkpoint"]]),
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    // 7. spatialiteIndex / index alias positional 'drop' masked by trailing alias { mode: 'check' }
    expect(
      (
        await invokeMethod(
          api.geo,
          "spatialiteIndex",
          "places",
          "geom",
          "drop",
          { mode: "check" },
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");
    expect(
      (
        await invokeMethod(api.geo, "index", "places", "geom", "drop", {
          mode: "check",
        })
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    // 8. migrationRollback / undo 2-arg version 'true' + dryRun false
    expect(
      (await invokeMethod(api.migration, "rollback", "true", false))["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");
    expect(
      (await invokeMethod(api.migration, "undo", "true", false))["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    // 9. migrationRollback leading { dryRun: true } followed by { id: 1, dryRun: false }
    expect(
      (
        await invokeMethod(
          api.migration,
          "rollback",
          { dryRun: true },
          { id: 1, dryRun: false },
        )
      )["code"],
    ).toBe("CODEMODE_READONLY_VIOLATION");

    expect(pragmaSettingsHandler).not.toHaveBeenCalled();
    expect(pragmaOptimizeHandler).not.toHaveBeenCalled();
    expect(walHandler).not.toHaveBeenCalled();
    expect(spatialIndexHandler).not.toHaveBeenCalled();
    expect(rollbackHandler).not.toHaveBeenCalled();

    // Legitimate read calls via shorthand aliases succeed
    expect((await invokeMethod(api.admin, "pragma", "cache_size"))["success"]).toBe(
      true,
    );
    expect(
      (await invokeMethod(api.admin, "pragmaOptimize", 1))["success"],
    ).toBe(true);
    expect(
      (await invokeMethod(api.geo, "index", "places", "geom", "check"))[
        "success"
      ],
    ).toBe(true);
    expect((await invokeMethod(api.migration, "undo", 1, true))["success"]).toBe(
      true,
    );
  });
});
