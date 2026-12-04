import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Core Tools - Datetime", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let cmTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    cmTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const cmContext = { scopes: ["read", "write", "admin"], isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      cmTools.set(tool.name, (params) =>
        tool.handler(params, cmContext as never),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_date_add", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_dates (id INTEGER, dt TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO test_dates (id, dt) VALUES (1, '2023-01-01 12:00:00'), (2, '2023-01-02 12:00:00')",
      );
    });

    it("should handle missing required params", async () => {
      const res = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "dt",
        // missing amount and unit
      })) as { success: boolean };
      expect(res.success).toBe(false);
    });

    it("should handle invalid table/column", async () => {
      const res = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "nonexistent",
        amount: 1,
        unit: "days",
      })) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toContain("not found in table");
    });

    it("should add days correctly", async () => {
      const res = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: ["id"],
        whereClause: "id = 1",
      })) as { success: boolean; rows: any[] };
      expect(res.success).toBe(true);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0].date_add_result).toContain("2023-01-02 12:00:00");
      expect(res.rows[0].id).toBe(1);
    });

    it("should subtract hours correctly", async () => {
      const res = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "dt",
        amount: -2,
        unit: "hours",
        conditions: [{ column: "id", operator: "=", value: 2 }],
      })) as { success: boolean; rows: any[] };
      expect(res.success).toBe(true);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0].date_add_result).toContain("2023-01-02 10:00:00");
    });

    it("should detect out of bounds calculations", async () => {
      // Adding 10000 years will push it past year 9999
      const res = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "dt",
        amount: 10000,
        unit: "years",
      })) as { success: boolean; rows: Array<Record<string, unknown>> };
      expect(res.success).toBe(true);
      expect(res.rows[0].date_add_result).toBeNull();
    });

    it("should support dotted and leading-dot tables/columns, unit normalization, and reject malformed literals/identifiers", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.date_tbl" ("id" INTEGER PRIMARY KEY, "my.date" TEXT, "other.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.date_tbl" VALUES (1, '2025-01-01 00:00:00', 'v1'), (2, NULL, NULL)`,
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_date" (id INTEGER PRIMARY KEY, dt TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO ".lead_date" VALUES (1, '2025-06-15 10:00:00')`,
      );

      const resDotted = (await tools.get("sqlite_date_add")?.({
        name: "dot.date_tbl",
        column: "my.date",
        amount: 1,
        unit: "days",
        selectColumns: ["other.col"],
        conditions: [{ column: "other.col", operator: "=", value: "v1" }],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resDotted.success).toBe(true);
      expect(resDotted.rows).toHaveLength(1);
      expect(resDotted.rows?.[0]?.["other.col"]).toBe("v1");
      expect(resDotted.rows?.[0]?.["date_add_result"]).toBe(
        "2025-01-02 00:00:00",
      );

      // Direct MCP rejects unit aliases/uppercase; Code Mode normalizes them
      const resDirectUnitAliasErr = (await tools.get("sqlite_date_add")?.({
        name: "dot.date_tbl",
        column: "my.date",
        amount: 1,
        unit: "day",
      })) as { success: boolean; code?: string };
      expect(resDirectUnitAliasErr.success).toBe(false);
      expect(resDirectUnitAliasErr.code).toBe("VALIDATION_ERROR");

      const resCmUnitAlias = (await cmTools.get("sqlite_date_add")?.({
        name: "dot.date_tbl",
        column: "my.date",
        amount: 1,
        unit: "day",
        selectColumns: ["other.col"],
        conditions: [{ column: "other.col", operator: "=", value: "v1" }],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resCmUnitAlias.success).toBe(true);
      expect(resCmUnitAlias.rows?.[0]?.["date_add_result"]).toBe(
        "2025-01-02 00:00:00",
      );

      const resLead = (await tools.get("sqlite_date_add")?.({
        table: ".lead_date",
        column: "dt",
        amount: 2,
        unit: "days",
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resLead.success).toBe(true);
      expect(resLead.rows?.[0]?.["date_add_result"]).toBe(
        "2025-06-17 10:00:00",
      );

      const resCmLeadUpper = (await cmTools.get("sqlite_date_add")?.({
        table: ".lead_date",
        column: "dt",
        amount: 2,
        unit: "DAYS",
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resCmLeadUpper.success).toBe(true);
      expect(resCmLeadUpper.rows?.[0]?.["date_add_result"]).toBe(
        "2025-06-17 10:00:00",
      );

      const resSingleQuote = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "'",
        amount: 1,
        unit: "days",
      })) as { success: boolean; code?: string };
      expect(resSingleQuote.success).toBe(false);
      expect(resSingleQuote.code).toBe("COLUMN_NOT_FOUND");

      const resInfCol = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "Infinity",
        amount: 1,
        unit: "days",
      })) as { success: boolean; code?: string };
      expect(resInfCol.success).toBe(false);
      expect(resInfCol.code).toBe("COLUMN_NOT_FOUND");

      const resNullByte = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "bad\x00col",
        amount: 1,
        unit: "days",
      })) as { success: boolean; code?: string };
      expect(resNullByte.success).toBe(false);
      expect(resNullByte.code).toBe("INVALID_IDENTIFIER");

      const resWhitespace = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "   ",
        amount: 1,
        unit: "days",
      })) as { success: boolean; code?: string };
      expect(resWhitespace.success).toBe(false);
      expect(resWhitespace.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_date_diff", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_dates (id INTEGER, start_dt TEXT, end_dt TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO test_dates (id, start_dt, end_dt) VALUES (1, '2023-01-01 12:00:00', '2023-01-02 12:00:00')",
      );
    });

    it("should diff two columns in days", async () => {
      const res = (await tools.get("sqlite_date_diff")?.({
        table: "test_dates",
        column1: "end_dt",
        column2: "start_dt",
        unit: "days",
        whereClause: "id = 1",
      })) as { success: boolean; rows: any[] };
      expect(res.success).toBe(true);
      expect(res.rows[0].date_diff_result).toBe(1); // 1 day difference
    });

    it("should diff literal and column in hours", async () => {
      const res = (await tools.get("sqlite_date_diff")?.({
        table: "test_dates",
        column1: "'2023-01-01 14:00:00'",
        column2: "start_dt",
        unit: "hours",
      })) as { success: boolean; rows: any[] };
      expect(res.success).toBe(true);
      expect(Math.round(res.rows[0].date_diff_result)).toBe(2); // 2 hours difference
    });

    it("should apply limit correctly", async () => {
      await adapter.executeWriteQuery(
        "INSERT INTO test_dates (id, start_dt, end_dt) VALUES (2, '2023-01-01', '2023-01-03')",
      );
      const res = (await tools.get("sqlite_date_diff")?.({
        table: "test_dates",
        column1: "end_dt",
        column2: "start_dt",
        unit: "days",
        limit: 1,
      })) as { success: boolean; rows: any[] };
      expect(res.success).toBe(true);
      expect(res.rows).toHaveLength(1);
    });

    it("should error on non-existent column", async () => {
      const res = (await tools.get("sqlite_date_diff")?.({
        table: "test_dates",
        column1: "end_dt",
        column2: "nonexistent",
        unit: "days",
      })) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toContain("not found in table");
    });

    it("should disambiguate Code Mode positional arguments for dateAdd and truncate", async () => {
      await adapter.executeWriteQuery(
        "INSERT INTO test_dates (id, start_dt, end_dt) VALUES (2, '2023-01-05 00:00:00', '2023-01-06 00:00:00')",
      );
      const api = createSqliteApi(adapter.getToolDefinitions());

      const resCondMap = (await api.core["dateAdd"]?.(
        "test_dates",
        "start_dt",
        1,
        "days",
        { id: 1 },
      )) as { success: boolean; count: number };
      expect(resCondMap.success).toBe(true);
      expect(resCondMap.count).toBe(1);

      const resLimitNum = (await api.core["dateAdd"]?.(
        "test_dates",
        "start_dt",
        1,
        "days",
        1,
        ["id"],
      )) as {
        success: boolean;
        count: number;
        rows?: Record<string, unknown>[];
      };
      expect(resLimitNum.success).toBe(true);
      expect(resLimitNum.count).toBe(1);
      expect(resLimitNum.rows?.[0]?.["id"]).toBe(1);

      const resSelectFirst = (await api.core["dateAdd"]?.(
        "test_dates",
        "start_dt",
        1,
        "days",
        ["id"],
        1,
      )) as {
        success: boolean;
        count: number;
        rows?: Record<string, unknown>[];
      };
      expect(resSelectFirst.success).toBe(true);
      expect(resSelectFirst.count).toBe(1);
      expect(resSelectFirst.rows?.[0]?.["id"]).toBe(1);

      const resTruncPos = (await api.core["truncate"]?.(
        "test_dates",
        true,
      )) as { success: boolean; rowsAffected: number };
      expect(resTruncPos.success).toBe(true);
      expect(resTruncPos.rowsAffected).toBe(2);
    });

    it("should handle Unix epoch integer timestamps, parameter aliases, dotted tables/columns, and condition column validation", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.diff_tbl" ("id" INTEGER PRIMARY KEY, "start.ts" INTEGER, "end.ts" INTEGER, "label.col" TEXT)',
      );
      // 1735689600 = 2025-01-01 00:00:00 UTC, 1735776000 = 2025-01-02 00:00:00 UTC
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.diff_tbl" VALUES (1, 1735689600, 1735776000, \'epoch_row\')',
      );

      // Test Unix epoch timestamps + columns array alias + selectColumns array + name alias
      const resEpochDiff = (await tools.get("sqlite_date_diff")?.({
        name: "dot.diff_tbl",
        columns: ["end.ts", "start.ts"],
        unit: "days",
        selectColumns: ["label.col"],
        filter: { "label.col": "epoch_row" },
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(resEpochDiff.success).toBe(true);
      expect(resEpochDiff.rows).toHaveLength(1);
      expect(resEpochDiff.rows?.[0]?.["date_diff_result"]).toBe(1);
      expect(resEpochDiff.rows?.[0]?.["label.col"]).toBe("epoch_row");

      // Direct MCP rejects unit aliases and string selectColumns; Code Mode accepts them
      const resDirectDiffUnitErr = (await tools.get("sqlite_date_diff")?.({
        name: "dot.diff_tbl",
        columns: ["end.ts", "start.ts"],
        unit: "day",
      })) as { success: boolean; code?: string };
      expect(resDirectDiffUnitErr.success).toBe(false);
      expect(resDirectDiffUnitErr.code).toBe("VALIDATION_ERROR");

      const resDirectDiffStrSelErr = (await tools.get("sqlite_date_diff")?.({
        name: "dot.diff_tbl",
        columns: ["end.ts", "start.ts"],
        unit: "days",
        selectColumns: "label.col",
      })) as { success: boolean; code?: string };
      expect(resDirectDiffStrSelErr.success).toBe(false);
      expect(resDirectDiffStrSelErr.code).toBe("VALIDATION_ERROR");

      const resCmEpochDiff = (await cmTools.get("sqlite_date_diff")?.({
        name: "dot.diff_tbl",
        columns: ["end.ts", "start.ts"],
        unit: "day",
        selectColumns: "label.col",
        filter: { "label.col": "epoch_row" },
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(resCmEpochDiff.success).toBe(true);
      expect(resCmEpochDiff.rows).toHaveLength(1);
      expect(resCmEpochDiff.rows?.[0]?.["date_diff_result"]).toBe(1);
      expect(resCmEpochDiff.rows?.[0]?.["label.col"]).toBe("epoch_row");

      // Test Unix epoch timestamp in sqlite_date_add
      const resEpochAdd = (await tools.get("sqlite_date_add")?.({
        name: "dot.diff_tbl",
        columns: ["start.ts"],
        amount: 1,
        unit: "days",
        selectColumns: ["id"],
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(resEpochAdd.success).toBe(true);
      expect(resEpochAdd.rows?.[0]?.["date_add_result"]).toBe(
        "2025-01-02 00:00:00",
      );

      // Direct MCP rejects string selectColumns; Code Mode accepts string/CSV selectColumns
      const resDirectStrSelErr = (await tools.get("sqlite_date_add")?.({
        name: "dot.diff_tbl",
        columns: ["start.ts"],
        amount: 1,
        unit: "days",
        selectColumns: "id",
      })) as { success: boolean; code?: string };
      expect(resDirectStrSelErr.success).toBe(false);
      expect(resDirectStrSelErr.code).toBe("VALIDATION_ERROR");

      const resCmStrSel = (await cmTools.get("sqlite_date_add")?.({
        name: "dot.diff_tbl",
        columns: ["start.ts"],
        amount: 1,
        unit: "days",
        selectColumns: "id",
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(resCmStrSel.success).toBe(true);
      expect(resCmStrSel.rows?.[0]?.["date_add_result"]).toBe(
        "2025-01-02 00:00:00",
      );

      // Test col1 / col2 aliases
      const resColAliases = (await tools.get("sqlite_date_diff")?.({
        table: "dot.diff_tbl",
        col1: "end.ts",
        col2: "start.ts",
        unit: "hours",
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(resColAliases.success).toBe(true);
      expect(resColAliases.rows?.[0]?.["date_diff_result"]).toBe(24);

      // Test nonexistent column in conditions returns COLUMN_NOT_FOUND
      const resBadCondCol = (await tools.get("sqlite_date_diff")?.({
        table: "dot.diff_tbl",
        column1: "end.ts",
        column2: "start.ts",
        unit: "days",
        conditions: [{ column: "missing_col", operator: "=", value: 1 }],
      })) as { success: boolean; code?: string };
      expect(resBadCondCol.success).toBe(false);
      expect(resBadCondCol.code).toBe("COLUMN_NOT_FOUND");

      // Test Code Mode positional disambiguation for dateDiff and diffDate alias
      const api = createSqliteApi(adapter.getToolDefinitions());
      const resPosDiff = (await api.core["diffDate"]?.(
        "dot.diff_tbl",
        "end.ts",
        "start.ts",
        "days",
        { id: 1 },
        ["id"],
        5,
      )) as {
        success: boolean;
        count: number;
        rows?: Record<string, unknown>[];
      };
      expect(resPosDiff.success).toBe(true);
      expect(resPosDiff.count).toBe(1);
      expect(resPosDiff.rows?.[0]?.["date_diff_result"]).toBe(1);
      expect(resPosDiff.rows?.[0]?.["id"]).toBe(1);
    });

    it("should allow rowid, _rowid_, oid, table-qualified rowid, and quoted rowid in selectColumns and conditions", async () => {
      const diffRes = (await tools.get("sqlite_date_diff")?.({
        table: "test_dates",
        column1: "end_dt",
        column2: "start_dt",
        unit: "days",
        selectColumns: ["rowid", "_rowid_", "test_dates.oid", '"rowid"'],
        conditions: [
          { column: "test_dates.rowid", operator: "=", value: 1 },
          { column: '"_rowid_"', operator: "=", value: 1 },
        ],
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(diffRes.success).toBe(true);
      expect(diffRes.rows).toHaveLength(1);
      expect(diffRes.rows?.[0]?.["rowid"]).toBe(1);
      expect(diffRes.rows?.[0]?.["date_diff_result"]).toBe(1);

      const addRes = (await tools.get("sqlite_date_add")?.({
        table: "test_dates",
        column: "start_dt",
        amount: 1,
        unit: "days",
        selectColumns: ["test_dates._rowid_"],
        conditions: [{ column: "test_dates.oid", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(addRes.success).toBe(true);
      expect(addRes.rows).toHaveLength(1);
      expect(addRes.rows?.[0]?.["rowid"]).toBe(1);
      expect(addRes.rows?.[0]?.["date_add_result"]).toBe("2023-01-02 12:00:00");
    });

    it("should preserve condition objects with keys like type/mode in Code Mode and support unquoted ISO literals and CSV selectColumns", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_events_dt (id INTEGER PRIMARY KEY, type TEXT, mode TEXT, dt TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO test_events_dt VALUES (1, 'login', 'fast', '2024-02-28 00:00:00'), (2, 'logout', 'slow', '2024-02-29 00:00:00')",
      );
      const api = createSqliteApi(adapter.getToolDefinitions());
      type DateMathRes = {
        success: boolean;
        count: number;
        rows?: Record<string, unknown>[];
      };

      const resTypeCond = (await api.core["dateAdd"]?.(
        "test_events_dt",
        "dt",
        1,
        "days",
        { type: "login" },
      )) as DateMathRes;
      expect(resTypeCond.success).toBe(true);
      expect(resTypeCond.count).toBe(1);
      expect(resTypeCond.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 00:00:00",
      );

      const resSevenArgs = (await api.core["dateAdd"]?.(
        "test_events_dt",
        "dt",
        1,
        "days",
        5,
        ["id", "type"],
        { mode: "slow" },
      )) as DateMathRes;
      expect(resSevenArgs.success).toBe(true);
      expect(resSevenArgs.count).toBe(1);
      expect(resSevenArgs.rows?.[0]?.["id"]).toBe(2);
      expect(resSevenArgs.rows?.[0]?.["date_add_result"]).toBe(
        "2024-03-01 00:00:00",
      );

      const resUnquotedIso = (await tools.get("sqlite_date_add")?.({
        table: "test_events_dt",
        column: "2024-02-28",
        amount: 1,
        unit: "days",
        conditions: { id: 1 },
        selectColumns: ["id", "type"],
      })) as DateMathRes;
      expect(resUnquotedIso.success).toBe(true);
      expect(resUnquotedIso.rows?.[0]?.["type"]).toBe("login");
      expect(resUnquotedIso.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 00:00:00",
      );

      const resCmCsvIso = (await cmTools.get("sqlite_date_add")?.({
        table: "test_events_dt",
        column: "2024-02-28",
        amount: 1,
        unit: "days",
        conditions: { id: 1 },
        selectColumns: "id, type",
      })) as DateMathRes;
      expect(resCmCsvIso.success).toBe(true);
      expect(resCmCsvIso.rows?.[0]?.["type"]).toBe("login");
      expect(resCmCsvIso.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 00:00:00",
      );

      const resDirectReturnCols = (await tools.get("sqlite_date_diff")?.({
        table: "test_events_dt",
        columns: ["2024-03-01 00:00:00", "dt"],
        unit: "days",
        conditions: { id: 1 },
        returnColumns: ["id", "mode"],
      })) as DateMathRes;
      expect(resDirectReturnCols.success).toBe(true);
      expect(resDirectReturnCols.rows?.[0]?.["mode"]).toBe("fast");
      expect(resDirectReturnCols.rows?.[0]?.["date_diff_result"]).toBe(2);

      const resDirectJsonRetErr = (await tools.get("sqlite_date_diff")?.({
        table: "test_events_dt",
        columns: ["2024-03-01 00:00:00", "dt"],
        unit: "days",
        conditions: { id: 1 },
        returnColumns: '["id", "mode"]',
      })) as { success: boolean; code?: string };
      expect(resDirectJsonRetErr.success).toBe(false);
      expect(resDirectJsonRetErr.code).toBe("VALIDATION_ERROR");

      const resReturnColsAlias = (await cmTools.get("sqlite_date_diff")?.({
        table: "test_events_dt",
        columns: ["2024-03-01 00:00:00", "dt"],
        unit: "days",
        conditions: { id: 1 },
        returnColumns: '["id", "mode"]',
      })) as DateMathRes;
      expect(resReturnColsAlias.success).toBe(true);
      expect(resReturnColsAlias.rows?.[0]?.["mode"]).toBe("fast");
      expect(resReturnColsAlias.rows?.[0]?.["date_diff_result"]).toBe(2);

      await adapter.executeWriteQuery(
        'CREATE TABLE pfx_dt (id INTEGER PRIMARY KEY, "pfx_dt.start" TEXT, "pfx_dt.end" TEXT)',
      );
      await adapter.executeWriteQuery(
        "INSERT INTO pfx_dt VALUES (1, '2026-01-01 00:00:00', '2026-01-04 00:00:00')",
      );
      const resPfx = (await tools.get("sqlite_date_diff")?.({
        table: "pfx_dt",
        column1: "pfx_dt.end",
        column2: "pfx_dt.start",
        unit: "days",
        selectColumns: ["pfx_dt.start"],
        conditions: [{ column: "pfx_dt.start", operator: "=", value: "2026-01-01 00:00:00" }],
      })) as DateMathRes;
      expect(resPfx.success).toBe(true);
      expect(resPfx.rows?.[0]?.["pfx_dt.start"]).toBe("2026-01-01 00:00:00");
      expect(resPfx.rows?.[0]?.["date_diff_result"]).toBe(3);

      const resBigIntOut = (await tools.get("sqlite_date_diff")?.({
        table: "pfx_dt",
        column1: "pfx_dt.end",
        column2: "pfx_dt.start",
        unit: "days",
        conditions: [{ column: "id", operator: "=", value: 99999999999999999999n }],
      })) as { success: boolean; code?: string };
      expect(resBigIntOut.success).toBe(false);
      expect(resBigIntOut.code).toBe("VALIDATION_ERROR");
    });

    it("should normalize julianday ULP drift, validate 3-part schema.table.rowid, parse quoted CSV selectColumns with commas, and support Code Mode positional permutations", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE dt_edge (id INTEGER PRIMARY KEY, start_dt TEXT, end_dt TEXT, "col,with,comma" TEXT, "dt_edge.rowid" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO dt_edge VALUES
          (1, '2024-02-28 17:00:00', '2024-03-01 12:00:00', 'c1', 'lit_rowid_1'),
          (2, '2026-01-01 02:00:00', '2026-01-02 00:00:00', 'c2', 'lit_rowid_2')`,
      );

      // 1. julianday ULP drift normalization (exact 43 hours and 172800.5 seconds, preserving 22/24 repeating days)
      const hrsRes = (await tools.get("sqlite_date_diff")?.({
        table: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "hours",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(hrsRes.success).toBe(true);
      expect(hrsRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      const secRes = (await tools.get("sqlite_date_diff")?.({
        table: "dt_edge",
        column1: "1709294400.5",
        column2: "1709121600",
        unit: "seconds",
        limit: 1,
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(secRes.success).toBe(true);
      expect(secRes.rows?.[0]?.["date_diff_result"]).toBe(172800.5);

      const fracDaysRes = (await tools.get("sqlite_date_diff")?.({
        table: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "days",
        conditions: [{ column: "id", operator: "=", value: 2 }],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(fracDaysRes.success).toBe(true);
      expect(fracDaysRes.rows?.[0]?.["date_diff_result"]).toBeCloseTo(22 / 24, 9);
      expect(fracDaysRes.rows?.[0]?.["date_diff_result"]).not.toBe(0.917);

      // 2. 3-part bogus_schema.dt_edge.rowid rejected, while literal "dt_edge.rowid" andquoted CSV selectColumns succeed
      const badSchemaSel = (await tools.get("sqlite_date_diff")?.({
        table: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "days",
        selectColumns: ["bogus_schema.dt_edge.rowid"],
      })) as { success: boolean; code?: string };
      expect(badSchemaSel.success).toBe(false);
      expect(badSchemaSel.code).toBe("COLUMN_NOT_FOUND");

      const badSchemaCond = (await tools.get("sqlite_date_diff")?.({
        table: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "days",
        conditions: [{ column: "bogus_schema.dt_edge.rowid", operator: "=", value: 1 }],
      })) as { success: boolean; code?: string };
      expect(badSchemaCond.success).toBe(false);
      expect(badSchemaCond.code).toBe("COLUMN_NOT_FOUND");

      const quotedArrayRes = (await tools.get("sqlite_date_diff")?.({
        table: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "hours",
        selectColumns: ["col,with,comma", "dt_edge.rowid"],
        conditions: [{ column: "dt_edge.rowid", operator: "=", value: "lit_rowid_1" }],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(quotedArrayRes.success).toBe(true);
      expect(quotedArrayRes.rows?.[0]?.["col,with,comma"]).toBe("c1");
      expect(quotedArrayRes.rows?.[0]?.["dt_edge.rowid"]).toBe("lit_rowid_1");
      expect(quotedArrayRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      const directCsvErr = (await tools.get("sqlite_date_diff")?.({
        table: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "hours",
        selectColumns: '"col,with,comma", "dt_edge.rowid"',
        conditions: [{ column: "dt_edge.rowid", operator: "=", value: "lit_rowid_1" }],
      })) as { success: boolean; code?: string };
      expect(directCsvErr.success).toBe(false);
      expect(directCsvErr.code).toBe("VALIDATION_ERROR");

      const quotedCsvRes = (await cmTools.get("sqlite_date_diff")?.({
        table: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "hours",
        selectColumns: '"col,with,comma", "dt_edge.rowid"',
        conditions: [{ column: "dt_edge.rowid", operator: "=", value: "lit_rowid_1" }],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(quotedCsvRes.success).toBe(true);
      expect(quotedCsvRes.rows?.[0]?.["col,with,comma"]).toBe("c1");
      expect(quotedCsvRes.rows?.[0]?.["dt_edge.rowid"]).toBe("lit_rowid_1");
      expect(quotedCsvRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      // 3. Code Mode positional permutations for dateDiff / diffDate
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test",
        scopes: ["read", "write", "admin"],
      } as never);

      // Numeric string limit at arg 4
      const strLimitRes = (await api.core["dateDiff"]?.(
        "dt_edge",
        "end_dt",
        "start_dt",
        "hours",
        "1",
      )) as { success: boolean; count?: number };
      expect(strLimitRes.success).toBe(true);
      expect(strLimitRes.count).toBe(1);

      // 2-tuple columns array at arg 1
      const tupleRes = (await api.core["diffDate"]?.(
        "dt_edge",
        ["end_dt", "start_dt"],
        "hours",
        { id: 1 },
        ["id"],
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(tupleRes.success).toBe(true);
      expect(tupleRes.rows?.[0]?.["id"]).toBe(1);
      expect(tupleRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      // (table, col1, col2, unit, limit, conditionsObj, selectColsArray)
      const permRes = (await api.core["dateDiff"]?.(
        "dt_edge",
        "end_dt",
        "start_dt",
        "hours",
        1,
        { id: 1 },
        ["id"],
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(permRes.success).toBe(true);
      expect(permRes.rows?.[0]?.["id"]).toBe(1);
      expect(permRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      // 2-arg (table, optionsObj)
      const twoArgRes = (await api.core["dateDiff"]?.("dt_edge", {
        column1: "end_dt",
        column2: "start_dt",
        unit: "hours",
        conditions: { id: 1 },
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(twoArgRes.success).toBe(true);
      expect(twoArgRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      // Table-qualified wildcard selectColumns and 64-bit integer string preservation
      await adapter.executeWriteQuery(
        "CREATE TABLE dt_64bit (id INTEGER PRIMARY KEY, big_val INTEGER, dt TEXT) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO dt_64bit VALUES (1, 9007199254740993, '2026-01-01T00:00:00Z')",
      );
      const wildcard64Res = (await api.core["dateAdd"]?.(
        "main",
        "dt_64bit",
        "dt",
        1n,
        "days",
        { conditions: { id: 1 }, cols: ["dt_64bit.*"], maxResults: 5n },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(wildcard64Res.success).toBe(true);
      expect(wildcard64Res.rows?.[0]?.["big_val"]).toBe("9007199254740993");
      expect(wildcard64Res.rows?.[0]?.["date_add_result"]).toBe(
        "2026-01-02 00:00:00",
      );

      // WITHOUT ROWID implicit rowid pre-validation returns COLUMN_NOT_FOUND
      const noRowidRes = (await tools.get("sqlite_date_add")?.({
        table: "dt_64bit",
        column: "dt",
        amount: -0,
        unit: "days",
        selectColumns: ["rowid"],
      })) as { success: boolean; code?: string };
      expect(noRowidRes.success).toBe(false);
      expect(noRowidRes.code).toBe("COLUMN_NOT_FOUND");

      // Outer-quoted schema.table, Set columns/selectColumns, swapped table/schema, and Code Mode schema+tuple
      const outerQuotedRes = (await api.core["dateDiff"]?.({
        table: '"main.dt_edge"',
        columns: new Set(["end_dt", "start_dt"]),
        unit: "hours",
        selectColumns: new Set(["id"]),
        conditions: { id: 1 },
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(outerQuotedRes.success).toBe(true);
      expect(outerQuotedRes.rows?.[0]?.["id"]).toBe(1);
      expect(outerQuotedRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      const swappedSchemaRes = (await api.core["dateDiff"]?.({
        table: "main",
        schema: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "hours",
        conditions: { id: 1 },
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(swappedSchemaRes.success).toBe(true);
      expect(swappedSchemaRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      const schemaTupleRes = (await api.core["dateDiff"]?.(
        "main",
        "dt_edge",
        new Set(["end_dt", "start_dt"]),
        "hours",
        { id: 1 },
        new Set(["id"]),
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(schemaTupleRes.success).toBe(true);
      expect(schemaTupleRes.rows?.[0]?.["id"]).toBe(1);
      expect(schemaTupleRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      const schemaTwoArgRes = (await api.core["dateDiff"]?.("main", {
        table: "dt_edge",
        column1: "end_dt",
        column2: "start_dt",
        unit: "hours",
        conditions: { id: 1 },
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(schemaTwoArgRes.success).toBe(true);
      expect(schemaTwoArgRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      const schemaThreeArgRes = (await api.core["dateDiff"]?.(
        "main",
        "dt_edge",
        {
          column1: "end_dt",
          column2: "start_dt",
          unit: "hours",
          conditions: { id: 1 },
        },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(schemaThreeArgRes.success).toBe(true);
      expect(schemaThreeArgRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      // Dot-only unquoted table identifier must return INVALID_IDENTIFIER
      const dotOnlyRes = (await api.core["dateDiff"]?.({
        table: "...",
        column1: "end_dt",
        column2: "start_dt",
        unit: "days",
      })) as { success: boolean; code?: string };
      expect(dotOnlyRes.success).toBe(false);
      expect(dotOnlyRes.code).toBe("INVALID_IDENTIFIER");

      // 4. Positional string selectColumns (JSON array string, CSV after WHERE, wildcard) and omitted table inferred from qualified column
      const jsonSelPosRes = (await api.core["dateAdd"]?.(
        "dt_edge",
        "start_dt",
        1,
        "days",
        '["id", "col,with,comma"]',
        { id: 1 },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(jsonSelPosRes.success).toBe(true);
      expect(jsonSelPosRes.rows?.[0]?.["id"]).toBe(1);
      expect(jsonSelPosRes.rows?.[0]?.["col,with,comma"]).toBe("c1");

      const csvAfterWhereRes = (await api.core["dateAdd"]?.(
        "dt_edge",
        "start_dt",
        1,
        "days",
        "id = 1",
        'id, "col,with,comma"',
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(csvAfterWhereRes.success).toBe(true);
      expect(csvAfterWhereRes.rows?.[0]?.["id"]).toBe(1);
      expect(csvAfterWhereRes.rows?.[0]?.["col,with,comma"]).toBe("c1");

      const wildcardPosRes = (await api.core["dateAdd"]?.(
        "dt_edge",
        "start_dt",
        1,
        "days",
        "dt_edge.*",
        { id: 1 },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(wildcardPosRes.success).toBe(true);
      expect(wildcardPosRes.rows?.[0]?.["id"]).toBe(1);

      const inferredTableObjRes = (await api.core["dateAdd"]?.({
        column: "dt_edge.start_dt",
        amount: 1,
        unit: "days",
        conditions: { id: 1 },
        selectColumns: ["id"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(inferredTableObjRes.success).toBe(true);
      expect(inferredTableObjRes.rows?.[0]?.["id"]).toBe(1);
      expect(inferredTableObjRes.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 17:00:00",
      );

      const inferred3PartPosRes = (await api.core["dateAdd"]?.(
        "main.dt_edge.start_dt",
        1,
        "days",
        { id: 1 },
        ["id"],
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(inferred3PartPosRes.success).toBe(true);
      expect(inferred3PartPosRes.rows?.[0]?.["id"]).toBe(1);
      expect(inferred3PartPosRes.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 17:00:00",
      );

      const inferredDiffPosRes = (await api.core["dateDiff"]?.(
        "dt_edge.end_dt",
        "dt_edge.start_dt",
        "hours",
        { id: 1 },
        '["id"]',
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(inferredDiffPosRes.success).toBe(true);
      expect(inferredDiffPosRes.rows?.[0]?.["id"]).toBe(1);
      expect(inferredDiffPosRes.rows?.[0]?.["date_diff_result"]).toBe(43);

      const schema2PartColRes = (await api.core["dateAdd"]?.(
        "main",
        "dt_edge.start_dt",
        1,
        "days",
        "id",
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(schema2PartColRes.success).toBe(true);
      expect(schema2PartColRes.rows?.[0]?.["id"]).toBe(1);
      expect(schema2PartColRes.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 17:00:00",
      );

      const schema4ArgOptsRes = (await api.core["dateAdd"]?.(
        "main",
        "dt_edge",
        "start_dt",
        {
          amount: 1,
          unit: '"days"',
          conditions: { id: 1 },
          selectColumns: ["id", "rowid"],
        },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(schema4ArgOptsRes.success).toBe(true);
      expect(schema4ArgOptsRes.rows?.[0]?.["id"]).toBe(1);
      expect(schema4ArgOptsRes.rows?.[0]?.["rowid"]).toBe(1);
      expect(schema4ArgOptsRes.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 17:00:00",
      );

      const rowidColRes = (await api.core["dateAdd"]?.({
        table: "dt_edge",
        column: "rowid",
        amount: 1,
        unit: "days",
        conditions: { id: 1 },
        selectColumns: ["id", "rowid"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(rowidColRes.success).toBe(true);
      expect(rowidColRes.rows?.[0]?.["id"]).toBe(1);
      expect(rowidColRes.rows?.[0]?.["rowid"]).toBe(1);
      expect(rowidColRes.rows?.[0]?.["date_add_result"]).toBe(
        "-4713-11-26 12:00:00",
      );

      // 5. dateDiff swapped ("table.col1", "schema"), schema-first with literal/tuple qualified columns, and omitted-table trailing options
      const diffSwappedColSchema = (await api.core["dateDiff"]?.(
        "dt_edge.end_dt",
        "main",
        "start_dt",
        "'hours'",
        { id: 1 },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffSwappedColSchema.success).toBe(true);
      expect(diffSwappedColSchema.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diffSchemaLiteralFirst = (await api.core["dateDiff"]?.(
        "main",
        "2024-03-01 12:00:00",
        "dt_edge.start_dt",
        "hours",
        { id: 1 },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffSchemaLiteralFirst.success).toBe(true);
      expect(diffSchemaLiteralFirst.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diffSchemaTupleQualified = (await api.core["dateDiff"]?.(
        "main",
        ["dt_edge.end_dt", "2024-02-28 17:00:00"],
        "hours",
        { id: 1 },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffSchemaTupleQualified.success).toBe(true);
      expect(diffSchemaTupleQualified.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diffOmitted3ArgOpts = (await api.core["dateDiff"]?.(
        "2024-03-01 12:00:00",
        "dt_edge.start_dt",
        { unit: '"hours"', conditions: { id: 1 }, selectColumns: ["id"] },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffOmitted3ArgOpts.success).toBe(true);
      expect(diffOmitted3ArgOpts.rows?.[0]?.["id"]).toBe(1);
      expect(diffOmitted3ArgOpts.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diffOmittedTupleOpts = (await api.core["dateDiff"]?.(
        ["dt_edge.end_dt", "start_dt"],
        { unit: "'hours'", conditions: { id: 1 } },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffOmittedTupleOpts.success).toBe(true);
      expect(diffOmittedTupleOpts.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diffOmitted2ArgCol2Opts = (await api.core["dateDiff"]?.(
        "dt_edge.end_dt",
        { column2: "start_dt", unit: "hours", conditions: { id: 1 } },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffOmitted2ArgCol2Opts.success).toBe(true);
      expect(diffOmitted2ArgCol2Opts.rows?.[0]?.["date_diff_result"]).toBe(43);

      // 6. CSV/JSON columns tuple string and 3-arg/4-arg partial-column options object in dateDiff
      const diffCsvColumnsObj = (await api.core["dateDiff"]?.({
        table: "dt_edge",
        columns: "end_dt, start_dt",
        unit: "hours",
        conditions: { id: 1 },
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffCsvColumnsObj.success).toBe(true);
      expect(diffCsvColumnsObj.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diffPosCsvTuple = (await api.core["dateDiff"]?.(
        "dt_edge",
        "end_dt, start_dt",
        "hours",
        { id: 1 },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffPosCsvTuple.success).toBe(true);
      expect(diffPosCsvTuple.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diffPosJsonTuple = (await api.core["dateDiff"]?.(
        "dt_edge",
        '["end_dt", "start_dt"]',
        "hours",
        { id: 1 },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diffPosJsonTuple.success).toBe(true);
      expect(diffPosJsonTuple.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diff3ArgStartColOpts = (await api.core["dateDiff"]?.(
        "dt_edge",
        "end_dt",
        { startColumn: "start_dt", unit: "hours", conditions: { id: 1 } },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diff3ArgStartColOpts.success).toBe(true);
      expect(diff3ArgStartColOpts.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diff3ArgCol1Opts = (await api.core["dateDiff"]?.(
        "dt_edge",
        "start_dt",
        { column1: "end_dt", unit: "hours", conditions: { id: 1 } },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diff3ArgCol1Opts.success).toBe(true);
      expect(diff3ArgCol1Opts.rows?.[0]?.["date_diff_result"]).toBe(43);

      const diff4ArgSchemaCol1Opts = (await api.core["dateDiff"]?.(
        "main",
        "dt_edge",
        "end_dt",
        { column2: "start_dt", unit: "hours", conditions: { id: 1 } },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(diff4ArgSchemaCol1Opts.success).toBe(true);
      expect(diff4ArgSchemaCol1Opts.rows?.[0]?.["date_diff_result"]).toBe(43);

      // 7. Trailing options object with table/tableName at conditions slot + 2-element Set/Array table tuple
      const addSchemaTrailingTableOpts = (await api.core["dateAdd"]?.(
        "main",
        "start_dt",
        1,
        "days",
        { table: "dt_edge", conditions: { id: 1 }, limit: 1 },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(addSchemaTrailingTableOpts.success).toBe(true);
      expect(addSchemaTrailingTableOpts.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 17:00:00",
      );

      const addSchemaTrailingTableNameOpts = (await api.core["dateAdd"]?.(
        "main",
        "start_dt",
        1,
        "days",
        { tableName: "dt_edge", conditions: { id: 1 } },
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(addSchemaTrailingTableNameOpts.success).toBe(true);
      expect(
        addSchemaTrailingTableNameOpts.rows?.[0]?.["date_add_result"],
      ).toBe("2024-02-29 17:00:00");

      const addSetTupleTable = (await api.core["dateAdd"]?.({
        table: new Set(["dt_edge", "main"]),
        column: "start_dt",
        amount: 1,
        unit: "days",
        conditions: { id: 1 },
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(addSetTupleTable.success).toBe(true);
      expect(addSetTupleTable.rows?.[0]?.["date_add_result"]).toBe(
        "2024-02-29 17:00:00",
      );
    });
  });
});
