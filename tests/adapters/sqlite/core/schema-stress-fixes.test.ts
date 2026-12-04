import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

type ToolResult = {
  success: boolean;
  code?: string;
  error?: string;
  suggestion?: string;
  sql?: string;
  details?: Record<string, unknown>;
};

describe("Schema stress-test fixes", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<ToolResult>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<ToolResult>>;

  const call = async (name: string, params: unknown): Promise<ToolResult> => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`missing tool ${name}`);
    return tool(params);
  };

  const callCodeMode = async (
    name: string,
    params: unknown,
  ): Promise<ToolResult> => {
    const tool = codeModeTools.get(name);
    if (tool === undefined) throw new Error(`missing tool ${name}`);
    return tool(params);
  };

  const tableNames = async (): Promise<string[]> => {
    const res = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    return (res.rows ?? []).map((r) => String(r["name"]));
  };

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    tools = new Map();
    codeModeTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    const cmContext = { scopes: ["read", "write", "admin"], isCodeMode: true };
    for (const tool of adapter.getToolDefinitions()) {
      tools.set(
        tool.name,
        async (params) =>
          (await tool.handler(params, context as never)) as ToolResult,
      );
      codeModeTools.set(
        tool.name,
        async (params) =>
          (await tool.handler(params, cmContext as never)) as ToolResult,
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("dotted names with an unattached schema prefix", () => {
    it("createTable rejects unquoted prefix.name when prefix is not attached", async () => {
      const res = await call("sqlite_create_table", {
        table: "zz.t",
        columns: [{ name: "id", type: "INTEGER" }],
      });
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
      expect(res.suggestion).toContain('"zz.t"');
      expect(await tableNames()).not.toContain("zz.t");
    });

    it("createTable still accepts explicitly quoted literal dotted names", async () => {
      const res = await call("sqlite_create_table", {
        table: '"zz.t"',
        columns: [{ name: "id", type: "INTEGER" }],
      });
      expect(res.success).toBe(true);
      expect(await tableNames()).toContain("zz.t");
    });

    it("createTable still resolves attached schema prefixes", async () => {
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux");
      const res = await call("sqlite_create_table", {
        table: "aux.t_attached",
        columns: [{ name: "id", type: "INTEGER" }],
      });
      expect(res.success).toBe(true);
      const auxRes = await adapter.executeReadQuery(
        "SELECT name FROM aux.sqlite_master WHERE name = 't_attached'",
      );
      expect(auxRes.rows).toHaveLength(1);
    });

    it("alterTable rename_table rejects unquoted newName with an unattached prefix but allows quoted literals", async () => {
      await adapter.executeWriteQuery("CREATE TABLE src_t (id INTEGER)");
      const bad = await call("sqlite_alter_table", {
        table: "src_t",
        operation: "rename_table",
        newName: "zz.t",
      });
      expect(bad.success).toBe(false);
      expect(bad.code).toBe("DATABASE_NOT_FOUND");
      expect(await tableNames()).toContain("src_t");

      const quoted = await call("sqlite_alter_table", {
        table: "src_t",
        operation: "rename_table",
        newName: '"zz.t"',
      });
      expect(quoted.success).toBe(true);
      expect(await tableNames()).toContain("zz.t");
    });

    it("createTrigger reports a schema mismatch when the table only exists in another schema", async () => {
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux");
      await adapter.executeWriteQuery(
        "CREATE TABLE aux.only_in_attached_tbl (id INTEGER)",
      );
      const res = await call("sqlite_create_trigger", {
        name: "main.x",
        table: "only_in_attached_tbl",
        timing: "AFTER",
        event: "INSERT",
        body: "SELECT 1;",
      });
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
      expect(res.error).toContain("Schema mismatch");
      expect(res.error).toContain("aux");
    });
  });

  describe("dropIndex unknown schema", () => {
    it("returns DATABASE_NOT_FOUND", async () => {
      const res = await call("sqlite_drop_index", {
        indexName: "ghost_db.some_idx",
      });
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");

      const explicit = await call("sqlite_drop_index", {
        indexName: "some_idx",
        schema: "ghost_db",
      });
      expect(explicit.success).toBe(false);
      expect(explicit.code).toBe("DATABASE_NOT_FOUND");
    });

    it("coerces BigInt boolean flags and strips null alias fields on dropIndex and listTriggers in Code Mode while rejecting them in direct mode", async () => {
      await adapter.executeWriteQuery("CREATE TABLE bi_tbl (id INTEGER, val TEXT)");
      await adapter.executeWriteQuery("CREATE INDEX idx_bi_tbl ON bi_tbl (val)");
      await adapter.executeWriteQuery(
        "CREATE TRIGGER tr_bi_tbl AFTER INSERT ON bi_tbl BEGIN SELECT 1; END;",
      );

      const directBigIntList = await call("sqlite_list_triggers", {
        table: "bi_tbl",
        excludeSystemTriggers: 0n,
      });
      expect(directBigIntList.success).toBe(false);
      expect(directBigIntList.code).toBe("VALIDATION_ERROR");

      const directBigIntDrop = await call("sqlite_drop_index", {
        indexName: "idx_bi_tbl",
        ifExists: 1n,
      });
      expect(directBigIntDrop.success).toBe(false);
      expect(directBigIntDrop.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions()) as {
        schema: {
          listTriggers: (...args: unknown[]) => Promise<ToolResult & { triggers?: Array<{ name: string }> }>;
          dropIndex: (...args: unknown[]) => Promise<ToolResult>;
        };
      };

      const listRes = await api.schema.listTriggers({
        table: "bi_tbl",
        tableName: null,
        tbl: null,
        name: null,
        database: null,
        db: null,
        excludeSystemTriggers: 0n,
      });
      expect(listRes.success).toBe(true);
      expect(listRes.triggers?.map((t) => t.name)).toContain("tr_bi_tbl");

      const dropExisting = await api.schema.dropIndex({
        indexName: "idx_bi_tbl",
        name: null,
        index: null,
        index_name: null,
        database: null,
        db: null,
        ifExists: 1n,
      });
      expect(dropExisting.success).toBe(true);

      const dropMissing = await api.schema.dropIndex({
        indexName: "idx_bi_tbl",
        ifExists: 1n,
      });
      expect(dropMissing.success).toBe(true);

      const dropMissingFail = await api.schema.dropIndex({
        indexName: "idx_bi_tbl",
        ifExists: 0n,
      });
      expect(dropMissingFail.success).toBe(false);
      expect(dropMissingFail.code).toBe("INDEX_NOT_FOUND");
    });

    it("rejects outer-quoted schema-qualified sqlite_ reserved autoindexes with RESERVED_NAME", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE uniq_tbl (id INTEGER PRIMARY KEY, email TEXT UNIQUE)",
      );
      const res = await call("sqlite_drop_index", {
        indexName: '"main.sqlite_autoindex_uniq_tbl_1"',
      });
      expect(res.success).toBe(false);
      expect(res.code).toBe("RESERVED_NAME");
    });
  });

  describe("alterTable add_column constraint-bearing types", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE parent_p (id INTEGER PRIMARY KEY)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE ac (id INTEGER PRIMARY KEY, a INTEGER)",
      );
    });

    const add = (column: string, type: string): Promise<ToolResult> =>
      call("sqlite_alter_table", {
        table: "ac",
        operation: "add_column",
        column,
        type,
      });

    it.each([
      ["fk_col", "INTEGER REFERENCES parent_p(id) ON DELETE SET NULL"],
      ["chk_col", "INTEGER CHECK (chk_col >= 0)"],
      ["coll_col", "TEXT COLLATE NOCASE"],
      ["gen_col", "INTEGER GENERATED ALWAYS AS (a * 2) VIRTUAL"],
      ["gen_short", "INTEGER AS (a + 1)"],
      ["named_chk", "TEXT CONSTRAINT ck_len CHECK (length(named_chk) < 10)"],
    ])("accepts %s %s", async (column, type) => {
      const res = await add(column, type);
      expect(res.success).toBe(true);
      const cols = await adapter.executeReadQuery(
        "SELECT name FROM pragma_table_xinfo('ac')",
      );
      expect((cols.rows ?? []).map((r) => r["name"])).toContain(column);
    });

    it("rejects STORED generated columns, PRIMARY KEY and UNIQUE with SQLITE_LIMITATION", async () => {
      const stored = await add("s", "INTEGER GENERATED ALWAYS AS (a * 3) STORED");
      expect(stored.code).toBe("SQLITE_LIMITATION");
      expect(stored.error).toContain("STORED");
      expect((await add("p", "INTEGER PRIMARY KEY")).code).toBe("SQLITE_LIMITATION");
      expect((await add("u", "TEXT UNIQUE")).code).toBe("SQLITE_LIMITATION");
    });

    it("does not mistake keywords inside CHECK string literals for constraints", async () => {
      const res = await add("lit", "TEXT CHECK (lit <> 'UNIQUE')");
      expect(res.success).toBe(true);
    });

    it.each([
      ["INTEGER; DROP TABLE ac"],
      ["INTEGER -- comment"],
      ["INTEGER CHECK (1); DROP TABLE ac"],
      ["INTEGER CHECK ((SELECT 1))"],
      ["INTEGER AS (load_extension('x'))"],
      ["INTEGER DEFAULT 5"],
      ["TEXT DEFAULT 'abc'"],
      ["INTEGER CHECK (a > 0"],
      ["TEXT(abc)"],
    ])("rejects unsafe or malformed type %s with column-type wording", async (type) => {
      const res = await add("bad", type);
      expect(res.success).toBe(false);
      expect(["INVALID_COLUMN_TYPE", "INVALID_EXPRESSION"]).toContain(res.code);
      expect(res.error).not.toContain("Invalid identifier");
      if (type.includes("DEFAULT")) {
        expect(res.error).toContain("use the 'defaultValue' parameter instead");
      }
      const tables = await tableNames();
      expect(tables).toContain("ac");
    });

    it("resolves outer-quoted schema.table in listConstraints and alterTable and gates BigInt nullable/notNull coercion behind isCodeMode", async () => {
      const directBigInt = await call("sqlite_alter_table", {
        table: '"main.ac"',
        operation: "add_column",
        column: "bi_nn",
        type: "INTEGER",
        notNull: 1n,
        defaultValue: 42,
      });
      expect(directBigInt.success).toBe(false);
      expect(directBigInt.code).toBe("VALIDATION_ERROR");

      const addQuoted = await callCodeMode("sqlite_alter_table", {
        table: '"main.ac"',
        operation: "add_column",
        column: "bi_nn",
        type: "INTEGER",
        notNull: 1n,
        defaultValue: 42,
      });
      expect(addQuoted.success).toBe(true);
      expect(addQuoted.sql).toContain("NOT NULL");

      const directQuoted = await call("sqlite_alter_table", {
        table: '"main.ac"',
        operation: "add_column",
        column: "direct_nn",
        type: "INTEGER",
        notNull: true,
        defaultValue: 7,
      });
      expect(directQuoted.success).toBe(true);
      expect(directQuoted.sql).toContain("NOT NULL");

      const listQuoted = (await call("sqlite_list_constraints", {
        table: '"main.ac"',
      })) as ToolResult & { primaryKey?: string[] };
      expect(listQuoted.success).toBe(true);
      expect(listQuoted.primaryKey).toEqual(["id"]);
    });
  });

  describe("createView replace with stale INSTEAD OF triggers", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE base_v (id INTEGER PRIMARY KEY, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE VIEW v_rep AS SELECT id, name FROM base_v",
      );
      await adapter.executeWriteQuery(`
        CREATE TRIGGER trg_v_rep INSTEAD OF INSERT ON v_rep
        BEGIN
          INSERT INTO base_v (id, name) VALUES (NEW.id, NEW.name);
        END
      `);
    });

    it("rolls back and returns INVALID_TRIGGER_REFERENCE naming the trigger", async () => {
      const res = await call("sqlite_create_view", {
        viewName: "v_rep",
        selectQuery: "SELECT name FROM base_v",
        replace: true,
      });
      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_TRIGGER_REFERENCE");
      expect(res.error).toContain("trg_v_rep");
      expect(res.error).toContain("NEW.id");

      const viewSql = await adapter.executeReadQuery(
        "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'v_rep'",
      );
      expect(String(viewSql.rows?.[0]?.["sql"])).toContain("SELECT id, name");
      const trig = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_v_rep'",
      );
      expect(trig.rows).toHaveLength(1);
      await adapter.executeWriteQuery(
        "INSERT INTO v_rep (id, name) VALUES (1, 'ok')",
      );
    });

    it("restores triggers when the replacement view keeps the referenced columns", async () => {
      const res = await call("sqlite_create_view", {
        viewName: "v_rep",
        selectQuery: "SELECT id, name, upper(name) AS uname FROM base_v",
        replace: true,
      });
      expect(res.success).toBe(true);
      const trig = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_v_rep'",
      );
      expect(trig.rows).toHaveLength(1);
    });
  });

  describe("getIndexes and createIndex edge cases", () => {
    it("returns DATABASE_NOT_FOUND for unquoted unknown schema prefix in table on getIndexes and createIndex", async () => {
      const getRes = await call("sqlite_get_indexes", {
        table: "ghost_db.some_table",
      });
      expect(getRes.success).toBe(false);
      expect(getRes.code).toBe("DATABASE_NOT_FOUND");

      const createRes = await call("sqlite_create_index", {
        indexName: "idx_ghost",
        table: "ghost_db.some_table",
        columns: ["id"],
      });
      expect(createRes.success).toBe(false);
      expect(createRes.code).toBe("DATABASE_NOT_FOUND");
    });

    it("strips leading WHERE keyword in createIndex condition and rejects empty WHERE", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE idx_where_tbl (id INTEGER PRIMARY KEY, score INTEGER, where_col INTEGER)",
      );

      const withSpace = await call("sqlite_create_index", {
        indexName: "idx_where_space",
        table: "idx_where_tbl",
        columns: ["score"],
        condition: "WHERE score > 0",
      });
      expect(withSpace.success).toBe(true);
      expect(withSpace.sql).toContain("WHERE score > 0");
      expect(withSpace.sql).not.toContain("WHERE WHERE");

      const withParen = await call("sqlite_create_index", {
        indexName: "idx_where_paren",
        table: "idx_where_tbl",
        columns: ["score"],
        condition: "WHERE(score > 10)",
      });
      expect(withParen.success).toBe(true);
      expect(withParen.sql).toContain("WHERE (score > 10)");

      const colPrefix = await call("sqlite_create_index", {
        indexName: "idx_where_col_prefix",
        table: "idx_where_tbl",
        columns: ["where_col"],
        condition: "where_col > 0",
      });
      expect(colPrefix.success).toBe(true);
      expect(colPrefix.sql).toContain("WHERE where_col > 0");

      const emptyWhere = await call("sqlite_create_index", {
        indexName: "idx_where_empty",
        table: "idx_where_tbl",
        columns: ["score"],
        condition: "WHERE   ",
      });
      expect(emptyWhere.success).toBe(false);
      expect(emptyWhere.code).toBe("INVALID_EXPRESSION");
    });

    it("rejects non-deterministic localtime/utc modifiers, 1-arg strftime, parenthesized ('now'), and outer-quoted reserved sqlite_ index names, and coerces Set columns", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE idx_det_tbl (id INTEGER PRIMARY KEY, created_at TEXT, score INTEGER)",
      );

      for (const badExpr of [
        "datetime(created_at, 'localtime')",
        "datetime(created_at, 'utc')",
        "strftime('%Y-%m-%d')",
        "date(('now'))",
        "datetime(created_at, ('localtime'))",
      ]) {
        const res = await call("sqlite_create_index", {
          indexName: "idx_bad_det",
          table: "idx_det_tbl",
          columns: [badExpr],
        });
        expect(res.success).toBe(false);
        expect(res.code).toBe("NON_DETERMINISTIC_FUNCTION");
      }

      const badWhereLt = await call("sqlite_create_index", {
        indexName: "idx_bad_where_lt",
        table: "idx_det_tbl",
        columns: ["score"],
        condition: "datetime(created_at, 'localtime') > '2025-01-01'",
      });
      expect(badWhereLt.success).toBe(false);
      expect(badWhereLt.code).toBe("NON_DETERMINISTIC_FUNCTION");

      const outerQuotedReserved = await call("sqlite_create_index", {
        indexName: '"main.sqlite_reserved_idx"',
        table: "idx_det_tbl",
        columns: ["score"],
      });
      expect(outerQuotedReserved.success).toBe(false);
      expect(outerQuotedReserved.code).toBe("RESERVED_NAME");

      const directSetCols = await call("sqlite_create_index", {
        indexName: "idx_set_cols_direct",
        table: "idx_det_tbl",
        columns: new Set(["score", "created_at"]),
      });
      expect(directSetCols.success).toBe(false);
      expect(directSetCols.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions()) as {
        schema: { createIndex: (...args: unknown[]) => Promise<ToolResult> };
      };
      const setColsRes = await api.schema.createIndex({
        indexName: "idx_set_cols_ok",
        table: "idx_det_tbl",
        columns: new Set(["score", "created_at"]),
      });
      expect(setColsRes.success).toBe(true);
      expect(setColsRes.sql).toContain('("score", "created_at")');

      const posSetRes = await api.schema.createIndex(
        "idx_pos_set_ok",
        "idx_det_tbl",
        new Set(["score"]),
        1n,
        1n,
      );
      expect(posSetRes.success).toBe(true);
      expect(posSetRes.sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS");
    });

    it("resolves swapped unknown schema on getIndexes, trailing options objects, and 4-arg leading schemas on createIndex", async () => {
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_ci");
      await adapter.executeWriteQuery(
        "CREATE TABLE main_idx_users (id INTEGER PRIMARY KEY, email TEXT, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_ci.ci_users (id INTEGER PRIMARY KEY, email TEXT, name TEXT)",
      );

      // Direct mode does not swap { table, schema }; reports invalid schema literally
      const directUnswapped = await call("sqlite_get_indexes", {
        table: "no_such_schema_xyz",
        schema: "main_idx_users",
      });
      expect(directUnswapped.success).toBe(false);
      expect(directUnswapped.code).toBe("DATABASE_NOT_FOUND");
      expect(directUnswapped.error).toContain("main_idx_users");

      const api = createSqliteApi(adapter.getToolDefinitions()) as {
        schema: {
          getIndexes: (...args: unknown[]) => Promise<ToolResult>;
          createIndex: (...args: unknown[]) => Promise<ToolResult>;
        };
      };

      // Swapped (schema, table) with unknown schema and existing table reports the unknown schema in Code Mode
      const swappedUnknownSchema = await api.schema.getIndexes({
        table: "no_such_schema_xyz",
        schema: "main_idx_users",
      });
      expect(swappedUnknownSchema.success).toBe(false);
      expect(swappedUnknownSchema.code).toBe("DATABASE_NOT_FOUND");
      expect(swappedUnknownSchema.error).toContain("no_such_schema_xyz");

      const posSwappedGet = await api.schema.getIndexes(
        "no_such_schema_xyz",
        "main_idx_users",
      );
      expect(posSwappedGet.success).toBe(false);
      expect(posSwappedGet.code).toBe("DATABASE_NOT_FOUND");
      expect(posSwappedGet.error).toContain("no_such_schema_xyz");

      // Trailing options objects with 1, 2, and 3 positional arguments
      const t1 = await api.schema.createIndex("idx_trail_1", {
        schema: "aux_ci",
        table: "ci_users",
        columns: ["email"],
      });
      expect(t1.success).toBe(true);
      expect(t1.sql).toContain('"aux_ci"."idx_trail_1" ON "ci_users" ("email")');

      const t2 = await api.schema.createIndex("main_idx_users", "idx_trail_2", {
        columns: ["name"],
        condition: "name IS NOT NULL",
      });
      expect(t2.success).toBe(true);
      expect(t2.sql).toContain('"idx_trail_2" ON "main_idx_users" ("name") WHERE name IS NOT NULL');

      const t3 = await api.schema.createIndex("idx_trail_3", "main_idx_users", {
        columns: ["email"],
      });
      expect(t3.success).toBe(true);
      expect(t3.sql).toContain('"idx_trail_3" ON "main_idx_users" ("email")');

      const t4 = await api.schema.createIndex("aux_ci", "ci_users", {
        indexName: "idx_trail_4",
        columns: ["name"],
      });
      expect(t4.success).toBe(true);
      expect(t4.sql).toContain('"aux_ci"."idx_trail_4" ON "ci_users" ("name")');

      const t5 = await api.schema.createIndex("aux_ci", "ci_users", "idx_trail_5", {
        columns: ["email", "name"],
        unique: true,
      });
      expect(t5.success).toBe(true);
      expect(t5.sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "aux_ci"."idx_trail_5" ON "ci_users" ("email", "name")');

      // 4-arg leading schema with array columns and custom non-idx_ index names
      const leadCustom1 = await api.schema.createIndex(
        "aux_ci",
        "ci_users",
        ["email", "name"],
        "custom_name_key3",
      );
      expect(leadCustom1.success).toBe(true);
      expect(leadCustom1.sql).toContain('"aux_ci"."custom_name_key3" ON "ci_users" ("email", "name")');

      const leadCustom2 = await api.schema.createIndex(
        "aux_ci",
        "custom_name_key4",
        ["email", "name"],
        "ci_users",
      );
      expect(leadCustom2.success).toBe(true);
      expect(leadCustom2.sql).toContain('"aux_ci"."custom_name_key4" ON "ci_users" ("email", "name")');

      // Single-array positional tuple preserves createIndex disambiguation
      const singleArr1 = await api.schema.createIndex([
        "idx_single_arr_1",
        "main_idx_users",
        ["email"],
      ]);
      expect(singleArr1.success).toBe(true);
      expect(singleArr1.sql).toContain('"idx_single_arr_1" ON "main_idx_users" ("email")');

      const singleArr2 = await api.schema.createIndex([
        "main_idx_users",
        "idx_single_arr_2",
        ["name"],
      ]);
      expect(singleArr2.success).toBe(true);
      expect(singleArr2.sql).toContain('"idx_single_arr_2" ON "main_idx_users" ("name")');

      // 4-arg nonexistent leading schema returns DATABASE_NOT_FOUND
      for (const badArgs of [
        ["no_such_db_xyz", "main_idx_users", "idx_bad_1", "email"],
        ["no_such_db_xyz", "main_idx_users", "email", "idx_bad_2"],
        ["no_such_db_xyz", "main_idx_users", ["email"], "custom_name_key"],
      ]) {
        const badRes = await api.schema.createIndex(...badArgs);
        expect(badRes.success).toBe(false);
        expect(badRes.code).toBe("DATABASE_NOT_FOUND");
        expect(badRes.error).toContain("no_such_db_xyz");
      }
    });
  });

  describe("createTrigger and dropTrigger edge cases", () => {
    it("preserves schema prefix for outer-quoted schema.table when shadowed by temp table and gates Set columns behind isCodeMode", async () => {
      await adapter.executeWriteQuery("CREATE TABLE main.sh_tbl (id INTEGER, main_col TEXT)");
      await adapter.executeWriteQuery("CREATE TEMP TABLE sh_tbl (id INTEGER, temp_col TEXT)");

      const directSetRes = await call("sqlite_create_trigger", {
        name: "tr_sh_main_direct_set",
        table: '"main.sh_tbl"',
        timing: "AFTER",
        event: "UPDATE",
        columns: new Set(["main_col", "MAIN_COL"]),
        body: "SELECT NEW.main_col;",
      });
      expect(directSetRes.success).toBe(false);
      expect(directSetRes.code).toBe("VALIDATION_ERROR");

      const res = await callCodeMode("sqlite_create_trigger", {
        name: "tr_sh_main",
        table: '"main.sh_tbl"',
        timing: "AFTER",
        event: "UPDATE",
        columns: new Set(["main_col", "MAIN_COL"]),
        body: "SELECT NEW.main_col;",
      });
      expect(res.success).toBe(true);
      expect(res.sql).toContain('"main"."sh_tbl"');
      expect(res.sql).toContain('UPDATE OF "main_col"');

      const directOuterRes = await call("sqlite_create_trigger", {
        name: "tr_sh_main_direct_arr",
        table: '"main.sh_tbl"',
        timing: "AFTER",
        event: "UPDATE",
        columns: ["main_col", "MAIN_COL"],
        body: "SELECT NEW.main_col;",
      });
      expect(directOuterRes.success).toBe(true);
      expect(directOuterRes.sql).toContain('"main"."sh_tbl"');
      expect(directOuterRes.sql).toContain('UPDATE OF "main_col"');

      const mainTrigs = await adapter.executeReadQuery(
        "SELECT name FROM main.sqlite_master WHERE type = 'trigger' AND name = 'tr_sh_main'",
      );
      expect(mainTrigs.rows).toHaveLength(1);
    });

    it("rejects outer-quoted schema-qualified reserved and system trigger names on createTrigger and dropTrigger", async () => {
      await adapter.executeWriteQuery("CREATE TABLE tr_guard_tbl (id INTEGER)");
      for (const params of [
        { name: '"main.sqlite_reserved_tr"', table: "tr_guard_tbl", event: "INSERT", body: "SELECT 1;" },
        { name: '"main.sqlite_reserved_tr"', schema: "main", table: "tr_guard_tbl", event: "INSERT", body: "SELECT 1;" },
      ]) {
        const createRes = await call("sqlite_create_trigger", params);
        expect(createRes.success).toBe(false);
        expect(createRes.code).toBe("RESERVED_NAME");
      }

      const sysCreate = await call("sqlite_create_trigger", {
        name: '"main.ggi_sys_tr"',
        schema: "main",
        table: "tr_guard_tbl",
        event: "INSERT",
        body: "SELECT 1;",
      });
      expect(sysCreate.success).toBe(false);
      expect(sysCreate.code).toBe("SYSTEM_TRIGGER_PROTECTED");

      const dropReserved = await call("sqlite_drop_trigger", { name: '"main.sqlite_reserved_tr"', ifExists: true });
      expect(dropReserved.success).toBe(false);
      expect(dropReserved.code).toBe("RESERVED_NAME");

      const dropSys = await call("sqlite_drop_trigger", { name: '"main.ggi_sys_tr"', ifExists: true });
      expect(dropSys.success).toBe(false);
      expect(dropSys.code).toBe("SYSTEM_TRIGGER_PROTECTED");

      const dropMismatch = await call("sqlite_drop_trigger", { name: '"temp.missing_tr"', schema: "main" });
      expect(dropMismatch.success).toBe(false);
      expect(dropMismatch.code).toBe("VALIDATION_ERROR");
    });

    it("supports attached-database schema-first positional createTrigger in Code Mode API", async () => {
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_pos");
      await adapter.executeWriteQuery("CREATE TABLE aux_pos.items (id INTEGER, val TEXT)");
      const api = createSqliteApi(adapter.getToolDefinitions()) as {
        schema: { createTrigger: (...args: unknown[]) => Promise<ToolResult> };
      };

      const pos5 = await api.schema.createTrigger("aux_pos", "tr_aux_5", "items", "INSERT", "SELECT 1");
      expect(pos5.success).toBe(true);

      const pos6 = await api.schema.createTrigger(
        "aux_pos",
        "tr_aux_6",
        "items",
        "AFTER",
        "UPDATE",
        "SELECT 1",
        new Set(["val"]),
        1n,
      );
      expect(pos6.success).toBe(true);
      expect(pos6.sql).toContain('UPDATE OF "val"');

      // Trailing options with schema-first 1/2/3/4 positional args
      const trail1 = await api.schema.createTrigger("aux_pos", {
        name: "tr_aux_trail1",
        tbl: "items",
        event: "INSERT",
        body: "SELECT 1",
      });
      expect(trail1.success).toBe(true);
      expect(trail1.sql).toContain('"aux_pos"."tr_aux_trail1"');

      const trail2 = await api.schema.createTrigger("aux_pos", "tr_aux_trail2", {
        table: "items",
        event: "INSERT",
        body: "SELECT 1",
      });
      expect(trail2.success).toBe(true);
      expect(trail2.sql).toContain('"aux_pos"."tr_aux_trail2"');

      const trail3 = await api.schema.createTrigger("aux_pos", "tr_aux_trail3", "items", {
        event: "INSERT",
        body: "SELECT 1",
      });
      expect(trail3.success).toBe(true);
      expect(trail3.sql).toContain('"aux_pos"."tr_aux_trail3"');

      const trail4 = await api.schema.createTrigger("aux_pos", "tr_aux_trail4", "items", "INSERT", {
        body: "SELECT 1",
      });
      expect(trail4.success).toBe(true);
      expect(trail4.sql).toContain('"aux_pos"."tr_aux_trail4"');

      const trail5 = await api.schema.createTrigger(
        "aux_pos",
        "tr_aux_trail5",
        "items",
        "AFTER",
        "DELETE",
        {
          body: "SELECT OLD.id;",
          whenClause: "OLD.id > 0",
        },
      );
      expect(trail5.success).toBe(true);
      expect(trail5.sql).toContain('"aux_pos"."tr_aux_trail5"');
      expect(trail5.sql).toContain("WHEN OLD.id > 0");

      // Swapped (name, schema, table, event, body) recovery and string columns + whenClause
      const swapped = await api.schema.createTrigger(
        "tr_aux_swapped",
        "aux_pos",
        "items",
        "AFTER",
        "UPDATE",
        "SELECT 1",
        "id, val",
        "NEW.val != OLD.val",
      );
      expect(swapped.success).toBe(true);
      expect(swapped.sql).toContain('"aux_pos"."tr_aux_swapped"');
      expect(swapped.sql).toContain('UPDATE OF "id", "val"');
      expect(swapped.sql).toContain("WHEN NEW.val != OLD.val");
    });

    it("recovers swapped temp schema/name on main tables in Code Mode while rejecting in direct mode, shadows CTE column lists, and prioritizes DATABASE_NOT_FOUND on dropTrigger", async () => {
      await adapter.executeWriteQuery("CREATE TABLE main_tr_tbl (id INTEGER, val TEXT)");

      const directSwappedTemp = await call("sqlite_create_trigger", {
        name: "temp",
        schema: "tr_swapped_temp_main",
        table: "main_tr_tbl",
        timing: "AFTER",
        event: "INSERT",
        body: "WITH new(cte_col) AS NOT MATERIALIZED (SELECT 1) SELECT new.cte_col;",
      });
      expect(directSwappedTemp.success).toBe(false);
      expect(directSwappedTemp.code).toBe("DATABASE_NOT_FOUND");

      const swappedTemp = await callCodeMode("sqlite_create_trigger", {
        name: "temp",
        schema: "tr_swapped_temp_main",
        table: "main_tr_tbl",
        timing: "AFTER",
        event: "INSERT",
        body: "WITH new(cte_col) AS NOT MATERIALIZED (SELECT 1) SELECT new.cte_col;",
      });
      expect(swappedTemp.success).toBe(true);
      expect(swappedTemp.sql).toContain('"temp"."tr_swapped_temp_main"');

      const unknownDbSysPrefix = await call("sqlite_drop_trigger", {
        name: "ghost_db.ggi_sys_tr",
        ifExists: true,
      });
      expect(unknownDbSysPrefix.success).toBe(false);
      expect(unknownDbSysPrefix.code).toBe("DATABASE_NOT_FOUND");

      const unknownExplicitSchemaSysPrefix = await call("sqlite_drop_trigger", {
        name: "ggi_sys_tr",
        schema: "ghost_db",
        ifExists: true,
      });
      expect(unknownExplicitSchemaSysPrefix.success).toBe(false);
      expect(unknownExplicitSchemaSysPrefix.code).toBe("DATABASE_NOT_FOUND");
    });

    it("rejects unquoted NEW.* and OLD.* wildcards in trigger body and WHEN clause with INVALID_TRIGGER_REFERENCE", async () => {
      await adapter.executeWriteQuery('CREATE TABLE star_tbl (id INTEGER, "*" TEXT)');

      const badBody = await call("sqlite_create_trigger", {
        name: "tr_bad_new_star",
        table: "star_tbl",
        event: "INSERT",
        body: "SELECT NEW.*;",
      });
      expect(badBody.success).toBe(false);
      expect(badBody.code).toBe("INVALID_TRIGGER_REFERENCE");

      const badWhen = await call("sqlite_create_trigger", {
        name: "tr_bad_old_star",
        table: "star_tbl",
        event: "DELETE",
        whenClause: "EXISTS (SELECT OLD.*)",
        body: "SELECT 1;",
      });
      expect(badWhen.success).toBe(false);
      expect(badWhen.code).toBe("INVALID_TRIGGER_REFERENCE");

      // Quoted column literally named "*" and shadowed table alias "new.*" remain valid
      const quotedStar = await call("sqlite_create_trigger", {
        name: "tr_ok_quoted_star",
        table: "star_tbl",
        event: "INSERT",
        body: 'SELECT NEW."*", new.* FROM star_tbl AS new;',
      });
      expect(quotedStar.success).toBe(true);
    });
  });

  describe("createTable and listTables advanced stress edge cases", () => {
    it("serializes Set/Map defaultValue, coerces Set collections, recovers swapped (table, schema) in Code Mode, and blocks outer-quoted sqlite_ names", async () => {
      const parentRes = await call("sqlite_create_table", {
        table: "parent_ref",
        columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
      });
      expect(parentRes.success).toBe(true);

      const directSwapped = await call("sqlite_create_table", {
        table: "temp",
        schema: "sqlitex_child_direct",
        columns: [{ name: "id", type: "INTEGER" }],
      });
      expect(directSwapped.success).toBe(false);
      expect(directSwapped.code).toBe("DATABASE_NOT_FOUND");

      const api = createSqliteApi(adapter.getToolDefinitions()) as {
        schema: {
          createTable: (...args: unknown[]) => Promise<ToolResult>;
        };
      };
      const createRes = await api.schema.createTable({
        table: "temp",
        schema: "sqlitex_child",
        columns: new Set([
          { name: "id", type: "INTEGER" },
          { name: "pid", type: "INTEGER" },
          { name: "tags", type: "TEXT", defaultValue: new Set(["a", "b"]) },
          { name: "meta", type: "TEXT", defaultValue: new Map([["k", 1]]) },
        ]),
        primaryKey: new Set(["id", "pid"]),
        checkConstraints: new Set(["id > 0"]),
        foreignKeys: new Set([
          { column: "pid", targetTable: "parent_ref", targetColumn: "id" },
        ]),
      });
      expect(createRes.success).toBe(true);
      expect(createRes.sql).toContain('"temp"."sqlitex_child"');
      expect(createRes.sql).toContain(`DEFAULT '["a","b"]'`);
      expect(createRes.sql).toContain(`DEFAULT '{"k":1}'`);

      // Non-main schema list_tables must escape '_' in 'sqlite\_%' so 'sqlitex_child' is returned
      const listTemp = (await call("sqlite_list_tables", {
        schema: "temp",
        search: "sqlitex_%",
      })) as ToolResult & { count?: number; tables?: { name: string }[] };
      expect(listTemp.success).toBe(true);
      expect(listTemp.count).toBe(1);
      expect(listTemp.tables?.[0]?.name).toBe("sqlitex_child");

      // Outer-quoted schema.sqlite_* must still be blocked
      const outerQuotedSys = await call("sqlite_create_table", {
        table: '"main.sqlite_sneaky"',
        columns: [{ name: "id", type: "INTEGER" }],
      });
      expect(outerQuotedSys.success).toBe(false);
      expect(outerQuotedSys.code).toBe("VALIDATION_ERROR");
    });

    it("supports BigInt limit/offset and quoted boolean in Code Mode listTables and table-then-schema createTable", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions()) as {
        schema: {
          createTable: (...args: unknown[]) => Promise<ToolResult>;
          listTables: (...args: unknown[]) => Promise<ToolResult & { count?: number; tables?: { name: string }[] }>;
        };
      };

      const created = await api.schema.createTable(
        "cm_temp_tbl",
        "temp",
        new Set([{ name: "id", type: "INTEGER", primaryKey: true }]),
      );
      expect(created.success).toBe(true);
      expect(created.sql).toContain('"temp"."cm_temp_tbl"');

      const byBigIntLimit = await api.schema.listTables(5n);
      expect(byBigIntLimit.success).toBe(true);

      const byQuotedBool = await api.schema.listTables('"false"');
      expect(byQuotedBool.success).toBe(true);

      const multiPos = await api.schema.listTables("cm_temp_%", 5n, 0n, '"true"', "temp");
      expect(multiPos.success).toBe(true);
      expect(multiPos.count).toBe(1);
    });
  });
});
