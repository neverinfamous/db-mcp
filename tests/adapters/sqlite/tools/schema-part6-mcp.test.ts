/**
 * Schema Part 6 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_list_constraints` and `sqlite_alter_table`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions)
 * - Pre-parse + validation idempotency (`notNull` vs `nullable` default, aliases, `null` fallbacks)
 * - Angle-bracket (`<` / `>`) `CHECK` and `GENERATED ALWAYS AS (...) VIRTUAL` expressions over MCP
 * - Unattached schema precedence (`ghost_db.spatial_ref_sys` -> `DATABASE_NOT_FOUND`)
 * - Outer-quoted catalog protection (`"main.sqlite_master"` -> `SYSTEM_TABLE_PROTECTED`)
 * - SpatiaLite system table/view & FTS5/R-Tree shadow table guards (including WASM fallback)
 * - Structured `VALIDATION_ERROR` on empty `{}` args, unknown keys, and non-plain objects
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  AlterTableSchema,
  AlterTableValidationSchema,
  ListConstraintsSchema,
  ListConstraintsValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/schema.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first: unknown = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { rawText: raw };
    }
  }
  return {};
}

describe("Schema Tools Part 6 (List Constraints & Alter Table MCP Contract)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(`
      CREATE TABLE parent_accounts (
        org_id INTEGER NOT NULL,
        acct_id INTEGER NOT NULL,
        PRIMARY KEY (org_id, acct_id)
      ) WITHOUT ROWID, STRICT
    `);
    await adapter.executeWriteQuery(`
      CREATE TABLE simple_ref (
        id INTEGER PRIMARY KEY
      ) STRICT
    `);
    await adapter.executeWriteQuery(`
      CREATE TABLE member_scores (
        id INTEGER PRIMARY KEY,
        org_id INTEGER NOT NULL,
        acct_id INTEGER NOT NULL,
        ref_id INTEGER REFERENCES simple_ref ON DELETE SET NULL,
        email TEXT UNIQUE NOT NULL,
        age INTEGER NOT NULL CHECK (age >= 18 AND age < 120),
        score INTEGER NOT NULL DEFAULT 50,
        min_val INTEGER NOT NULL DEFAULT 1,
        max_val INTEGER NOT NULL DEFAULT 100,
        qty INTEGER NOT NULL DEFAULT 1,
        CONSTRAINT chk_bounds CHECK ((min_val > 0) AND (max_val <= 1000)),
        FOREIGN KEY (org_id, acct_id) REFERENCES parent_accounts(org_id, acct_id) ON DELETE CASCADE ON UPDATE RESTRICT
      ) STRICT
    `);
    await adapter.executeWriteQuery(
      "CREATE UNIQUE INDEX idx_scores_qty_pos ON member_scores(email, qty) WHERE qty > 0",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.scores" (id INTEGER PRIMARY KEY, "dot.col" INTEGER NOT NULL DEFAULT 1) WITHOUT ROWID, STRICT',
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_member_scores AS SELECT id, email, score FROM member_scores",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE bounds_rtree USING rtree(id, minX, maxX, minY, maxY)",
    );

    directTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context as never));
    }

    mcpServer = new McpServer({ name: "test-schema-part6", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "core,schema,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["core", "schema"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("should expose full MCP JSON Schema properties, descriptions, and additionalProperties: false", async () => {
    expect(ListConstraintsSchema._zod.def.type).toBe("object");
    expect(AlterTableSchema._zod.def.type).toBe("object");

    const lcJsonSchema = z.toJSONSchema(ListConstraintsSchema, { io: "input" });
    expect(lcJsonSchema.type).toBe("object");
    expect(lcJsonSchema.additionalProperties).toBe(false);
    expect(lcJsonSchema.required).toBeUndefined();

    const expectedLcProps = [
      "alias",
      "database",
      "db",
      "name",
      "schema",
      "table",
      "tableName",
      "target",
      "tbl",
    ];
    expect(
      lcJsonSchema.properties !== undefined
        ? Object.keys(lcJsonSchema.properties).sort()
        : [],
    ).toEqual(expectedLcProps);

    if (isRecord(lcJsonSchema.properties)) {
      for (const propVal of Object.values(lcJsonSchema.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
    }

    const alterJsonSchema = z.toJSONSchema(AlterTableSchema, { io: "input" });
    expect(alterJsonSchema.type).toBe("object");
    expect(alterJsonSchema.additionalProperties).toBe(false);
    expect(alterJsonSchema.required).toBeUndefined();

    const expectedAlterProps = [
      "action",
      "alias",
      "col",
      "column",
      "columnName",
      "columnType",
      "dataType",
      "database",
      "db",
      "default",
      "defaultValue",
      "name",
      "newColumn",
      "newColumnName",
      "newName",
      "newTable",
      "newTableName",
      "notNull",
      "nullable",
      "op",
      "operation",
      "schema",
      "table",
      "tableName",
      "target",
      "tbl",
      "to",
      "type",
    ];
    expect(
      alterJsonSchema.properties !== undefined
        ? Object.keys(alterJsonSchema.properties).sort()
        : [],
    ).toEqual(expectedAlterProps);

    if (isRecord(alterJsonSchema.properties)) {
      for (const propVal of Object.values(alterJsonSchema.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
    }

    const listResult = await client.listTools();
    const lcTool = listResult.tools.find(
      (t) => t.name === "sqlite_list_constraints",
    );
    const alterTool = listResult.tools.find(
      (t) => t.name === "sqlite_alter_table",
    );
    expect(lcTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      lcTool?.inputSchema.properties !== undefined
        ? Object.keys(lcTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedLcProps);
    expect(alterTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      alterTool?.inputSchema.properties !== undefined
        ? Object.keys(alterTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedAlterProps);
  });

  it("should preserve alias resolution and notNull inversion across pre-parse + validation schemas", () => {
    const lcPre = ListConstraintsSchema.parse({
      target: "member_scores",
      database: "main",
      table: null,
      schema: null,
    });
    const lcFinal = ListConstraintsValidationSchema.parse(lcPre);
    expect(lcFinal.table).toBe("member_scores");
    expect(lcFinal.schema).toBe("main");

    // Verify AlterTableSchema pre-parse does NOT clobber `notNull: true` with `nullable: true`
    const alterPre = AlterTableSchema.parse({
      tableName: "member_scores",
      action: "ADD_COLUMN",
      col: "tier",
      dataType: "INTEGER",
      notNull: true,
      default: 1,
      db: "main",
      table: null,
      operation: null,
      nullable: null,
    });
    expect(alterPre.nullable).toBeUndefined();
    const alterFinal = AlterTableValidationSchema.parse(alterPre);
    expect(alterFinal.table).toBe("member_scores");
    expect(alterFinal.operation).toBe("add_column");
    expect(alterFinal.column).toBe("tier");
    expect(alterFinal.type).toBe("INTEGER");
    expect(alterFinal.nullable).toBe(false);
    expect(alterFinal.defaultValue).toBe(1);
    expect(alterFinal.schema).toBe("main");

    // Direct validation schema supports snake_case aliases without failing .strict()
    const snakeParsed = AlterTableValidationSchema.parse({
      table_name: "member_scores",
      op: "rename_col",
      column_name: "qty",
      new_column_name: "quantity",
      not_null: false,
    });
    expect(snakeParsed.table).toBe("member_scores");
    expect(snakeParsed.operation).toBe("rename_column");
    expect(snakeParsed.column).toBe("qty");
    expect(snakeParsed.newName).toBe("quantity");
  });

  it("should inspect < and > CHECK constraints, composite PK/FKs, partial unique indexes, dotted tables, temp tables, and views over MCP", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_scores (tid INTEGER PRIMARY KEY, val INTEGER CHECK (val > 10 AND val < 99))",
    );

    const mainRes = await client.callTool({
      name: "sqlite_list_constraints",
      arguments: { table: "member_scores" },
    });
    const mainPayload = extractToolPayload(mainRes);
    expect(mainPayload["success"]).toBe(true);
    expect(mainPayload["primaryKey"]).toEqual(["id"]);
    expect(mainPayload["checkConstraints"]).toEqual([
      "age >= 18 AND age < 120",
      "(min_val > 0) AND (max_val <= 1000)",
    ]);
    expect(mainPayload["foreignKeys"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: "parent_accounts",
          columns: ["org_id", "acct_id"],
          referencedColumns: ["org_id", "acct_id"],
          onDelete: "CASCADE",
          onUpdate: "RESTRICT",
        }),
        expect.objectContaining({
          table: "simple_ref",
          columns: ["ref_id"],
          referencedColumns: [null],
          onDelete: "SET NULL",
        }),
      ]),
    );
    expect(mainPayload["uniqueIndexes"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "idx_scores_qty_pos",
          columns: ["email", "qty"],
          origin: "c",
          partial: true,
        }),
        expect.objectContaining({
          columns: ["email"],
          origin: "u",
          partial: false,
        }),
      ]),
    );

    // WITHOUT ROWID composite PK
    const pkRes = await client.callTool({
      name: "sqlite_list_constraints",
      arguments: { tableName: "parent_accounts" },
    });
    const pkPayload = extractToolPayload(pkRes);
    expect(pkPayload["primaryKey"]).toEqual(["org_id", "acct_id"]);
    expect(pkPayload["uniqueIndexes"]).toEqual([
      expect.objectContaining({ origin: "pk", partial: false }),
    ]);

    // Temp table + literal dotted table + view
    const tempRes = await client.callTool({
      name: "sqlite_list_constraints",
      arguments: { tbl: "temp_scores", database: "temp" },
    });
    expect(extractToolPayload(tempRes)["checkConstraints"]).toEqual([
      "val > 10 AND val < 99",
    ]);

    const dotRes = await client.callTool({
      name: "sqlite_list_constraints",
      arguments: { table: "dot.scores" },
    });
    expect(extractToolPayload(dotRes)["primaryKey"]).toEqual(["id"]);

    const viewRes = await client.callTool({
      name: "sqlite_list_constraints",
      arguments: { table: "v_member_scores" },
    });
    const viewPayload = extractToolPayload(viewRes);
    expect(viewPayload["success"]).toBe(true);
    expect(viewPayload["primaryKey"]).toEqual([]);
  });

  it("should execute add_column (including < and > CHECK and VIRTUAL generated columns, notNull: true), rename_column, drop_column, and rename_table over MCP", async () => {
    // 1. add_column with < / > CHECK constraint and notNull: true over MCP
    const addCheckRes = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: "member_scores",
        operation: "add_column",
        column: "bonus",
        type: "INTEGER CONSTRAINT chk_bonus CHECK (bonus > 0 AND bonus <= 500)",
        notNull: true,
        defaultValue: 25,
      },
    });
    const addCheckPayload = extractToolPayload(addCheckRes);
    expect(addCheckPayload["success"]).toBe(true);
    expect(String(addCheckPayload["sql"])).toContain("NOT NULL DEFAULT 25");

    // 2. add_column with GENERATED ALWAYS AS (... >= ...) VIRTUAL
    const addGenRes = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: "member_scores",
        action: "add_column",
        col: "passed_flag",
        dataType:
          "INTEGER GENERATED ALWAYS AS (CASE WHEN score >= 80 THEN 1 ELSE 0 END) VIRTUAL",
      },
    });
    expect(extractToolPayload(addGenRes)["success"]).toBe(true);

    // Confirm new CHECK constraint is visible via sqlite_list_constraints
    const checkAfterRes = await client.callTool({
      name: "sqlite_list_constraints",
      arguments: { table: "member_scores" },
    });
    expect(extractToolPayload(checkAfterRes)["checkConstraints"]).toContain(
      "bonus > 0 AND bonus <= 500",
    );

    // 3. Literal dotted table + column operations
    const dotAdd = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: "dot.scores",
        operation: "add_column",
        column: "extra.metric",
        type: "INTEGER",
        nullable: false,
        defaultValue: 7,
      },
    });
    expect(extractToolPayload(dotAdd)["success"]).toBe(true);

    const dotRenameCol = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: "dot.scores",
        operation: "rename_column",
        column: '"extra.metric"',
        to: "extra.metric_v2",
      },
    });
    expect(extractToolPayload(dotRenameCol)["success"]).toBe(true);

    const dotDropCol = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: "dot.scores",
        operation: "drop_column",
        column: '"extra.metric_v2"',
      },
    });
    expect(extractToolPayload(dotDropCol)["success"]).toBe(true);

    const dotRenameTbl = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: "dot.scores",
        operation: "rename_table",
        newName: '"dot.scores_v2"',
      },
    });
    expect(extractToolPayload(dotRenameTbl)["success"]).toBe(true);
  });

  it("should enforce DATABASE_NOT_FOUND precedence, outer-quoted sqlite_master protection, and system/shadow/limitation guards", async () => {
    // Unattached schema must report DATABASE_NOT_FOUND even when table part is a system table
    const ghostSys = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: "ghost_db.spatial_ref_sys",
        operation: "drop_column",
        column: "srid",
      },
    });
    expect(extractToolPayload(ghostSys)).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    // Outer-quoted and unquoted sqlite_master must report SYSTEM_TABLE_PROTECTED (never TABLE_NOT_FOUND)
    for (const sysRef of [
      "sqlite_master",
      "main.sqlite_master",
      '"main.sqlite_master"',
      "spatial_ref_sys",
    ]) {
      const sysRes = await client.callTool({
        name: "sqlite_alter_table",
        arguments: {
          table: sysRef,
          operation: "drop_column",
          column: "name",
        },
      });
      expect(extractToolPayload(sysRes)).toMatchObject({
        success: false,
        code: "SYSTEM_TABLE_PROTECTED",
      });
    }

    // Rename target protection for sqlite_* and SpatiaLite system tables/views
    for (const protectedTarget of [
      "sqlite_custom",
      "spatial_ref_sys",
      "v_spatial_demo",
    ]) {
      const renSys = await client.callTool({
        name: "sqlite_alter_table",
        arguments: {
          table: "simple_ref",
          operation: "rename_table",
          newName: protectedTarget,
        },
      });
      expect(extractToolPayload(renSys)).toMatchObject({
        success: false,
        code: "SYSTEM_TABLE_PROTECTED",
      });
    }

    // View, virtual table, and FTS5/R-Tree shadow tables -> SQLITE_LIMITATION
    for (const limTarget of [
      "v_member_scores",
      "docs_fts",
      "docs_fts_data",
      "bounds_rtree_node",
    ]) {
      const limRes = await client.callTool({
        name: "sqlite_alter_table",
        arguments: {
          table: limTarget,
          operation: "add_column",
          column: "extra",
          type: "TEXT",
        },
      });
      expect(extractToolPayload(limRes)).toMatchObject({
        success: false,
        code: "SQLITE_LIMITATION",
      });
    }

    // Drop column failure classification (PK, UNIQUE, composite FK, CHECK, view-referenced, indexed, generated-dependency)
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_member_age ON member_scores(age)",
    );
    await adapter.executeWriteQuery(
      "ALTER TABLE member_scores ADD COLUMN qty_double INTEGER GENERATED ALWAYS AS (qty * 2) VIRTUAL",
    );
    for (const protectedCol of [
      "id",
      "email",
      "org_id",
      "min_val",
      "score",
      "age",
      "qty",
    ]) {
      const dropFail = await client.callTool({
        name: "sqlite_alter_table",
        arguments: {
          table: "member_scores",
          operation: "drop_column",
          column: protectedCol,
        },
      });
      expect(extractToolPayload(dropFail)).toMatchObject({
        success: false,
        code: "DROP_COLUMN_FAILED",
      });
    }

    // STORED generated column via ALTER TABLE -> SQLITE_LIMITATION
    const storedRes = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: "simple_ref",
        operation: "add_column",
        column: "stored_gen",
        type: "INTEGER GENERATED ALWAYS AS (id * 2) STORED",
      },
    });
    expect(extractToolPayload(storedRes)).toMatchObject({
      success: false,
      code: "SQLITE_LIMITATION",
    });
  });

  it("should return structured VALIDATION_ERROR on empty args, unknown keys, and non-plain objects", async () => {
    for (const toolName of ["sqlite_list_constraints", "sqlite_alter_table"]) {
      const emptyRes = await client.callTool({
        name: toolName,
        arguments: {},
      });
      expect(emptyRes.isError).not.toBe(true);
      expect(extractToolPayload(emptyRes)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const extraKeyRes = await client.callTool({
        name: toolName,
        arguments: {
          table: "member_scores",
          operation: "drop_column",
          column: "qty",
          extraUnknownKey: true,
        },
      });
      expect(extractToolPayload(extraKeyRes)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const directFn = directTools.get(toolName);
      expect(directFn).toBeDefined();
      for (const nonPlain of [
        new Date(),
        /regex/,
        new Uint8Array([1, 2, 3]),
        new ArrayBuffer(4),
        [new Date()],
      ]) {
        const res = await directFn?.(nonPlain);
        expect(isRecord(res) && res["success"]).toBe(false);
        expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
      }
    }
  });
});
