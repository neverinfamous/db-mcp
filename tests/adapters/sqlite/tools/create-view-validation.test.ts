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
});
