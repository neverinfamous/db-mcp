/**
 * Performance Part 2 Tools Tests
 *
 * Tests for sqlite_index_hit_rate and sqlite_detect_query_anomalies edge cases:
 * - temp.sqlite_stat1 shadowing protection
 * - Unquoted dotted and leading-dot table and column names
 * - Quoted, table-qualified, and duplicate-case column resolution
 * - Shadowed rowid columns on normal and WITHOUT ROWID tables
 * - Extreme IEEE-754 floats (±1e308) and ±Infinity (1e999) handling
 * - Invalid identifier validation and parameter aliases
 * - Code Mode positional argument disambiguation
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { SqliteApi } from "../../../../src/codemode/api.js";

describe("Performance Part 2 Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;
  let api: SqliteApi;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE sales (id INTEGER PRIMARY KEY, product TEXT, price REAL, quantity INTEGER)",
    );
    await adapter.executeWriteQuery("CREATE INDEX idx_sales_price ON sales(price)");
    await adapter.executeWriteQuery(
      "INSERT INTO sales (id, product, price, quantity) VALUES (1,'A',10.0,5),(2,'B',10.5,6),(3,'C',9.8,5),(4,'D',10.2,5),(5,'E',10.1,6),(6,'F',9.9,5),(7,'G',10.0,5),(8,'H',10.3,6),(9,'I',9.7,5),(10,'J',500.0,100)",
    );
    await adapter.executeWriteQuery("ANALYZE");

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { scopes: ["read", "write", "admin"], isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) => tool.handler(params, codeModeContext as never));
    }
    api = new SqliteApi(toolDefs, context as never);
  });

  afterEach(async () => {
    clearToolScopes();
    await adapter.disconnect();
  });

  describe("sqlite_index_hit_rate", () => {
    it("should not be shadowed by temp.sqlite_stat1 when querying main tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_idx_t (id INTEGER PRIMARY KEY, v TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX temp.idx_temp_v ON temp_idx_t(v)",
      );
      await adapter.executeWriteQuery("ANALYZE temp.temp_idx_t");
      await adapter.executeWriteQuery("DROP TABLE temp.temp_idx_t");

      const allMain = (await tools.get("sqlite_index_hit_rate")?.({})) as {
        success: boolean;
        hitRates: { table: string; index: string; stat: string }[];
      };
      expect(allMain.success).toBe(true);
      expect(allMain.hitRates.length).toBeGreaterThan(0);
      expect(allMain.hitRates[0]?.table).toBe("sales");

      const byMainTable = (await tools.get("sqlite_index_hit_rate")?.({
        table: "sales",
      })) as {
        success: boolean;
        hitRates: { table: string; index: string; stat: string }[];
      };
      expect(byMainTable.success).toBe(true);
      expect(byMainTable.hitRates.length).toBe(1);
    });

    it("should resolve unquoted dotted and leading-dot table names", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.perf_p2" (id INTEGER PRIMARY KEY, val REAL)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.perf_p2" VALUES (1, 10.0)',
      );
      await adapter.executeWriteQuery(
        'CREATE INDEX "idx_dot_perf_p2" ON "dot.perf_p2"(val)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_perf_p2" (id INTEGER PRIMARY KEY, val REAL)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO ".lead_perf_p2" VALUES (1, 20.0)',
      );
      await adapter.executeWriteQuery(
        'CREATE INDEX "idx_lead_perf_p2" ON ".lead_perf_p2"(val)',
      );
      await adapter.executeWriteQuery("ANALYZE");

      const dotRes = (await tools.get("sqlite_index_hit_rate")?.({
        table: "dot.perf_p2",
      })) as {
        success: boolean;
        hitRates: { table: string; index: string }[];
      };
      expect(dotRes.success).toBe(true);
      expect(dotRes.hitRates.length).toBe(1);
      expect(dotRes.hitRates[0]?.table).toBe("dot.perf_p2");

      const leadRes = (await tools.get("sqlite_index_hit_rate")?.({
        name: ".lead_perf_p2",
      })) as {
        success: boolean;
        hitRates: { table: string; index: string }[];
      };
      expect(leadRes.success).toBe(true);
      expect(leadRes.hitRates.length).toBe(1);
      expect(leadRes.hitRates[0]?.table).toBe(".lead_perf_p2");
    });

    it("should reject empty, whitespace, trailing-dot, and null-byte identifiers with INVALID_IDENTIFIER", async () => {
      for (const bad of ["", "   ", '""', "main.", "sales\0"]) {
        const res = (await tools.get("sqlite_index_hit_rate")?.({
          table: bad,
        })) as { success: boolean; code?: string; category?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
        expect(res.category).toBe("validation");
      }
    });

    it("should return DATABASE_NOT_FOUND for nonexistent schema and INVALID_IDENTIFIER for unquoted dotted schema", async () => {
      const res = (await tools.get("sqlite_index_hit_rate")?.({
        schema: "ghost_db",
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");

      for (const badSchema of ["main.", ".main", "main.sub"]) {
        const badRes = (await tools.get("sqlite_index_hit_rate")?.({
          schema: badSchema,
        })) as { success: boolean; code?: string };
        expect(badRes.success).toBe(false);
        expect(badRes.code).toBe("INVALID_IDENTIFIER");
      }
    });

    it("should enforce strict schema-scoped table lookup and support Code Mode schema arguments", async () => {
      const crossRes = (await tools.get("sqlite_index_hit_rate")?.({
        schema: "temp",
        table: "main.sales",
      })) as { success: boolean; code?: string };
      expect(crossRes.success).toBe(false);
      expect(crossRes.code).toBe("TABLE_NOT_FOUND");

      await adapter.executeWriteQuery('CREATE TABLE main."both.dot_p2" (id INTEGER PRIMARY KEY, v REAL)');
      await adapter.executeWriteQuery('CREATE INDEX main."idx_both_main" ON "both.dot_p2"(v)');
      await adapter.executeWriteQuery('INSERT INTO main."both.dot_p2" VALUES (1, 10.0)');
      await adapter.executeWriteQuery("ANALYZE main");
      await adapter.executeWriteQuery('CREATE TEMP TABLE "both.dot_p2" (id INTEGER PRIMARY KEY, v REAL)');

      const mainDotRes = (await tools.get("sqlite_index_hit_rate")?.({
        db: "main",
        tbl: "both.dot_p2",
      })) as { success: boolean; hitRates: { table: string; index: string }[] };
      expect(mainDotRes.success).toBe(true);
      expect(mainDotRes.hitRates.length).toBe(1);
      expect(mainDotRes.hitRates[0]?.index).toBe("idx_both_main");

      const cmTemp = (await api.performance["indexHitRate"]?.("temp")) as { success: boolean };
      expect(cmTemp.success).toBe(true);

      const cmTwoArg = (await api.performance["indexHitRate"]?.("main", "sales")) as {
        success: boolean;
        hitRates: { table: string }[];
      };
      expect(cmTwoArg.success).toBe(true);
      expect(cmTwoArg.hitRates.length).toBe(1);

      await tools.get("sqlite_attach_database")?.({ path: ":memory:", alias: "aux_p2" });
      await adapter.executeWriteQuery("CREATE TABLE aux_p2.aux_sales (id INTEGER PRIMARY KEY, price REAL)");
      await adapter.executeWriteQuery("CREATE INDEX aux_p2.idx_aux_price ON aux_sales(price)");
      await adapter.executeWriteQuery("INSERT INTO aux_p2.aux_sales VALUES (1, 10.0), (2, 500.0)");
      await adapter.executeWriteQuery("ANALYZE aux_p2");

      const cmAuxSchema = (await api.performance["indexHitRate"]?.("aux_p2")) as {
        success: boolean;
        hitRates: { table: string; index: string }[];
      };
      expect(cmAuxSchema.success).toBe(true);
      expect(cmAuxSchema.hitRates[0]?.table).toBe("aux_sales");

      const cmAuxSwapped = (await api.performance["indexHitRate"]?.("aux_p2", "aux_sales")) as {
        success: boolean;
        hitRates: { table: string; index: string }[];
      };
      expect(cmAuxSwapped.success).toBe(true);
      expect(cmAuxSwapped.hitRates[0]?.index).toBe("idx_aux_price");

      const outerQuoted = (await tools.get("sqlite_index_hit_rate")?.({ table: '"main.sales"', schema: null })) as { success: boolean; hitRates: { table: string }[] };
      expect(outerQuoted.success).toBe(true);
      expect(outerQuoted.hitRates[0]?.table).toBe("sales");
      const exclSys = (await api.performance["indexHitRate"]?.(true)) as { success: boolean; hitRates: { index: string | null }[] };
      expect(exclSys.success).toBe(true);
      expect(exclSys.hitRates.every((h) => h.index !== null && !h.index.startsWith("sqlite_autoindex_"))).toBe(true);

      const cmTblBool = (await api.performance["indexHitRate"]?.("sales", true)) as { success: boolean; hitRates: { table: string }[] };
      expect(cmTblBool.success && cmTblBool.hitRates[0]?.table === "sales").toBe(true);
      const cmBoolTbl = (await api.performance["indexHitRate"]?.(true, "sales")) as { success: boolean; hitRates: { table: string }[] };
      expect(cmBoolTbl.success && cmBoolTbl.hitRates[0]?.table === "sales").toBe(true);
      const cmThreeArg = (await api.performance["indexHitRate"]?.("main", "sales", true)) as { success: boolean; hitRates: { table: string }[] };
      expect(cmThreeArg.success && cmThreeArg.hitRates[0]?.table === "sales").toBe(true);
      const cmAuxObj = (await api.performance["indexHitRate"]?.("aux_p2", { table: "aux_sales", includeSystemIndexes: false })) as { success: boolean; hitRates: { index: string }[] };
      expect(cmAuxObj.success && cmAuxObj.hitRates[0]?.index === "idx_aux_price").toBe(true);
      const emptyFallback = (await codeModeTools.get("sqlite_index_hit_rate")?.({ table: "", tableName: "sales", includeSystem: false })) as { success: boolean; hitRates: { table: string }[] };
      expect(emptyFallback.success && emptyFallback.hitRates[0]?.table === "sales").toBe(true);
      for (const blankDirect of [
        { table: "", tableName: "sales" },
        { table: "  ", tableName: "sales" },
        { table: '""', tableName: "sales" },
        { schema: "", db: "main" },
      ]) {
        const res = (await tools.get("sqlite_index_hit_rate")?.(blankDirect)) as { success: boolean; code?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
      }
      const bigintBool = (await api.performance["indexHitRate"]?.("sales", 1n)) as { success: boolean; hitRates: { table: string }[] };
      expect(bigintBool.success && bigintBool.hitRates[0]?.table === "sales").toBe(true);
      const setHit = (await api.performance["indexHitRate"]?.(new Set(["sales"]))) as { success: boolean; hitRates: { table: string }[] };
      const tupleHit = (await api.performance["indexHitRate"]?.(["main", "sales"])) as { success: boolean; hitRates: { table: string }[] };
      const fieldSetHit = (await api.performance["indexHitRate"]?.({ table: new Set(["sales"]) })) as { success: boolean; hitRates: { table: string }[] };
      const ghostSchemaSwap = (await api.performance["indexHitRate"]?.("ghost_schema", "sales")) as { success: boolean; code?: string; details?: { resourceName?: string } };
      expect(setHit.success && tupleHit.success && fieldSetHit.success).toBe(true);
      expect(ghostSchemaSwap.code === "DATABASE_NOT_FOUND" && ghostSchemaSwap.details?.resourceName === "ghost_schema").toBe(true);
    });
  });

  describe("sqlite_detect_query_anomalies", () => {
    it("should resolve unquoted dotted and leading-dot tables and columns", async () => {
      await adapter.executeWriteQuery('CREATE TABLE "dot.anom_p2" (id INTEGER PRIMARY KEY, "val.col" REAL, ".lead_col" REAL)');
      for (let i = 1; i <= 10; i++) {
        await adapter.executeWriteQuery(`INSERT INTO "dot.anom_p2" VALUES (${String(i)}, 10.0, 20.0)`);
      }
      await adapter.executeWriteQuery('INSERT INTO "dot.anom_p2" VALUES (11, 500.0, -500.0)');

      const dotRes = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "dot.anom_p2",
        column: "val.col",
        conditions: [{ column: "val.col", operator: ">", value: 0 }],
      })) as { success: boolean; totalAnomalies: number; anomalies: { column: string }[] };
      expect(dotRes.success).toBe(true);
      expect(dotRes.totalAnomalies).toBe(1);
      expect(dotRes.anomalies[0]?.column).toBe("val.col");

      const leadColRes = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "dot.anom_p2", column: ".lead_col" })) as {
        success: boolean;
        totalAnomalies: number;
        anomalies: { column: string }[];
      };
      expect(leadColRes.success).toBe(true);
      expect(leadColRes.totalAnomalies).toBe(1);
      expect(leadColRes.anomalies[0]?.column).toBe(".lead_col");
    });

    it("should normalize quoted, table-qualified, and duplicate-case columns", async () => {
      const quotedCol = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        column: '"price"',
      })) as { success: boolean; totalAnomalies: number; anomalies: { column: string }[] };
      expect(quotedCol.success).toBe(true);
      expect(quotedCol.totalAnomalies).toBe(1);
      expect(quotedCol.anomalies[0]?.column).toBe("price");

      const qualCol = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: '"main.sales"',
        schema: "main",
        column: '"main.sales.price"',
      })) as { success: boolean; totalAnomalies: number; anomalies: { column: string }[] };
      expect(qualCol.success).toBe(true);
      expect(qualCol.totalAnomalies).toBe(1);
      expect(qualCol.anomalies[0]?.column).toBe("price");

      const dupCols = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        columns: ["price", "PRICE", '"price"', "sales.price"],
      })) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      expect(dupCols.success && dupCols.totalColumnsAnalyzed === 1 && dupCols.totalAnomalies === 1).toBe(true);

      const starCol = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "sales", column: "*" })) as { success: boolean; totalColumnsAnalyzed: number };
      expect(starCol.success && starCol.totalColumnsAnalyzed === 3).toBe(true);
      const qualStar = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "sales", column: "main.sales.*" })) as { success: boolean; totalColumnsAnalyzed: number };
      expect(qualStar.success && qualStar.totalColumnsAnalyzed === 3).toBe(true);
      const badStar = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "sales", column: "other_tbl.*" })) as { success: boolean; code?: string };
      expect(badStar.code).toBe("COLUMN_NOT_FOUND");
      const aliasFallback = (await codeModeTools.get("sqlite_detect_query_anomalies")?.({ table: "", tableName: "sales", column: "", col: "price" })) as { success: boolean; totalColumnsAnalyzed: number };
      expect(aliasFallback.success && aliasFallback.totalColumnsAnalyzed === 1).toBe(true);
      for (const blankDirect of [
        { table: "", tableName: "sales", column: "price" },
        { table: "  ", tableName: "sales", column: "price" },
        { table: "sales", column: "", col: "price" },
        { table: "sales", schema: "", db: "main" },
      ]) {
        const res = (await tools.get("sqlite_detect_query_anomalies")?.(blankDirect)) as { success: boolean; code?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
      }

      const badSchema = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "sales", schema: "ghost_db" })) as { success: boolean; code?: string };
      expect(badSchema.code).toBe("DATABASE_NOT_FOUND");
      const emptySchema = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "sales", schema: "  " })) as { success: boolean; code?: string };
      expect(emptySchema.code).toBe("INVALID_IDENTIFIER");
    });

    it("should reject empty and whitespace column names with INVALID_IDENTIFIER", async () => {
      for (const badCol of ["", "   ", '""']) {
        const res = (await tools.get("sqlite_detect_query_anomalies")?.({
          table: "sales",
          column: badCol,
        })) as { success: boolean; code?: string; category?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
        expect(res.category).toBe("validation");
      }
    });

    it("should validate nonexistent columns and reject implicit rowid on WITHOUT ROWID tables and views in conditions", async () => {
      const res = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "sales", conditions: [{ column: "ghost_col", operator: "=", value: 1 }] })) as { success: boolean; code?: string };
      expect(res.code).toBe("COLUMN_NOT_FOUND");
      await adapter.executeWriteQuery("CREATE TABLE wor_cond_t (k TEXT PRIMARY KEY, val REAL) WITHOUT ROWID");
      await adapter.executeWriteQuery("CREATE VIEW view_cond_t AS SELECT id, price FROM sales");
      const worRowidCond = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "wor_cond_t", conditions: [{ column: "rowid", operator: ">", value: 0 }] })) as { success: boolean; code?: string };
      expect(worRowidCond.code).toBe("COLUMN_NOT_FOUND");
      const viewRowidCond = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "view_cond_t", conditions: [{ column: "rowid", operator: ">", value: 0 }] })) as { success: boolean; code?: string };
      expect(viewRowidCond.code).toBe("COLUMN_NOT_FOUND");
      await adapter.executeWriteQuery("CREATE TABLE wor_text_only (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID");
      const worUnsafe = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "wor_text_only", whereClause: "1=1; DROP TABLE sales" })) as { success: boolean; code?: string };
      expect(worUnsafe.code).toBe("UNSAFE_WHERE_CLAUSE");
      const worRowidWhere = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "wor_text_only", whereClause: "rowid = 1" })) as { success: boolean; code?: string };
      expect(worRowidWhere.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should avoid shadowed rowid columns on normal and WITHOUT ROWID tables", async () => {
      await adapter.executeWriteQuery("CREATE TABLE shadow_norm (id INTEGER PRIMARY KEY, rowid TEXT, val REAL)");
      await adapter.executeWriteQuery("CREATE TABLE shadow_wor (id INTEGER PRIMARY KEY, rowid TEXT, val REAL) WITHOUT ROWID");
      for (let i = 1; i <= 10; i++) {
        await adapter.executeWriteQuery(`INSERT INTO shadow_norm VALUES (${String(i)}, 'shadow_${String(i)}', 10.0)`);
        await adapter.executeWriteQuery(`INSERT INTO shadow_wor VALUES (${String(i)}, 'shadow_${String(i)}', 10.0)`);
      }
      await adapter.executeWriteQuery("INSERT INTO shadow_norm VALUES (11, 'shadow_11', 500.0)");
      await adapter.executeWriteQuery("INSERT INTO shadow_wor VALUES (11, 'shadow_11', 500.0)");
      const normRes = (await tools.get("sqlite_detect_query_anomalies")?.({ table: "shadow_norm", column: "val" })) as { success: boolean; anomalies: { topDeviations: { rowid: number | string }[] }[] };
      expect(normRes.anomalies[0]?.topDeviations[0]?.rowid).toBe(11);

      const worRes = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "shadow_wor",
        column: "val",
      })) as {
        success: boolean;
        anomalies: { topDeviations: { rowid: number | string }[] }[];
      };
      expect(worRes.success).toBe(true);
      expect(worRes.anomalies[0]?.topDeviations[0]?.rowid).toBe(11);
    });

    it("should handle extreme IEEE-754 floats (±1.5e308, ±1e-200), 64-bit integers, and ignore ±Infinity (1e999)", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE extreme_flt (id INTEGER PRIMARY KEY, v_big REAL, v_tiny REAL, v_inf REAL, v_i64 INTEGER)",
      );
      for (let i = 1; i <= 10; i++) {
        await adapter.executeWriteQuery(
          `INSERT INTO extreme_flt VALUES (${String(i)}, 1.5e308, 1e-200, 10.0, 1000000000000000001)`,
        );
      }
      await adapter.executeWriteQuery(
        "INSERT INTO extreme_flt VALUES (9007199254740993, -1.5e308, 5e-199, 500.0, 1000000000000000050)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO extreme_flt VALUES (12, NULL, NULL, 1e999, NULL)",
      );

      const res = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "extreme_flt",
        threshold: 2.0,
      })) as {
        success: boolean;
        totalAnomalies: number;
        anomalies: {
          column: string;
          mean: number;
          stddev: number;
          anomalyCount: number;
          topDeviations: { rowid: number | string; value: number; zScore: number }[];
        }[];
      };
      expect(res.success).toBe(true);
      expect(res.totalAnomalies).toBe(5);
      const bigAnom = res.anomalies.find((a) => a.column === "v_big");
      const tinyAnom = res.anomalies.find((a) => a.column === "v_tiny");
      const infAnom = res.anomalies.find((a) => a.column === "v_inf");
      const i64Anom = res.anomalies.find((a) => a.column === "v_i64");
      expect(Number.isFinite(bigAnom?.mean)).toBe(true);
      expect(Number.isFinite(bigAnom?.stddev)).toBe(true);
      expect(bigAnom?.topDeviations[0]?.rowid).toBe("9007199254740993");
      expect((tinyAnom?.mean ?? 0) > 0 && (tinyAnom?.stddev ?? 0) > 0).toBe(true);
      expect(tinyAnom?.topDeviations[0]?.rowid).toBe("9007199254740993");
      expect(infAnom?.topDeviations[0]?.rowid).toBe("9007199254740993");
      expect(i64Anom?.topDeviations[0]?.rowid).toBe("9007199254740993");
    });

    it("should handle temp tables shadowing main tables, generated columns, and gate Code Mode aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE sales (id INTEGER PRIMARY KEY, "col,1" REAL, gen_metric REAL GENERATED ALWAYS AS ("col,1" * 2) VIRTUAL)',
      );
      for (let i = 1; i <= 10; i++) {
        await adapter.executeWriteQuery(
          `INSERT INTO temp.sales (id, "col,1") VALUES (${String(i)}, 10.0)`,
        );
      }
      await adapter.executeWriteQuery(
        'INSERT INTO temp.sales (id, "col,1") VALUES (11, 500.0)',
      );
      await adapter.listTables();

      const shadowDirect = (await tools.get("sqlite_detect_query_anomalies")?.({
        tbl: "sales",
        columns: ["col,1", "gen_metric"],
        threshold: 2.0,
        limit: 5,
        whereClause: null,
      })) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      expect(shadowDirect.success).toBe(true);
      expect(shadowDirect.totalColumnsAnalyzed).toBe(2);
      expect(shadowDirect.totalAnomalies).toBe(2);

      const directUndocAlias = (await tools.get("sqlite_detect_query_anomalies")?.({
        tbl: "sales",
        cols: '"col,1", "gen_metric"',
        zScore: 2.0,
        maxResults: 5,
      })) as { success: boolean; code?: string };
      expect(directUndocAlias.success).toBe(false);
      expect(directUndocAlias.code).toBe("VALIDATION_ERROR");

      const directCsvCol = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: '"main.sales"',
        column: "price, quantity",
      })) as { success: boolean; code?: string };
      expect(directCsvCol.success).toBe(false);
      expect(directCsvCol.code).toBe("COLUMN_NOT_FOUND");

      const shadowCodeMode = (await api.performance["detectQueryAnomalies"]?.({
        tbl: "sales",
        cols: '"col,1", "gen_metric"',
        zScore: 2.0,
        maxResults: 5,
        whereClause: null,
      })) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      expect(shadowCodeMode.success).toBe(true);
      expect(shadowCodeMode.totalColumnsAnalyzed).toBe(2);
      expect(shadowCodeMode.totalAnomalies).toBe(2);

      const csvCodeMode = (await api.performance["detectQueryAnomalies"]?.({
        table: '"main.sales"',
        column: "price, quantity",
        threshold: null,
        limit: null,
      })) as { success: boolean; totalColumnsAnalyzed: number };
      expect(csvCodeMode.success).toBe(true);
      expect(csvCodeMode.totalColumnsAnalyzed).toBe(2);
    });

    it("should disambiguate Code Mode positional arguments, option aliases, and condition maps for detectQueryAnomalies", async () => {
      const res1 = (await api.performance["detectQueryAnomalies"]?.("sales", 1.5, 5)) as { success: boolean; totalAnomalies: number };
      expect(res1.success && res1.totalAnomalies > 0).toBe(true);
      const res2 = (await api.performance["anomalies"]?.("sales", ["price", "quantity"], 1.5, 5)) as { success: boolean; totalColumnsAnalyzed: number };
      expect(res2.success && res2.totalColumnsAnalyzed === 2).toBe(true);
      const res3 = (await api.performance["detectQueryAnomalies"]?.("sales", "price", "1.5", "5")) as { success: boolean; totalColumnsAnalyzed: number };
      expect(res3.success && res3.totalColumnsAnalyzed === 1).toBe(true);
      const resAlias = (await api.performance["detectQueryAnomalies"]?.("sales", { zScore: 1.5, topK: 2 })) as { success: boolean; totalAnomalies: number };
      expect(resAlias.success && resAlias.totalAnomalies > 0).toBe(true);

      await adapter.executeWriteQuery("CREATE TEMP TABLE val_cond_t (id INTEGER PRIMARY KEY, value REAL, score REAL, \"is-valid\" REAL)");
      await adapter.executeWriteQuery("INSERT INTO temp.val_cond_t VALUES (1,10,5,1),(2,10,5,1),(3,10,5,1),(4,10,5,1),(5,10,5,1),(6,10,5,1),(7,10,5,1),(8,10,5,1),(9,10,5,1),(10,20,999,500)");
      const resValCond = (await api.performance["detectQueryAnomalies"]?.("temp.val_cond_t", "score", 1.5, 5, { value: 10 })) as { success: boolean; totalAnomalies: number };
      expect(resValCond.success && resValCond.totalAnomalies === 0).toBe(true);
      const resHyphenCol = (await api.performance["detectQueryAnomalies"]?.("temp.val_cond_t", "is-valid")) as { success: boolean; totalAnomalies: number; anomalies: { column: string }[] };
      expect(resHyphenCol.success && resHyphenCol.totalAnomalies === 1 && resHyphenCol.anomalies[0]?.column === "is-valid").toBe(true);

      const resSchemaPos = (await api.performance["detectQueryAnomalies"]?.("main", "sales", 1.5)) as { success: boolean; totalAnomalies: number };
      expect(resSchemaPos.success && resSchemaPos.totalAnomalies > 0).toBe(true);
      const resUndefPos = (await api.performance["detectQueryAnomalies"]?.("sales", undefined, 1.5)) as { success: boolean; totalAnomalies: number };
      expect(resUndefPos.success && resUndefPos.totalAnomalies > 0).toBe(true);

      await tools.get("sqlite_attach_database")?.({ path: ":memory:", alias: "aux_anom" });
      await adapter.executeWriteQuery("CREATE TABLE aux_anom.aux_items (id INTEGER PRIMARY KEY, price REAL, qty INTEGER)");
      await adapter.executeWriteQuery("INSERT INTO aux_anom.aux_items VALUES (1,10,5),(2,10,5),(3,10,5),(4,10,5),(5,10,5),(6,10,5),(7,10,5),(8,10,5),(9,10,5),(10,500,100)");
      await adapter.executeWriteQuery('CREATE TABLE aux_anom."dot.aux" (id INTEGER PRIMARY KEY, val REAL)');
      await adapter.executeWriteQuery('INSERT INTO aux_anom."dot.aux" VALUES (1,10),(2,10),(3,10),(4,10),(5,10),(6,10),(7,10),(8,10),(9,10),(10,500)');
      const auxColStr = (await api.performance["detectQueryAnomalies"]?.("aux_anom", "aux_items", "price")) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      expect(auxColStr.success && auxColStr.totalColumnsAnalyzed === 1 && auxColStr.totalAnomalies === 1).toBe(true);
      const auxDotSwap2 = (await api.performance["detectQueryAnomalies"]?.("dot.aux", "aux_anom")) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      const auxDotSwap3 = (await api.performance["detectQueryAnomalies"]?.("dot.aux", "aux_anom", "val")) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      expect(auxDotSwap2.success && auxDotSwap2.totalColumnsAnalyzed === 2 && auxDotSwap3.success && auxDotSwap3.totalColumnsAnalyzed === 1).toBe(true);
      const auxColArr = (await api.performance["detectQueryAnomalies"]?.("aux_anom", "aux_items", ["price"])) as { success: boolean; totalColumnsAnalyzed: number };
      expect(auxColArr.success && auxColArr.totalColumnsAnalyzed === 1).toBe(true);
      const auxColSet = (await api.performance["detectQueryAnomalies"]?.("aux_anom", "aux_items", new Set(["price"]))) as { success: boolean; totalColumnsAnalyzed: number };
      expect(auxColSet.success && auxColSet.totalColumnsAnalyzed === 1).toBe(true);
      const setColsAndCond = (await api.performance["detectQueryAnomalies"]?.({ table: "temp.val_cond_t", columns: new Set(["score"]), conditions: new Set([{ column: "value", operator: "=", value: 10 }]) })) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      expect(setColsAndCond.success && setColsAndCond.totalColumnsAnalyzed === 1 && setColsAndCond.totalAnomalies === 0).toBe(true);
      const auxColObj = (await api.performance["detectQueryAnomalies"]?.("aux_anom", "aux_items", { column: "price", threshold: 1.5 })) as { success: boolean; totalColumnsAnalyzed: number };
      expect(auxColObj.success && auxColObj.totalColumnsAnalyzed === 1).toBe(true);
      const bigIntPos = (await api.performance["detectQueryAnomalies"]?.("sales", "price", 2n, 5n)) as { success: boolean; totalColumnsAnalyzed: number };
      expect(bigIntPos.success && bigIntPos.totalColumnsAnalyzed === 1).toBe(true);
      const swapMainCol = (await api.performance["detectQueryAnomalies"]?.("sales", "main", "price")) as { success: boolean; totalColumnsAnalyzed: number };
      const swapMainArr = (await api.performance["detectQueryAnomalies"]?.("sales", "main", ["price"])) as { success: boolean; totalColumnsAnalyzed: number };
      const swapMainObj = (await api.performance["detectQueryAnomalies"]?.("sales", "main", { column: "price", threshold: '"1.5"' })) as { success: boolean; totalColumnsAnalyzed: number };
      const quotedBoolHit = (await api.performance["indexHitRate"]?.({ table: '""', tableName: "sales", excludeSystemIndexes: '"true"' })) as { success: boolean };
      const shorthand2Part = (await api.performance["detectQueryAnomalies"]?.("sales.price")) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      const shorthand3Part = (await api.performance["detectQueryAnomalies"]?.("main.sales.price")) as { success: boolean; totalColumnsAnalyzed: number; totalAnomalies: number };
      const shorthandSchema2 = (await api.performance["detectQueryAnomalies"]?.("main", "sales.price")) as { success: boolean; totalColumnsAnalyzed: number };
      const shorthandSwap2 = (await api.performance["detectQueryAnomalies"]?.("sales.price", "main")) as { success: boolean; totalColumnsAnalyzed: number };
      const shorthandOmitTbl = (await api.performance["detectQueryAnomalies"]?.({ column: "sales.price" })) as { success: boolean; totalColumnsAnalyzed: number };
      const shorthandArr1 = (await api.performance["detectQueryAnomalies"]?.(["sales.price", "sales.quantity"])) as { success: boolean; totalColumnsAnalyzed: number };
      const shorthandDotArr = (await api.performance["detectQueryAnomalies"]?.("sales.price", ["quantity"])) as { success: boolean; totalColumnsAnalyzed: number };
      const shorthandDotStr = (await api.performance["detectQueryAnomalies"]?.("sales.price", "quantity")) as { success: boolean; totalColumnsAnalyzed: number };
      const shorthandSchemaArr = (await api.performance["detectQueryAnomalies"]?.("main", ["sales.price", "quantity"])) as { success: boolean; totalColumnsAnalyzed: number };
      const shorthandArrSchema = (await api.performance["detectQueryAnomalies"]?.(["sales.price", "quantity"], "main")) as { success: boolean; totalColumnsAnalyzed: number };
      const singleTblSet = (await api.performance["detectQueryAnomalies"]?.(new Set(["sales"]))) as { success: boolean; totalColumnsAnalyzed: number };
      const tupleTblCol = (await api.performance["detectQueryAnomalies"]?.(["sales", "price"])) as { success: boolean; totalColumnsAnalyzed: number };
      const blankColCollision = (await api.performance["detectQueryAnomalies"]?.({ table: "sales", column: "", columns: ["price"] })) as { success: boolean; totalColumnsAnalyzed: number };
      const blankColsCollision = (await api.performance["detectQueryAnomalies"]?.({ table: "sales", column: ["price"], columns: "" })) as { success: boolean; totalColumnsAnalyzed: number };
      const ghostAnomSchema = (await api.performance["detectQueryAnomalies"]?.("ghost_schema", "sales")) as { success: boolean; code?: string; details?: { resourceName?: string } };
      const ghostAnomSwap3 = (await api.performance["detectQueryAnomalies"]?.("sales", "ghost_schema", "price")) as { success: boolean; code?: string; details?: { resourceName?: string } };
      expect(swapMainCol.totalColumnsAnalyzed === 1 && swapMainArr.totalColumnsAnalyzed === 1 && swapMainObj.totalColumnsAnalyzed === 1 && quotedBoolHit.success).toBe(true);
      expect(shorthand2Part.totalColumnsAnalyzed === 1 && shorthand3Part.totalColumnsAnalyzed === 1 && shorthandSchema2.totalColumnsAnalyzed === 1 && shorthandSwap2.totalColumnsAnalyzed === 1 && shorthandOmitTbl.totalColumnsAnalyzed === 1 && shorthandArr1.totalColumnsAnalyzed === 2).toBe(true);
      expect(shorthandDotArr.totalColumnsAnalyzed === 2 && shorthandDotStr.totalColumnsAnalyzed === 2 && shorthandSchemaArr.totalColumnsAnalyzed === 2 && shorthandArrSchema.totalColumnsAnalyzed === 2 && singleTblSet.totalColumnsAnalyzed === 3 && tupleTblCol.totalColumnsAnalyzed === 1 && blankColCollision.totalColumnsAnalyzed === 1 && blankColsCollision.totalColumnsAnalyzed === 1).toBe(true);
      expect(ghostAnomSchema.code === "DATABASE_NOT_FOUND" && ghostAnomSchema.details?.resourceName === "ghost_schema" && ghostAnomSwap3.code === "DATABASE_NOT_FOUND" && ghostAnomSwap3.details?.resourceName === "ghost_schema").toBe(true);
    }, 60000);
  });
});
