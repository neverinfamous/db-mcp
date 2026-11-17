/**
 * sqlite_create_view eager definition validation
 *
 * SQLite resolves view bodies lazily, so CREATE VIEW accepts references to
 * missing tables/columns. createView must reject these up front with
 * INVALID_VIEW_DEFINITION and leave no broken view (or restore the replaced one).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

interface ToolResult {
  success: boolean;
  code?: string;
  error?: string;
  message?: string;
  details?: Record<string, unknown>;
}

describe("sqlite_create_view definition validation", () => {
  let adapter: TestAdapter;
  let createView: (params: unknown) => Promise<ToolResult>;

  const viewSql = async (
    name: string,
    master = "sqlite_master",
  ): Promise<string | undefined> => {
    const res = await adapter.executeReadQuery(
      `SELECT sql FROM ${master} WHERE type='view' AND name=?`,
      [name],
    );
    const sql = res.rows?.[0]?.["sql"];
    return typeof sql === "string" ? sql : undefined;
  };

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)",
    );
    const tool = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_view");
    if (!tool) throw new Error("sqlite_create_view not registered");
    const context = { scopes: ["read", "write", "admin"] };
    createView = async (params) =>
      (await tool.handler(params, context as never)) as ToolResult;
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("rejects views referencing a missing table or column without persisting them", async () => {
    for (const [name, query, pattern] of [
      ["bad_tbl", "SELECT * FROM no_such_table", /no_such_table/],
      ["bad_col", "SELECT missing_col FROM items", /missing_col/],
    ] as const) {
      const res = await createView({ viewName: name, selectQuery: query });
      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_VIEW_DEFINITION");
      expect(res.error).toMatch(pattern);
      expect(await viewSql(name)).toBeUndefined();
    }
  });

  it("rejects invalid temp views and leaves temp schema clean", async () => {
    const res = await createView({
      viewName: "bad_temp",
      selectQuery: "SELECT nope FROM items",
      temporary: true,
    });
    expect(res.code).toBe("INVALID_VIEW_DEFINITION");
    expect(await viewSql("bad_temp", "sqlite_temp_master")).toBeUndefined();
  });

  it("restores the original view and its triggers when replace uses a broken query", async () => {
    await adapter.executeWriteQuery("CREATE TABLE log (v INTEGER)");
    expect(
      (await createView({ viewName: "v_ok", selectQuery: "SELECT id FROM items" }))
        .success,
    ).toBe(true);
    await adapter.executeWriteQuery(
      "CREATE TRIGGER v_ok_ins INSTEAD OF INSERT ON v_ok BEGIN INSERT INTO log VALUES (NEW.id); END",
    );

    const res = await createView({
      viewName: "v_ok",
      selectQuery: "SELECT id FROM no_such_table",
      replace: true,
    });
    expect(res.code).toBe("INVALID_VIEW_DEFINITION");
    expect(await viewSql("v_ok")).toContain("SELECT id FROM items");
    const trg = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='v_ok'",
    );
    expect(trg.rows?.length).toBe(1);
  });

  it("rejects view replacement that drops an explicit rowid column referenced by an INSTEAD OF trigger", async () => {
    await adapter.executeWriteQuery("CREATE TABLE log (v INTEGER)");
    expect(
      (
        await createView({
          viewName: "v_rowid",
          selectQuery: "SELECT rowid, id FROM items",
        })
      ).success,
    ).toBe(true);
    await adapter.executeWriteQuery(
      "CREATE TRIGGER v_rowid_ins INSTEAD OF INSERT ON v_rowid BEGIN INSERT INTO log VALUES (NEW.rowid); END",
    );

    const res = await createView({
      viewName: "v_rowid",
      selectQuery: "SELECT id FROM items",
      replace: true,
    });
    expect(res.success).toBe(false);
    expect(res.code).toBe("INVALID_TRIGGER_REFERENCE");
    expect(await viewSql("v_rowid")).toContain("SELECT rowid, id FROM items");
  });

  it("still succeeds for valid views and keeps ifNotExists idempotent", async () => {
    const ok = await createView({
      viewName: "v_valid",
      selectQuery: "SELECT id, name FROM items",
      ifNotExists: true,
    });
    expect(ok.success).toBe(true);
    const again = await createView({
      viewName: "v_valid",
      selectQuery: "SELECT id, name FROM items",
      ifNotExists: true,
    });
    expect(again.success).toBe(true);
    expect(again.message).toContain("no changes made");
  });

  it("handles single-step series near MAX_SAFE_INTEGER, preserves literal dotted views/triggers on replace rollback, and resolves swapped view/schema args", async () => {
    await adapter.executeWriteQuery(
      "INSERT INTO items (id, name) VALUES (1, 'a'), (2, 'b'), (3, 'c')",
    );
    const api = createSqliteApi(
      adapter.getToolDefinitions(),
    ).createSandboxBindings();
    const schemaApi = api["schema"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const singleNearMax = (await schemaApi["generateSeries"]?.({
      start: Number.MAX_SAFE_INTEGER - 1,
      stop: Number.MAX_SAFE_INTEGER,
      step: 3,
    })) as {
      success: boolean;
      count: number;
      values: number[];
    };
    expect(singleNearMax.success).toBe(true);
    expect(singleNearMax.count).toBe(1);
    expect(singleNearMax.values).toEqual([Number.MAX_SAFE_INTEGER - 1]);

    const badAliasErr = (await schemaApi["generateSeries"]?.({
      start: 1,
      stop: 5,
      increment: 0,
    })) as {
      success: boolean;
      error: string;
    };
    expect(badAliasErr.success).toBe(false);
    expect(badAliasErr.error).not.toContain("increment:");

    await createView({
      viewName: '"main.lit_rollback_v"',
      selectQuery: "SELECT id, name FROM items",
    });
    await schemaApi["createTrigger"]?.({
      name: '"main.lit_rollback_tr"',
      table: '"main.lit_rollback_v"',
      timing: "INSTEAD OF",
      event: "INSERT",
      body: "SELECT 1;",
    });

    const failedReplace = await createView({
      viewName: '"main.lit_rollback_v"',
      selectQuery: "SELECT nonexistent_col FROM items",
      replace: true,
    });
    expect(failedReplace.success).toBe(false);
    expect(failedReplace.code).toBe("INVALID_VIEW_DEFINITION");

    const restoredCheck = await adapter.executeReadQuery(
      'SELECT COUNT(*) AS cnt FROM "main.lit_rollback_v"',
    );
    expect(restoredCheck.rows?.[0]?.["cnt"]).toBe(3);

    const restoredTrigs = (await schemaApi["listTriggers"]?.({
      table: '"main.lit_rollback_v"',
    })) as {
      success: boolean;
      count: number;
    };
    expect(restoredTrigs.count).toBe(1);

    const swappedPos = (await schemaApi["createView"]?.(
      "swapped_pos_v",
      "temp",
      "SELECT 1 AS a",
      '"true"',
    )) as {
      success: boolean;
      sql: string;
    };
    expect(swappedPos.success).toBe(true);
    expect(swappedPos.sql).toContain('"temp"."swapped_pos_v"');

    const directSwappedObj = await createView({
      tbl: "temp",
      schema: "swapped_obj_v",
      selectQuery: "SELECT 2 AS b",
      orReplace: true,
    });
    expect(directSwappedObj.success).toBe(false);
    expect(directSwappedObj.code).toBe("DATABASE_NOT_FOUND");

    const swappedObj = (await schemaApi["createView"]?.({
      tbl: "temp",
      schema: "swapped_obj_v",
      selectQuery: "SELECT 2 AS b",
      orReplace: '"true"',
    })) as ToolResult & { sql?: string };
    expect(swappedObj.success).toBe(true);
    expect(swappedObj.sql).toContain('"temp"."swapped_obj_v"');
  });

  it("validates stale INSTEAD OF UPDATE OF column references on createView replace", async () => {
    const schemaApi = createSqliteApi(
      adapter.getToolDefinitions(),
    ).createSandboxBindings()["schema"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    await createView({
      viewName: "v_upd_of",
      selectQuery: "SELECT id, name FROM items",
    });
    await schemaApi["createTrigger"]?.({
      name: "tr_upd_of",
      table: "v_upd_of",
      timing: "INSTEAD OF",
      event: "UPDATE",
      columns: ["name"],
      body: "SELECT 1;",
    });

    const staleReplace = await createView({
      viewName: "v_upd_of",
      selectQuery: "SELECT id FROM items",
      replace: true,
    });
    expect(staleReplace.success).toBe(false);
    expect(staleReplace.code).toBe("INVALID_TRIGGER_REFERENCE");
    expect(staleReplace.error).toContain("tr_upd_of");
    expect(staleReplace.error).toContain("name");

    const restoredCols = await adapter.executeReadQuery(
      "SELECT name FROM pragma_table_xinfo('v_upd_of')",
    );
    expect(restoredCols.rows?.map((r) => r["name"])).toEqual(["id", "name"]);
  });

  it("supports yes/no/on/off boolean coercion, tuple/Map/Set unwrapping, and unknown schema priority on createView", async () => {
    const schemaApi = createSqliteApi(
      adapter.getToolDefinitions(),
    ).createSandboxBindings()["schema"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const posYes = (await schemaApi["createView"]?.(
      "v_bool_yes",
      "SELECT 1 AS x",
      "yes",
      "no",
      "on",
    )) as ToolResult & { sql?: string };
    expect(posYes.success).toBe(true);
    expect(posYes.sql).toContain("CREATE TEMP VIEW");

    const tupleView = (await schemaApi["createView"]?.([
      "temp",
      "v_tuple_view",
      "SELECT 2 AS y",
      { replace: "yes" },
    ])) as ToolResult & { sql?: string };
    expect(tupleView.success).toBe(true);
    expect(tupleView.sql).toContain('"temp"."v_tuple_view"');

    const directWrappedFields = await createView({
      viewName: ["temp", "v_arr_field"],
      name: "",
      selectQuery: new Set(["SELECT 3 AS z"]),
      sql: "   ",
      replace: ["on"],
    });
    expect(directWrappedFields.success).toBe(false);
    expect(directWrappedFields.code).toBe("VALIDATION_ERROR");

    const wrappedFields = (await schemaApi["createView"]?.({
      viewName: ["temp", "v_arr_field"],
      name: "",
      selectQuery: new Set(["SELECT 3 AS z"]),
      sql: "   ",
      replace: ["on"],
    })) as ToolResult & { sql?: string };
    expect(wrappedFields.success).toBe(true);
    expect(wrappedFields.sql).toContain('"temp"."v_arr_field"');

    const ghostTemp = await createView({
      viewName: "v_ghost",
      schema: "ghost_db",
      selectQuery: "SELECT 1",
      temporary: true,
    });
    expect(ghostTemp.success).toBe(false);
    expect(ghostTemp.code).toBe("DATABASE_NOT_FOUND");
  });

  it("hardens generateSeries tuple/Map/Set unwrapping, quoted numeric strings, and float stop boundaries", async () => {
    const schemaApi = createSqliteApi(
      adapter.getToolDefinitions(),
    ).createSandboxBindings()["schema"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const tupleRes = (await schemaApi["generateSeries"]?.([1, 5, 2])) as {
      success: boolean;
      values: number[];
    };
    expect(tupleRes.success).toBe(true);
    expect(tupleRes.values).toEqual([1, 3, 5]);

    const mapRes = (await schemaApi["generateSeries"]?.(
      new Map<string, unknown>([
        ["start", "'1e-5'"],
        ["stop", '"3e-5"'],
        ["step", "`1e-5`"],
      ]),
    )) as {
      success: boolean;
      values: number[];
    };
    expect(mapRes.success).toBe(true);
    expect(mapRes.values).toEqual([1e-5, 2e-5, 3e-5]);

    const negZeroRes = (await schemaApi["generateSeries"]?.({
      start: ["-0"],
      stop: new Set([0]),
      step: [1],
    })) as {
      success: boolean;
      values: number[];
    };
    expect(negZeroRes.success).toBe(true);
    expect(negZeroRes.values).toEqual([0]);
    expect(Object.is(negZeroRes.values[0], -0)).toBe(false);

    const intStepFloatStop = (await schemaApi["generateSeries"]?.({
      start: 1,
      stop: 2.9999999995,
      step: 1,
    })) as {
      success: boolean;
      values: number[];
    };
    expect(intStepFloatStop.success).toBe(true);
    expect(intStepFloatStop.values).toEqual([1, 2]);

    const decStepFloatStop = (await schemaApi["generateSeries"]?.({
      start: 0.1,
      stop: 0.29999999995,
      step: 0.1,
    })) as {
      success: boolean;
      values: number[];
    };
    expect(decStepFloatStop.success).toBe(true);
    expect(decStepFloatStop.values).toEqual([0.1, 0.2]);
  });
});
