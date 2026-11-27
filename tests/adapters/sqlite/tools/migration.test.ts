/**
 * Migration Tools Tests
 *
 * Tests for SQLite migration lifecycle tools:
 * init, record, apply, rollback, history, status.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  MigrationInitSchema,
  MigrationInitValidationSchema,
  MigrationInitCodeModeValidationSchema,
  MigrationRecordSchema,
  MigrationRecordValidationSchema,
  MigrationRecordCodeModeValidationSchema,
  MigrationApplySchema,
  MigrationApplyValidationSchema,
  MigrationApplyCodeModeValidationSchema,
  MigrationRollbackSchema,
  MigrationRollbackValidationSchema,
  MigrationRollbackCodeModeValidationSchema,
  MigrationHistorySchema,
  MigrationHistoryValidationSchema,
  MigrationHistoryCodeModeValidationSchema,
  MigrationStatusSchema,
  MigrationStatusValidationSchema,
  MigrationStatusCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/migration.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { wrapReadonlyGuards } from "../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { hashMigration } from "../../../../src/adapters/sqlite/tools/migration/helpers.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Migration Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { ...context, isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }
  });

  afterEach(async () => {
    clearToolScopes();
    await adapter.disconnect();
  });

  // ===========================================================================
  // Migration Init
  // ===========================================================================

  describe("sqlite_migration_init", () => {
    it("should create the migrations table", async () => {
      const result = (await tools.get("sqlite_migration_init")?.({})) as {
        success: boolean;
        tableCreated: boolean;
        tableName: string;
      };

      expect(result.success).toBe(true);
      expect(result.tableCreated).toBe(true);
      expect(result.tableName).toBe("_mcp_migrations");
    });

    it("should be idempotent", async () => {
      await tools.get("sqlite_migration_init")?.({});

      const result = (await tools.get("sqlite_migration_init")?.({})) as {
        success: boolean;
        tableCreated: boolean;
      };

      expect(result.success).toBe(true);
      expect(result.tableCreated).toBe(false);
    });

    it("should expose strict MCP JSON Schema for init & record in tools/list and enforce validation via InMemoryTransport", async () => {
      expect(MigrationInitSchema._zod.def.type).toBe("object");
      expect(MigrationRecordSchema._zod.def.type).toBe("object");

      const initJsonSchema = z.toJSONSchema(MigrationInitSchema, {
        io: "input",
      });
      expect(initJsonSchema.type).toBe("object");
      expect(initJsonSchema.additionalProperties).toBe(false);
      expect(initJsonSchema.properties).toEqual({});

      const recordJsonSchema = z.toJSONSchema(MigrationRecordSchema, {
        io: "input",
      });
      expect(recordJsonSchema.type).toBe("object");
      expect(recordJsonSchema.additionalProperties).toBe(false);
      expect(recordJsonSchema.required).toBeUndefined();
      expect(MigrationRecordSchema.safeParse({}).success).toBe(true);
      expect(MigrationRecordValidationSchema.safeParse({}).success).toBe(false);

      const mcpServer = new McpServer({ name: "test", version: "1.0.0" });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, {
        raw: "migration,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["migration"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-client", version: "1.0.0" });
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);

      try {
        const listed = await client.listTools();
        const initTool = listed.tools.find(
          (t) => t.name === "sqlite_migration_init",
        );
        const recordTool = listed.tools.find(
          (t) => t.name === "sqlite_migration_record",
        );

        expect(initTool).toBeDefined();
        expect(initTool?.inputSchema.additionalProperties).toBe(false);
        expect(initTool?.inputSchema.properties).toEqual({});

        expect(recordTool).toBeDefined();
        expect(recordTool?.inputSchema.additionalProperties).toBe(false);
        expect(recordTool?.inputSchema.required).toBeUndefined();

        const initCall = await client.callTool({
          name: "sqlite_migration_init",
          arguments: {},
        });
        expect(initCall.isError).toBeUndefined();
        expect(
          (initCall.structuredContent as { success?: boolean; tableCreated?: boolean })
            ?.success,
        ).toBe(true);
        expect(
          (initCall.structuredContent as { tableCreated?: boolean })?.tableCreated,
        ).toBe(true);

        const initExtraErr = await client.callTool({
          name: "sqlite_migration_init",
          arguments: { extra: true },
        });
        expect(initExtraErr.isError).toBe(true);
        const initErrText =
          (initExtraErr.content[0] as { type: string; text: string })?.text ?? "";
        expect(initErrText).toContain("VALIDATION_ERROR");

        const recordCall = await client.callTool({
          name: "sqlite_migration_record",
          arguments: {
            version: "1.0.0-mcp",
            migrationSql: "CREATE TABLE mcp_rec_t (id INTEGER PRIMARY KEY) STRICT;",
          },
        });
        expect(recordCall.isError).toBeUndefined();
        expect(
          (
            recordCall.structuredContent as {
              success?: boolean;
              record?: { status?: string };
            }
          )?.record?.status,
        ).toBe("recorded");

        const recordExtraErr = await client.callTool({
          name: "sqlite_migration_record",
          arguments: {
            version: "1.0.1-mcp",
            migrationSql: "CREATE TABLE mcp_rec_bad (id INTEGER PRIMARY KEY) STRICT;",
            unknownParam: 1,
          },
        });
        expect(recordExtraErr.isError).toBe(true);
        const recErrText =
          (recordExtraErr.content[0] as { type: string; text: string })?.text ?? "";
        expect(recErrText).toContain("VALIDATION_ERROR");
      } finally {
        await client.close();
        await mcpServer.close();
      }

      const undefInit = (await tools.get("sqlite_migration_init")?.(
        undefined,
      )) as { success: boolean; tableCreated: boolean; existingRecords: number };
      expect(undefInit.success).toBe(true);
      expect(undefInit.tableCreated).toBe(false);
      expect(undefInit.existingRecords).toBe(1);

      const nullInit = (await tools.get("sqlite_migration_init")?.(null)) as {
        success: boolean;
        code: string;
        error?: string;
      };
      expect(nullInit.success).toBe(false);
      expect(nullInit.code).toBe("VALIDATION_ERROR");
      expect(nullInit.error ?? "").not.toMatch(/received symbol/i);

      const badDirectInit = (await tools.get("sqlite_migration_init")?.({
        extra: true,
      })) as { success: boolean; code: string };
      expect(badDirectInit.success).toBe(false);
      expect(badDirectInit.code).toBe("VALIDATION_ERROR");
    });
  });

  // ===========================================================================
  // Migration Record
  // ===========================================================================

  describe("sqlite_migration_record", () => {
    it("should record a migration without executing", async () => {
      await tools.get("sqlite_migration_init")?.({});

      const result = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        description: "Initial schema",
        migrationSql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)",
        rollbackSql: "DROP TABLE users",
        sourceSystem: "test",
        appliedBy: "vitest",
      })) as {
        success: boolean;
        record: {
          id: number;
          version: string;
          migrationHash: string;
          status: string;
        };
      };

      expect(result.success).toBe(true);
      expect(result.record.version).toBe("1.0.0");
      expect(result.record.status).toBe("recorded");
      expect(result.record.migrationHash).toHaveLength(64);
    });

    it("should reject duplicate migrations by hash", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE users (id INTEGER PRIMARY KEY)",
      });

      const result = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        migrationSql: "CREATE TABLE users (id INTEGER PRIMARY KEY)", // Same SQL
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("Duplicate");
    });

    it("should fail without init", async () => {
      const result = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE t (id INTEGER PRIMARY KEY)",
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
    });

    it("should allow triggers with adjacent quoted identifiers and block quote-adjacent ATTACH or quoted load_extension", async () => {
      await tools.get("sqlite_migration_init")?.({});
      const trig = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: 'CREATE TRIGGER"tr1"AFTER INSERT ON"users"BEGIN SELECT 1; END;',
      })) as { success: boolean };
      expect(trig.success).toBe(true);

      const trigCodeModeAlias = (await codeModeTools.get("sqlite_migration_record")?.({
        version: "1.0.0-cm",
        upSql: 'CREATE TRIGGER"tr2"AFTER INSERT ON"users"BEGIN SELECT 2; END;',
      })) as { success: boolean };
      expect(trigCodeModeAlias.success).toBe(true);

      const attachBypass = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        sql: `ATTACH'test.db'AS"my_db";`,
      })) as { success: boolean; code: string };
      expect(attachBypass.success).toBe(false);
      expect(attachBypass.code).toBe("VALIDATION_ERROR");

      const loadExtBypass = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.2",
        sql: `SELECT "load_extension"('evil');`,
      })) as { success: boolean; code: string };
      expect(loadExtBypass.success).toBe(false);
      expect(loadExtBypass.code).toBe("VALIDATION_ERROR");
    });

    it("should block CASE...END comparison bypass of transaction control while allowing valid CASE...END in triggers", async () => {
      await tools.get("sqlite_migration_init")?.({});

      const caseBypass = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "SELECT CASE WHEN 1=1 THEN 1 ELSE 0 END = 1; BEGIN TRANSACTION; CREATE TABLE hacked (id INT); COMMIT; END;",
      })) as { success: boolean; code: string };
      expect(caseBypass.success).toBe(false);
      expect(caseBypass.code).toBe("VALIDATION_ERROR");

      const validCaseTrigger = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        sql: "CREATE TRIGGER tr_case AFTER UPDATE ON users BEGIN UPDATE users SET active = (CASE WHEN end = 0 THEN 'a' ELSE 'b' END = 'a') WHERE id = NEW.id; END;",
      })) as { success: boolean };
      expect(validCaseTrigger.success).toBe(true);
    });

    it("should gate null sql/alias fallbacks, origin/system aliases, and Date instances behind Code Mode while rejecting them in Direct MCP", async () => {
      await tools.get("sqlite_migration_init")?.({});

      // Code Mode (isCodeMode === true) preserves alias fallbacks, sql: null fallback, and Date appliedAt coercion
      const res1 = (await codeModeTools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: null,
        migrationSql: "CREATE TABLE t_null_fallback (id INT);",
        origin: "flyway",
        appliedAt: new Date("2024-06-15T12:00:00Z"),
      })) as {
        success: boolean;
        record: { sourceSystem: string; appliedAt: string };
      };
      expect(res1.success).toBe(true);
      expect(res1.record.sourceSystem).toBe("flyway");
      expect(res1.record.appliedAt).toBe("2024-06-15T12:00:00.000Z");

      const res2 = (await codeModeTools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        upSql: null,
        query: "CREATE TABLE t_alias_fallback (id INT);",
        system: "prisma",
      })) as {
        success: boolean;
        record: { sourceSystem: string };
      };
      expect(res2.success).toBe(true);
      expect(res2.record.sourceSystem).toBe("prisma");

      const invalidDateRes = (await codeModeTools.get("sqlite_migration_record")?.({
        version: "1.0.2",
        sql: "CREATE TABLE t_bad_date (id INT);",
        appliedAt: new Date("invalid-date"),
      })) as { success: boolean; code: string; error: string };
      expect(invalidDateRes.success).toBe(false);
      expect(invalidDateRes.error).toContain("appliedAt");

      // Direct MCP rejects undocumented aliases, sql: null, Date instances, containers, and dirty objects
      const symObj: Record<PropertyKey, unknown> = {
        version: "1.0.3",
        sql: "CREATE TABLE t_sym (id INT);",
        [Symbol("dirty")]: true,
      };
      const protoObj: Record<string, unknown> = {
        version: "1.0.4",
        sql: "CREATE TABLE t_proto (id INT);",
      };
      Object.defineProperty(protoObj, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      });

      const nonEnumCtorObj: Record<string, unknown> = {
        version: "1.0.4-ctor",
        sql: "CREATE TABLE t_ctor (id INT);",
      };
      Object.defineProperty(nonEnumCtorObj, "constructor", {
        value: { polluted: true },
        enumerable: false,
      });
      const inheritedRecord = Object.assign(
        Object.create({ inherited: true }) as Record<string, unknown>,
        {
          version: "1.0.4-inh",
          sql: "CREATE TABLE t_inh (id INT);",
        },
      );
      const cyclicRecord: Record<string, unknown> = {
        version: "1.0.4-cyc",
        sql: "CREATE TABLE t_cyc (id INT);",
      };
      cyclicRecord["extra"] = cyclicRecord;

      for (const badDirectInput of [
        { version: "1.0.5", upSql: "CREATE TABLE t_a (id INT);" },
        { version: "1.0.5", query: "CREATE TABLE t_b (id INT);" },
        { version: "1.0.5", migration_sql: "CREATE TABLE t_c (id INT);" },
        {
          version: "1.0.5",
          sql: "CREATE TABLE t_d (id INT);",
          origin: "flyway",
        },
        {
          version: "1.0.5",
          sql: null,
          migrationSql: "CREATE TABLE t_e (id INT);",
        },
        {
          version: "1.0.5",
          sql: "CREATE TABLE t_f (id INT);",
          appliedAt: new Date("2024-06-15T12:00:00Z"),
        },
        new Date(),
        new WeakSet(),
        new Set(["1.0.5"]),
        new Map<string, unknown>([
          ["version", "1.0.5"],
          ["sql", "CREATE TABLE t_g (id INT);"],
        ]),
        ["1.0.5", "CREATE TABLE t_h (id INT);"],
        null,
        undefined,
        symObj,
        protoObj,
        nonEnumCtorObj,
        inheritedRecord,
        cyclicRecord,
      ]) {
        const directErr = (await tools.get("sqlite_migration_record")?.(
          badDirectInput,
        )) as { success: boolean; code: string; error: string };
        expect(directErr.success).toBe(false);
        expect(directErr.code).toBe("VALIDATION_ERROR");
        expect(directErr.error).not.toContain("received symbol");
      }

      // Direct MCP sqlite_migration_init rejects non-plain objects, containers, symbols, and __proto__
      const initProtoObj: Record<string, unknown> = {};
      Object.defineProperty(initProtoObj, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      });
      const initNonEnumProto: Record<string, unknown> = {};
      Object.defineProperty(initNonEnumProto, "prototype", {
        value: {},
        enumerable: false,
      });
      const initInherited = Object.create({ inherited: true }) as Record<
        string,
        unknown
      >;
      const initCyclic: Record<string, unknown> = {};
      initCyclic["self"] = initCyclic;

      for (const badInitInput of [
        new Date(),
        new WeakSet(),
        new Set(),
        new Map(),
        [],
        "init",
        { [Symbol("dirty")]: true },
        initProtoObj,
        initNonEnumProto,
        initInherited,
        initCyclic,
      ]) {
        const initErr = (await tools.get("sqlite_migration_init")?.(
          badInitInput,
        )) as { success: boolean; code: string; error: string };
        expect(initErr.success).toBe(false);
        expect(initErr.code).toBe("VALIDATION_ERROR");
        expect(initErr.error).not.toContain("received symbol");
      }

      // Code Mode rejects dirty Set/Map containers (incl. non-enumerable own keys), spoofed Date, and blank canonical overrides without leaking "received symbol"
      const dirtyProtoSet = new Set([
        { version: "1.0.8", sql: "CREATE TABLE t_dirty_set (id INT);" },
      ]);
      Object.defineProperty(dirtyProtoSet, "__proto__", {
        value: {},
        enumerable: false,
      });
      const dirtyCtorMap = new Map<string, unknown>([
        ["version", "1.0.8"],
        ["sql", "CREATE TABLE t_dirty_map (id INT);"],
      ]);
      Object.defineProperty(dirtyCtorMap, "constructor", {
        value: {},
        enumerable: false,
      });
      const spoofedDate = {
        [Symbol.toStringTag]: "Date",
        getTime: () => 0,
      };
      for (const badCmRecord of [
        dirtyProtoSet,
        dirtyCtorMap,
        new WeakSet(),
        new Set([new WeakSet()]),
        {
          version: "1.0.8",
          sql: "CREATE TABLE t_spoof_date (id INT);",
          appliedAt: spoofedDate,
        },
        {
          version: "1.0.8",
          sql: "",
          upSql: "CREATE TABLE t_blank_sql (id INT);",
        },
      ]) {
        const cmErr = (await codeModeTools.get("sqlite_migration_record")?.(
          badCmRecord,
        )) as { success: boolean; code: string; error: string };
        expect(cmErr.success).toBe(false);
        expect(cmErr.code).toBe("VALIDATION_ERROR");
        expect(cmErr.error).not.toContain("received symbol");
      }

      const dirtyInitSet = new Set();
      Object.defineProperty(dirtyInitSet, "__proto__", {
        value: {},
        enumerable: false,
      });
      const cmInitErr = (await codeModeTools.get("sqlite_migration_init")?.(
        dirtyInitSet,
      )) as { success: boolean; code: string; error: string };
      expect(cmInitErr.success).toBe(false);
      expect(cmInitErr.code).toBe("VALIDATION_ERROR");
      expect(cmInitErr.error).not.toContain("received symbol");

      // Blank canonical sourceSystem overrides origin alias in Code Mode
      const cmBlankSrc = (await codeModeTools.get("sqlite_migration_record")?.({
        version: "1.0.8-blank-src",
        sql: "CREATE TABLE t_blank_src (id INT);",
        sourceSystem: "",
        origin: "prisma",
      })) as { success: boolean; record: { sourceSystem: string } };
      expect(cmBlankSrc.success).toBe(true);
      expect(cmBlankSrc.record.sourceSystem).toBe("manual");

      // Direct vs Code Mode schemas and Code Mode Map/positional API parity
      expect(MigrationInitValidationSchema.parse(undefined)).toEqual({});
      expect(() => MigrationInitValidationSchema.parse(null)).toThrow();
      expect(MigrationInitCodeModeValidationSchema.parse(null)).toEqual({});
      expect(() => MigrationInitValidationSchema.parse(new Date())).toThrow();
      expect(
        MigrationInitCodeModeValidationSchema.parse(new Map()),
      ).toEqual({});
      expect(() =>
        MigrationRecordValidationSchema.parse({
          version: "1.0.6",
          upSql: "CREATE TABLE t_i (id INT);",
        }),
      ).toThrow();
      expect(
        MigrationRecordCodeModeValidationSchema.parse(
          new Map<string, unknown>([
            ["version", "1.0.6"],
            ["upSql", "CREATE TABLE t_i (id INT);"],
          ]),
        ).sql,
      ).toBe("CREATE TABLE t_i (id INT);");

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "migration-part1-cm",
        scopes: ["read", "write", "admin"],
      });
      const cmRec = (await api.migration.migrationRecord(
        "1.0.7-cm-pos",
        "CREATE TABLE t_cm_pos (id INT);",
        "Positional record",
        "DROP TABLE t_cm_pos;",
        "agent",
        "tester",
        "2026-01-01T00:00:00Z",
      )) as { success: boolean; record?: { version?: string } };
      expect(cmRec.success).toBe(true);
      expect(cmRec.record?.version).toBe("1.0.7-cm-pos");
    });
  });

  // ===========================================================================
  // Migration Apply
  // ===========================================================================

  describe("sqlite_migration_apply", () => {
    it("should execute and record a migration", async () => {
      await tools.get("sqlite_migration_init")?.({});

      const result = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        description: "Create users table",
        migrationSql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)",
        rollbackSql: "DROP TABLE users",
      })) as {
        success: boolean;
        record: { version: string; status: string };
      };

      expect(result.success).toBe(true);
      expect(result.record.version).toBe("1.0.0");
      expect(result.record.status).toBe("applied");

      // Verify the table was actually created
      const tables = (await tools.get("sqlite_list_tables")?.({})) as {
        tables: { name: string }[];
      };
      expect(tables.tables.some((t) => t.name === "users")).toBe(true);
    });

    it("should record failure for invalid SQL", async () => {
      await tools.get("sqlite_migration_init")?.({});

      const result = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        migrationSql: "INVALID SQL STATEMENT",
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
    });

    it("should reject duplicate SQL hash", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE t1 (id INTEGER PRIMARY KEY)",
      });

      const result = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.1",
        migrationSql: "CREATE TABLE t1 (id INTEGER PRIMARY KEY)", // Same SQL
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("Duplicate");
    });
  });

  // ===========================================================================
  // Migration Rollback
  // ===========================================================================

  describe("sqlite_migration_rollback", () => {
    it("should rollback by version", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE rollback_test (id INTEGER PRIMARY KEY)",
        rollbackSql: "DROP TABLE rollback_test",
      });

      const result = (await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.0",
      })) as {
        success: boolean;
        record: { status: string };
      };

      expect(result.success).toBe(true);
      expect(result.record.status).toBe("rolled_back");

      // Verify the table was removed
      const tables = (await tools.get("sqlite_list_tables")?.({})) as {
        tables: { name: string }[];
      };
      expect(tables.tables.some((t) => t.name === "rollback_test")).toBe(false);
    });

    it("should support dry run", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_apply")?.({
        version: "2.0.0",
        migrationSql: "CREATE TABLE keep_table (id INTEGER PRIMARY KEY)",
        rollbackSql: "DROP TABLE keep_table",
      });

      const result = (await tools.get("sqlite_migration_rollback")?.({
        version: "2.0.0",
        dryRun: true,
      })) as {
        success: boolean;
        dryRun: boolean;
        rollbackSql: string;
      };

      expect(result.success).toBe(true);
      expect(result.dryRun).toBe(true);
      expect(result.rollbackSql).toBe("DROP TABLE keep_table");

      // Table should still exist (dry run)
      const tables = (await tools.get("sqlite_list_tables")?.({})) as {
        tables: { name: string }[];
      };
      expect(tables.tables.some((t) => t.name === "keep_table")).toBe(true);
    });

    it("should fail when no rollback SQL exists", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_apply")?.({
        version: "3.0.0",
        migrationSql: "CREATE TABLE no_rollback (id INTEGER PRIMARY KEY)",
        // No rollbackSql provided
      });

      const result = (await tools.get("sqlite_migration_rollback")?.({
        version: "3.0.0",
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("rollback");
    });

    it("should reject rolling back an already rolled-back migration", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_apply")?.({
        version: "4.0.0",
        migrationSql: "CREATE TABLE already_rolled (id INTEGER PRIMARY KEY)",
        rollbackSql: "DROP TABLE already_rolled",
      });

      // First rollback succeeds
      const first = (await tools.get("sqlite_migration_rollback")?.({
        version: "4.0.0",
      })) as { success: boolean };
      expect(first.success).toBe(true);

      // Second rollback should fail with ALREADY_ROLLED_BACK
      const second = (await tools.get("sqlite_migration_rollback")?.({
        version: "4.0.0",
      })) as {
        success: boolean;
        error: string;
        code: string;
      };
      expect(second.success).toBe(false);
      expect(second.code).toBe("ALREADY_ROLLED_BACK");
      expect(second.error).toContain("already rolled back");
    });
  });

  // ===========================================================================
  // Migration History
  // ===========================================================================

  describe("sqlite_migration_history", () => {
    it("should return migration history", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE h1 (id INTEGER PRIMARY KEY)",
        sourceSystem: "test",
      });
      await tools.get("sqlite_migration_apply")?.({
        version: "2.0.0",
        migrationSql: "CREATE TABLE h2 (id INTEGER PRIMARY KEY)",
        sourceSystem: "test",
      });

      const result = (await tools.get("sqlite_migration_history")?.({})) as {
        success: boolean;
        records: { version: string }[];
        total: number;
      };

      expect(result.success).toBe(true);
      expect(result.total).toBe(2);
      expect(result.records.length).toBe(2);
    });

    it("should filter by status", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE f1 (id INTEGER PRIMARY KEY)",
        rollbackSql: "DROP TABLE f1",
      });
      await tools.get("sqlite_migration_apply")?.({
        version: "2.0.0",
        migrationSql: "CREATE TABLE f2 (id INTEGER PRIMARY KEY)",
      });
      await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.0",
      });

      const result = (await tools.get("sqlite_migration_history")?.({
        status: "rolled_back",
      })) as {
        success: boolean;
        records: { version: string; status: string }[];
        total: number;
      };

      expect(result.success).toBe(true);
      expect(result.total).toBe(1);
      expect(result.records[0]?.version).toBe("1.0.0");
    });

    it("should support pagination", async () => {
      await tools.get("sqlite_migration_init")?.({});

      for (let i = 1; i <= 5; i++) {
        await tools.get("sqlite_migration_apply")?.({
          version: `${String(i)}.0.0`,
          migrationSql: `CREATE TABLE p${String(i)} (id INTEGER PRIMARY KEY)`,
        });
      }

      const result = (await tools.get("sqlite_migration_history")?.({
        limit: 2,
        offset: 0,
      })) as {
        success: boolean;
        records: { version: string }[];
        total: number;
        limit: number;
        offset: number;
      };

      expect(result.success).toBe(true);
      expect(result.records.length).toBe(2);
      expect(result.total).toBe(5);
    });

    it("should expose MCP JSON Schema properties in tools/list, isolate Direct MCP vs Code Mode for history and status, and remain idempotent after SDK pre-parse", async () => {
      expect(MigrationHistorySchema._zod.def.type).toBe("object");
      expect(MigrationStatusSchema._zod.def.type).toBe("object");

      const historyJsonSchema = z.toJSONSchema(MigrationHistorySchema, {
        io: "input",
      });
      expect(historyJsonSchema.type).toBe("object");
      expect(historyJsonSchema.required).toBeUndefined();
      expect(historyJsonSchema.additionalProperties).toBe(false);
      expect(
        historyJsonSchema.properties !== undefined &&
          "status" in historyJsonSchema.properties &&
          "sourceSystem" in historyJsonSchema.properties &&
          "limit" in historyJsonSchema.properties &&
          "offset" in historyJsonSchema.properties &&
          "compact" in historyJsonSchema.properties,
      ).toBe(true);
      expect(
        (historyJsonSchema.properties?.["sourceSystem"] as {
          type?: unknown;
          minLength?: unknown;
          maxLength?: unknown;
        }),
      ).toMatchObject({
        type: "string",
        minLength: 1,
        maxLength: 50,
      });
      expect(
        (historyJsonSchema.properties?.["limit"] as { type?: unknown })?.type,
      ).toBe("integer");
      expect(
        (historyJsonSchema.properties?.["offset"] as { type?: unknown })?.type,
      ).toBe("integer");
      expect(
        (historyJsonSchema.properties?.["compact"] as { type?: unknown })?.type,
      ).toBe("boolean");

      const mcpServer = new McpServer({ name: "test", version: "1.0.0" });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, {
        raw: "migration,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["migration"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-client", version: "1.0.0" });
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);

      try {
        const listed = await client.listTools();
        const historyTool = listed.tools.find(
          (t) => t.name === "sqlite_migration_history",
        );
        const statusTool = listed.tools.find(
          (t) => t.name === "sqlite_migration_status",
        );
        expect(historyTool?.inputSchema.additionalProperties).toBe(false);
        const historyProps = historyTool?.inputSchema.properties;
        expect(historyProps).toBeDefined();
        expect(
          historyProps !== undefined &&
            "status" in historyProps &&
            "sourceSystem" in historyProps &&
            "limit" in historyProps &&
            "offset" in historyProps &&
            "compact" in historyProps,
        ).toBe(true);
        expect(
          (historyProps?.["sourceSystem"] as {
            type?: unknown;
            minLength?: unknown;
            maxLength?: unknown;
          }),
        ).toMatchObject({
          type: "string",
          minLength: 1,
          maxLength: 50,
        });
        expect(
          (historyProps?.["limit"] as { type?: unknown })?.type,
        ).toBe("integer");
        expect(
          (historyProps?.["compact"] as { type?: unknown })?.type,
        ).toBe("boolean");
        expect(statusTool?.inputSchema.additionalProperties).toBe(false);

        await client.callTool({
          name: "sqlite_migration_init",
          arguments: {},
        });
        await client.callTool({
          name: "sqlite_migration_apply",
          arguments: {
            version: "1.0.0-sdk-hist",
            sql: "CREATE TABLE hist_sdk (id INTEGER PRIMARY KEY) STRICT;",
            sourceSystem: "agent",
          },
        });

        // SDK Direct MCP accepts explicit null on all optional history fields
        const sdkNullOpts = await client.callTool({
          name: "sqlite_migration_history",
          arguments: {
            status: null,
            sourceSystem: null,
            limit: null,
            offset: null,
            compact: null,
          },
        });
        expect(sdkNullOpts.isError).toBeUndefined();
        expect(sdkNullOpts.structuredContent).toMatchObject({
          success: true,
          total: 1,
          limit: 50,
          offset: 0,
        });

        // SDK Direct MCP strictly rejects aliases, string coercions, fuzzy statuses, blank sourceSystem, and extra fields
        for (const badSdkArgs of [
          { status: "rolledBack" },
          { status: "applied " },
          { sourceSystem: "" },
          { sourceSystem: "   " },
          { limit: "10" },
          { offset: "0" },
          { compact: "true" },
          { source_system: "agent" },
          { maxResults: 5 },
          { skip: 0 },
          { limit: 0 },
          { limit: 1001 },
          { offset: -1 },
          { extra: true },
        ]) {
          const errRes = await client.callTool({
            name: "sqlite_migration_history",
            arguments: badSdkArgs,
          });
          expect(errRes.isError).toBe(true);
          const errText =
            (errRes.content[0] as { type: string; text: string })?.text ?? "";
          expect(errText).toContain("VALIDATION_ERROR");
        }

        const badStatusSdk = await client.callTool({
          name: "sqlite_migration_status",
          arguments: { extra: true },
        });
        expect(badStatusSdk.isError).toBe(true);
        const badStatusText =
          (badStatusSdk.content[0] as { type: string; text: string })?.text ?? "";
        expect(badStatusText).toContain("VALIDATION_ERROR");
      } finally {
        await client.close();
        await mcpServer.close();
      }

      const undefRes = (await tools.get("sqlite_migration_history")?.(
        undefined,
      )) as {
        success: boolean;
        total: number;
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.total).toBe(1);

      const undefStatusRes = (await tools.get("sqlite_migration_status")?.(
        undefined,
      )) as {
        success: boolean;
        initialized: boolean;
      };
      expect(undefStatusRes.success).toBe(true);
      expect(undefStatusRes.initialized).toBe(true);

      const nullHistErr = (await tools.get("sqlite_migration_history")?.(
        null,
      )) as {
        success: boolean;
        code: string;
        error?: string;
      };
      expect(nullHistErr.success).toBe(false);
      expect(nullHistErr.code).toBe("VALIDATION_ERROR");
      expect(nullHistErr.error ?? "").not.toMatch(/received symbol/i);

      const nullStatusErr = (await tools.get("sqlite_migration_status")?.(
        null,
      )) as {
        success: boolean;
        code: string;
        error?: string;
      };
      expect(nullStatusErr.success).toBe(false);
      expect(nullStatusErr.code).toBe("VALIDATION_ERROR");
      expect(nullStatusErr.error ?? "").not.toMatch(/received symbol/i);

      const preParsed = MigrationHistorySchema.parse({
        status: "applied",
        sourceSystem: "agent",
        limit: 10,
        offset: 0,
        compact: true,
      });
      const preParsedRes = (await tools.get("sqlite_migration_history")?.(
        preParsed,
      )) as {
        success: boolean;
        total: number;
        records: Record<string, unknown>[];
      };
      expect(preParsedRes.success).toBe(true);
      expect(preParsedRes.total).toBe(1);
      expect(preParsedRes.records[0]).not.toHaveProperty("migrationHash");
      expect(preParsedRes.records[0]).not.toHaveProperty("sourceSystem");

      // Direct MCP handler rejects null, containers, Date/RegExp/Error/URL/WeakMap/TypedArray, cycles, blank sourceSystem, symbols, own __proto__, and non-plain objects
      const symHist: Record<PropertyKey, unknown> = {
        limit: 5,
        [Symbol("dirty")]: true,
      };
      const protoHist: Record<string, unknown> = { limit: 5 };
      Object.defineProperty(protoHist, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      });
      const inheritedHist = Object.assign(
        Object.create({ inherited: true }) as Record<string, unknown>,
        { limit: 5 },
      );

      const ctorHist: Record<string, unknown> = { limit: 5 };
      Object.defineProperty(ctorHist, "constructor", {
        value: "evil",
        enumerable: false,
      });
      const cyclicHist: Record<string, unknown> = { status: "applied" };
      cyclicHist["self"] = cyclicHist;

      for (const badDirectHist of [
        null,
        new Date(),
        new RegExp("a"),
        new Error("boom"),
        new URL("https://example.com"),
        new WeakMap(),
        new WeakSet(),
        new Uint8Array([1, 2]),
        new Set([{ compact: true }]),
        new Map([["limit", 5]]),
        [5],
        "applied",
        5,
        symHist,
        protoHist,
        ctorHist,
        inheritedHist,
        cyclicHist,
        { limit: new WeakSet() },
        { limit: 5n },
        { limit: Number.NaN },
        { limit: Number.POSITIVE_INFINITY },
        { limit: -0 },
        { offset: 1n },
        { limit: "5" },
        { compact: "true" },
        { status: "rolledBack" },
        { sourceSystem: "" },
        { sourceSystem: "   " },
        { source_system: "agent" },
      ]) {
        const err = (await tools.get("sqlite_migration_history")?.(
          badDirectHist,
        )) as { success: boolean; code: string; error?: string };
        expect(err.success).toBe(false);
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.error ?? "").not.toMatch(/received symbol/i);
      }

      const symStatus: Record<PropertyKey, unknown> = {
        [Symbol("dirty")]: true,
      };
      const protoStatus: Record<string, unknown> = {};
      Object.defineProperty(protoStatus, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      });
      const ctorStatus: Record<string, unknown> = {};
      Object.defineProperty(ctorStatus, "prototype", {
        value: { polluted: true },
        enumerable: false,
      });
      const inheritedStatus = Object.create({ inherited: true }) as Record<
        string,
        unknown
      >;
      const cyclicStatus: Record<string, unknown> = {};
      cyclicStatus["self"] = cyclicStatus;

      for (const badDirectStatus of [
        null,
        new Date(),
        new RegExp("a"),
        new Error("boom"),
        new URL("https://example.com"),
        new WeakMap(),
        new WeakSet(),
        new Uint8Array([1, 2]),
        new Set(),
        new Set([1]),
        new Map(),
        new Map([["extra", 1]]),
        [],
        "status",
        symStatus,
        protoStatus,
        ctorStatus,
        inheritedStatus,
        cyclicStatus,
        { extra: new WeakSet() },
        { extra: 1n },
        { extra: true },
      ]) {
        const err = (await tools.get("sqlite_migration_status")?.(
          badDirectStatus,
        )) as { success: boolean; code: string; error?: string };
        expect(err.success).toBe(false);
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.error ?? "").not.toMatch(/received symbol/i);
      }

      // Code Mode accepts Map/Set containers, top-level null, aliases, BigInt, string coercions, and rejects dirty/spoofed containers and blank canonical overrides without leaking sentinel symbols
      const cmHistMap = (await codeModeTools.get("sqlite_migration_history")?.(
        new Map<string, unknown>([
          ["origin", "agent"],
          ["maxResults", 5n],
          ["compact", "'true'"],
        ]),
      )) as {
        success: boolean;
        total: number;
        limit: number;
        records: Record<string, unknown>[];
      };
      expect(cmHistMap.success).toBe(true);
      expect(cmHistMap.total).toBe(1);
      expect(cmHistMap.limit).toBe(5);
      expect(cmHistMap.records[0]).not.toHaveProperty("migrationHash");

      const cmHistSet = (await codeModeTools.get("sqlite_migration_history")?.(
        new Set([{ status: "APPLIED", skip: "0" }]),
      )) as { success: boolean; total: number; offset: number };
      expect(cmHistSet.success).toBe(true);
      expect(cmHistSet.total).toBe(1);
      expect(cmHistSet.offset).toBe(0);

      const cmStatusSet = (await codeModeTools.get("sqlite_migration_status")?.(
        new Set(),
      )) as { success: boolean; initialized: boolean };
      expect(cmStatusSet.success).toBe(true);
      expect(cmStatusSet.initialized).toBe(true);

      const cmStatusNonEmptySetErr = (await codeModeTools.get(
        "sqlite_migration_status",
      )?.(new Set(["extra"]))) as {
        success: boolean;
        code: string;
        error?: string;
      };
      expect(cmStatusNonEmptySetErr.success).toBe(false);
      expect(cmStatusNonEmptySetErr.code).toBe("VALIDATION_ERROR");
      expect(cmStatusNonEmptySetErr.error ?? "").not.toMatch(/received symbol/i);

      const cmStatusNonEmptyMapErr = (await codeModeTools.get(
        "sqlite_migration_status",
      )?.(new Map([["extra", 1]]))) as {
        success: boolean;
        code: string;
        error?: string;
      };
      expect(cmStatusNonEmptyMapErr.success).toBe(false);
      expect(cmStatusNonEmptyMapErr.code).toBe("VALIDATION_ERROR");
      expect(cmStatusNonEmptyMapErr.error ?? "").not.toMatch(/received symbol/i);

      const dirtyHistSet = Object.assign(new Set([{ compact: true }]), {
        dirty: true,
      });
      const dirtyStatusMap = Object.assign(new Map(), { dirty: true });
      const spoofedMap = {
        [Symbol.toStringTag]: "Map",
        *[Symbol.iterator]() {
          yield ["limit", 5];
        },
      };
      const spoofedSet = {
        [Symbol.toStringTag]: "Set",
        *[Symbol.iterator]() {
          yield { compact: true };
        },
      };
      for (const badCmStatus of [
        new WeakSet(),
        new Date(),
        dirtyStatusMap,
        spoofedMap,
        spoofedSet,
        new Set([new Set()]),
      ]) {
        const cmStatusBadErr = (await codeModeTools.get(
          "sqlite_migration_status",
        )?.(badCmStatus)) as { success: boolean; code: string; error?: string };
        expect(cmStatusBadErr.success).toBe(false);
        expect(cmStatusBadErr.code).toBe("VALIDATION_ERROR");
        expect(cmStatusBadErr.error ?? "").not.toMatch(/received symbol/i);
      }

      for (const badCmHist of [
        dirtyHistSet,
        spoofedMap,
        spoofedSet,
        new WeakSet(),
        { limit: "", maxResults: 5 },
        { offset: "   ", skip: 2 },
        { sourceSystem: "", origin: "agent" },
        { sourceSystem: "   ", source_system: "agent" },
        { status: Symbol("x") },
      ]) {
        const cmHistBadErr = (await codeModeTools.get(
          "sqlite_migration_history",
        )?.(badCmHist)) as { success: boolean; code: string; error?: string };
        expect(cmHistBadErr.success).toBe(false);
        expect(cmHistBadErr.code).toBe("VALIDATION_ERROR");
        expect(cmHistBadErr.error ?? "").not.toMatch(/received symbol/i);
      }

      const protoKeyErr = (await codeModeTools.get("sqlite_migration_history")?.({
        toString: 1,
      })) as { success: boolean; code: string; error?: string };
      expect(protoKeyErr.success).toBe(false);
      expect(protoKeyErr.code).toBe("VALIDATION_ERROR");
      expect(protoKeyErr.error ?? "").toContain('"toString"');
      expect(protoKeyErr.error ?? "").not.toContain("function toString");

      // Schema exports validate Direct vs Code Mode split cleanly
      expect(() =>
        MigrationHistoryValidationSchema.parse(null),
      ).toThrow();
      expect(MigrationHistoryCodeModeValidationSchema.parse(null)).toEqual({});
      expect(() =>
        MigrationHistoryValidationSchema.parse({ maxResults: 5 }),
      ).toThrow();
      expect(() =>
        MigrationHistoryValidationSchema.parse({ sourceSystem: "   " }),
      ).toThrow();
      expect(
        MigrationHistoryCodeModeValidationSchema.parse(
          new Map<string, unknown>([
            ["maxResults", "5"],
            ["compact", "true"],
          ]),
        ),
      ).toEqual({ limit: 5, compact: true });
      expect(() => MigrationStatusValidationSchema.parse(null)).toThrow();
      expect(MigrationStatusCodeModeValidationSchema.parse(null)).toEqual({});
      expect(() =>
        MigrationStatusValidationSchema.parse(new Set()),
      ).toThrow();
      expect(MigrationStatusCodeModeValidationSchema.parse(new Set())).toEqual(
        {},
      );

      // Code Mode API positional and container parity
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "migration-part3-cm",
        scopes: ["read", "write", "admin"],
      });
      const apiHist = (await api.migration.migrationHistory(
        "agent",
        "applied",
        5n,
        0,
        true,
      )) as { success: boolean; total: number };
      expect(apiHist.success).toBe(true);
      expect(apiHist.total).toBe(1);

      const apiHistSet = (await api.migration.migrationHistory(
        new Set([{ compact: true }]),
      )) as { success: boolean; total: number };
      expect(apiHistSet.success).toBe(true);
      expect(apiHistSet.total).toBe(1);

      const apiStatus = (await api.migration.migrationStatus(new Set())) as {
        success: boolean;
        initialized: boolean;
      };
      expect(apiStatus.success).toBe(true);
      expect(apiStatus.initialized).toBe(true);
    });
  });

  // ===========================================================================
  // Migration Status
  // ===========================================================================

  describe("sqlite_migration_status", () => {
    it("should report uninitialized state", async () => {
      const result = (await tools.get("sqlite_migration_status")?.({})) as {
        success: boolean;
        initialized: boolean;
      };

      expect(result.success).toBe(true);
      expect(result.initialized).toBe(false);
    });

    it("should report initialized state with counts", async () => {
      await tools.get("sqlite_migration_init")?.({});

      await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE s1 (id INTEGER PRIMARY KEY)",
        rollbackSql: "DROP TABLE s1",
      });
      await tools.get("sqlite_migration_apply")?.({
        version: "2.0.0",
        migrationSql: "CREATE TABLE s2 (id INTEGER PRIMARY KEY)",
      });
      await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.0",
      });

      const result = (await tools.get("sqlite_migration_status")?.({})) as {
        success: boolean;
        initialized: boolean;
        latestVersion: string;
        counts: {
          total: number;
          applied: number;
          rolledBack: number;
          failed: number;
        };
      };

      expect(result.success).toBe(true);
      expect(result.initialized).toBe(true);
      expect(result.counts.total).toBe(2);
      expect(result.counts.applied).toBe(1);
      expect(result.counts.recorded).toBe(0);
      expect(result.counts.rolledBack).toBe(1);
      expect(result.counts.failed).toBe(0);
    });
  });

  // ===========================================================================
  // Full Lifecycle
  // ===========================================================================

  describe("full migration lifecycle", () => {
    it("should handle init → apply → rollback → status", async () => {
      // 1. Init
      const init = (await tools.get("sqlite_migration_init")?.({})) as {
        success: boolean;
      };
      expect(init.success).toBe(true);

      // 2. Apply
      const apply = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        description: "Add users",
        migrationSql:
          "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
        rollbackSql: "DROP TABLE users",
        sourceSystem: "vitest",
      })) as {
        success: boolean;
        record: { id: number };
      };
      expect(apply.success).toBe(true);

      // 3. Verify table exists
      const tables = (await tools.get("sqlite_list_tables")?.({})) as {
        tables: { name: string }[];
      };
      expect(tables.tables.some((t) => t.name === "users")).toBe(true);

      // 4. Rollback
      const rollback = (await tools.get("sqlite_migration_rollback")?.({
        id: apply.record.id,
      })) as {
        success: boolean;
        record: { status: string };
      };
      expect(rollback.success).toBe(true);
      expect(rollback.record.status).toBe("rolled_back");

      // 5. Verify table removed
      const tablesAfter = (await tools.get("sqlite_list_tables")?.({})) as {
        tables: { name: string }[];
      };
      expect(tablesAfter.tables.some((t) => t.name === "users")).toBe(false);

      // 6. Status reflects changes
      const status = (await tools.get("sqlite_migration_status")?.({})) as {
        success: boolean;
        counts: { total: number; applied: number; rolledBack: number };
      };
      expect(status.counts.total).toBe(1);
      expect(status.counts.rolledBack).toBe(1);
    });

    it("should register apply and rollback MCP schemas and handle dryRun/savepoint/validation via InMemoryTransport", async () => {
      const applyJsonSchema = z.toJSONSchema(MigrationApplySchema, {
        io: "input",
      });
      const rollbackJsonSchema = z.toJSONSchema(MigrationRollbackSchema, {
        io: "input",
      });

      expect(applyJsonSchema.additionalProperties).toBe(false);
      expect(applyJsonSchema.required).toBeUndefined();
      expect(MigrationApplySchema.safeParse({}).success).toBe(true);
      expect(MigrationApplyValidationSchema.safeParse({}).success).toBe(false);
      expect(rollbackJsonSchema.additionalProperties).toBe(false);
      expect(
        (rollbackJsonSchema.properties?.["id"] as { type?: unknown })?.type,
      ).toBe("integer");
      expect(
        (rollbackJsonSchema.properties?.["id"] as { minimum?: unknown })
          ?.minimum,
      ).toBe(1);
      expect(
        (rollbackJsonSchema.properties?.["dryRun"] as { type?: unknown })?.type,
      ).toBe("boolean");

      const mcpServer = new McpServer({ name: "test", version: "1.0.0" });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, {
        raw: "migration,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["migration"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-client", version: "1.0.0" });
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);

      const getFirstText = (content: unknown): string => {
        if (!Array.isArray(content) || content.length === 0) return "";
        const first: unknown = content[0];
        if (
          typeof first === "object" &&
          first !== null &&
          "text" in first &&
          typeof first.text === "string"
        ) {
          return first.text;
        }
        return "";
      };

      try {
        const listed = await client.listTools();
        const applyTool = listed.tools.find(
          (t) => t.name === "sqlite_migration_apply",
        );
        const rollbackTool = listed.tools.find(
          (t) => t.name === "sqlite_migration_rollback",
        );

        expect(applyTool).toBeDefined();
        expect(applyTool?.inputSchema.additionalProperties).toBe(false);
        expect(applyTool?.inputSchema.required).toBeUndefined();
        expect(applyTool?.inputSchema.properties).toHaveProperty("sql");
        expect(applyTool?.inputSchema.properties).toHaveProperty("migrationSql");
        expect(applyTool?.inputSchema.properties).toHaveProperty("rollbackSql");

        expect(rollbackTool).toBeDefined();
        expect(rollbackTool?.inputSchema.additionalProperties).toBe(false);
        expect(rollbackTool?.inputSchema.properties).toHaveProperty("id");
        expect(rollbackTool?.inputSchema.properties).toHaveProperty("version");
        expect(rollbackTool?.inputSchema.properties).toHaveProperty("dryRun");
        expect(
          (
            rollbackTool?.inputSchema.properties?.["id"] as {
              type?: unknown;
              minimum?: unknown;
            }
          )?.type,
        ).toBe("integer");
        expect(
          (
            rollbackTool?.inputSchema.properties?.["id"] as {
              minimum?: unknown;
            }
          )?.minimum,
        ).toBe(1);

        await client.callTool({
          name: "sqlite_migration_init",
          arguments: {},
        });

        // Happy path apply
        const applyOk = await client.callTool({
          name: "sqlite_migration_apply",
          arguments: {
            version: "1.0.0-mcp-apply",
            sql: "CREATE TABLE mcp_app_t (id INTEGER PRIMARY KEY) STRICT;",
            rollbackSql: "DROP TABLE mcp_app_t;",
          },
        });
        expect(applyOk.isError).toBeUndefined();
        expect(
          (
            applyOk.structuredContent as {
              success?: boolean;
              statementsExecuted?: number;
              record?: { status?: string };
            }
          )?.record?.status,
        ).toBe("applied");

        // Failing multi-statement apply records failed status and rolls back DDL
        const applyFail = await client.callTool({
          name: "sqlite_migration_apply",
          arguments: {
            version: "1.0.1-mcp-fail",
            sql: "CREATE TABLE mcp_fail_t (id INTEGER PRIMARY KEY) STRICT; INSERT INTO nonexistent_tbl VALUES (1);",
            rollbackSql: "DROP TABLE IF EXISTS mcp_fail_t;",
          },
        });
        expect(applyFail.isError).toBeUndefined();
        expect(applyFail.structuredContent).toMatchObject({
          success: false,
          code: "MIGRATION_EXECUTION_FAILED",
          category: "query",
        });
        const failTableCheck = await adapter.executeReadQuery(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mcp_fail_t'",
        );
        expect(failTableCheck.rows?.length ?? 0).toBe(0);

        // dryRun rollback on failed migration must warn with "would be marked" and keep status failed
        const dryFailRollback = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: {
            version: "1.0.1-mcp-fail",
            dryRun: true,
          },
        });
        expect(dryFailRollback.isError).toBeUndefined();
        expect(
          dryFailRollback.structuredContent as {
            success?: boolean;
            dryRun?: boolean;
            rollbackSql?: string | null;
            warning?: string;
          },
        ).toMatchObject({
          success: true,
          dryRun: true,
          rollbackSql: null,
          warning:
            "Migration was failed — would be marked as rolled_back without executing rollback SQL",
        });
        const failedStatusRow = await adapter.executeReadQuery(
          "SELECT status FROM _mcp_migrations WHERE version = '1.0.1-mcp-fail'",
        );
        expect(failedStatusRow.rows?.[0]?.["status"]).toBe("failed");

        // Retry same failed version transitions to applied
        const applyRetry = await client.callTool({
          name: "sqlite_migration_apply",
          arguments: {
            version: "1.0.1-mcp-fail",
            sql: "CREATE TABLE mcp_fail_t (id INTEGER PRIMARY KEY) STRICT;",
            rollbackSql: "DROP TABLE mcp_fail_t;",
          },
        });
        expect(applyRetry.isError).toBeUndefined();
        expect(
          (
            applyRetry.structuredContent as {
              record?: { status?: string };
            }
          )?.record?.status,
        ).toBe("applied");

        // Apply validation errors via MCP SDK
        const applyLongVersion = await client.callTool({
          name: "sqlite_migration_apply",
          arguments: {
            version: `v${"0".repeat(100)}`,
            sql: "CREATE TABLE mcp_never (id INTEGER PRIMARY KEY) STRICT;",
          },
        });
        expect(applyLongVersion.isError).toBe(true);
        expect(getFirstText(applyLongVersion.content)).toContain(
          "VALIDATION_ERROR",
        );

        const applyExtraProp = await client.callTool({
          name: "sqlite_migration_apply",
          arguments: {
            version: "1.0.99-extra",
            sql: "CREATE TABLE mcp_never2 (id INTEGER PRIMARY KEY) STRICT;",
            extraField: true,
          },
        });
        expect(applyExtraProp.isError).toBe(true);
        expect(getFirstText(applyExtraProp.content)).toContain(
          "VALIDATION_ERROR",
        );

        // Recorded-only migration: dryRun=true warns without mutating; dryRun=false marks rolled_back
        await client.callTool({
          name: "sqlite_migration_record",
          arguments: {
            version: "1.0.2-mcp-rec",
            migrationSql:
              "CREATE TABLE mcp_rec_only (id INTEGER PRIMARY KEY) STRICT;",
          },
        });

        const dryRecRollback = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: {
            version: "1.0.2-mcp-rec",
            dryRun: true,
          },
        });
        expect(dryRecRollback.isError).toBeUndefined();
        expect(
          dryRecRollback.structuredContent as {
            success?: boolean;
            dryRun?: boolean;
            rollbackSql?: string | null;
            warning?: string;
          },
        ).toMatchObject({
          success: true,
          dryRun: true,
          rollbackSql: null,
          warning:
            "Migration was recorded — would be marked as rolled_back without executing rollback SQL",
        });
        const recStatusRow = await adapter.executeReadQuery(
          "SELECT status FROM _mcp_migrations WHERE version = '1.0.2-mcp-rec'",
        );
        expect(recStatusRow.rows?.[0]?.["status"]).toBe("recorded");

        const actualRecRollback = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: {
            version: "1.0.2-mcp-rec",
            dryRun: false,
          },
        });
        expect(actualRecRollback.isError).toBeUndefined();
        expect(
          actualRecRollback.structuredContent as {
            success?: boolean;
            dryRun?: boolean;
            warning?: string;
            record?: { status?: string };
          },
        ).toMatchObject({
          success: true,
          dryRun: false,
          warning:
            "Migration was recorded — marked as rolled_back without executing rollback SQL",
        });
        expect(
          (
            actualRecRollback.structuredContent as {
              record?: { status?: string };
            }
          )?.record?.status,
        ).toBe("rolled_back");

        // Rollback savepoint atomicity when second statement fails
        await client.callTool({
          name: "sqlite_migration_apply",
          arguments: {
            version: "1.0.3-mcp-rbfail",
            sql: "CREATE TABLE mcp_rb_1 (id INTEGER PRIMARY KEY) STRICT;",
            rollbackSql:
              "DROP TABLE mcp_rb_1; DROP TABLE nonexistent_rb_tbl;",
          },
        });
        const rbFail = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: {
            version: "1.0.3-mcp-rbfail",
          },
        });
        expect(rbFail.isError).toBeUndefined();
        expect(rbFail.structuredContent).toMatchObject({
          success: false,
          code: "ROLLBACK_EXECUTION_FAILED",
          category: "query",
        });

        const rb1StillExists = await adapter.executeReadQuery(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mcp_rb_1'",
        );
        expect(rb1StillExists.rows?.length).toBe(1);

        // Rollback validation errors (handler-side cross-field and SDK-level id type check)
        const rbEmpty = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: {},
        });
        expect(rbEmpty.isError).toBeUndefined();
        expect(rbEmpty.structuredContent).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });

        const rbBadId = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: { id: "not-a-number" },
        });
        expect(rbBadId.isError).toBe(true);
        expect(getFirstText(rbBadId.content)).toContain("VALIDATION_ERROR");

        // Direct MCP via SDK rejects numeric-string id, string/numeric dryRun, aliases, and invalid id bounds
        for (const badRbArgs of [
          { id: "1" },
          { id: 0 },
          { id: -1 },
          { id: 1.5 },
          { version: "1.0.0-mcp-apply", dryRun: "true" },
          { version: "1.0.0-mcp-apply", dryRun: "'true'" },
          { version: "1.0.0-mcp-apply", dryRun: 1 },
          { migrationId: 1 },
          { dry_run: true },
        ]) {
          const rbSdkErr = await client.callTool({
            name: "sqlite_migration_rollback",
            arguments: badRbArgs,
          });
          expect(rbSdkErr.isError).toBe(true);
          expect(getFirstText(rbSdkErr.content)).toContain("VALIDATION_ERROR");
        }

        // Direct MCP via SDK accepts explicit null optional fields and strips them cleanly
        const rbNullDryTrue = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: {
            id: null,
            version: "1.0.0-mcp-apply",
            dryRun: true,
          },
        });
        expect(rbNullDryTrue.isError).toBeUndefined();
        expect(rbNullDryTrue.structuredContent).toMatchObject({
          success: true,
          dryRun: true,
          rollbackSql: "DROP TABLE mcp_app_t;",
        });

        const rbNullOptDefault = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: {
            id: null,
            version: "1.0.0-mcp-apply",
            dryRun: null,
          },
        });
        expect(rbNullOptDefault.isError).toBeUndefined();
        expect(rbNullOptDefault.structuredContent).toMatchObject({
          success: true,
          dryRun: false,
          rollbackSql: "DROP TABLE mcp_app_t;",
          record: { status: "rolled_back" },
        });

        const rbBothNull = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: { id: null, version: null },
        });
        expect(rbBothNull.isError).toBeUndefined();
        expect(rbBothNull.structuredContent).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });

        const rbBadVer = await client.callTool({
          name: "sqlite_migration_rollback",
          arguments: { version: "bad/ver" },
        });
        expect(rbBadVer.isError).toBeUndefined();
        expect(rbBadVer.structuredContent).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      } finally {
        await client.close();
        await mcpServer.close();
      }
    });

    it("should isolate Direct MCP vs Code Mode validation, normalize dirty persisted statuses, and preserve readonly guard parity for apply & rollback", async () => {
      await tools.get("sqlite_migration_init")?.({});

      // Code Mode apply accepts aliases, sql: null fallback, Date appliedAt, and Map/Set containers
      const cmApply1 = (await codeModeTools.get("sqlite_migration_apply")?.({
        version: "1.0.0-cm-apply",
        sql: null,
        migrationSql: "CREATE TABLE cm_app_1 (id INTEGER PRIMARY KEY) STRICT;",
        downSql: "DROP TABLE cm_app_1;",
        origin: "drizzle",
        appliedAt: new Date("2026-06-01T00:00:00Z"),
      })) as {
        success: boolean;
        record: { id: number; sourceSystem: string; appliedAt: string };
      };
      expect(cmApply1.success).toBe(true);
      expect(cmApply1.record.sourceSystem).toBe("drizzle");
      expect(cmApply1.record.appliedAt).toBe("2026-06-01T00:00:00.000Z");

      const cmApplyMap = (await codeModeTools.get("sqlite_migration_apply")?.(
        new Map<string, unknown>([
          ["version", "1.0.1-cm-map"],
          ["upSql", "CREATE TABLE cm_app_2 (id INTEGER PRIMARY KEY) STRICT;"],
          ["undoSql", "DROP TABLE cm_app_2;"],
        ]),
      )) as { success: boolean; record: { id: number } };
      expect(cmApplyMap.success).toBe(true);

      // Code Mode rollback accepts BigInt id, string booleans, aliases, and Map/Set containers
      const cmRbMap = (await codeModeTools.get("sqlite_migration_rollback")?.(
        new Map<string, unknown>([
          ["migration_id", BigInt(cmApply1.record.id)],
          ["dry_run", "'true'"],
        ]),
      )) as { success: boolean; dryRun: boolean; rollbackSql: string };
      expect(cmRbMap.success).toBe(true);
      expect(cmRbMap.dryRun).toBe(true);
      expect(cmRbMap.rollbackSql).toBe("DROP TABLE cm_app_1;");

      const cmRbSet = (await codeModeTools.get("sqlite_migration_rollback")?.(
        new Set([{ version: "1.0.1-cm-map", dryRun: "false" }]),
      )) as { success: boolean; dryRun: boolean; record: { status: string } };
      expect(cmRbSet.success).toBe(true);
      expect(cmRbSet.dryRun).toBe(false);
      expect(cmRbSet.record.status).toBe("rolled_back");

      // Direct MCP rejects aliases, sql: null, Date, BigInt, containers, symbols, and own __proto__
      const symApply: Record<PropertyKey, unknown> = {
        version: "1.0.2-sym",
        sql: "CREATE TABLE t_sym (id INT);",
        [Symbol("dirty")]: true,
      };
      const protoApply: Record<string, unknown> = {
        version: "1.0.2-proto",
        sql: "CREATE TABLE t_proto (id INT);",
      };
      Object.defineProperty(protoApply, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      });
      const nonEnumCtorApply: Record<string, unknown> = {
        version: "1.0.2-ctor",
        sql: "CREATE TABLE t_ctor (id INT);",
      };
      Object.defineProperty(nonEnumCtorApply, "constructor", {
        value: { polluted: true },
        enumerable: false,
      });
      const inheritedApply = Object.assign(
        Object.create({ inherited: true }) as Record<string, unknown>,
        {
          version: "1.0.2-inh",
          sql: "CREATE TABLE t_inh (id INT);",
        },
      );
      const cyclicApply: Record<string, unknown> = {
        version: "1.0.2-cyc",
        sql: "CREATE TABLE t_cyc (id INT);",
      };
      cyclicApply["extra"] = cyclicApply;

      for (const badDirectApply of [
        { version: "1.0.2-a", upSql: "CREATE TABLE t_a (id INT);" },
        { version: "1.0.2-b", query: "CREATE TABLE t_b (id INT);" },
        { version: "1.0.2-c", migration_sql: "CREATE TABLE t_c (id INT);" },
        { version: "1.0.2-d", sql: "CREATE TABLE t_d (id INT);", origin: "flyway" },
        { version: "1.0.2-e", sql: null, migrationSql: "CREATE TABLE t_e (id INT);" },
        { version: "1.0.2-f", sql: "CREATE TABLE t_f (id INT);", appliedAt: new Date() },
        new Date(),
        new WeakSet(),
        new Set(["1.0.2"]),
        new Map([["version", "1.0.2"], ["sql", "CREATE TABLE t_g (id INT);"]]),
        ["1.0.2"],
        null,
        undefined,
        symApply,
        protoApply,
        nonEnumCtorApply,
        inheritedApply,
        cyclicApply,
      ]) {
        const err = (await tools.get("sqlite_migration_apply")?.(
          badDirectApply,
        )) as { success: boolean; code: string; error: string };
        expect(err.success).toBe(false);
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.error).not.toContain("received symbol");
      }

      const symRb: Record<PropertyKey, unknown> = {
        id: 1,
        [Symbol("dirty")]: true,
      };
      const protoRb: Record<string, unknown> = { id: 1 };
      Object.defineProperty(protoRb, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      });
      const nonEnumCtorRb: Record<string, unknown> = { id: 1 };
      Object.defineProperty(nonEnumCtorRb, "constructor", {
        value: { polluted: true },
        enumerable: false,
      });
      const inheritedRb = Object.assign(
        Object.create({ inherited: true }) as Record<string, unknown>,
        { id: 1 },
      );
      const cyclicRb: Record<string, unknown> = { id: 1 };
      cyclicRb["extra"] = cyclicRb;

      for (const badDirectRb of [
        { migrationId: 1 },
        { migration_id: "1" },
        { version: "1.0.0-cm-apply", dry_run: true },
        { id: "1" },
        { id: 1n },
        { id: 0 },
        { id: -0 },
        { id: -1 },
        { id: 1.5 },
        { id: NaN },
        { id: Infinity },
        { version: "1.0.0-cm-apply", dryRun: "true" },
        { version: "1.0.0-cm-apply", dryRun: "'true'" },
        { version: new Set(["1.0.0-cm-apply"]) },
        new Date(),
        new WeakSet(),
        new Set([{ id: 1 }]),
        new Map([["id", 1]]),
        [1],
        null,
        undefined,
        symRb,
        protoRb,
        nonEnumCtorRb,
        inheritedRb,
        cyclicRb,
      ]) {
        const err = (await tools.get("sqlite_migration_rollback")?.(
          badDirectRb,
        )) as { success: boolean; code: string; error: string };
        expect(err.success).toBe(false);
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.error).not.toContain("received symbol");
      }

      // Code Mode rejects dirty Set/Map containers, prototype-spoofed/dirty Dates, and blank canonical overrides without leaking "received symbol"
      const dirtyRbSet = new Set([{ id: 1 }]);
      Object.defineProperty(dirtyRbSet, "__proto__", {
        value: {},
        enumerable: false,
      });
      const dirtyRbMap = new Map<string, unknown>([["id", 1]]);
      Object.defineProperty(dirtyRbMap, "constructor", {
        value: {},
        enumerable: false,
      });
      const protoSpoofDate = Object.assign(
        Object.create({ [Symbol.toStringTag]: "Date" }) as Record<
          string,
          unknown
        >,
        { getTime: () => 0 },
      );
      const dirtyDate = Object.assign(new Date("2026-06-01T00:00:00Z"), {
        extra: 1,
      });

      for (const badCmApply of [
        new WeakSet(),
        new Set([new WeakSet()]),
        {
          version: "1.0.2-proto-date",
          sql: "CREATE TABLE t_pdate (id INT);",
          appliedAt: protoSpoofDate,
        },
        {
          version: "1.0.2-dirty-date",
          sql: "CREATE TABLE t_ddate (id INT);",
          appliedAt: dirtyDate,
        },
        {
          version: "1.0.2-blank-sql",
          sql: "",
          upSql: "CREATE TABLE t_bsql (id INT);",
        },
      ]) {
        const err = (await codeModeTools.get("sqlite_migration_apply")?.(
          badCmApply,
        )) as { success: boolean; code: string; error: string };
        expect(err.success).toBe(false);
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.error).not.toContain("received symbol");
      }

      for (const badCmRb of [
        dirtyRbSet,
        dirtyRbMap,
        new WeakSet(),
        new Set([new WeakSet()]),
        { id: "", version: "1.0.0-cm-apply" },
        { id: "   ", version: "1.0.0-cm-apply" },
        { id: "", migrationId: cmApply1.record.id },
        { version: "", migrationId: cmApply1.record.id },
        { dryRun: "", dry_run: true, version: "1.0.0-cm-apply" },
      ]) {
        const err = (await codeModeTools.get("sqlite_migration_rollback")?.(
          badCmRb,
        )) as { success: boolean; code: string; error: string };
        expect(err.success).toBe(false);
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.error).not.toContain("received symbol");
      }

      // Schema exports validate Direct MCP vs Code Mode split cleanly without leaking "received symbol"
      expect(() =>
        MigrationApplyValidationSchema.parse({
          version: "1.0.3",
          upSql: "CREATE TABLE t (id INT);",
        }),
      ).toThrow();
      expect(
        MigrationApplyCodeModeValidationSchema.parse({
          version: "1.0.3",
          upSql: "CREATE TABLE t (id INT);",
        }).sql,
      ).toBe("CREATE TABLE t (id INT);");
      expect(() =>
        MigrationRollbackValidationSchema.parse({ id: "1" }),
      ).toThrow();
      const rbDirectWeakSet = MigrationRollbackValidationSchema.safeParse(
        new WeakSet(),
      );
      expect(rbDirectWeakSet.success).toBe(false);
      if (!rbDirectWeakSet.success) {
        expect(rbDirectWeakSet.error.issues[0]?.message).not.toContain(
          "received symbol",
        );
      }
      const rbCmWeakSet = MigrationRollbackCodeModeValidationSchema.safeParse(
        new WeakSet(),
      );
      expect(rbCmWeakSet.success).toBe(false);
      if (!rbCmWeakSet.success) {
        expect(rbCmWeakSet.error.issues[0]?.message).not.toContain(
          "received symbol",
        );
      }
      expect(
        MigrationRollbackCodeModeValidationSchema.parse({
          migration_id: "1",
          dry_run: "'true'",
        }),
      ).toEqual({ id: 1, dryRun: true });

      // Dirty persisted status normalization in apply & rollback
      const dirtyAppSql = "CREATE TABLE dirty_app (id INT);";
      await adapter.executeQuery(
        `INSERT INTO "main"."_mcp_migrations" (version, migration_sql, rollback_sql, migration_hash, source_system, status)
         VALUES ('1.0.4-dirty-applied', ?, 'DROP TABLE dirty_app;', ?, 'manual', '  APPLIED  ')`,
        [dirtyAppSql, hashMigration(dirtyAppSql)],
      );
      await adapter.executeQuery(
        `INSERT INTO "main"."_mcp_migrations" (version, migration_sql, rollback_sql, migration_hash, source_system, status)
         VALUES ('1.0.5-dirty-rb', 'CREATE TABLE dirty_rb (id INT);', 'DROP TABLE dirty_rb;', 'hash_dirty_rb', 'manual', 'ROLLED-BACK')`,
      );
      await adapter.executeQuery(
        `INSERT INTO "main"."_mcp_migrations" (version, migration_sql, rollback_sql, migration_hash, source_system, status)
         VALUES ('1.0.6-dirty-rec', 'CREATE TABLE dirty_rec (id INT);', 'DROP TABLE dirty_rec;', 'hash_dirty_rec', 'manual', '  RECORDED  ')`,
      );

      const dupDirtyHash = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.4-dirty-applied",
        sql: dirtyAppSql,
      })) as { success: boolean; code: string };
      expect(dupDirtyHash.success).toBe(false);
      expect(dupDirtyHash.code).toBe("DUPLICATE_MIGRATION");

      const dupDirtyVersion = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.4-dirty-applied",
        sql: "CREATE TABLE dirty_app_other (id INT);",
      })) as { success: boolean; code: string };
      expect(dupDirtyVersion.success).toBe(false);
      expect(dupDirtyVersion.code).toBe("DUPLICATE_VERSION");

      const alreadyDirtyRb = (await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.5-dirty-rb",
      })) as { success: boolean; code: string };
      expect(alreadyDirtyRb.success).toBe(false);
      expect(alreadyDirtyRb.code).toBe("ALREADY_ROLLED_BACK");

      const recDirtyRb = (await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.6-dirty-rec",
        dryRun: true,
      })) as { success: boolean; dryRun: boolean; rollbackSql: null; warning: string };
      expect(recDirtyRb.success).toBe(true);
      expect(recDirtyRb.dryRun).toBe(true);
      expect(recDirtyRb.rollbackSql).toBeNull();
      expect(recDirtyRb.warning).toContain("recorded");

      // Code Mode positional & readonly guard parity
      const roApi = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "migration-part2-ro",
        scopes: ["read", "write", "admin"],
        readonly: true,
      });
      const roBindings = roApi.createSandboxBindings();
      wrapReadonlyGuards(roApi, adapter.getToolDefinitions(), roBindings, adapter as never);
      const roMigration = roApi.migration as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;

      const roDryOk = await roMigration["rollback"]!(
        cmApply1.record.id,
        "'true'",
      );
      expect(roDryOk["success"]).toBe(true);
      expect(roDryOk["dryRun"]).toBe(true);

      const roDryBlocked = await roMigration["undo"]!(
        "1.0.0-cm-apply",
        "false",
      );
      expect(roDryBlocked["success"]).toBe(false);
      expect(roDryBlocked["code"]).toBe("CODEMODE_READONLY_VIOLATION");

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "migration-part2-cm",
        scopes: ["read", "write", "admin"],
      });
      const cmPosApply = (await api.migration.migrationApply(
        "1.0.7-cm-pos",
        "CREATE TABLE t_cm_apply_pos (id INTEGER PRIMARY KEY) STRICT;",
        "Positional apply",
        "DROP TABLE t_cm_apply_pos;",
      )) as { success: boolean; record?: { id: number; status: string } };
      expect(cmPosApply.success).toBe(true);
      expect(cmPosApply.record?.status).toBe("applied");

      const cmPosRb = (await api.migration.rollback(
        cmPosApply.record?.id,
        false,
      )) as { success: boolean; record?: { status: string } };
      expect(cmPosRb.success).toBe(true);
      expect(cmPosRb.record?.status).toBe("rolled_back");
    });
  });

  describe("WASM SqliteAdapter MCP parity (init, record, apply, rollback)", () => {
    let wasmAdapter: SqliteAdapter;
    let mcpServer: McpServer;
    let client: Client;

    beforeEach(async () => {
      wasmAdapter = new SqliteAdapter();
      await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
      mcpServer = new McpServer({ name: "test-wasm-mig", version: "1.0.0" });
      applyErrorPatch(mcpServer);
      wasmAdapter.registerTools(mcpServer, {
        raw: "migration,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["migration"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      client = new Client({ name: "test-wasm-client", version: "1.0.0" });
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);
    });

    afterEach(async () => {
      clearToolScopes();
      await client.close();
      await mcpServer.close();
      await wasmAdapter.disconnect();
    });

    it("matches Native behavior for init, record, strict Direct MCP validation, and duplicate detection", async () => {
      const preInit = await client.callTool({
        name: "sqlite_migration_record",
        arguments: {
          version: "1.0.0-wasm",
          sql: "CREATE TABLE wasm_rec_t (id INTEGER PRIMARY KEY) STRICT;",
        },
      });
      expect(preInit.isError).toBeUndefined();
      expect(preInit.structuredContent).toMatchObject({
        success: false,
        code: "MIGRATION_NOT_INITIALIZED",
      });

      const init1 = await client.callTool({
        name: "sqlite_migration_init",
        arguments: {},
      });
      expect(init1.isError).toBeUndefined();
      expect(init1.structuredContent).toMatchObject({
        success: true,
        tableCreated: true,
        tableName: "_mcp_migrations",
        existingRecords: 0,
      });

      const rec1 = await client.callTool({
        name: "sqlite_migration_record",
        arguments: {
          version: "1.0.0-wasm",
          sql: "CREATE TABLE wasm_rec_t (id INTEGER PRIMARY KEY) STRICT;",
          sourceSystem: "agent",
          appliedAt: "2026-11-18T12:00:00Z",
        },
      });
      expect(rec1.isError).toBeUndefined();
      expect(rec1.structuredContent).toMatchObject({
        success: true,
        record: {
          version: "1.0.0-wasm",
          status: "recorded",
          sourceSystem: "agent",
          appliedAt: "2026-11-18T12:00:00.000Z",
        },
      });

      const dupHash = await client.callTool({
        name: "sqlite_migration_record",
        arguments: {
          version: "1.0.1-wasm",
          sql: "CREATE TABLE wasm_rec_t (id INTEGER PRIMARY KEY) STRICT;",
        },
      });
      expect(dupHash.isError).toBeUndefined();
      expect(dupHash.structuredContent).toMatchObject({
        success: false,
        code: "DUPLICATE_MIGRATION",
      });

      const badAlias = await client.callTool({
        name: "sqlite_migration_record",
        arguments: {
          version: "1.0.2-wasm",
          upSql: "CREATE TABLE wasm_bad (id INTEGER PRIMARY KEY) STRICT;",
        },
      });
      expect(badAlias.isError).toBe(true);
      const badAliasText =
        (badAlias.content[0] as { type: string; text: string })?.text ?? "";
      expect(badAliasText).toContain("VALIDATION_ERROR");

      const init2 = await client.callTool({
        name: "sqlite_migration_init",
        arguments: {},
      });
      expect(init2.structuredContent).toMatchObject({
        success: true,
        tableCreated: false,
        existingRecords: 1,
      });
    });

    it("matches Native behavior for apply, savepoint rollback, dryRun, rollback, and strict Direct MCP validation", async () => {
      await client.callTool({
        name: "sqlite_migration_init",
        arguments: {},
      });

      const applyOk = await client.callTool({
        name: "sqlite_migration_apply",
        arguments: {
          version: "2.0.0-wasm",
          sql: "CREATE TABLE wasm_app_t (id INTEGER PRIMARY KEY) STRICT;",
          rollbackSql: "DROP TABLE wasm_app_t;",
        },
      });
      expect(applyOk.isError).toBeUndefined();
      expect(applyOk.structuredContent).toMatchObject({
        success: true,
        record: {
          version: "2.0.0-wasm",
          status: "applied",
        },
      });

      const applyFail = await client.callTool({
        name: "sqlite_migration_apply",
        arguments: {
          version: "2.0.1-wasm-fail",
          sql: "CREATE TABLE wasm_fail_t (id INTEGER PRIMARY KEY) STRICT; INSERT INTO missing_tbl VALUES (1);",
          rollbackSql: "DROP TABLE IF EXISTS wasm_fail_t;",
        },
      });
      expect(applyFail.isError).toBeUndefined();
      expect(applyFail.structuredContent).toMatchObject({
        success: false,
        code: "MIGRATION_EXECUTION_FAILED",
      });

      const failTbl = await wasmAdapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wasm_fail_t'",
      );
      expect(failTbl.rows?.length ?? 0).toBe(0);

      const retryOk = await client.callTool({
        name: "sqlite_migration_apply",
        arguments: {
          version: "2.0.1-wasm-fail",
          sql: "CREATE TABLE wasm_fail_t (id INTEGER PRIMARY KEY) STRICT;",
        },
      });
      expect(retryOk.isError).toBeUndefined();
      expect(retryOk.structuredContent).toMatchObject({
        success: true,
        record: { status: "applied" },
      });

      const dryRunRb = await client.callTool({
        name: "sqlite_migration_rollback",
        arguments: {
          version: "2.0.1-wasm-fail",
          dryRun: true,
        },
      });
      expect(dryRunRb.isError).toBeUndefined();
      expect(dryRunRb.structuredContent).toMatchObject({
        success: true,
        dryRun: true,
        rollbackSql: "DROP TABLE IF EXISTS wasm_fail_t;",
      });

      const actualRb = await client.callTool({
        name: "sqlite_migration_rollback",
        arguments: {
          version: "2.0.1-wasm-fail",
          dryRun: false,
        },
      });
      expect(actualRb.isError).toBeUndefined();
      expect(actualRb.structuredContent).toMatchObject({
        success: true,
        dryRun: false,
        record: { status: "rolled_back" },
      });

      const alreadyRb = await client.callTool({
        name: "sqlite_migration_rollback",
        arguments: { version: "2.0.1-wasm-fail" },
      });
      expect(alreadyRb.isError).toBeUndefined();
      expect(alreadyRb.structuredContent).toMatchObject({
        success: false,
        code: "ALREADY_ROLLED_BACK",
      });

      const badDirectId = await client.callTool({
        name: "sqlite_migration_rollback",
        arguments: { id: "1" },
      });
      expect(badDirectId.isError).toBe(true);
      const badDirectIdText =
        (badDirectId.content[0] as { type: string; text: string })?.text ?? "";
      expect(badDirectIdText).toContain("VALIDATION_ERROR");

      const badDirectAlias = await client.callTool({
        name: "sqlite_migration_apply",
        arguments: {
          version: "2.0.2-wasm-bad",
          upSql: "CREATE TABLE wasm_bad_t (id INT);",
        },
      });
      expect(badDirectAlias.isError).toBe(true);
      const badDirectAliasText =
        (badDirectAlias.content[0] as { type: string; text: string })?.text ?? "";
      expect(badDirectAliasText).toContain("VALIDATION_ERROR");
    });

    it("matches Native behavior for migration_history and migration_status including strict Direct MCP validation", async () => {
      // Uninitialized state
      const preInitStatus = await client.callTool({
        name: "sqlite_migration_status",
        arguments: {},
      });
      expect(preInitStatus.isError).toBeUndefined();
      expect(preInitStatus.structuredContent).toMatchObject({
        success: true,
        initialized: false,
        latestVersion: null,
        counts: { total: 0, applied: 0, recorded: 0, rolledBack: 0, failed: 0 },
        sourceSystems: [],
      });

      const preInitHistory = await client.callTool({
        name: "sqlite_migration_history",
        arguments: {},
      });
      expect(preInitHistory.isError).toBeUndefined();
      expect(preInitHistory.structuredContent).toMatchObject({
        success: false,
        code: "MIGRATION_NOT_INITIALIZED",
      });

      await client.callTool({
        name: "sqlite_migration_init",
        arguments: {},
      });

      await client.callTool({
        name: "sqlite_migration_apply",
        arguments: {
          version: "3.0.0-wasm-h1",
          sql: "CREATE TABLE wasm_h1 (id INTEGER PRIMARY KEY) STRICT;",
          rollbackSql: "DROP TABLE wasm_h1;",
          sourceSystem: "agent",
          appliedAt: "2026-02-01T10:00:00Z",
        },
      });
      await client.callTool({
        name: "sqlite_migration_record",
        arguments: {
          version: "3.0.1-wasm-h2",
          sql: "CREATE TABLE wasm_h2 (id INTEGER PRIMARY KEY) STRICT;",
          sourceSystem: "  prisma  ",
          appliedAt: "2026-02-02T10:00:00Z",
        },
      });
      await client.callTool({
        name: "sqlite_migration_rollback",
        arguments: { version: "3.0.0-wasm-h1" },
      });

      const statusOk = await client.callTool({
        name: "sqlite_migration_status",
        arguments: {},
      });
      expect(statusOk.isError).toBeUndefined();
      expect(statusOk.structuredContent).toMatchObject({
        success: true,
        initialized: true,
        latestVersion: "3.0.1-wasm-h2",
        latestAppliedAt: "2026-02-02T10:00:00.000Z",
        counts: { total: 2, applied: 0, recorded: 1, rolledBack: 1, failed: 0 },
        sourceSystems: ["agent", "prisma"],
      });

      const histFiltered = await client.callTool({
        name: "sqlite_migration_history",
        arguments: {
          status: "rolled_back",
          sourceSystem: "agent",
          compact: true,
        },
      });
      expect(histFiltered.isError).toBeUndefined();
      expect(histFiltered.structuredContent).toMatchObject({
        success: true,
        total: 1,
        limit: 50,
        offset: 0,
      });
      const histRecords = (
        histFiltered.structuredContent as {
          records: Record<string, unknown>[];
        }
      ).records;
      expect(histRecords).toHaveLength(1);
      expect(histRecords[0]).not.toHaveProperty("migrationHash");
      expect(histRecords[0]).not.toHaveProperty("sourceSystem");

      // Strict Direct MCP rejection on WASM
      const badHistAlias = await client.callTool({
        name: "sqlite_migration_history",
        arguments: { source_system: "agent" },
      });
      expect(badHistAlias.isError).toBe(true);
      expect(
        (badHistAlias.content[0] as { type: string; text: string })?.text ?? "",
      ).toContain("VALIDATION_ERROR");

      const badHistType = await client.callTool({
        name: "sqlite_migration_history",
        arguments: { limit: "10" },
      });
      expect(badHistType.isError).toBe(true);
      expect(
        (badHistType.content[0] as { type: string; text: string })?.text ?? "",
      ).toContain("VALIDATION_ERROR");

      const badStatusExtra = await client.callTool({
        name: "sqlite_migration_status",
        arguments: { extra: 1 },
      });
      expect(badStatusExtra.isError).toBe(true);
      expect(
        (badStatusExtra.content[0] as { type: string; text: string })?.text ??
          "",
      ).toContain("VALIDATION_ERROR");

      for (const blankSrc of ["", "   "]) {
        const badHistBlankSrc = await client.callTool({
          name: "sqlite_migration_history",
          arguments: { sourceSystem: blankSrc },
        });
        expect(badHistBlankSrc.isError).toBe(true);
        expect(
          (badHistBlankSrc.content[0] as { type: string; text: string })
            ?.text ?? "",
        ).toContain("VALIDATION_ERROR");
      }

      // Tab/newline-padded status values match consistently across status and history
      await wasmAdapter.executeQuery(
        `INSERT INTO "main"."_mcp_migrations" (version, migration_sql, migration_hash, source_system, applied_at, status)
         VALUES ('3.0.2-wasm-tab', 'CREATE TABLE wasm_tab (id INT)', 'hash_wasm_tab', 'cli', '2026-02-03T10:00:00Z', char(9) || 'APPLIED' || char(10))`,
      );
      const tabStatus = await client.callTool({
        name: "sqlite_migration_status",
        arguments: {},
      });
      expect(tabStatus.isError).toBeUndefined();
      expect(tabStatus.structuredContent).toMatchObject({
        success: true,
        latestVersion: "3.0.2-wasm-tab",
        counts: { total: 3, applied: 1, recorded: 1, rolledBack: 1, failed: 0 },
      });
      const tabHist = await client.callTool({
        name: "sqlite_migration_history",
        arguments: { status: "applied" },
      });
      expect(tabHist.isError).toBeUndefined();
      expect(tabHist.structuredContent).toMatchObject({
        success: true,
        total: 1,
      });
    });

    it("sanitizes DB-sourced migration_hash before savepoint interpolation in rollback", async () => {
      await tools.get("sqlite_migration_init")?.({});
      await adapter.executeWriteQuery("CREATE TABLE crafted_tbl (id INT)");
      await adapter.executeWriteQuery(
        `INSERT INTO "main"."_mcp_migrations" (version, description, migration_sql, rollback_sql, migration_hash, applied_by, status)
         VALUES ('9.9.9', 'crafted hash', 'CREATE TABLE crafted_tbl (id INT)', 'DROP TABLE crafted_tbl', 'x"; CREATE TABLE pwned (id INT); --', 'test', 'applied')`,
      );

      const rbRes = (await tools.get("sqlite_migration_rollback")?.({
        version: "9.9.9",
      })) as { success: boolean; code?: string };
      expect(rbRes.success).toBe(true);

      const pwnedCheck = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='pwned'",
      );
      expect(pwnedCheck.rows).toEqual([]);
    });
  });
});
