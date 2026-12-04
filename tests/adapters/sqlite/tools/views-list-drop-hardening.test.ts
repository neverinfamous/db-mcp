/**
 * Hardening Tests for sqlite_list_views and sqlite_drop_view
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("sqlite_list_views and sqlite_drop_view hardening", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(
      "CREATE TABLE base_items (id INTEGER PRIMARY KEY, label TEXT)",
    );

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

  it("should warn with brokenDependents when dropping a view other views depend on", async () => {
    await tools.get("sqlite_create_view")?.({
      viewName: "v_base",
      selectQuery: "SELECT id, label FROM base_items",
    });
    await tools.get("sqlite_create_view")?.({
      viewName: "v_dep",
      selectQuery: "SELECT id FROM v_base",
    });
    await tools.get("sqlite_create_view")?.({
      viewName: "v_unrelated",
      selectQuery: "SELECT label FROM base_items",
    });

    const dropBase = (await tools.get("sqlite_drop_view")?.({
      viewName: "v_base",
    })) as { success: boolean; warning?: string; brokenDependents?: string[] };
    expect(dropBase.success).toBe(true);
    expect(dropBase.brokenDependents).toEqual(["v_dep"]);
    expect(dropBase.warning).toContain("v_dep");

    const dropDep = (await tools.get("sqlite_drop_view")?.({
      viewName: "v_dep",
    })) as { success: boolean; warning?: string; brokenDependents?: string[] };
    expect(dropDep.success).toBe(true);
    expect(dropDep.warning).toBeUndefined();
    expect(dropDep.brokenDependents).toBeUndefined();
  });

  it("should support includeSystemTables, view, and viewName aliases in listViews", async () => {
    await tools.get("sqlite_create_view")?.({
      viewName: "v_user_1",
      selectQuery: "SELECT 1 AS a",
    });
    await adapter.executeWriteQuery(
      "CREATE VIEW _mcp_sys_view AS SELECT 2 AS b",
    );

    const defaultRes = (await tools.get("sqlite_list_views")?.({})) as {
      success: boolean;
      count: number;
    };
    expect(defaultRes.success).toBe(true);
    expect(defaultRes.count).toBe(1);

    const incSysTablesRes = (await tools.get("sqlite_list_views")?.({
      includeSystemTables: true,
    })) as {
      success: boolean;
      count: number;
    };
    expect(incSysTablesRes.success).toBe(true);
    expect(incSysTablesRes.count).toBe(2);

    const byViewName = (await tools.get("sqlite_list_views")?.({
      viewName: "v_user_1",
    })) as {
      success: boolean;
      count: number;
    };
    expect(byViewName.success).toBe(true);
    expect(byViewName.count).toBe(1);

    const byView = (await tools.get("sqlite_list_views")?.({
      view: "v_user_1",
    })) as {
      success: boolean;
      count: number;
    };
    expect(byView.success).toBe(true);
    expect(byView.count).toBe(1);
  });

  it("should reject unquoted dots in schema parameter and handle whitespace-padded quoted view names", async () => {
    for (const badSchema of [".main", "main.", "main.sub", '  "   "  ']) {
      const listBad = (await tools.get("sqlite_list_views")?.({
        schema: badSchema,
      })) as {
        success: boolean;
        code: string;
      };
      expect(listBad.success).toBe(false);
      expect(listBad.code).toBe("VALIDATION_ERROR");

      const dropBad = (await tools.get("sqlite_drop_view")?.({
        viewName: "v_any",
        schema: badSchema,
      })) as {
        success: boolean;
        code: string;
      };
      expect(dropBad.success).toBe(false);
      expect(dropBad.code).toBe("VALIDATION_ERROR");
    }

    const dropWsEmptyQuoted = (await tools.get("sqlite_drop_view")?.({
      viewName: '  "   "  ',
    })) as {
      success: boolean;
      code: string;
    };
    expect(dropWsEmptyQuoted.success).toBe(false);
    expect(dropWsEmptyQuoted.code).toBe("VALIDATION_ERROR");

    await tools.get("sqlite_create_view")?.({
      viewName: "v_ws_quoted",
      selectQuery: "SELECT 1 AS a",
    });

    const dropPaddedQuoted = (await tools.get("sqlite_drop_view")?.({
      viewName: '  "v_ws_quoted"  ',
    })) as {
      success: boolean;
    };
    expect(dropPaddedQuoted.success).toBe(true);

    await tools.get("sqlite_create_view")?.({
      viewName: "v_ws_schema_quoted",
      selectQuery: "SELECT 1 AS a",
      schema: "temp",
    });

    const dropPaddedSchemaQuoted = (await tools.get("sqlite_drop_view")?.({
      viewName: ' "temp" . "v_ws_schema_quoted" ',
      ignoreMissing: false,
    })) as {
      success: boolean;
    };
    expect(dropPaddedSchemaQuoted.success).toBe(true);
  });

  it("should handle undefined placeholders, boolean/numeric strings, and boolean-first dropView in Code Mode", async () => {
    const api = createSqliteApi(
      adapter.getToolDefinitions(),
    ).createSandboxBindings();
    const schemaApi = api["schema"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    await schemaApi["createView"]?.("v_cm_1", "SELECT 1 AS a");
    await schemaApi["createView"]?.("v_cm_2", "SELECT 2 AS b");
    await adapter.executeWriteQuery(
      "CREATE VIEW _mcp_cm_sys AS SELECT 3 AS c",
    );

    const undefBoolRes = (await schemaApi["listViews"]?.(
      undefined,
      false,
    )) as {
      success: boolean;
      count: number;
    };
    expect(undefBoolRes.success).toBe(true);
    expect(undefBoolRes.count).toBe(3);

    const strBoolRes = (await schemaApi["listViews"]?.("false")) as {
      success: boolean;
      count: number;
    };
    expect(strBoolRes.success).toBe(true);
    expect(strBoolRes.count).toBe(3);

    const strLimitRes = (await schemaApi["listViews"]?.("1")) as {
      success: boolean;
      count: number;
      views: unknown[];
    };
    expect(strLimitRes.success).toBe(true);
    expect(strLimitRes.count).toBe(2);
    expect(strLimitRes.views.length).toBe(1);

    const undefLimitOffsetRes = (await schemaApi["listViews"]?.(
      undefined,
      undefined,
      1,
      1,
    )) as {
      success: boolean;
      count: number;
      views: { name: string }[];
    };
    expect(undefLimitOffsetRes.success).toBe(true);
    expect(undefLimitOffsetRes.count).toBe(2);
    expect(undefLimitOffsetRes.views[0]?.name).toBe("v_cm_2");

    const dropBoolFirstMissing = (await schemaApi["dropView"]?.(
      true,
      "nonexistent_v_cm",
    )) as {
      success: boolean;
      message: string;
    };
    expect(dropBoolFirstMissing.success).toBe(true);
    expect(dropBoolFirstMissing.message).toContain("did not exist");

    await schemaApi["createView"]?.("v_cm_temp", "SELECT 10 AS t", "temp");
    const dropSchemaBoolView = (await schemaApi["dropView"]?.(
      "temp",
      true,
      "v_cm_temp",
    )) as {
      success: boolean;
    };
    expect(dropSchemaBoolView.success).toBe(true);

    await schemaApi["createView"]?.("v_cm_temp2", "SELECT 20 AS t", "temp");
    const dropBoolSchemaView = (await schemaApi["dropView"]?.(
      true,
      "temp",
      "v_cm_temp2",
    )) as {
      success: boolean;
    };
    expect(dropBoolSchemaView.success).toBe(true);
  });

  it("hardens outer-quoted system views, conflicting schemas, and dot-spaced listViews patterns", async () => {
    await tools.get("sqlite_create_view")?.({
      viewName: "v_dot_pattern_test",
      selectQuery: "SELECT 1 AS a",
    });

    const dropOuterSpatial = (await tools.get("sqlite_drop_view")?.({
      viewName: '"main . v_spatial_nonexistent"',
      ifExists: true,
    })) as { success: boolean; code: string };
    expect(dropOuterSpatial.success).toBe(false);
    expect(dropOuterSpatial.code).toBe("SYSTEM_VIEW_PROTECTED");

    const dropOuterSqlite = (await tools.get("sqlite_drop_view")?.({
      viewName: '"main . sqlite_nonexistent"',
      ifExists: true,
    })) as { success: boolean; code: string };
    expect(dropOuterSqlite.success).toBe(false);
    expect(dropOuterSqlite.code).toBe("SYSTEM_VIEW_PROTECTED");

    const dropOuterConflict = (await tools.get("sqlite_drop_view")?.({
      viewName: '"temp.v_nonexistent"',
      schema: "main",
      ifExists: true,
    })) as { success: boolean; code: string };
    expect(dropOuterConflict.success).toBe(false);
    expect(dropOuterConflict.code).toBe("VALIDATION_ERROR");

    for (const pat of [
      ' "main" . "v_dot_pattern_test" ',
      " main . v_dot_pattern_test ",
      '"main . v_dot_pattern_test"',
    ]) {
      const listRes = (await tools.get("sqlite_list_views")?.({
        pattern: pat,
      })) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };
      expect(listRes.success).toBe(true);
      expect(listRes.count).toBe(1);
      expect(listRes.views[0]?.name).toBe("v_dot_pattern_test");
    }
  });

  it("hardens plain view name with trailing options, invalid includeSystemViews rejection, and dependent view prefix/dotted false-positive avoidance", async () => {
    const api = createSqliteApi(
      adapter.getToolDefinitions(),
    ).createSandboxBindings();
    const schemaApi = api["schema"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    await schemaApi["createView"]?.("views8plain", "SELECT 1 AS a");
    const plainWithOpts = (await schemaApi["listViews"]?.("views8plain", {
      limit: 5,
    })) as {
      success: boolean;
      count: number;
      views: { name: string }[];
    };
    expect(plainWithOpts.success).toBe(true);
    expect(plainWithOpts.count).toBe(1);
    expect(plainWithOpts.views[0]?.name).toBe("views8plain");

    const badIncSys = (await schemaApi["listViews"]?.({
      includeSystemViews: "not_a_boolean",
    })) as {
      success: boolean;
      code: string;
    };
    expect(badIncSys.success).toBe(false);
    expect(badIncSys.code).toBe("VALIDATION_ERROR");

    const nullIncSys = (await schemaApi["listViews"]?.({
      includeSystemViews: null,
      tbl: "views8plain",
    })) as {
      success: boolean;
      count: number;
    };
    expect(nullIncSys.success).toBe(true);
    expect(nullIncSys.count).toBe(1);

    await schemaApi["createView"]?.("v_base_s8", "SELECT id, label FROM base_items");
    await schemaApi["createView"]?.("v_dep_s8", "SELECT id FROM v_base_s8");
    await schemaApi["createView"]?.(
      "v_dep_s8_temp",
      "SELECT id FROM v_base_s8",
      { temporary: true },
    );
    await schemaApi["createView"]?.(
      '"v.dep.s8.dotted"',
      "SELECT label FROM v_base_s8",
    );

    const dropBase = (await schemaApi["dropView"]?.("v_base_s8")) as {
      success: boolean;
      brokenDependents?: string[];
    };
    expect(dropBase.success).toBe(true);
    expect(dropBase.brokenDependents).toEqual(
      expect.arrayContaining([
        "v_dep_s8",
        "temp.v_dep_s8_temp",
        '"v.dep.s8.dotted"',
      ]),
    );

    // Dropping v_dep_s8 must NOT falsely report already-broken v_dep_s8_temp
    const dropDep = (await schemaApi["dropView"]?.("v_dep_s8")) as {
      success: boolean;
      brokenDependents?: string[];
      warning?: string;
    };
    expect(dropDep.success).toBe(true);
    expect(dropDep.brokenDependents).toBeUndefined();
    expect(dropDep.warning).toBeUndefined();
  });

  it("handles quoted boolean/numeric strings, underscored unknown schemas in listViews, and quote-embedded dependent view detection in dropView", async () => {
    const api = createSqliteApi(
      adapter.getToolDefinitions(),
    ).createSandboxBindings();
    const schemaApi = api["schema"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    await schemaApi["createView"]?.("v_qbool_1", "SELECT 1 AS a");
    await adapter.executeWriteQuery(
      "CREATE VIEW _mcp_qbool_sys AS SELECT 2 AS b",
    );

    const singleQuotedBool = (await schemaApi["listViews"]?.('"false"')) as {
      success: boolean;
      count: number;
    };
    expect(singleQuotedBool.success).toBe(true);
    expect(singleQuotedBool.count).toBe(2);

    const multiQuotedBoolAfter = (await schemaApi["listViews"]?.(
      "v_qbool_%",
      '"true"',
    )) as {
      success: boolean;
      count: number;
    };
    expect(multiQuotedBoolAfter.success).toBe(true);
    expect(multiQuotedBoolAfter.count).toBe(1);

    const multiQuotedBoolBefore = (await schemaApi["listViews"]?.(
      '"true"',
      "v_qbool_%",
    )) as {
      success: boolean;
      count: number;
    };
    expect(multiQuotedBoolBefore.success).toBe(true);
    expect(multiQuotedBoolBefore.count).toBe(1);

    const quotedNumObj = (await schemaApi["listViews"]?.({
      limit: '"1"',
      offset: '"0"',
    })) as {
      success: boolean;
      views: unknown[];
    };
    expect(quotedNumObj.success).toBe(true);
    expect(quotedNumObj.views.length).toBe(1);

    const unattachedUnderscoreSchema = (await schemaApi["listViews"]?.(
      "unattached_db_s8",
      "v_%",
    )) as {
      success: boolean;
      code: string;
      details?: { resourceName?: string };
    };
    expect(unattachedUnderscoreSchema.success).toBe(false);
    expect(unattachedUnderscoreSchema.code).toBe("DATABASE_NOT_FOUND");
    expect(unattachedUnderscoreSchema.details?.resourceName).toBe(
      "unattached_db_s8",
    );

    const swappedWildcardSchemaObj = (await schemaApi["listViews"]?.({
      schema: "v_%",
      pattern: "unattached_db_s8",
    })) as {
      success: boolean;
      code: string;
      details?: { resourceName?: string };
    };
    expect(swappedWildcardSchemaObj.success).toBe(false);
    expect(swappedWildcardSchemaObj.code).toBe("DATABASE_NOT_FOUND");
    expect(swappedWildcardSchemaObj.details?.resourceName).toBe(
      "unattached_db_s8",
    );

    await schemaApi["createView"]?.('"v_s8""quote_base"', "SELECT 1 AS a");
    await schemaApi["createView"]?.(
      "v_s8_dep_on_quote",
      'SELECT a FROM "v_s8""quote_base"',
    );
    const dropQuotedBase = (await schemaApi["dropView"]?.(
      '"v_s8""quote_base"',
    )) as {
      success: boolean;
      brokenDependents?: string[];
    };
    expect(dropQuotedBase.success).toBe(true);
    expect(dropQuotedBase.brokenDependents).toEqual(["v_s8_dep_on_quote"]);

    const dropUnknownSchemaExistingView = (await schemaApi["dropView"]?.(
      "no_such_schema_s8",
      "v_qbool_1",
    )) as {
      success: boolean;
      code: string;
      details?: { resourceName?: string };
    };
    expect(dropUnknownSchemaExistingView.success).toBe(false);
    expect(dropUnknownSchemaExistingView.code).toBe("DATABASE_NOT_FOUND");
    expect(dropUnknownSchemaExistingView.details?.resourceName).toBe(
      "no_such_schema_s8",
    );

    const dropUnknownSchemaSysView = (await schemaApi["dropView"]?.(
      "no_such_schema_s8",
      "views_geometry_columns",
    )) as {
      success: boolean;
      code: string;
      details?: { resourceName?: string };
    };
    expect(dropUnknownSchemaSysView.success).toBe(false);
    expect(dropUnknownSchemaSysView.code).toBe("DATABASE_NOT_FOUND");
    expect(dropUnknownSchemaSysView.details?.resourceName).toBe(
      "no_such_schema_s8",
    );

    const dropBoolTrailingTbl = (await schemaApi["dropView"]?.(true, {
      tbl: "no_such_view_s8",
      alias: "main",
    })) as {
      success: boolean;
      message?: string;
    };
    expect(dropBoolTrailingTbl.success).toBe(true);
    expect(dropBoolTrailingTbl.message).toContain("did not exist");

    const listSchemaTrailingTbl = (await schemaApi["listViews"]?.("main", {
      tbl: "v_qbool_%",
    })) as {
      success: boolean;
      count: number;
    };
    expect(listSchemaTrailingTbl.success).toBe(true);
    expect(listSchemaTrailingTbl.count).toBe(1);

    const listTupleArg = (await schemaApi["listViews"]?.([
      "main",
      "v_qbool_%",
    ])) as {
      success: boolean;
      count: number;
    };
    expect(listTupleArg.success).toBe(true);
    expect(listTupleArg.count).toBe(1);

    const listSetArg = (await schemaApi["listViews"]?.(
      new Set(["main", "v_qbool_%"]),
    )) as {
      success: boolean;
      count: number;
    };
    expect(listSetArg.success).toBe(true);
    expect(listSetArg.count).toBe(1);

    const listMapArg = (await schemaApi["listViews"]?.(
      new Map([
        ["schema", "main"],
        ["pattern", "v_qbool_%"],
      ]),
    )) as {
      success: boolean;
      count: number;
    };
    expect(listMapArg.success).toBe(true);
    expect(listMapArg.count).toBe(1);

    const listSingleElementFields = (await schemaApi["listViews"]?.({
      schema: ["main"],
      pattern: ["v_qbool_%"],
      limit: [5],
      offset: [0],
    })) as {
      success: boolean;
      count: number;
    };
    expect(listSingleElementFields.success).toBe(true);
    expect(listSingleElementFields.count).toBe(1);

    await schemaApi["createView"]?.("redos_v_" + "a".repeat(28) + "c", "SELECT 1 AS a");
    const evilPattern = "%a".repeat(30) + "b";
    const start = performance.now();
    const redosRes = (await tools.get("sqlite_list_views")?.({
      pattern: evilPattern,
    })) as { success: boolean; count: number; views: unknown[] };
    expect(redosRes.success).toBe(true);
    expect(redosRes.count).toBe(0);
    expect(performance.now() - start).toBeLessThan(200);
  });
});
