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

    const swappedObj = (await createView({
      tbl: "temp",
      schema: "swapped_obj_v",
      selectQuery: "SELECT 2 AS b",
      orReplace: '"true"',
    })) as ToolResult & { sql?: string };
    expect(swappedObj.success).toBe(true);
    expect(swappedObj.sql).toContain('"temp"."swapped_obj_v"');
  });
});
