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
  MigrationRecordSchema,
  MigrationApplySchema,
  MigrationRollbackSchema,
  MigrationHistorySchema,
  MigrationStatusSchema,
} from "../../../../src/adapters/sqlite/schemas/migration.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Migration Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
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
      expect(recordJsonSchema.required).toEqual(["version"]);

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
        expect(recordTool?.inputSchema.required).toEqual(["version"]);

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
        tableCreated: boolean;
      };
      expect(nullInit.success).toBe(true);
      expect(nullInit.tableCreated).toBe(false);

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
        upSql: 'CREATE TRIGGER"tr1"AFTER INSERT ON"users"BEGIN SELECT 1; END;',
      })) as { success: boolean };
      expect(trig.success).toBe(true);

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

    it("should handle null sql/alias fallbacks, origin/system aliases, and Date instances in appliedAt", async () => {
      await tools.get("sqlite_migration_init")?.({});

      const res1 = (await tools.get("sqlite_migration_record")?.({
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

      const res2 = (await tools.get("sqlite_migration_record")?.({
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

      const invalidDateRes = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.2",
        sql: "CREATE TABLE t_bad_date (id INT);",
        appliedAt: new Date("invalid-date"),
      })) as { success: boolean; code: string; error: string };
      expect(invalidDateRes.success).toBe(false);
      expect(invalidDateRes.error).toContain("appliedAt");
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

    it("should expose MCP JSON Schema properties in tools/list, handle undefined params, and remain idempotent after SDK pre-parse", async () => {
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

      const mcpServer = new McpServer({ name: "test", version: "1.0.0" });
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
        expect(statusTool?.inputSchema.additionalProperties).toBe(false);
      } finally {
        await client.close();
        await mcpServer.close();
      }

      await tools.get("sqlite_migration_init")?.({});
      await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE hist_undef (id INTEGER PRIMARY KEY)",
        sourceSystem: "agent",
      });

      const undefRes = (await tools.get("sqlite_migration_history")?.(
        undefined,
      )) as {
        success: boolean;
        total: number;
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.total).toBe(1);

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
      expect(applyJsonSchema.required).toEqual(["version"]);
      expect(rollbackJsonSchema.additionalProperties).toBe(false);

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
        expect(applyTool?.inputSchema.required).toEqual(["version"]);
        expect(applyTool?.inputSchema.properties).toHaveProperty("sql");
        expect(applyTool?.inputSchema.properties).toHaveProperty("migrationSql");
        expect(applyTool?.inputSchema.properties).toHaveProperty("rollbackSql");

        expect(rollbackTool).toBeDefined();
        expect(rollbackTool?.inputSchema.additionalProperties).toBe(false);
        expect(rollbackTool?.inputSchema.properties).toHaveProperty("id");
        expect(rollbackTool?.inputSchema.properties).toHaveProperty("version");
        expect(rollbackTool?.inputSchema.properties).toHaveProperty("dryRun");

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
          category: "domain",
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
          category: "domain",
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
      } finally {
        await client.close();
        await mcpServer.close();
      }
    });
  });
});
