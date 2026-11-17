import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Core Tools - Alter Table Hardening", () => {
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
    await adapter.disconnect();
  });

  it("should handle generated columns (VIRTUAL and STORED) in add_column, rename_column, and drop_column", async () => {
    await adapter.executeWriteQuery(`
      CREATE TABLE gen_tbl (
        id INTEGER PRIMARY KEY,
        base INTEGER,
        virt_col INTEGER GENERATED ALWAYS AS (base * 2) VIRTUAL,
        stored_col INTEGER GENERATED ALWAYS AS (base * 3) STORED
      )
    `);

    // Duplicate check against generated column
    const dupAdd = (await tools.get("sqlite_alter_table")?.({
      table: "gen_tbl",
      operation: "add_column",
      column: "virt_col",
      type: "INTEGER",
    })) as { success: boolean; code: string };
    expect(dupAdd.success).toBe(false);
    expect(dupAdd.code).toBe("COLUMN_EXISTS");

    // Rename VIRTUAL generated column
    const renameVirt = (await tools.get("sqlite_alter_table")?.({
      table: "gen_tbl",
      operation: "rename_column",
      column: "virt_col",
      newName: "virt_col_v2",
    })) as { success: boolean };
    expect(renameVirt.success).toBe(true);

    // Drop VIRTUAL generated column
    const dropVirt = (await tools.get("sqlite_alter_table")?.({
      table: "gen_tbl",
      operation: "drop_column",
      column: "virt_col_v2",
    })) as { success: boolean };
    expect(dropVirt.success).toBe(true);

    // Drop STORED generated column also succeeds now that table_xinfo exposes hidden=3
    const dropStored = (await tools.get("sqlite_alter_table")?.({
      table: "gen_tbl",
      operation: "drop_column",
      column: "stored_col",
    })) as { success: boolean };
    expect(dropStored.success).toBe(true);

    // Dropping PRIMARY KEY column fails with DROP_COLUMN_FAILED
    const dropPk = (await tools.get("sqlite_alter_table")?.({
      table: "gen_tbl",
      operation: "drop_column",
      column: "id",
    })) as { success: boolean; code: string };
    expect(dropPk.success).toBe(false);
    expect(dropPk.code).toBe("DROP_COLUMN_FAILED");

    // Adding a NOT NULL VIRTUAL generated column without defaultValue succeeds
    const addVirtNotNull = (await tools.get("sqlite_alter_table")?.({
      table: "gen_tbl",
      operation: "add_column",
      column: "virt_nn",
      type: "INTEGER NOT NULL GENERATED ALWAYS AS (id + 1) VIRTUAL",
    })) as { success: boolean; sql: string };
    expect(addVirtNotNull.success).toBe(true);

    // Specifying defaultValue on a generated column fails with SQLITE_LIMITATION
    const addVirtWithDefault = (await tools.get("sqlite_alter_table")?.({
      table: "gen_tbl",
      operation: "add_column",
      column: "virt_def",
      type: "INTEGER GENERATED ALWAYS AS (id + 2) VIRTUAL",
      defaultValue: 0,
    })) as { success: boolean; code: string };
    expect(addVirtWithDefault.success).toBe(false);
    expect(addVirtWithDefault.code).toBe("SQLITE_LIMITATION");
  });

  it("should handle inline NOT NULL in add_column type and numeric nullable coercion", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE inline_nn_tbl (id INTEGER PRIMARY KEY)",
    );

    const noDefault = (await tools.get("sqlite_alter_table")?.({
      table: "inline_nn_tbl",
      operation: "add_column",
      column: "bad_nn",
      type: "INTEGER NOT NULL",
    })) as { success: boolean; code: string };
    expect(noDefault.success).toBe(false);
    expect(noDefault.code).toBe("SQLITE_LIMITATION");

    const directNumBool = (await tools.get("sqlite_alter_table")?.({
      table: "inline_nn_tbl",
      operation: "add_column",
      column: "good_nn",
      type: "INTEGER NOT NULL",
      nullable: 0,
      defaultValue: 7,
    })) as { success: boolean; code: string };
    expect(directNumBool.success).toBe(false);
    expect(directNumBool.code).toBe("VALIDATION_ERROR");

    const withDefault = (await tools.get("sqlite_alter_table")?.({
      table: "inline_nn_tbl",
      operation: "add_column",
      column: "good_nn",
      type: "INTEGER NOT NULL",
      nullable: false,
      defaultValue: 7,
    })) as { success: boolean; sql: string };
    expect(withDefault.success).toBe(true);
    expect(withDefault.sql).not.toContain("NOT NULL NOT NULL");

    const alterDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_alter_table");
    const cmWithDefault = (await alterDef?.handler(
      {
        table: "inline_nn_tbl",
        operation: "add_column",
        column: "good_nn_cm",
        type: "INTEGER NOT NULL",
        nullable: 0,
        defaultValue: 9,
      },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as { success: boolean; sql: string };
    expect(cmWithDefault.success).toBe(true);
    expect(cmWithDefault.sql).not.toContain("NOT NULL NOT NULL");
  });

  it("should format ArrayBuffer, DataView, Date, and BigInt defaultValues accurately", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE defaults_tbl (id INTEGER PRIMARY KEY)",
    );

    const ab = new Uint8Array([0xca, 0xfe]).buffer;
    const abRes = (await tools.get("sqlite_alter_table")?.({
      table: "defaults_tbl",
      operation: "add_column",
      column: "ab_col",
      type: "BLOB",
      defaultValue: ab,
    })) as { success: boolean; sql: string };
    expect(abRes.success).toBe(true);
    expect(abRes.sql).toContain("DEFAULT X'CAFE'");

    const dv = new DataView(new Uint8Array([0x00, 0xbe, 0xef, 0x00]).buffer, 1, 2);
    const dvRes = (await tools.get("sqlite_alter_table")?.({
      table: "defaults_tbl",
      operation: "add_column",
      column: "dv_col",
      type: "BLOB",
      defaultValue: dv,
    })) as { success: boolean; sql: string };
    expect(dvRes.success).toBe(true);
    expect(dvRes.sql).toContain("DEFAULT X'BEEF'");

    const biRes = (await tools.get("sqlite_alter_table")?.({
      table: "defaults_tbl",
      operation: "add_column",
      column: "bi_col",
      type: "INTEGER",
      defaultValue: 9007199254740993n,
    })) as { success: boolean; sql: string };
    expect(biRes.success).toBe(true);
    expect(biRes.sql).toContain("DEFAULT 9007199254740993");

    const overflowBi = (await tools.get("sqlite_alter_table")?.({
      table: "defaults_tbl",
      operation: "add_column",
      column: "overflow_col",
      type: "INTEGER",
      defaultValue: 9223372036854775808n,
    })) as { success: boolean; code: string };
    expect(overflowBi.success).toBe(false);
    expect(overflowBi.code).toBe("VALIDATION_ERROR");
  });

  it("should validate rename_table targets, block cross-schema renames, and allow renaming over trigger names", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE src_tbl (id INTEGER PRIMARY KEY, val TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_available_name AFTER INSERT ON src_tbl BEGIN SELECT 1; END",
    );

    for (const badNew of [".", "main.", "temp.src_tbl"]) {
      const res = (await tools.get("sqlite_alter_table")?.({
        table: "src_tbl",
        operation: "rename_table",
        newName: badNew,
      })) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(["VALIDATION_ERROR", "SQLITE_LIMITATION"]).toContain(res.code);
    }

    // Trigger names live in a separate namespace and should not block table rename
    const renameToTriggerName = (await tools.get("sqlite_alter_table")?.({
      table: "src_tbl",
      operation: "rename_table",
      newName: "tr_available_name",
    })) as { success: boolean };
    expect(renameToTriggerName.success).toBe(true);
  });

  it("should classify dependent view/trigger drop_column errors as DROP_COLUMN_FAILED and STRICT default mismatch as DATATYPE_MISMATCH", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE dep_tbl (id INTEGER PRIMARY KEY, used_col TEXT) STRICT",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO dep_tbl VALUES (1, 'hello')",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_dep_view AS SELECT used_col FROM dep_tbl",
    );

    const dropReferenced = (await tools.get("sqlite_alter_table")?.({
      table: "dep_tbl",
      operation: "drop_column",
      column: "used_col",
    })) as { success: boolean; code: string; error: string };
    expect(dropReferenced.success).toBe(false);
    expect(dropReferenced.code).toBe("DROP_COLUMN_FAILED");
    expect(dropReferenced.error).toContain("v_dep_view");

    const strictMismatch = (await tools.get("sqlite_alter_table")?.({
      table: "dep_tbl",
      operation: "add_column",
      column: "strict_int",
      type: "INT",
      defaultValue: "not_an_int",
    })) as { success: boolean; code: string };
    expect(strictMismatch.success).toBe(false);
    expect(strictMismatch.code).toBe("DATATYPE_MISMATCH");

    // Quoted column with spaces referenced by a view should also report DROP_COLUMN_FAILED (not SCHEMA_CORRUPTION)
    await adapter.executeWriteQuery(
      'ALTER TABLE dep_tbl ADD COLUMN "quoted col" TEXT',
    );
    await adapter.executeWriteQuery(
      'CREATE VIEW v_dep_quoted AS SELECT "quoted col" FROM dep_tbl',
    );
    const dropQuotedRef = (await tools.get("sqlite_alter_table")?.({
      table: "dep_tbl",
      operation: "drop_column",
      column: "quoted col",
    })) as { success: boolean; code: string; error: string };
    expect(dropQuotedRef.success).toBe(false);
    expect(dropQuotedRef.code).toBe("DROP_COLUMN_FAILED");
    expect(dropQuotedRef.error).toContain("v_dep_quoted");
  });

  it("should disambiguate temp vs main via explicit schema parameter and strip redundant table prefix on column", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE shadow_alter (id INTEGER PRIMARY KEY, name TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE shadow_alter (id INTEGER PRIMARY KEY, name TEXT)",
    );

    const addMain = (await tools.get("sqlite_alter_table")?.({
      table: "shadow_alter",
      schema: "main",
      operation: "add_column",
      column: "shadow_alter.main_only",
      type: "TEXT",
    })) as { success: boolean };
    expect(addMain.success).toBe(true);

    const mainColsRes = await adapter.executeReadQuery(
      "PRAGMA main.table_info(shadow_alter)",
    );
    const tempColsRes = await adapter.executeReadQuery(
      "PRAGMA temp.table_info(shadow_alter)",
    );
    expect((mainColsRes.rows ?? []).map((r: any) => r.name)).toContain(
      "main_only",
    );
    expect((tempColsRes.rows ?? []).map((r: any) => r.name)).not.toContain(
      "main_only",
    );
  });

  it("should gate yes/no/on/off boolean coercion, container/tuple unwrapping, and dotted table.column shorthand behind isCodeMode while keeping outer-quoted table.column resolution", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE flex_alter (id INTEGER PRIMARY KEY, c1 TEXT, c2 TEXT)",
    );

    // Outer-quoted "table.col" and "schema.table.col" for existing columns work in Direct MCP
    const renameQuotedQual = (await tools.get("sqlite_alter_table")?.({
      table: "flex_alter",
      operation: "rename_column",
      column: '"flex_alter.c1"',
      newName: "c1_renamed",
    })) as { success: boolean };
    expect(renameQuotedQual.success).toBe(true);

    const dropQuotedQual = (await tools.get("sqlite_alter_table")?.({
      table: "flex_alter",
      operation: "drop_column",
      column: '"main.flex_alter.c2"',
    })) as { success: boolean };
    expect(dropQuotedQual.success).toBe(true);

    // Direct MCP rejects Code Mode containers, bracketed ops, yes/no coercion, tuples, and table.col shorthand
    for (const badDirect of [
      {
        table: ["flex_alter"],
        tableName: "   ",
        operation: "[add-col]",
        column: new Set(["c3"]),
        type: ["TEXT"],
        notNull: "yes",
        defaultValue: "v3",
      },
      ["add_column", "flex_alter", "c4", "INTEGER", "no", 42],
      new Map<string, unknown>([
        ["operation", "drop_column"],
        ["column", "flex_alter.c1_renamed"],
      ]),
      {
        table: "flex_alter.c5",
        operation: "add_column",
        column: "TEXT",
      },
    ]) {
      const directRes = (await tools.get("sqlite_alter_table")?.(
        badDirect,
      )) as { success: boolean; code: string };
      expect(directRes.success).toBe(false);
      expect(["VALIDATION_ERROR", "DATABASE_NOT_FOUND"]).toContain(
        directRes.code,
      );
    }

    const alterDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_alter_table");
    const cmCtx = { scopes: ["read", "write", "admin"], isCodeMode: true } as never;

    // yes/no/on/off coercion on nullable and notNull + bracketed operation in Code Mode
    const addNotNullViaYes = (await alterDef?.handler(
      {
        table: ["flex_alter"],
        tableName: "   ",
        operation: "[add-col]",
        column: new Set(["c3"]),
        type: ["TEXT"],
        notNull: "yes",
        defaultValue: "v3",
      },
      cmCtx,
    )) as { success: boolean; sql: string };
    expect(addNotNullViaYes.success).toBe(true);
    expect(addNotNullViaYes.sql).toContain("NOT NULL DEFAULT 'v3'");

    // Operation-first tuple and Map input in Code Mode
    const opFirstAdd = (await alterDef?.handler(
      ["add_column", "flex_alter", "c4", "INTEGER", "no", 42],
      cmCtx,
    )) as { success: boolean; sql: string };
    expect(opFirstAdd.success).toBe(true);
    expect(opFirstAdd.sql).toContain("NOT NULL DEFAULT 42");

    // Omitted table with dotted column ("flex_alter.c4") in Code Mode
    const dropFromDottedCol = (await alterDef?.handler(
      new Map<string, unknown>([
        ["operation", "drop_column"],
        ["column", "flex_alter.c4"],
      ]),
      cmCtx,
    )) as { success: boolean };
    expect(dropFromDottedCol.success).toBe(true);

    // Shorthand table="flex_alter.c5" for add_column / rename_column / drop_column in Code Mode
    const shorthandAdd = (await alterDef?.handler(
      {
        table: "flex_alter.c5",
        operation: "add_column",
        column: "TEXT",
      },
      cmCtx,
    )) as { success: boolean };
    expect(shorthandAdd.success).toBe(true);

    const shorthandRename = (await alterDef?.handler(
      {
        table: "flex_alter.c5",
        operation: "rename_column",
        column: "c5_v2",
      },
      cmCtx,
    )) as { success: boolean };
    expect(shorthandRename.success).toBe(true);

    const shorthandDrop = (await alterDef?.handler(
      {
        table: "flex_alter.c5_v2",
        operation: "drop_column",
      },
      cmCtx,
    )) as { success: boolean };
    expect(shorthandDrop.success).toBe(true);
  });
});
