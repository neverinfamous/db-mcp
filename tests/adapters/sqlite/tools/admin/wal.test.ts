import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { ResourceNotFoundError } from "../../../../../src/utils/errors/index.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";
import path from "node:path";
import fs from "node:fs";

describe("Admin Tools - WAL Management", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let cmTools: Map<string, (params: unknown) => Promise<unknown>>;
  const testDbPath = path.resolve(process.cwd(), "tmp", "test_wal.db");

  beforeEach(async () => {
    // Ensure tmp dir exists
    const tmpDir = path.dirname(testDbPath);
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }

    // Clean up old files
    if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);

    adapter = createTestAdapter();
    // Connect to a file DB because WAL requires a file
    await adapter.connect({
      type: "sqlite",
      connectionString: testDbPath,
    });

    tools = new Map();
    cmTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const cmContext = { scopes: ["read", "write", "admin"], isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      cmTools.set(tool.name, (params) =>
        tool.handler(params, cmContext as never),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
    // Clean up files
    if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  });

  describe("sqlite_wal", () => {
    it("should get status", async () => {
      const res = (await tools.get("sqlite_wal")?.({
        action: "status",
      })) as { success: boolean; journalMode: string };
      expect(res.success).toBe(true);
      expect(res.journalMode).toBeDefined();
    });

    it("should enable WAL mode", async () => {
      // First ensure it's not WAL
      await adapter.rawQuery("PRAGMA journal_mode=DELETE");

      const res = (await tools.get("sqlite_wal")?.({
        action: "enable",
      })) as { success: boolean; journalMode: string; previousMode: string };
      expect(res.success).toBe(true);
      expect(res.journalMode.toLowerCase()).toBe("wal");
      expect(res.previousMode.toLowerCase()).toBe("delete");
    });

    it("should handle enabling when already enabled", async () => {
      await adapter.rawQuery("PRAGMA journal_mode=WAL");

      const res = (await tools.get("sqlite_wal")?.({
        action: "enable",
      })) as {
        success: boolean;
        journalMode: string;
        previousMode: string;
        message: string;
      };
      expect(res.success).toBe(true);
      expect(res.journalMode.toLowerCase()).toBe("wal");
      expect(res.message).toContain("already enabled");
    });

    it("should disable WAL mode", async () => {
      await adapter.rawQuery("PRAGMA journal_mode=WAL");

      const res = (await tools.get("sqlite_wal")?.({
        action: "disable",
      })) as { success: boolean; journalMode: string; previousMode: string };
      expect(res.success).toBe(true);
      expect(res.journalMode.toLowerCase()).toBe("delete");
      expect(res.previousMode.toLowerCase()).toBe("wal");
    });

    it("should handle disabling when already disabled", async () => {
      await adapter.rawQuery("PRAGMA journal_mode=DELETE");

      const res = (await tools.get("sqlite_wal")?.({
        action: "disable",
      })) as { success: boolean; journalMode: string; message: string };
      expect(res.success).toBe(true);
      expect(res.journalMode.toLowerCase()).toBe("delete");
      expect(res.message).toContain("Already using default");
    });

    it("should checkpoint successfully in WAL mode", async () => {
      await adapter.rawQuery("PRAGMA journal_mode=WAL");

      // Do some writes to put stuff in WAL
      await adapter.executeWriteQuery("CREATE TABLE wal_test (id INTEGER)");
      await adapter.executeWriteQuery(
        "INSERT INTO wal_test VALUES (1), (2), (3)",
      );

      const res = (await tools.get("sqlite_wal")?.({
        action: "checkpoint",
          checkpointMode: "PASSIVE",
          schema: "main",
        })) as { success: boolean; walPages: number; checkpointedPages: number };
      expect(res.success).toBe(true);
      expect(res.checkpointedPages).toBeGreaterThanOrEqual(0); // Might be 0 if auto-checkpoint happened
    });

    it("should error when checkpointing in non-WAL mode", async () => {
      await adapter.rawQuery("PRAGMA journal_mode=DELETE");

      const res = (await tools.get("sqlite_wal")?.({
        action: "checkpoint",
        checkpointMode: "PASSIVE",
        schema: "main",
      })) as {
        success: boolean;
        error: string;
        code: string;
        suggestion?: string;
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
      expect(res.error).toContain("is not in WAL mode");
      expect(res.suggestion).toContain("Enable WAL mode first");
    });

    it("should support database/alias/mode aliases and quoted schemas literally in Direct MCP and gate enum whitespace/case/quote coercions behind isCodeMode", async () => {
      await adapter.rawQuery("PRAGMA journal_mode=WAL");

      const statusRes = (await tools.get("sqlite_wal")?.({
        action: "status",
        database: '"main"',
      })) as { success: boolean; journalMode: string };
      expect(statusRes.success).toBe(true);
      expect(statusRes.journalMode.toLowerCase()).toBe("wal");

      const cpRes = (await tools.get("sqlite_wal")?.({
        action: "checkpoint",
        mode: "PASSIVE",
        alias: "main",
      })) as { success: boolean; journalMode: string };
      expect(cpRes.success).toBe(true);
      expect(cpRes.journalMode.toLowerCase()).toBe("wal");

      const directBadCase = (await tools.get("sqlite_wal")?.({
        action: "  STATUS  ",
        database: '"main"',
      })) as { success: boolean; code: string };
      expect(directBadCase.success).toBe(false);
      expect(directBadCase.code).toBe("VALIDATION_ERROR");

      const directBadModeCase = (await tools.get("sqlite_wal")?.({
        action: "checkpoint",
        mode: "  passive  ",
        alias: "main",
      })) as { success: boolean; code: string };
      expect(directBadModeCase.success).toBe(false);
      expect(directBadModeCase.code).toBe("VALIDATION_ERROR");

      const cmStatusRes = (await cmTools.get("sqlite_wal")?.({
        action: "  STATUS  ",
        database: '"main"',
      })) as { success: boolean; journalMode: string };
      expect(cmStatusRes.success).toBe(true);
      expect(cmStatusRes.journalMode.toLowerCase()).toBe("wal");

      const cmCpRes = (await cmTools.get("sqlite_wal")?.({
        action: "checkpoint",
        mode: "  passive  ",
        alias: "main",
      })) as { success: boolean; journalMode: string };
      expect(cmCpRes.success).toBe(true);
      expect(cmCpRes.journalMode.toLowerCase()).toBe("wal");
    });

    it("should reject quoted empty and dot-bounded schemas with INVALID_IDENTIFIER", async () => {
      const res = (await tools.get("sqlite_wal")?.({
        action: "status",
        schema: '""',
      })) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_IDENTIFIER");

      for (const badSchema of ["main.", ".main", "."]) {
        const dotRes = (await tools.get("sqlite_wal")?.({
          action: "status",
          schema: badSchema,
        })) as { success: boolean; code: string };
        expect(dotRes.success).toBe(false);
        expect(dotRes.code).toBe("INVALID_IDENTIFIER");
      }
    });

    it("should support db and operation aliases literally in Direct MCP and gate outer-quoted enum values behind isCodeMode", async () => {
      await adapter.rawQuery("PRAGMA journal_mode=WAL");

      const statusRes = (await tools.get("sqlite_wal")?.({
        operation: "status",
        db: "main",
      })) as { success: boolean; journalMode: string };
      expect(statusRes.success).toBe(true);
      expect(statusRes.journalMode.toLowerCase()).toBe("wal");

      const cpRes = (await tools.get("sqlite_wal")?.({
        action: "checkpoint",
        checkpointMode: "PASSIVE",
        db: "main",
      })) as { success: boolean; journalMode: string };
      expect(cpRes.success).toBe(true);
      expect(cpRes.journalMode.toLowerCase()).toBe("wal");

      const directQuotedOp = (await tools.get("sqlite_wal")?.({
        operation: '"status"',
        db: "main",
      })) as { success: boolean; code: string };
      expect(directQuotedOp.success).toBe(false);
      expect(directQuotedOp.code).toBe("VALIDATION_ERROR");

      const cmQuotedOp = (await cmTools.get("sqlite_wal")?.({
        operation: '"status"',
        db: "main",
      })) as { success: boolean; journalMode: string };
      expect(cmQuotedOp.success).toBe(true);
      expect(cmQuotedOp.journalMode.toLowerCase()).toBe("wal");

      const cmQuotedCp = (await cmTools.get("sqlite_wal")?.({
        action: "'checkpoint'",
        checkpointMode: '"PASSIVE"',
        db: "main",
      })) as { success: boolean; journalMode: string };
      expect(cmQuotedCp.success).toBe(true);
      expect(cmQuotedCp.journalMode.toLowerCase()).toBe("wal");
    });

    it("should support 2-arg and 3-arg positional calls in Code Mode and default resourceName to 'main'", async () => {
      await adapter.rawQuery("PRAGMA journal_mode=WAL");
      const api = createSqliteApi(adapter.getToolDefinitions());
      const adminGroup = api.createSandboxBindings()["admin"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const walFn = adminGroup["wal"];

      const res2Arg = (await walFn?.("status", "main")) as {
        success: boolean;
        journalMode: string;
      };
      expect(res2Arg.success).toBe(true);
      expect(res2Arg.journalMode.toLowerCase()).toBe("wal");

      const res3Arg = (await walFn?.("status", "PASSIVE", "main")) as {
        success: boolean;
        journalMode: string;
      };
      expect(res3Arg.success).toBe(true);
      expect(res3Arg.journalMode.toLowerCase()).toBe("wal");

      const resSchemaFirst = (await walFn?.("main", "status")) as {
        success: boolean;
        journalMode: string;
      };
      expect(resSchemaFirst.success).toBe(true);
      expect(resSchemaFirst.journalMode.toLowerCase()).toBe("wal");

      const resSchemaFirstCp = (await walFn?.(
        "main",
        "checkpoint",
        "TRUNCATE",
      )) as {
        success: boolean;
        journalMode: string;
      };
      expect(resSchemaFirstCp.success).toBe(true);
      expect(resSchemaFirstCp.journalMode.toLowerCase()).toBe("wal");

      const resSchemaThenOpts = (await walFn?.("main", {
        action: "status",
      })) as {
        success: boolean;
        journalMode: string;
      };
      expect(resSchemaThenOpts.success).toBe(true);
      expect(resSchemaThenOpts.journalMode.toLowerCase()).toBe("wal");

      const resOptsThenSchema = (await walFn?.(
        { action: "status" },
        "main",
      )) as {
        success: boolean;
        journalMode: string;
      };
      expect(resOptsThenSchema.success).toBe(true);
      expect(resOptsThenSchema.journalMode.toLowerCase()).toBe("wal");

      const resModeFirstCp = (await walFn?.("TRUNCATE", "checkpoint")) as {
        success: boolean;
        journalMode: string;
      };
      expect(resModeFirstCp.success).toBe(true);
      expect(resModeFirstCp.journalMode.toLowerCase()).toBe("wal");

      const resModeFirstCp3Arg = (await walFn?.(
        "TRUNCATE",
        "checkpoint",
        "main",
      )) as {
        success: boolean;
        journalMode: string;
      };
      expect(resModeFirstCp3Arg.success).toBe(true);
      expect(resModeFirstCp3Arg.journalMode.toLowerCase()).toBe("wal");

      const resOptsThenMode = (await walFn?.(
        { action: "checkpoint" },
        "TRUNCATE",
      )) as {
        success: boolean;
        journalMode: string;
      };
      expect(resOptsThenMode.success).toBe(true);
      expect(resOptsThenMode.journalMode.toLowerCase()).toBe("wal");

      const res3ArgTrailingAction1 = (await walFn?.(
        "PASSIVE",
        "main",
        { action: "checkpoint" },
      )) as { success: boolean; journalMode: string };
      expect(res3ArgTrailingAction1.success).toBe(true);
      expect(res3ArgTrailingAction1.journalMode.toLowerCase()).toBe("wal");

      const res3ArgTrailingAction2 = (await walFn?.(
        "main",
        "PASSIVE",
        { action: "checkpoint" },
      )) as { success: boolean; journalMode: string };
      expect(res3ArgTrailingAction2.success).toBe(true);
      expect(res3ArgTrailingAction2.journalMode.toLowerCase()).toBe("wal");

      const roApi = createSqliteApi(adapter.getToolDefinitions());
      const roBindings = roApi.createSandboxBindings();
      wrapReadonlyGuards(roApi, adapter.getToolDefinitions(), roBindings, adapter);
      const roWalFn = (
        roBindings["admin"] as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >
      )["wal"];

      for (const roArgs of [
        [{ schema: "main" }, "status"],
        ["PASSIVE", "main", "status"],
        ["main", "PASSIVE", "status"],
        ["PASSIVE", "main", { action: "status" }],
        [undefined, "status"],
        [null, { action: "status", schema: "main" }],
      ]) {
        const roRes = (await roWalFn?.(...roArgs)) as {
          success: boolean;
          journalMode: string;
        };
        expect(roRes.success).toBe(true);
        expect(roRes.journalMode.toLowerCase()).toBe("wal");
      }

      const roBlocked = (await roWalFn?.("PASSIVE", "main", "checkpoint")) as {
        success: boolean;
        code: string;
      };
      expect(roBlocked.success).toBe(false);
      expect(roBlocked.code).toBe("CODEMODE_READONLY_VIOLATION");

      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS att_mem");
      const resCpAttachedInvalidMode = (await walFn?.(
        "checkpoint",
        "att_mem",
        { mode: "INVALID_MODE" },
      )) as {
        success: boolean;
        code: string;
        error: string;
      };
      expect(resCpAttachedInvalidMode.success).toBe(false);
      expect(resCpAttachedInvalidMode.code).toBe("VALIDATION_ERROR");
      expect(resCpAttachedInvalidMode.error).toContain("checkpointMode");
      await adapter.rawQuery("DETACH DATABASE att_mem");

      const directSnake = (await tools.get("sqlite_wal")?.({
        action: "checkpoint",
        checkpoint_mode: "PASSIVE",
        schema: "main",
      })) as { success: boolean; code: string };
      expect(directSnake.success).toBe(false);
      expect(directSnake.code).toBe("VALIDATION_ERROR");

      const resSnake = (await cmTools.get("sqlite_wal")?.({
        action: "checkpoint",
        checkpoint_mode: "PASSIVE",
        schema: "main",
      })) as { success: boolean; journalMode: string };
      expect(resSnake.success).toBe(true);
      expect(resSnake.journalMode.toLowerCase()).toBe("wal");

      const resNullOptionals = (await tools.get("sqlite_wal")?.({
        action: "checkpoint",
        checkpointMode: null,
        schema: null,
      })) as { success: boolean; journalMode: string };
      expect(resNullOptionals.success).toBe(true);
      expect(resNullOptionals.journalMode.toLowerCase()).toBe("wal");

      const spy = vi
        .spyOn(adapter, "executeQuery")
        .mockRejectedValueOnce(
          new ResourceNotFoundError("database is locked", "DB_LOCKED", {
            resourceType: "resource",
            resourceName: "unknown",
          }),
        );
      const lockedRes = (await tools.get("sqlite_wal")?.({
        action: "status",
      })) as {
        success: boolean;
        details?: { resourceName?: string };
      };
      expect(lockedRes.success).toBe(false);
      expect(lockedRes.details?.resourceName).toBe("main");
      spy.mockRestore();
    });
  });
});
