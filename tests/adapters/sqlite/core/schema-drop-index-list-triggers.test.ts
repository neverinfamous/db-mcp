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
  message?: string;
  count?: number;
  triggers?: { name: string; table: string }[];
  indexes?: { name: string; table: string }[];
  details?: Record<string, unknown>;
};

describe("dropIndex and listTriggers advanced edge cases", () => {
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

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    tools = new Map();
    codeModeTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    };
    for (const tool of adapter.getToolDefinitions()) {
      tools.set(
        tool.name,
        async (params) =>
          (await tool.handler(params, context as never)) as ToolResult,
      );
      codeModeTools.set(
        tool.name,
        async (params) =>
          (await tool.handler(params, codeModeContext as never)) as ToolResult,
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("rejects unquoted trailing-dot and double-dot identifiers after a schema prefix while allowing quoted ones", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE dot_tbl (id INTEGER PRIMARY KEY, val TEXT)",
    );

    for (const badIdx of ["main..idx", "main.idx.", "main.a..b"]) {
      const dropRes = await call("sqlite_drop_index", {
        indexName: badIdx,
        ifExists: true,
      });
      expect(dropRes.success).toBe(false);
      expect(dropRes.code).toBe("VALIDATION_ERROR");
    }

    for (const badTbl of ["main..tbl", "main.tbl.", "main.a..b"]) {
      const listRes = await call("sqlite_list_triggers", {
        table: badTbl,
      });
      expect(listRes.success).toBe(false);
      expect(listRes.code).toBe("VALIDATION_ERROR");
    }

    // Quoted dotted identifiers remain valid
    const quotedDrop1 = await call("sqlite_drop_index", {
      indexName: 'main."idx."',
      ifExists: true,
    });
    expect(quotedDrop1.success).toBe(true);

    const quotedDrop2 = await call("sqlite_drop_index", {
      indexName: '"main..idx"',
      ifExists: true,
    });
    expect(quotedDrop2.success).toBe(true);
  });

  it("preserves user table reference in TABLE_NOT_FOUND errors on listTriggers when schema is specified", async () => {
    const missingMain = await call("sqlite_list_triggers", {
      table: "missing_tbl_xyz",
      schema: "main",
    });
    expect(missingMain.success).toBe(false);
    expect(missingMain.code).toBe("TABLE_NOT_FOUND");
    expect(missingMain.error).toBe("Table 'missing_tbl_xyz' does not exist");
    expect(missingMain.details?.["resourceName"]).toBe("missing_tbl_xyz");

    const missingTemp = await call("sqlite_list_triggers", {
      table: "missing_tbl_xyz",
      schema: "temp",
    });
    expect(missingTemp.success).toBe(false);
    expect(missingTemp.code).toBe("TABLE_NOT_FOUND");
    expect(missingTemp.error).toBe("Table 'missing_tbl_xyz' does not exist");
    expect(missingTemp.details?.["resourceName"]).toBe("missing_tbl_xyz");
  });

  it("coerces yes/no/on/off boolean strings in dropIndex, getIndexes, listTriggers, and dropTrigger", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE yn_tbl (id INTEGER PRIMARY KEY, val TEXT)",
    );
    await adapter.executeWriteQuery("CREATE INDEX idx_yn_1 ON yn_tbl (val)");
    await adapter.executeWriteQuery(
      "CREATE TRIGGER ggi_sys_yn AFTER INSERT ON yn_tbl BEGIN SELECT 1; END;",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_user_yn AFTER INSERT ON yn_tbl BEGIN SELECT 1; END;",
    );

    const api = createSqliteApi(adapter.getToolDefinitions()) as {
      schema: {
        dropIndex: (...args: unknown[]) => Promise<ToolResult>;
        getIndexes: (...args: unknown[]) => Promise<ToolResult>;
        listTriggers: (...args: unknown[]) => Promise<ToolResult>;
        dropTrigger: (...args: unknown[]) => Promise<ToolResult>;
      };
    };

    const dropPosYes = await api.schema.dropIndex("idx_nonexistent_yn", "yes");
    expect(dropPosYes.success).toBe(true);

    const dropObjOn = await api.schema.dropIndex({
      indexName: "idx_nonexistent_yn",
      ifExists: "on",
    });
    expect(dropObjOn.success).toBe(true);

    const dropPosNo = await api.schema.dropIndex("idx_nonexistent_yn", "no");
    expect(dropPosNo.success).toBe(false);
    expect(dropPosNo.code).toBe("INDEX_NOT_FOUND");

    const trigExclYes = await api.schema.listTriggers("yes");
    expect(trigExclYes.success).toBe(true);
    expect(trigExclYes.triggers?.map((t) => t.name)).toEqual(["tr_user_yn"]);

    const trigExclNo = await api.schema.listTriggers("no");
    expect(trigExclNo.success).toBe(true);
    expect(trigExclNo.triggers?.map((t) => t.name)).toContain("ggi_sys_yn");

    const trigIncNo = await api.schema.listTriggers({
      table: "yn_tbl",
      includeSystemTriggers: "no",
    });
    expect(trigIncNo.success).toBe(true);
    expect(trigIncNo.triggers?.map((t) => t.name)).toEqual(["tr_user_yn"]);

    const idxYes = await api.schema.getIndexes("yes");
    expect(idxYes.success).toBe(true);

    const dropTrigOff = await api.schema.dropTrigger("tr_nonexistent_yn", "off");
    expect(dropTrigOff.success).toBe(false);
    expect(dropTrigOff.code).toBe("TRIGGER_NOT_FOUND");
  });

  it("unwraps top-level and field-level Map, Set, and Array tuples in Code Mode while rejecting them in direct mode", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE wrap_tbl (id INTEGER PRIMARY KEY, val TEXT)",
    );
    await adapter.executeWriteQuery("CREATE INDEX idx_wrap_1 ON wrap_tbl (val)");
    await adapter.executeWriteQuery("CREATE INDEX idx_wrap_2 ON wrap_tbl (val)");
    await adapter.executeWriteQuery("CREATE INDEX idx_wrap_3 ON wrap_tbl (val)");
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_wrap_1 AFTER INSERT ON wrap_tbl BEGIN SELECT 1; END;",
    );

    // Direct mode rejects Map/Set/Array containers and array fields
    for (const [toolName, badParam] of [
      ["sqlite_drop_index", new Map<string, unknown>([["indexName", "idx_wrap_1"]])],
      ["sqlite_drop_index", new Set(["idx_wrap_2"])],
      ["sqlite_drop_index", { indexName: ["main", "idx_wrap_3"], name: "" }],
      ["sqlite_list_triggers", new Map([["table", "wrap_tbl"]])],
      ["sqlite_list_triggers", new Set(["wrap_tbl"])],
      ["sqlite_list_triggers", ["main", "wrap_tbl"]],
      ["sqlite_list_triggers", { table: ["wrap_tbl"], tableName: "" }],
    ] as const) {
      const directRes = await call(toolName, badParam);
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");
    }

    // Code Mode tool handler calls with Map, Set, Array, and field-level collections
    const dropMap = await callCodeMode(
      "sqlite_drop_index",
      new Map<string, unknown>([
        ["indexName", "idx_wrap_1"],
        ["ifExists", true],
      ]),
    );
    expect(dropMap.success).toBe(true);

    const dropSet = await callCodeMode(
      "sqlite_drop_index",
      new Set(["idx_wrap_2"]),
    );
    expect(dropSet.success).toBe(true);

    const dropFieldArr = await callCodeMode("sqlite_drop_index", {
      indexName: ["main", "idx_wrap_3"],
      name: "",
    });
    expect(dropFieldArr.success).toBe(true);

    const listMap = await callCodeMode(
      "sqlite_list_triggers",
      new Map([["table", "wrap_tbl"]]),
    );
    expect(listMap.success).toBe(true);
    expect(listMap.count).toBe(1);

    const listSet = await callCodeMode(
      "sqlite_list_triggers",
      new Set(["wrap_tbl"]),
    );
    expect(listSet.success).toBe(true);
    expect(listSet.count).toBe(1);

    const listTuple = await callCodeMode("sqlite_list_triggers", [
      "main",
      "wrap_tbl",
    ]);
    expect(listTuple.success).toBe(true);
    expect(listTuple.count).toBe(1);

    const listFieldArr = await callCodeMode("sqlite_list_triggers", {
      table: ["wrap_tbl"],
      tableName: "",
    });
    expect(listFieldArr.success).toBe(true);
    expect(listFieldArr.count).toBe(1);
  });

  it("resolves swapped (indexName, schema), (name, schema), and (table, schema) in Code Mode while rejecting swapped schema in direct mode", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE sw_tbl (id INTEGER PRIMARY KEY, val TEXT)",
    );
    await adapter.executeWriteQuery("CREATE INDEX idx_sw_q ON sw_tbl (val)");
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_sw_q AFTER INSERT ON sw_tbl BEGIN SELECT 1; END;",
    );

    const directListSwapped = await call("sqlite_list_triggers", {
      table: "main",
      schema: "main.sw_tbl",
    });
    expect(directListSwapped.success).toBe(false);
    expect(directListSwapped.code).toBe("VALIDATION_ERROR");

    const directDropSwapped = await call("sqlite_drop_index", {
      indexName: "main",
      schema: "main.idx_sw_q",
    });
    expect(directDropSwapped.success).toBe(false);
    expect(directDropSwapped.code).toBe("VALIDATION_ERROR");

    const listSwapped = await callCodeMode("sqlite_list_triggers", {
      table: "main",
      schema: "main.sw_tbl",
    });
    expect(listSwapped.success).toBe(true);
    expect(listSwapped.count).toBe(1);

    const dropIdxSwapped = await callCodeMode("sqlite_drop_index", {
      indexName: "main",
      schema: "main.idx_sw_q",
    });
    expect(dropIdxSwapped.success).toBe(true);

    const directDropTrigSwapped = await call("sqlite_drop_trigger", {
      name: "main",
      schema: "main.tr_sw_q",
    });
    expect(directDropTrigSwapped.success).toBe(false);
    expect(directDropTrigSwapped.code).toBe("VALIDATION_ERROR");

    const dropTrigSwapped = await callCodeMode("sqlite_drop_trigger", {
      name: "main",
      schema: "main.tr_sw_q",
    });
    expect(dropTrigSwapped.success).toBe(true);

    // Invalid swapped identifier still returns VALIDATION_ERROR
    const badSwapped = await callCodeMode("sqlite_drop_index", {
      indexName: "main",
      schema: "main..idx_sw_q",
    });
    expect(badSwapped.success).toBe(false);
    expect(badSwapped.code).toBe("VALIDATION_ERROR");
  });

  it("handles createTrigger and dropTrigger Map/Set/Array unwrapping and CSV inside column collections in Code Mode while rejecting containers in direct mode", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE ct_wrap_tbl (id INTEGER PRIMARY KEY, val TEXT, extra TEXT)",
    );

    const directMap = await call(
      "sqlite_create_trigger",
      new Map<string, unknown>([
        ["name", "tr_from_map"],
        ["table", "ct_wrap_tbl"],
        ["timing", "AFTER"],
        ["event", "UPDATE"],
        ["columns", new Set(["val, extra"])],
        ["body", "SELECT NEW.val"],
        ["temp", "yes"],
      ]),
    );
    expect(directMap.success).toBe(false);
    expect(directMap.code).toBe("VALIDATION_ERROR");

    const directTuple = await call("sqlite_create_trigger", [
      "tr_from_tuple",
      "ct_wrap_tbl",
      "AFTER",
      "INSERT",
      "SELECT NEW.val",
    ]);
    expect(directTuple.success).toBe(false);
    expect(directTuple.code).toBe("VALIDATION_ERROR");

    const directFieldSet = await call("sqlite_create_trigger", {
      name: ["tr_blank_aliases"],
      table: new Set(["ct_wrap_tbl"]),
      event: "INSERT",
      body: "SELECT NEW.val",
    });
    expect(directFieldSet.success).toBe(false);
    expect(directFieldSet.code).toBe("VALIDATION_ERROR");

    const directDropSet = await call(
      "sqlite_drop_trigger",
      new Set(["temp", "tr_from_map"]),
    );
    expect(directDropSet.success).toBe(false);
    expect(directDropSet.code).toBe("VALIDATION_ERROR");

    const createFromMap = await callCodeMode(
      "sqlite_create_trigger",
      new Map<string, unknown>([
        ["name", "tr_from_map"],
        ["table", "ct_wrap_tbl"],
        ["timing", "AFTER"],
        ["event", "UPDATE"],
        ["columns", new Set(["val, extra"])],
        ["body", "SELECT NEW.val"],
        ["temp", "yes"],
      ]),
    );
    expect(createFromMap.success).toBe(true);

    const createFromTuple = await callCodeMode("sqlite_create_trigger", [
      "tr_from_tuple",
      "ct_wrap_tbl",
      "AFTER",
      "INSERT",
      "SELECT NEW.val",
    ]);
    expect(createFromTuple.success).toBe(true);

    const createBlankAliases = await callCodeMode("sqlite_create_trigger", {
      name: ["tr_blank_aliases"],
      triggerName: "",
      table: new Set(["ct_wrap_tbl"]),
      tableName: "",
      event: "INSERT",
      whenClause: "NEW.id > 0",
      when: "",
      body: "SELECT NEW.val",
    });
    expect(createBlankAliases.success).toBe(true);

    const dropFromSet = await callCodeMode(
      "sqlite_drop_trigger",
      new Set(["temp", "tr_from_map"]),
    );
    expect(dropFromSet.success).toBe(true);

    const dropTargetAlias = await callCodeMode("sqlite_drop_trigger", {
      target: "tr_from_tuple",
      triggerName: "",
    });
    expect(dropTargetAlias.success).toBe(true);
  });

  it("supports temporary triggers targeting main or attached schemas and trailing positional attached schema in Code Mode", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE main_shadow_tbl (id INTEGER PRIMARY KEY, main_only TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE main_shadow_tbl (id INTEGER PRIMARY KEY, temp_only TEXT)",
    );
    await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_p5");
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_p5.aux_tbl (id INTEGER PRIMARY KEY, val TEXT)",
    );

    // Temporary trigger with explicit schema: 'main' resolves main_shadow_tbl in main even when shadowed by temp
    const tempOnMain = await call("sqlite_create_trigger", {
      name: "tr_temp_on_main",
      table: "main_shadow_tbl",
      schema: "main",
      timing: "AFTER",
      event: "INSERT",
      body: "SELECT NEW.main_only",
      temporary: true,
    });
    expect(tempOnMain.success).toBe(true);

    // Qualified trigger name on temporary trigger still rejects with VALIDATION_ERROR
    const badQualTemp = await call("sqlite_create_trigger", {
      name: "main.tr_bad_qual_temp",
      table: "main_shadow_tbl",
      timing: "AFTER",
      event: "INSERT",
      body: "SELECT NEW.main_only",
      temporary: true,
    });
    expect(badQualTemp.success).toBe(false);
    expect(badQualTemp.code).toBe("VALIDATION_ERROR");

    // Trailing positional attached database schema in Code Mode
    const api = createSqliteApi(adapter.getToolDefinitions()) as {
      schema: {
        createTrigger: (...args: unknown[]) => Promise<ToolResult & { sql?: string }>;
        dropTrigger: (...args: unknown[]) => Promise<ToolResult>;
      };
    };

    const auxTrailing = await api.schema.createTrigger(
      "aux_pos_trig",
      "aux_tbl",
      "AFTER",
      "INSERT",
      "SELECT NEW.val",
      "aux_p5",
    );
    expect(auxTrailing.success).toBe(true);
    expect(auxTrailing.sql).not.toContain("WHEN");

    // Disambiguates unknown schema vs existing trigger in dropTrigger("no_such_schema", "existing_trig")
    const dropUnknownSchema = await api.schema.dropTrigger(
      "no_such_schema",
      "aux_pos_trig",
    );
    expect(dropUnknownSchema.success).toBe(false);
    expect(dropUnknownSchema.code).toBe("DATABASE_NOT_FOUND");
    expect(dropUnknownSchema.details?.["resourceName"]).toBe("no_such_schema");

    const dropUnknownSys = await api.schema.dropTrigger(
      "no_such_schema",
      "ggi_sys_trig",
    );
    expect(dropUnknownSys.success).toBe(false);
    expect(dropUnknownSys.code).toBe("DATABASE_NOT_FOUND");
    expect(dropUnknownSys.details?.["resourceName"]).toBe("no_such_schema");

    const createUnknownSys = await api.schema.createTrigger(
      "ggi_sys_trig",
      "no_such_schema",
      "main_shadow_tbl",
      "AFTER",
      "INSERT",
      "SELECT 1",
    );
    expect(createUnknownSys.success).toBe(false);
    expect(createUnknownSys.code).toBe("DATABASE_NOT_FOUND");
    expect(createUnknownSys.details?.["resourceName"]).toBe("no_such_schema");
  });
});
