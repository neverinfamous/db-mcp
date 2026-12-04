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
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  AlterTableSchema,
  AlterTableDirectPostPreprocessSchema,
  AlterTableValidationSchema,
  AlterTableCodeModePostPreprocessSchema,
  AlterTableCodeModeValidationSchema,
  ListConstraintsSchema,
  ListConstraintsDirectPostPreprocessSchema,
  ListConstraintsValidationSchema,
  ListConstraintsCodeModePostPreprocessSchema,
  ListConstraintsCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/schema.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

type BackendKind = "native" | "wasm";

function assertNoDefaultOrNullSchema(node: unknown, path = "root"): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      assertNoDefaultOrNullSchema(node[i], `${path}[${String(i)}]`);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  if (!path.endsWith(".properties")) {
    expect("default" in node, `Unexpected "default" property at ${path}`).toBe(
      false,
    );
  }
  expect(node["type"] === "null", `Unexpected "null" type at ${path}`).toBe(
    false,
  );
  if (Array.isArray(node["type"])) {
    expect(
      node["type"].includes("null"),
      `Unexpected nullable type array at ${path}`,
    ).toBe(false);
  }
  for (const [key, value] of Object.entries(node)) {
    assertNoDefaultOrNullSchema(value, `${path}.${key}`);
  }
}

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
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("should expose full MCP JSON Schema properties, descriptions, and additionalProperties: false", async () => {
    expect(ListConstraintsSchema._zod.def.type).toBe("object");
    expect(AlterTableSchema._zod.def.type).toBe("object");

    const lcJsonSchema = z.toJSONSchema(ListConstraintsSchema, { io: "input" });
    assertNoDefaultOrNullSchema(lcJsonSchema);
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
    assertNoDefaultOrNullSchema(alterJsonSchema);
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
    assertNoDefaultOrNullSchema(lcTool?.inputSchema);
    expect(lcTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      lcTool?.inputSchema.properties !== undefined
        ? Object.keys(lcTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedLcProps);
    assertNoDefaultOrNullSchema(alterTool?.inputSchema);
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
      action: "add_column",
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

    // Direct registration & validation schemas reject snake_case aliases, uppercase ops, and string booleans
    expect(
      AlterTableSchema.safeParse({
        tableName: "member_scores",
        action: "ADD_COLUMN",
      }).success,
    ).toBe(false);
    expect(
      AlterTableValidationSchema.safeParse({
        table_name: "member_scores",
        op: "rename_col",
        column_name: "qty",
        new_column_name: "quantity",
        not_null: false,
      }).success,
    ).toBe(false);
    expect(
      ListConstraintsValidationSchema.safeParse({
        table_name: "member_scores",
      }).success,
    ).toBe(false);

    // Code Mode validation schemas preserve snake_case aliases, shorthand ops, and string booleans
    const lcCmParsed = ListConstraintsCodeModeValidationSchema.parse({
      table_name: "member_scores",
    });
    expect(lcCmParsed.table).toBe("member_scores");

    const snakeParsed = AlterTableCodeModeValidationSchema.parse({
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
        undefined,
        null,
        new Date(),
        /regex/,
        new Uint8Array([1, 2, 3]),
        new ArrayBuffer(4),
        new Error("boom"),
        new URL("https://example.com"),
        Object.create({ table: "member_scores" }),
        [new Date()],
        new Set(["member_scores"]),
        new Map([["table", "member_scores"]]),
      ]) {
        const res = await directFn?.(nonPlain);
        expect(isRecord(res) && res["success"]).toBe(false);
        expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
      }
    }
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true on list_constraints and alter_table", async () => {
    const callMcp = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> =>
      extractToolPayload(await client.callTool({ name, arguments: args }));

    // Direct MCP does NOT swap { schema, table }, split table.col shorthand, or derive table from dotted column
    const directSwappedLc = await callMcp("sqlite_list_constraints", {
      table: "main",
      schema: "member_scores",
    });
    expect(directSwappedLc).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    const directSwappedAlter = await callMcp("sqlite_alter_table", {
      table: "main",
      schema: "member_scores",
      operation: "rename_column",
      column: "qty",
      newName: "qty_swapped",
    });
    expect(directSwappedAlter).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    const directShorthand = await callMcp("sqlite_alter_table", {
      table: "member_scores.shorthand_bad",
      operation: "add_column",
      column: "TEXT",
    });
    expect(directShorthand).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    const directOmittedTbl = await callMcp("sqlite_alter_table", {
      operation: "drop_column",
      column: "member_scores.qty",
    });
    expect(directOmittedTbl).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    for (const badDirectAlter of [
      { table_name: "member_scores", operation: "drop_column", column: "qty" },
      { table: "member_scores", operation: "add_column", column_name: "x", type: "TEXT" },
      { table: "member_scores", operation: "ADD_COLUMN", column: "x", type: "TEXT" },
      { table: "member_scores", op: "[add-col]", column: "x", type: "TEXT" },
      { table: "member_scores", operation: "add_column", column: "x", type: "TEXT", nullable: "false", defaultValue: "a" },
      { table: "member_scores", operation: "add_column", column: "x", type: "TEXT", notNull: "yes", defaultValue: "a" },
      { table: "member_scores", operation: "add_column", column: "x", type: "TEXT", nullable: 0, defaultValue: "a" },
      { table: ["member_scores"], operation: "drop_column", column: "qty" },
    ]) {
      const mcpRes = await callMcp("sqlite_alter_table", badDirectAlter);
      expect(mcpRes["success"], JSON.stringify(badDirectAlter)).toBe(false);
      expect(mcpRes["code"], JSON.stringify(badDirectAlter)).toBe("VALIDATION_ERROR");
    }

    // Circular or non-JSON-serializable defaultValue returns structured VALIDATION_ERROR
    const circularDefault: Record<string, unknown> = {};
    circularDefault["self"] = circularDefault;
    const alterDirectFn = directTools.get("sqlite_alter_table");
    const circularRes = await alterDirectFn?.({
      table: "simple_ref",
      operation: "add_column",
      column: "circ",
      type: "TEXT",
      defaultValue: circularDefault,
    });
    expect(isRecord(circularRes) && circularRes["success"]).toBe(false);
    expect(isRecord(circularRes) && circularRes["code"]).toBe("VALIDATION_ERROR");

    const nestedBigIntRes = await alterDirectFn?.({
      table: "simple_ref",
      operation: "add_column",
      column: "nested_bi",
      type: "TEXT",
      defaultValue: { x: 1n },
    });
    expect(isRecord(nestedBigIntRes) && nestedBigIntRes["success"]).toBe(false);
    expect(isRecord(nestedBigIntRes) && nestedBigIntRes["code"]).toBe("VALIDATION_ERROR");

    // Dirty containers, Symbols, and own __proto__ are rejected in BOTH Direct MCP and Code Mode
    const dirtyArr = Object.assign(["member_scores"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["member_scores"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "member_scores"]]), { extra: 1 });
    const symObj: Record<string | symbol, unknown> = {
      table: "member_scores",
      [Symbol("k")]: 1,
    };
    const protoObj = JSON.parse(
      '{"table":"member_scores","operation":"drop_column","column":"qty","__proto__":{"polluted":true}}',
    ) as unknown;

    const lcDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_constraints");
    const alterDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_alter_table");

    for (const dirtyInput of [dirtyArr, dirtySet, dirtyMap, symObj, protoObj]) {
      const rDirectLc = (await directTools.get("sqlite_list_constraints")?.(
        dirtyInput,
      )) as { success: boolean; code?: string };
      expect(rDirectLc.success).toBe(false);
      expect(rDirectLc.code).toBe("VALIDATION_ERROR");

      const rDirectAlter = (await alterDirectFn?.(dirtyInput)) as {
        success: boolean;
        code?: string;
      };
      expect(rDirectAlter.success).toBe(false);
      expect(rDirectAlter.code).toBe("VALIDATION_ERROR");

      const rCmLc = (await lcDef?.handler(dirtyInput, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string };
      expect(rCmLc.success).toBe(false);
      expect(rCmLc.code).toBe("VALIDATION_ERROR");

      const rCmAlter = (await alterDef?.handler(dirtyInput, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string };
      expect(rCmAlter.success).toBe(false);
      expect(rCmAlter.code).toBe("VALIDATION_ERROR");
    }
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );

    // Code Mode API retains swapped schema/table, positional tuples, and coercions
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);

    const cmLc = (await api.schema["listConstraints"]?.(
      "main",
      "member_scores",
    )) as { success: boolean; primaryKey?: string[] };
    expect(cmLc.success).toBe(true);
    expect(cmLc.primaryKey).toEqual(["id"]);

    const cmAlterAdd = (await api.schema["alterTable"]?.(
      "simple_ref",
      "add_column",
      "cm_col",
      "TEXT",
      "no",
      "hello",
    )) as { success: boolean; sql?: string };
    expect(cmAlterAdd.success).toBe(true);
    expect(cmAlterAdd.sql).toContain("NOT NULL DEFAULT 'hello'");
  });

  it("should reject blank canonical overrides, cyclic containers, forbidden own keys, and sentinel symbol leaks without regressions", async () => {
    const callMcp = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> =>
      extractToolPayload(await client.callTool({ name, arguments: args }));

    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["table"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("table", cyclicMap);
    const sparseArr = new Array<unknown>(2);
    const nonEnumCtor: Record<string, unknown> = {
      table: "member_scores",
      operation: "drop_column",
      column: "qty",
    };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = {
      table: "member_scores",
      operation: "drop_column",
      column: "qty",
    };
    Object.defineProperty(nonEnumProto, "prototype", { value: "bad" });
    const enumCtor: Record<string, unknown> = {
      table: "member_scores",
      operation: "drop_column",
      column: "qty",
      constructor: "bad",
    };
    const enumProto: Record<string, unknown> = {
      table: "member_scores",
      operation: "drop_column",
      column: "qty",
      prototype: "bad",
    };
    const spoofedMap = Object.create({
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["table", "member_scores"];
      },
    }) as unknown;
    const spoofedSet = Object.create({
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield "member_scores";
      },
    }) as unknown;

    const lcDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_constraints");
    const alterDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_alter_table");

    for (const badInput of [
      null,
      undefined,
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      cyclicArr,
      cyclicObj,
      cyclicSet,
      cyclicMap,
      { table: cyclicArr },
      { table: cyclicSet },
      sparseArr,
      nonEnumCtor,
      nonEnumProto,
      enumCtor,
      enumProto,
      spoofedMap,
      spoofedSet,
      { table: Number.NaN },
      { table: Number.POSITIVE_INFINITY },
      { table: 1n },
      { table: { nested: Number.NaN } },
      {
        table: "member_scores",
        operation: "add_column",
        column: "x",
        type: "TEXT",
        defaultValue: { constructor: "bad" },
      },
      {
        table: "member_scores",
        operation: "add_column",
        column: "x",
        type: "TEXT",
        defaultValue: { prototype: "bad" },
      },
    ]) {
      for (const toolName of ["sqlite_list_constraints", "sqlite_alter_table"]) {
        const directRes = (await directTools.get(toolName)?.(badInput)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
        expect(directRes.error ?? "").not.toMatch(/received symbol/i);
      }

      for (const schema of [
        ListConstraintsValidationSchema,
        AlterTableValidationSchema,
        ListConstraintsCodeModeValidationSchema,
        AlterTableCodeModeValidationSchema,
      ]) {
        const parsed = schema.safeParse(badInput);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(
            parsed.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }

      for (const def of [lcDef, alterDef]) {
        const cmRes = (await def?.handler(badInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
      }
    }

    // Blank canonical overrides and conflicting blank aliases must fail Direct MCP validation
    const blankLcOverrides: Record<string, unknown>[] = [
      { table: "" },
      { table: "   " },
      { table: '""' },
      { table: "", tableName: "member_scores" },
      { table: "   ", tableName: "member_scores" },
      { table: '""', tableName: "member_scores" },
      { table: "member_scores", schema: "" },
      { table: "member_scores", schema: "   " },
      { table: "member_scores", schema: '""' },
      { table: "member_scores", schema: "", database: "main" },
      { table: "member_scores", schema: "   ", database: "main" },
      { table: "member_scores", schema: '""', database: "main" },
      { table: "member_scores", db: "", database: "main" },
      { table: "member_scores", alias: "", db: "main" },
    ];
    for (const blankArgs of blankLcOverrides) {
      const mcpRes = await callMcp("sqlite_list_constraints", blankArgs);
      expect(mcpRes["success"], `list_constraints ${JSON.stringify(blankArgs)}`).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");
      if (blankArgs["table"] === "") {
        expect(mcpRes["error"]).toBe("table: Table name cannot be empty");
      }
      expect(ListConstraintsValidationSchema.safeParse(blankArgs).success).toBe(false);
    }

    const blankAlterOverrides: Record<string, unknown>[] = [
      { table: "", operation: "drop_column", column: "qty" },
      { table: "", tableName: "member_scores", operation: "drop_column", column: "qty" },
      { table: "   ", tableName: "member_scores", operation: "drop_column", column: "qty" },
      { table: '""', tableName: "member_scores", operation: "drop_column", column: "qty" },
      { table: "member_scores", schema: "", database: "main", operation: "drop_column", column: "qty" },
      { table: "member_scores", schema: '""', database: "main", operation: "drop_column", column: "qty" },
      { table: "member_scores", db: "", database: "main", operation: "drop_column", column: "qty" },
      { table: "member_scores", operation: "", op: "drop_column", column: "qty" },
      { table: "member_scores", op: "", action: "drop_column", column: "qty" },
      { table: "member_scores", operation: "add_column", column: "", col: "c1", type: "TEXT" },
      { table: "member_scores", operation: "add_column", column: '""', col: "c1", type: "TEXT" },
      { table: "member_scores", operation: "add_column", column: "c1", type: "", dataType: "TEXT" },
      { table: "member_scores", operation: "add_column", column: "c1", type: "   ", dataType: "TEXT" },
      { table: "member_scores", operation: "rename_column", column: "qty", newName: "", to: "qty2" },
      { table: "member_scores", operation: "rename_column", column: "qty", newName: '""', to: "qty2" },
    ];
    for (const blankArgs of blankAlterOverrides) {
      const mcpRes = await callMcp("sqlite_alter_table", blankArgs);
      expect(mcpRes["success"], `alter_table ${JSON.stringify(blankArgs)}`).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");
      if (blankArgs["table"] === "") {
        expect(mcpRes["error"]).toBe("table: Table name cannot be empty");
      }
      expect(AlterTableValidationSchema.safeParse(blankArgs).success).toBe(false);
    }

    // Valid canonical + blank alias still passes, and empty string defaultValue wins over fallback alias
    const validBlankAliasLc = await callMcp("sqlite_list_constraints", {
      table: "member_scores",
      tableName: "",
      schema: "main",
      database: "",
    });
    expect(validBlankAliasLc["success"]).toBe(true);

    const validBlankAliasAlter = await callMcp("sqlite_alter_table", {
      table: "simple_ref",
      tableName: "",
      operation: "add_column",
      column: "empty_def_col",
      col: "",
      type: "TEXT",
      dataType: "",
      defaultValue: "",
      default: "fallback",
      schema: "main",
      database: "",
    });
    expect(validBlankAliasAlter["success"]).toBe(true);
    expect(String(validBlankAliasAlter["sql"])).toContain("DEFAULT ''");
    expect(String(validBlankAliasAlter["sql"])).not.toContain("fallback");
  });

  it("shields Symbol inputs across all ListConstraints and AlterTable registration, post-preprocess, and validation schemas without leaking 'received symbol'", async () => {
    const lcKeys = [
      "table",
      "tableName",
      "name",
      "tbl",
      "target",
      "schema",
      "database",
      "db",
      "alias",
    ] as const;

    const lcSchemas = [
      ListConstraintsSchema,
      ListConstraintsDirectPostPreprocessSchema,
      ListConstraintsValidationSchema,
      ListConstraintsCodeModePostPreprocessSchema,
      ListConstraintsCodeModeValidationSchema,
    ] as const;

    for (const schema of lcSchemas) {
      for (const key of lcKeys) {
        const res = schema.safeParse({ [key]: Symbol("bad") });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    const alterTypedKeys = [
      "table",
      "tableName",
      "name",
      "tbl",
      "target",
      "operation",
      "op",
      "action",
      "column",
      "columnName",
      "col",
      "newName",
      "newColumn",
      "newColumnName",
      "newTable",
      "newTableName",
      "to",
      "type",
      "dataType",
      "columnType",
      "nullable",
      "notNull",
      "schema",
      "database",
      "db",
      "alias",
    ] as const;

    const alterSchemas = [
      AlterTableSchema,
      AlterTableDirectPostPreprocessSchema,
      AlterTableValidationSchema,
      AlterTableCodeModePostPreprocessSchema,
      AlterTableCodeModeValidationSchema,
    ] as const;

    for (const schema of alterSchemas) {
      for (const key of alterTypedKeys) {
        const res = schema.safeParse({ [key]: Symbol("bad") });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const defKey of ["defaultValue", "default"] as const) {
      const regRes = AlterTableSchema.safeParse({ [defKey]: Symbol("bad") });
      if (!regRes.success) {
        expect(
          regRes.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }

      for (const schema of [
        AlterTableDirectPostPreprocessSchema,
        AlterTableValidationSchema,
        AlterTableCodeModePostPreprocessSchema,
        AlterTableCodeModeValidationSchema,
      ] as const) {
        const res = schema.safeParse({
          table: "member_scores",
          operation: "add_column",
          column: "sym_def",
          type: "TEXT",
          [defKey]: Symbol("bad"),
        });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const cmPostSchema of [
      AlterTableCodeModePostPreprocessSchema,
    ] as const) {
      for (const opKey of ["operation", "op", "action"] as const) {
        for (const wrappedSym of [[Symbol("bad")], new Set([Symbol("bad")])]) {
          const res = cmPostSchema.safeParse({
            table: "member_scores",
            operation: "drop_column",
            [opKey]: wrappedSym,
          });
          expect(res.success).toBe(false);
          if (!res.success) {
            expect(
              res.error.issues.map((i) => i.message).join("; "),
            ).not.toMatch(/received symbol/i);
          }
        }
      }
    }

    const lcDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_constraints");
    const alterDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_alter_table");

    const dirtySymbolInputs: unknown[] = [
      Symbol("top"),
      { [Symbol("k")]: "member_scores" },
      [Symbol("arr")],
      new Set([Symbol("set")]),
      new Map<unknown, unknown>([[Symbol("k"), "member_scores"]]),
      new Map<unknown, unknown>([["table", Symbol("v")]]),
      {
        table: "member_scores",
        operation: "add_column",
        column: "c",
        type: "TEXT",
        defaultValue: Symbol("bad"),
      },
      {
        table: "member_scores",
        operation: "add_column",
        column: "c",
        type: "TEXT",
        defaultValue: [Symbol("bad")],
      },
    ];

    for (const bad of dirtySymbolInputs) {
      for (const toolName of ["sqlite_list_constraints", "sqlite_alter_table"]) {
        const directRes = (await directTools.get(toolName)?.(bad)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
        expect(directRes.error ?? "").not.toMatch(/received symbol/i);
      }

      for (const def of [lcDef, alterDef]) {
        const cmRes = (await def?.handler(bad, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
      }
    }
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Schema Tools Part 6 E2E MCP + Code Mode Parity (%s)",
  (backend) => {
    afterEach(() => {
      clearToolScopes();
    });

    it("executes direct MCP calls and Code Mode positional calls consistently", async () => {
      const adapter: SqliteAdapterType =
        backend === "native"
          ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
          : new SqliteAdapter();
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p6_tbl (id INTEGER PRIMARY KEY, code TEXT UNIQUE, val INTEGER CHECK (val > 0)) STRICT",
        );

        const server = new McpServer({
          name: `schema6-${backend}`,
          version: "1.0.0",
        });
        applyErrorPatch(server);
        adapter.registerTools(server, {
          raw: "schema,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["schema"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });
        const client = new Client({ name: "parity-client", version: "1.0.0" });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), client.connect(ct)]);

        try {
          const lcDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_list_constraints",
              arguments: { table: "parity_p6_tbl" },
            }),
          );
          expect(lcDirect["success"]).toBe(true);
          expect(lcDirect["primaryKey"]).toEqual(["id"]);
          expect(lcDirect["checkConstraints"]).toEqual(["val > 0"]);

          const alterDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_alter_table",
              arguments: {
                table: "parity_p6_tbl",
                operation: "add_column",
                column: "note",
                type: "TEXT",
                notNull: true,
                defaultValue: "n/a",
              },
            }),
          );
          expect(alterDirect["success"]).toBe(true);
          expect(String(alterDirect["sql"])).toContain("NOT NULL DEFAULT 'n/a'");

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const lcCm = (await api.schema["listConstraints"]?.(
            "main",
            "parity_p6_tbl",
          )) as { success: boolean; primaryKey?: string[] };
          expect(lcCm.success).toBe(true);
          expect(lcCm.primaryKey).toEqual(["id"]);

          const alterCm = (await api.schema["alterTable"]?.(
            "parity_p6_tbl",
            "rename_column",
            "note",
            "note_v2",
          )) as { success: boolean; sql?: string };
          expect(alterCm.success).toBe(true);
          expect(alterCm.sql).toContain('RENAME COLUMN "note" TO "note_v2"');

          // Whitespace-padded parenthesized default expressions still trigger SQLITE_LIMITATION
          for (const paddedExpr of [" (random())", " (unixepoch())", " (datetime('now'))"]) {
            const exprRes = extractToolPayload(
              await client.callTool({
                name: "sqlite_alter_table",
                arguments: {
                  table: "parity_p6_tbl",
                  operation: "add_column",
                  column: "bad_expr",
                  type: "TEXT",
                  defaultValue: paddedExpr,
                },
              }),
            );
            expect(exprRes["success"]).toBe(false);
            expect(exprRes["code"]).toBe("SQLITE_LIMITATION");
          }

          // Padded NULL keyword trims cleanly while string literals preserve padding
          const paddedNull = extractToolPayload(
            await client.callTool({
              name: "sqlite_alter_table",
              arguments: {
                table: "parity_p6_tbl",
                operation: "add_column",
                column: "null_trimmed",
                type: "TEXT",
                defaultValue: " NULL ",
              },
            }),
          );
          expect(paddedNull["success"]).toBe(true);
          expect(String(paddedNull["sql"])).toContain("DEFAULT NULL");
          expect(String(paddedNull["sql"])).not.toContain("DEFAULT  ");

          const paddedLiteral = extractToolPayload(
            await client.callTool({
              name: "sqlite_alter_table",
              arguments: {
                table: "parity_p6_tbl",
                operation: "add_column",
                column: "lit_padded",
                type: "TEXT",
                defaultValue: "  keep  ",
              },
            }),
          );
          expect(paddedLiteral["success"]).toBe(true);
          expect(String(paddedLiteral["sql"])).toContain("DEFAULT '  keep  '");

          // Temp-table-shadowed expression index errors during ALTER TABLE classify as SCHEMA_CORRUPTION (not COLUMN_NOT_FOUND)
          await adapter.executeWriteQuery(
            "CREATE UNIQUE INDEX idx_parity_code_lower ON parity_p6_tbl(LOWER(code))",
          );
          await adapter.executeWriteQuery(
            "CREATE TEMP TABLE parity_p6_tbl (tid INTEGER PRIMARY KEY)",
          );
          const shadowedRename = extractToolPayload(
            await client.callTool({
              name: "sqlite_alter_table",
              arguments: {
                schema: "main",
                table: "parity_p6_tbl",
                operation: "rename_column",
                column: "val",
                newName: "val_v2",
              },
            }),
          );
          expect(shadowedRename["success"]).toBe(false);
          expect(shadowedRename["code"]).toBe("SCHEMA_CORRUPTION");
          expect(String(shadowedRename["error"])).toContain("idx_parity_code_lower");

          // Blank table errors do not duplicate across Direct MCP on either backend
          const blankLc = extractToolPayload(
            await client.callTool({
              name: "sqlite_list_constraints",
              arguments: { table: "" },
            }),
          );
          expect(blankLc["success"]).toBe(false);
          expect(blankLc["code"]).toBe("VALIDATION_ERROR");
          expect(blankLc["error"]).toBe("table: Table name cannot be empty");

          const blankAlter = extractToolPayload(
            await client.callTool({
              name: "sqlite_alter_table",
              arguments: {
                table: "",
                operation: "drop_column",
                column: "val",
              },
            }),
          );
          expect(blankAlter["success"]).toBe(false);
          expect(blankAlter["code"]).toBe("VALIDATION_ERROR");
          expect(blankAlter["error"]).toBe("table: Table name cannot be empty");
        } finally {
          await client.close();
          await server.close();
        }
      } finally {
        await adapter.disconnect();
      }
    });
  },
);
