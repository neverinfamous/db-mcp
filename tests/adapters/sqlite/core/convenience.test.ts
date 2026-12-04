import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Core Tools - Convenience", () => {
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

  describe("sqlite_batch_insert", () => {
    it("should insert multiple rows successfully", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE batch_test (id INTEGER PRIMARY KEY, name TEXT)",
      );

      const result = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_test",
        rows: [
          { id: 1, name: "Alice" },
          { id: 2, name: "Bob" },
        ],
      })) as { success: boolean; rowsAffected: number };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(2);

      const selectResult = await adapter.executeReadQuery(
        "SELECT * FROM batch_test ORDER BY id",
      );
      expect(selectResult.rows?.length).toBe(2);
      expect(selectResult.rows?.[0]?.["name"]).toBe("Alice");
    });

    it("should handle dotted table names and special column identifiers", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.batch" ("id.col" INTEGER PRIMARY KEY, "my-name" TEXT, "space col" TEXT)',
      );

      const resQuoted = (await tools.get("sqlite_batch_insert")?.({
        table: '"dot.batch"',
        rows: [{ "id.col": 1, "my-name": "A", "space col": "S1" }],
        returning: ["id.col", "my-name", "space col"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resQuoted.success).toBe(true);
      expect(resQuoted.rows?.[0]?.["my-name"]).toBe("A");

      const resUnquoted = (await tools.get("sqlite_batch_insert")?.({
        table: "dot.batch",
        rows: [{ "id.col": 2, "my-name": "B", "space col": "S2" }],
        returning: ["id.col", "my-name", "space col"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resUnquoted.success).toBe(true);
      expect(resUnquoted.rows?.[0]?.["my-name"]).toBe("B");
    });

    it("should support onConflict strategies, table-qualified columns, aliases, and reject quoted _version, duplicate columns, and non-finite numbers", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE batch_conflict (id INTEGER PRIMARY KEY, name TEXT UNIQUE, val REAL)",
      );

      // Initial insert using aliases (name, data, returning array)
      const resInit = (await tools.get("sqlite_batch_insert")?.({
        name: "batch_conflict",
        data: [
          { "batch_conflict.id": 1, "batch_conflict.name": "Alice", val: 10 },
          { id: 2, name: "Bob", val: 20 },
        ],
        returning: ["batch_conflict.id"],
      })) as { success: boolean; rowsAffected: number; rows?: Record<string, unknown>[] };
      expect(resInit.success).toBe(true);
      expect(resInit.rowsAffected).toBe(2);
      expect(resInit.rows).toEqual([{ id: 1 }, { id: 2 }]);

      // Direct MCP rejects string returning and lowercase onConflict; Code Mode accepts them
      const resDirectStrRet = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_conflict",
        rows: [{ id: 99, name: "DirectStrRet", val: 1 }],
        returning: "id",
      })) as { success: boolean; code?: string };
      expect(resDirectStrRet.success).toBe(false);
      expect(resDirectStrRet.code).toBe("VALIDATION_ERROR");

      const resDirectLowerConflict = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_conflict",
        rows: [{ id: 99, name: "DirectLower", val: 1 }],
        onConflict: "replace",
      })) as { success: boolean; code?: string };
      expect(resDirectLowerConflict.success).toBe(false);
      expect(resDirectLowerConflict.code).toBe("VALIDATION_ERROR");

      // onConflict: IGNORE skips duplicate id=1 and inserts id=3
      const resIgnore = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_conflict",
        rows: [
          { id: 1, name: "Alice Dup", val: 99 },
          { id: 3, name: "Charlie", val: 30 },
        ],
        onConflict: "IGNORE",
        returning: ["id", "name"],
      })) as { success: boolean; rowsAffected: number; rows?: Record<string, unknown>[] };
      expect(resIgnore.success).toBe(true);
      expect(resIgnore.rowsAffected).toBe(1);
      expect(resIgnore.rows).toEqual([{ id: 3, name: "Charlie" }]);

      // onConflict: REPLACE overwrites id=2 and inserts id=4 (Code Mode accepts lowercase "replace")
      const resReplace = (await cmTools.get("sqlite_batch_insert")?.({
        table: "batch_conflict",
        rows: [
          { id: 2, name: "Bob Replaced", val: 22 },
          { id: 4, name: "Dave", val: 40 },
        ],
        onConflict: "replace",
        returning: ["id", "name", "val"],
      })) as { success: boolean; rowsAffected: number; rows?: Record<string, unknown>[] };
      expect(resReplace.success).toBe(true);
      expect(resReplace.rows).toEqual([
        { id: 2, name: "Bob Replaced", val: 22 },
        { id: 4, name: "Dave", val: 40 },
      ]);

      // onConflict: ABORT / FAIL / ROLLBACK fail on duplicate
      for (const strategy of ["ABORT", "FAIL", "ROLLBACK"]) {
        const resFail = (await tools.get("sqlite_batch_insert")?.({
          table: "batch_conflict",
          rows: [{ id: 1, name: "Conflict", val: 0 }],
          onConflict: strategy,
        })) as { success: boolean; code?: string };
        expect(resFail.success).toBe(false);
        expect(resFail.code).toBe("CONSTRAINT_VIOLATION");
      }

      // Enable versioning and verify REPLACE is blocked on versioned tables
      await tools.get("sqlite_enable_versioning")?.({ table: "batch_conflict" });
      const resOccReplace = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_conflict",
        rows: [{ id: 1, name: "Overwrite Attempt", val: 100 }],
        onConflict: "REPLACE",
      })) as { success: boolean; code?: string };
      expect(resOccReplace.success).toBe(false);
      expect(resOccReplace.code).toBe("CONFLICT_ERROR");

      // Quoted / table-qualified _version bypass attempts must be rejected
      for (const badKey of ["_version", '"_version"', "[_version]", "`_version`", "batch_conflict._version"]) {
        const resVerBypass = (await tools.get("sqlite_batch_insert")?.({
          table: "batch_conflict",
          rows: [{ id: 10, name: "Bypass", [badKey]: 99 }],
        })) as { success: boolean; code?: string };
        expect(resVerBypass.success).toBe(false);
        expect(resVerBypass.code).toBe("VALIDATION_ERROR");
      }

      // Case-insensitive duplicate columns in a row must be rejected
      const resDupCol = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_conflict",
        rows: [{ id: 11, name: "a", NAME: "b" }],
      })) as { success: boolean; code?: string };
      expect(resDupCol.success).toBe(false);
      expect(resDupCol.code).toBe("VALIDATION_ERROR");

      // Non-finite numbers (NaN / Infinity) must be rejected
      for (const badNum of [NaN, Infinity, -Infinity]) {
        const resNonFinite = (await tools.get("sqlite_batch_insert")?.({
          table: "batch_conflict",
          rows: [{ id: 12, name: "nf", val: badNum }],
        })) as { success: boolean; code?: string };
        expect(resNonFinite.success).toBe(false);
        expect(resNonFinite.code).toBe("VALIDATION_ERROR");
      }

      // Null optional parameters and whitespace-only table name
      const resNullOpts = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_conflict",
        rows: [{ id: 13, name: "NullOpts", val: 130 }],
        onConflict: null,
        returning: null,
        schema: null,
      })) as { success: boolean; rowsAffected: number };
      expect(resNullOpts.success).toBe(true);
      expect(resNullOpts.rowsAffected).toBe(1);

      const resWsTable = (await tools.get("sqlite_batch_insert")?.({
        table: "   ",
        rows: [{ id: 14, name: "Ws", val: 1 }],
      })) as { success: boolean; code?: string };
      expect(resWsTable.success).toBe(false);
      expect(resWsTable.code).toBe("VALIDATION_ERROR");

      // Code Mode leading schema positional argument
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-batch-api",
        scopes: ["read", "write", "admin"],
      } as never);
      const resApiSchemaBatch = (await api.core["batchInsert"]?.(
        "main",
        "batch_conflict",
        [{ id: 14, name: "ViaApiSchema", val: 140 }],
        "IGNORE",
        ["id", "name"],
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resApiSchemaBatch.success).toBe(true);
      expect(resApiSchemaBatch.rows).toEqual([
        { id: 14, name: "ViaApiSchema" },
      ]);

      // Set of rows, Map rows, single row object, JSON string rows, and positional single row object
      const resSetMapBatch = (await api.core["batchInsert"]?.({
        table: "batch_conflict",
        rows: new Set([
          new Map<string, unknown>([
            ["id", 15],
            ["name", "ViaSetMap"],
            ["val", 150],
          ]),
        ]),
        onConflict: "'IGNORE'",
        returning: ["id", "name"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resSetMapBatch.success).toBe(true);
      expect(resSetMapBatch.rows).toEqual([{ id: 15, name: "ViaSetMap" }]);

      const resPosSingleRow = (await api.core["batchInsert"]?.(
        "batch_conflict",
        { id: 16, name: "ViaPosSingle", val: 160 },
      )) as { success: boolean; rowsAffected: number };
      expect(resPosSingleRow.success).toBe(true);
      expect(resPosSingleRow.rowsAffected).toBe(1);

      const resSwappedJsonBatch = (await api.core["batchInsert"]?.(
        "batch_conflict",
        "main",
        JSON.stringify([{ id: 18, name: "ViaJsonStrSwapped", val: 180 }]),
        ["id", "name"],
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resSwappedJsonBatch.success).toBe(true);
      expect(resSwappedJsonBatch.rows).toEqual([
        { id: 18, name: "ViaJsonStrSwapped" },
      ]);

      // System table protection and quoted "*" in returning
      const resSysBatch = (await tools.get("sqlite_batch_insert")?.({
        table: "sqlite_sequence",
        rows: [{ name: "x", seq: 1 }],
      })) as { success: boolean; code?: string };
      expect(resSysBatch.success).toBe(false);
      expect(resSysBatch.code).toBe("SYSTEM_TABLE_PROTECTED");

      const resQuotedStarBatch = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_conflict",
        rows: [{ id: 17, name: "QuotedStar", val: 170 }],
        returning: ['"*"'],
      })) as { success: boolean; code?: string };
      expect(resQuotedStarBatch.success).toBe(false);
      expect(resQuotedStarBatch.code).toBe("COLUMN_NOT_FOUND");
    });
  });

  describe("sqlite_upsert", () => {
    it("should fallback to INSERT OR REPLACE if no conflict columns provided", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_test (id INTEGER PRIMARY KEY, name TEXT)",
      );

      await tools.get("sqlite_upsert")?.({
        table: "upsert_test",
        data: { id: 1, name: "Alice" },
      });

      const result = (await tools.get("sqlite_upsert")?.({
        table: "upsert_test",
        data: { id: 1, name: "Alice Updated" },
      })) as { success: boolean; rowsAffected: number };

      expect(result.success).toBe(true);
      // Depending on SQLite version/internal state, rowsAffected can be 1 or 2 on REPLACE
      expect(result.rowsAffected).toBeGreaterThan(0);

      const selectResult = await adapter.executeReadQuery(
        "SELECT name FROM upsert_test WHERE id = 1",
      );
      expect(selectResult.rows?.[0]?.["name"]).toBe("Alice Updated");
    });

    it("should use ON CONFLICT DO UPDATE when conflict columns provided", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_conflict (id INTEGER PRIMARY KEY, name TEXT, age INTEGER)",
      );

      await adapter.executeWriteQuery(
        "INSERT INTO upsert_conflict VALUES (1, 'Alice', 30)",
      );

      const result = (await tools.get("sqlite_upsert")?.({
        table: "upsert_conflict",
        data: { id: 1, name: "Alice Updated", age: 31 },
        conflictColumns: ["id"],
        updateColumns: ["name"],
      })) as { success: boolean; rowsAffected: number };

      expect(result.success).toBe(true);

      const selectResult = await adapter.executeReadQuery(
        "SELECT * FROM upsert_conflict WHERE id = 1",
      );
      expect(selectResult.rows?.[0]?.["name"]).toBe("Alice Updated");
      expect(selectResult.rows?.[0]?.["age"]).toBe(30); // age should not be updated
    });

    it("should omit undefined data keys, match updateColumns case-insensitively, and support dotted/special identifiers", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.upsert" ("id.col" INTEGER PRIMARY KEY, "my-name" TEXT NOT NULL DEFAULT \'anon\', "score" INTEGER)',
      );

      const resInsert = (await tools.get("sqlite_upsert")?.({
        table: "dot.upsert",
        data: { "id.col": 1, "my-name": undefined, Score: 10 },
        conflictColumns: ["id.col"],
        updateColumn: "score",
        returning: ["id.col", "my-name", "score"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };

      expect(resInsert.success).toBe(true);
      expect(resInsert.rows?.[0]?.["my-name"]).toBe("anon");
      expect(resInsert.rows?.[0]?.["score"]).toBe(10);

      const resAllUndef = (await tools.get("sqlite_upsert")?.({
        table: "dot.upsert",
        data: { "my-name": undefined },
      })) as { success: boolean; code?: string };
      expect(resAllUndef.success).toBe(false);
      expect(resAllUndef.code).toBe("VALIDATION_ERROR");
    });

    it("should not leak _version into returning rows on OCC upsert unless requested", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_occ_ret (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "upsert_occ_ret" });

      const resSpecific = (await tools.get("sqlite_upsert")?.({
        table: "upsert_occ_ret",
        data: { id: 1, val: "v1" },
        conflictColumns: ["id"],
        expectedVersion: 0,
        returning: ["val"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };

      expect(resSpecific.success).toBe(true);
      expect(resSpecific.rows?.[0]).toEqual({ val: "v1" });

      // Attempting expectedVersion: 0 when row already exists must fail with CONFLICT_ERROR
      const resExistConflict = (await tools.get("sqlite_upsert")?.({
        table: "upsert_occ_ret",
        data: { id: 1, val: "v1_dup" },
        conflictColumns: ["id"],
        expectedVersion: 0,
      })) as { success: boolean; code?: string };
      expect(resExistConflict.success).toBe(false);
      expect(resExistConflict.code).toBe("CONFLICT_ERROR");

      const resEmptyArr = (await tools.get("sqlite_upsert")?.({
        table: "upsert_occ_ret",
        data: { id: 1, val: "v2" },
        conflictColumns: ["id"],
        expectedVersion: 1,
        returning: [],
      })) as { success: boolean; rows?: Record<string, unknown>[] };

      expect(resEmptyArr.success).toBe(true);
      expect(resEmptyArr.rows).toEqual([]);
    });

    it("should support table-qualified columns, aliases, and reject quoted _version, duplicate columns, corrupted _version, and non-finite numbers", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_adv (id INTEGER PRIMARY KEY, name TEXT, score REAL)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "upsert_adv" });

      // Table-qualified columns & aliases (name, row, version, array returning)
      const resQual = (await tools.get("sqlite_upsert")?.({
        name: "upsert_adv",
        row: { "upsert_adv.id": 1, "upsert_adv.name": "A", score: 5 },
        conflictColumns: ["upsert_adv.id"],
        updateColumns: ["upsert_adv.name"],
        version: 0,
        returning: ["upsert_adv.name"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resQual.success).toBe(true);
      expect(resQual.rows).toEqual([{ name: "A" }]);

      // Direct MCP rejects string returning on sqlite_upsert
      const resDirectStrRetUpsert = (await tools.get("sqlite_upsert")?.({
        table: "upsert_adv",
        data: { id: 1, name: "B" },
        conflictColumns: ["id"],
        expectedVersion: 1,
        returning: "upsert_adv.name",
      })) as { success: boolean; code?: string };
      expect(resDirectStrRetUpsert.success).toBe(false);
      expect(resDirectStrRetUpsert.code).toBe("VALIDATION_ERROR");

      // Quoted / table-qualified _version in data or updateColumns must be rejected
      for (const badKey of ["_version", '"_version"', "[_version]", "upsert_adv._version"]) {
        const resDataVer = (await tools.get("sqlite_upsert")?.({
          table: "upsert_adv",
          data: { id: 1, name: "B", [badKey]: 5 },
          conflictColumns: ["id"],
          expectedVersion: 1,
        })) as { success: boolean; code?: string };
        expect(resDataVer.success).toBe(false);
        expect(resDataVer.code).toBe("VALIDATION_ERROR");

        const resUpdVer = (await tools.get("sqlite_upsert")?.({
          table: "upsert_adv",
          data: { id: 1, name: "B" },
          conflictColumns: ["id"],
          updateColumns: [badKey],
          expectedVersion: 1,
        })) as { success: boolean; code?: string };
        expect(resUpdVer.success).toBe(false);
        expect(resUpdVer.code).toBe("VALIDATION_ERROR");
      }

      // Duplicate case-insensitive columns in data must be rejected
      const resDup = (await tools.get("sqlite_upsert")?.({
        table: "upsert_adv",
        data: { id: 2, name: "A", NAME: "B" },
        conflictColumns: ["id"],
        expectedVersion: 0,
      })) as { success: boolean; code?: string };
      expect(resDup.success).toBe(false);
      expect(resDup.code).toBe("VALIDATION_ERROR");

      // Non-finite numbers must be rejected
      for (const badNum of [NaN, Infinity, -Infinity]) {
        const resNf = (await tools.get("sqlite_upsert")?.({
          table: "upsert_adv",
          data: { id: 3, name: "NF", score: badNum },
          conflictColumns: ["id"],
          expectedVersion: 0,
        })) as { success: boolean; code?: string };
        expect(resNf.success).toBe(false);
        expect(resNf.code).toBe("VALIDATION_ERROR");
      }

      // Corrupted _version column type (TEXT) must return CONFIG_ERROR
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_bad_ver (id INTEGER PRIMARY KEY, name TEXT, _version TEXT)",
      );
      const resBadVer = (await tools.get("sqlite_upsert")?.({
        table: "upsert_bad_ver",
        data: { id: 1, name: "X" },
        conflictColumns: ["id"],
        expectedVersion: 1,
      })) as { success: boolean; code?: string };
      expect(resBadVer.success).toBe(false);
      expect(resBadVer.code).toBe("CONFIG_ERROR");
    });

    it("should handle uppercase _VERSION, generated/PK/corrupted/default-less _version, comma/JSON column lists, BigInt bounds, undefined keys, and Code Mode options", async () => {
      // 1. Uppercase "_VERSION" column with expectedVersion
      await adapter.executeWriteQuery(
        'CREATE TABLE upsert_upper_ver (id INTEGER PRIMARY KEY, val TEXT, "_VERSION" INTEGER NOT NULL DEFAULT 1)',
      );
      const resUpperIns = (await tools.get("sqlite_upsert")?.({
        table: "upsert_upper_ver",
        data: { id: 1, val: "init" },
        conflictColumns: ["id"],
        expectedVersion: 0,
        returning: true,
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resUpperIns.success).toBe(true);
      expect(resUpperIns.rows?.[0]).toEqual({ id: 1, val: "init", _VERSION: 1 });

      const resCmStrBoolRet = (await cmTools.get("sqlite_upsert")?.({
        table: "upsert_upper_ver",
        data: { id: 2, val: "init2" },
        conflictColumns: ["id"],
        expectedVersion: 0,
        returning: "1",
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resCmStrBoolRet.success).toBe(true);
      expect(resCmStrBoolRet.rows?.[0]).toEqual({ id: 2, val: "init2", _VERSION: 1 });

      const resUpperUpd = (await tools.get("sqlite_upsert")?.({
        table: "upsert_upper_ver",
        data: { id: 1, val: "updated" },
        conflictColumns: ["id"],
        expectedVersion: 1,
        returning: ["val"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resUpperUpd.success).toBe(true);
      expect(resUpperUpd.rows?.[0]).toEqual({ val: "updated" });

      // 2. Generated _version column must return CONFIG_ERROR on upsert and CONFLICT_ERROR on batchInsert REPLACE
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_gen_ver (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER GENERATED ALWAYS AS (1) STORED)",
      );
      const resGenUpsert = (await tools.get("sqlite_upsert")?.({
        table: "upsert_gen_ver",
        data: { id: 1, val: "a" },
        conflictColumns: ["id"],
        expectedVersion: 1,
      })) as { success: boolean; code?: string };
      expect(resGenUpsert.success).toBe(false);
      expect(resGenUpsert.code).toBe("CONFIG_ERROR");

      const resGenBatchReplace = (await tools.get("sqlite_batch_insert")?.({
        table: "upsert_gen_ver",
        rows: [{ id: 1, val: "a" }],
        onConflict: "REPLACE",
      })) as { success: boolean; code?: string };
      expect(resGenBatchReplace.success).toBe(false);
      expect(resGenBatchReplace.code).toBe("CONFLICT_ERROR");

      // 3. Primary-key _version column must return CONFIG_ERROR on upsert
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_pk_ver (_version INTEGER PRIMARY KEY, val TEXT)",
      );
      const resPkUpsert = (await tools.get("sqlite_upsert")?.({
        table: "upsert_pk_ver",
        data: { val: "a" },
        conflictColumns: ["val"],
        expectedVersion: 1,
      })) as { success: boolean; code?: string };
      expect(resPkUpsert.success).toBe(false);
      expect(resPkUpsert.code).toBe("CONFIG_ERROR");

      // 4. Default-less _version column initializes to 1 on insert, and detects NULL/string/float corrupted values
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_no_dflt_ver (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER)",
      );
      const resNoDfltIns = (await tools.get("sqlite_upsert")?.({
        table: "upsert_no_dflt_ver",
        data: { id: 1, val: "v1" },
        conflictColumns: ["id"],
        expectedVersion: 0,
        returning: ["*"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resNoDfltIns.success).toBe(true);
      expect(resNoDfltIns.rows?.[0]?.["_version"]).toBe(1);

      await adapter.executeWriteQuery(
        "INSERT INTO upsert_no_dflt_ver (id, val, _version) VALUES (2, 'null_v', NULL), (3, 'str_v', 'corrupt'), (4, 'flt_v', 1.5)",
      );
      for (const badId of [2, 3, 4]) {
        const resCorruptRow = (await tools.get("sqlite_upsert")?.({
          table: "upsert_no_dflt_ver",
          data: { id: badId, val: "attempt" },
          conflictColumns: ["id"],
          expectedVersion: 1,
        })) as { success: boolean; code?: string };
        expect(resCorruptRow.success).toBe(false);
        expect(resCorruptRow.code).toBe("CONFIG_ERROR");
      }

      // 5. Direct MCP uses literal array column lists (rejects CSV/JSON string splitting); Code Mode supports comma/JSON strings
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_comp_csv (k1 TEXT, k2 TEXT, val1 TEXT, val2 INTEGER, PRIMARY KEY (k1, k2))",
      );
      const resDirectCsvLit = (await tools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { k1: "A", k2: "1", val1: "init", val2: 10 },
        conflictColumns: "k1, k2",
        updateColumns: ["val1", "val2"],
      })) as { success: boolean; code?: string };
      expect(resDirectCsvLit.success).toBe(false);
      expect(resDirectCsvLit.code).toBe("COLUMN_NOT_FOUND");

      const resDirectStrRetComp = (await tools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { k1: "A", k2: "1", val1: "init", val2: 10 },
        conflictColumns: ["k1", "k2"],
        returning: "k1, val1",
      })) as { success: boolean; code?: string };
      expect(resDirectStrRetComp.success).toBe(false);
      expect(resDirectStrRetComp.code).toBe("VALIDATION_ERROR");

      const resDirectNestedData = (await tools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { data: { k1: "A", k2: "1", val1: "nested" } },
      })) as { success: boolean; code?: string };
      expect(resDirectNestedData.success).toBe(false);
      expect(resDirectNestedData.code).toBe("COLUMN_NOT_FOUND");

      const resCsvIns = (await cmTools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { k1: "A", k2: "1", val1: "init", val2: 10 },
        conflictColumns: "k1, k2",
        updateColumns: "val1, val2",
        returning: "k1, val1",
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resCsvIns.success).toBe(true);
      expect(resCsvIns.rows).toEqual([{ k1: "A", val1: "init" }]);

      const resJsonArrUpd = (await cmTools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { k1: "A", k2: "1", val1: "mod", val2: 99 },
        conflictColumns: '["k1", "k2"]',
        updateColumns: '["val1"]',
        returning: '["k1", "val1", "val2"]',
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resJsonArrUpd.success).toBe(true);
      expect(resJsonArrUpd.rows).toEqual([{ k1: "A", val1: "mod", val2: 10 }]);

      // 6. Undefined duplicate column omission vs _version: undefined rejection, plus BigInt bounds
      const resBatchUndefDup = (await tools.get("sqlite_batch_insert")?.({
        table: "upsert_comp_csv",
        rows: [
          {
            k1: "B",
            k2: "1",
            val1: undefined,
            VAL1: "kept",
            val2: 9007199254740993n,
          },
        ],
        returning: ["k1", "val1", "val2"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resBatchUndefDup.success).toBe(true);
      expect(resBatchUndefDup.rows?.[0]?.["val1"]).toBe("kept");

      const resUpsertUndefVer = (await tools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { k1: "B", k2: "2", val1: "x", _version: undefined },
      })) as { success: boolean; code?: string };
      expect(resUpsertUndefVer.success).toBe(false);
      expect(resUpsertUndefVer.code).toBe("VALIDATION_ERROR");

      const resBigIntOverflow = (await tools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { k1: "B", k2: "3", val1: "x", val2: 9223372036854775808n },
      })) as { success: boolean; code?: string };
      expect(resBigIntOverflow.success).toBe(false);
      expect(resBigIntOverflow.code).toBe("VALIDATION_ERROR");

      // 7. Code Mode positional table + options object with onConflict
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test",
        scopes: ["read", "write", "admin"],
      } as never);
      const resApiOpts = (await api.core["upsert"]?.("upsert_comp_csv", {
        data: { k1: "A", k2: "1", val1: "via_api", val2: 55 },
        onConflict: ["k1", "k2"],
        returning: ["k1", "val1", "val2"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resApiOpts.success).toBe(true);
      expect(resApiOpts.rows).toEqual([{ k1: "A", val1: "via_api", val2: 55 }]);

      // 8. Null optional parameters, whitespace-only table name, and Code Mode leading schema + string boolean returning
      const resNullOpts = (await tools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { k1: "B", k2: "4", val1: "null_opts", val2: 40 },
        conflictColumns: null,
        updateColumns: null,
        returning: null,
        expectedVersion: null,
        schema: null,
      })) as { success: boolean; rowsAffected: number };
      expect(resNullOpts.success).toBe(true);
      expect(resNullOpts.rowsAffected).toBeGreaterThan(0);

      const resWsTable = (await tools.get("sqlite_upsert")?.({
        table: "   ",
        data: { k1: "B", k2: "5", val1: "ws", val2: 1 },
      })) as { success: boolean; code?: string };
      expect(resWsTable.success).toBe(false);
      expect(resWsTable.code).toBe("VALIDATION_ERROR");

      const resApiSchemaUpsert = (await api.core["upsert"]?.(
        "main",
        "upsert_comp_csv",
        { k1: "A", k2: "1", val1: "via_schema_api", val2: 66 },
        ["k1", "k2"],
        "true",
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resApiSchemaUpsert.success).toBe(true);
      expect(resApiSchemaUpsert.rows).toEqual([
        { k1: "A", k2: "1", val1: "via_schema_api", val2: 66 },
      ]);

      // Map data, wildcard returning shorthand, system table protection, and quoted "*" returning rejection
      const resMapUpsert = (await api.core["upsert"]?.(
        "upsert_comp_csv",
        new Map<string, unknown>([
          ["k1", "A"],
          ["k2", "1"],
          ["val1", "via_map"],
          ["val2", 77],
        ]),
        ["k1", "k2"],
        "*",
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resMapUpsert.success).toBe(true);
      expect(resMapUpsert.rows).toEqual([
        { k1: "A", k2: "1", val1: "via_map", val2: 77 },
      ]);

      const resSwappedJsonUpsert = (await api.core["upsert"]?.(
        "upsert_comp_csv",
        "main",
        JSON.stringify({ k1: "A", k2: "1", val1: "via_json_str", val2: 88 }),
        ["k1", "k2"],
        ["val1", "val2"],
        ["k1", "val1", "val2"],
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resSwappedJsonUpsert.success).toBe(true);
      expect(resSwappedJsonUpsert.rows).toEqual([
        { k1: "A", val1: "via_json_str", val2: 88 },
      ]);

      const resTrailingTableUpsert = (await api.core["upsert"]?.("main", {
        table: "upsert_comp_csv",
        data: { k1: "A", k2: "1", val1: "via_trailing_tbl", val2: 99 },
      })) as { success: boolean; rowsAffected: number };
      expect(resTrailingTableUpsert.success).toBe(true);
      expect(resTrailingTableUpsert.rowsAffected).toBeGreaterThan(0);

      const resSysUpsert = (await tools.get("sqlite_upsert")?.({
        table: "sqlite_sequence",
        data: { name: "x", seq: 1 },
      })) as { success: boolean; code?: string };
      expect(resSysUpsert.success).toBe(false);
      expect(resSysUpsert.code).toBe("SYSTEM_TABLE_PROTECTED");

      const resQuotedStarUpsert = (await tools.get("sqlite_upsert")?.({
        table: "upsert_comp_csv",
        data: { k1: "A", k2: "1", val1: "qstar", val2: 88 },
        conflictColumns: ["k1", "k2"],
        returning: ['"*"'],
      })) as { success: boolean; code?: string };
      expect(resQuotedStarUpsert.success).toBe(false);
      expect(resQuotedStarUpsert.code).toBe("COLUMN_NOT_FOUND");
    });
  });

  describe("sqlite_count", () => {
    it("should count all rows", async () => {
      await adapter.executeWriteQuery("CREATE TABLE count_test (id INTEGER)");
      await adapter.executeWriteQuery(
        "INSERT INTO count_test VALUES (1), (2), (3)",
      );

      const result = (await tools.get("sqlite_count")?.({
        table: "count_test",
      })) as { success: boolean; count: number };

      expect(result.success).toBe(true);
      expect(result.count).toBe(3);
    });

    it("should count rows with condition", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE count_cond (id INTEGER, val INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO count_cond VALUES (1, 10), (2, 20), (3, 10)",
      );

      const result = (await tools.get("sqlite_count")?.({
        table: "count_cond",
        conditions: [{ column: "val", operator: "=", value: 10 }],
      })) as { success: boolean; count: number };

      expect(result.success).toBe(true);
      expect(result.count).toBe(2);
    });

    it("should support dotted/leading-dot table and column names, null map conditions, and condition aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.count_tbl" ("id" INTEGER PRIMARY KEY, "my.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.count_tbl" ("id", "my.col") VALUES (1, 'a'), (2, 'b'), (3, 'a'), (4, NULL)`,
      );

      const resUnquoted = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: "my.col",
        distinct: true,
      })) as { success: boolean; count: number };
      expect(resUnquoted.success).toBe(true);
      expect(resUnquoted.count).toBe(2);

      const resDottedCond = (await tools.get("sqlite_count")?.({
        name: "dot.count_tbl",
        conditions: [{ column: "my.col", operator: "=", value: "a" }],
      })) as { success: boolean; count: number };
      expect(resDottedCond.success).toBe(true);
      expect(resDottedCond.count).toBe(2);

      const resNullMap = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        conditions: { "my.col": null },
      })) as { success: boolean; count: number };
      expect(resNullMap.success).toBe(true);
      expect(resNullMap.count).toBe(1);

      const resFilterStr = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        filter: '"id" <= 2',
      })) as { success: boolean; count: number };
      expect(resFilterStr.success).toBe(true);
      expect(resFilterStr.count).toBe(2);

      const resEmptyCol = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: "",
      })) as { success: boolean; code?: string };
      expect(resEmptyCol.success).toBe(false);
      expect(resEmptyCol.code).toBe("VALIDATION_ERROR");

      const resDistinct1 = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: "1",
        distinct: true,
      })) as { success: boolean; code?: string };
      expect(resDistinct1.success).toBe(false);
      expect(resDistinct1.code).toBe("VALIDATION_ERROR");

      const resNullByte = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl\x00",
      })) as { success: boolean; code?: string };
      expect(resNullByte.success).toBe(false);
      expect(resNullByte.code).toBe("INVALID_IDENTIFIER");

      // Outer-quoted and bracketed table-qualified column names
      const resOuterQuoted = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: '"dot.count_tbl.my.col"',
        distinct: true,
      })) as { success: boolean; count: number };
      expect(resOuterQuoted.success).toBe(true);
      expect(resOuterQuoted.count).toBe(2);

      // rowid on normal table vs WITHOUT ROWID table
      const resRowid = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: "rowid",
        conditions: [{ column: "rowid", operator: "<=", value: 2 }],
      })) as { success: boolean; count: number };
      expect(resRowid.success).toBe(true);
      expect(resRowid.count).toBe(2);

      await adapter.executeWriteQuery(
        "CREATE TABLE count_no_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO count_no_rowid VALUES ('a', 1)",
      );
      const resNoRowidCol = (await tools.get("sqlite_count")?.({
        table: "count_no_rowid",
        column: "rowid",
      })) as { success: boolean; code?: string };
      expect(resNoRowidCol.success).toBe(false);
      expect(resNoRowidCol.code).toBe("COLUMN_NOT_FOUND");

      const resNoRowidCond = (await tools.get("sqlite_count")?.({
        table: "count_no_rowid",
        conditions: [{ column: "rowid", operator: "=", value: 1 }],
      })) as { success: boolean; code?: string };
      expect(resNoRowidCond.success).toBe(false);
      expect(resNoRowidCond.code).toBe("COLUMN_NOT_FOUND");

      // Nonexistent condition column must fail with COLUMN_NOT_FOUND
      const resBadCondCol = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        conditions: [{ column: "nonexistent_col", operator: "=", value: "a" }],
      })) as { success: boolean; code?: string };
      expect(resBadCondCol.success).toBe(false);
      expect(resBadCondCol.code).toBe("COLUMN_NOT_FOUND");

      // Unbalanced parentheses breakout in whereClause must fail with UNSAFE_WHERE_CLAUSE
      const resUnbalanced = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        whereClause: "1=1) OR (1=0",
        conditions: [{ column: "my.col", operator: "=", value: "absent" }],
      })) as { success: boolean; code?: string };
      expect(resUnbalanced.success).toBe(false);
      expect(resUnbalanced.code).toBe("UNSAFE_WHERE_CLAUSE");

      // Non-finite numbers, undefined, and circular objects in conditions must fail with VALIDATION_ERROR
      const resNaN = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        conditions: [{ column: "id", operator: "=", value: NaN }],
      })) as { success: boolean; code?: string };
      expect(resNaN.success).toBe(false);
      expect(resNaN.code).toBe("VALIDATION_ERROR");

      const resUndef = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        conditions: { "my.col": undefined },
      })) as { success: boolean; code?: string };
      expect(resUndef.success).toBe(false);
      expect(resUndef.code).toBe("VALIDATION_ERROR");

      // Whitespace-only and quoted-whitespace table names
      const resWsTable = (await tools.get("sqlite_count")?.({
        table: "   ",
      })) as { success: boolean; code?: string };
      expect(resWsTable.success).toBe(false);
      expect(resWsTable.code).toBe("VALIDATION_ERROR");

      const resQuotedWsTable = (await tools.get("sqlite_count")?.({
        table: '"   "',
      })) as { success: boolean; code?: string };
      expect(resQuotedWsTable.success).toBe(false);
      expect(resQuotedWsTable.code).toBe("INVALID_IDENTIFIER");

      // Wrong schema prefix in 3-part rowid reference must fail with COLUMN_NOT_FOUND
      const resWrongSchemaRowidCol = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: "wrong_schema.dot.count_tbl.rowid",
      })) as { success: boolean; code?: string };
      expect(resWrongSchemaRowidCol.success).toBe(false);
      expect(resWrongSchemaRowidCol.code).toBe("COLUMN_NOT_FOUND");

      const resWrongSchemaRowidCond = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        conditions: [
          { column: "wrong_schema.dot.count_tbl.rowid", operator: "=", value: 1 },
        ],
      })) as { success: boolean; code?: string };
      expect(resWrongSchemaRowidCond.success).toBe(false);
      expect(resWrongSchemaRowidCond.code).toBe("COLUMN_NOT_FOUND");

      // Literal "<tableName>.rowid" physical column must take precedence over implicit rowid
      await adapter.executeWriteQuery(
        'CREATE TABLE "lit_rowid_tbl" ("id" INTEGER PRIMARY KEY, "lit_rowid_tbl.rowid" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "lit_rowid_tbl" VALUES (1, 'hello'), (2, NULL)`,
      );

      const resLitRowidCol = (await tools.get("sqlite_count")?.({
        table: "lit_rowid_tbl",
        col: '"lit_rowid_tbl.rowid"',
      })) as { success: boolean; count: number };
      expect(resLitRowidCol.success).toBe(true);
      expect(resLitRowidCol.count).toBe(1);

      const resLitRowidCond = (await tools.get("sqlite_count")?.({
        table: "lit_rowid_tbl",
        conditions: [
          { column: '"lit_rowid_tbl.rowid"', operator: "=", value: "hello" },
        ],
      })) as { success: boolean; count: number };
      expect(resLitRowidCond.success).toBe(true);
      expect(resLitRowidCond.count).toBe(1);

      const resImplicitRowidOnLitTbl = (await tools.get("sqlite_count")?.({
        table: "lit_rowid_tbl",
        column: "rowid",
      })) as { success: boolean; count: number };
      expect(resImplicitRowidOnLitTbl.success).toBe(true);
      expect(resImplicitRowidOnLitTbl.count).toBe(2);

      // Table-qualified wildcard (table.* / schema.table.*), field/valueColumn aliases, numeric distinct, null optionals, and Code Mode leading schema
      const resWildcard2 = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: '"dot.count_tbl".*',
      })) as { success: boolean; count: number };
      expect(resWildcard2.success).toBe(true);
      expect(resWildcard2.count).toBe(4);

      const resWildcard3 = (await tools.get("sqlite_count")?.({
        table: "lit_rowid_tbl",
        column: "main.lit_rowid_tbl.*",
      })) as { success: boolean; count: number };
      expect(resWildcard3.success).toBe(true);
      expect(resWildcard3.count).toBe(2);

      const resWildcardDistinctErr = (await tools.get("sqlite_count")?.({
        table: "lit_rowid_tbl",
        column: "lit_rowid_tbl.*",
        distinct: true,
      })) as { success: boolean; code?: string };
      expect(resWildcardDistinctErr.success).toBe(false);
      expect(resWildcardDistinctErr.code).toBe("VALIDATION_ERROR");

      const resFieldAliasDirect = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        field: "my.col",
        distinct: true,
        conditions: null,
        whereClause: null,
      })) as { success: boolean; count: number };
      expect(resFieldAliasDirect.success).toBe(true);
      expect(resFieldAliasDirect.count).toBe(2);

      const resValColAliasDirect = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        valueColumn: "my.col",
        distinct: false,
      })) as { success: boolean; count: number };
      expect(resValColAliasDirect.success).toBe(true);
      expect(resValColAliasDirect.count).toBe(3);

      // Direct MCP rejects Code Mode numeric/string distinct, numeric column, omitted table, and swapped/dotted schema heuristics
      for (const badDirect of [
        { table: "dot.count_tbl", field: "my.col", distinct: 1 },
        { table: "dot.count_tbl", column: "my.col", distinct: "yes" },
        { table: "dot.count_tbl", column: 1 },
        { column: "dot.count_tbl.my.col" },
      ]) {
        const res = (await tools.get("sqlite_count")?.(badDirect)) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
      for (const badDirectTarget of [
        { table: "main", schema: "lit_rowid_tbl" },
        { table: "dot.count_tbl.main" },
        { table: "dot.count_tbl.my.col" },
        { table: "main", column: "dot.count_tbl" },
      ]) {
        const res = (await tools.get("sqlite_count")?.(badDirectTarget)) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("TABLE_NOT_FOUND");
      }
      const resInvalidDottedSchema = (await tools.get("sqlite_count")?.({
        table: "main",
        schema: "dot.count_tbl",
      })) as { success: boolean; code?: string };
      expect(resInvalidDottedSchema.success).toBe(false);
      expect(resInvalidDottedSchema.code).toBe("INVALID_IDENTIFIER");

      const resFieldAliasCm = (await cmTools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        field: "my.col",
        distinct: 1,
        conditions: null,
        whereClause: null,
      })) as { success: boolean; count: number };
      expect(resFieldAliasCm.success).toBe(true);
      expect(resFieldAliasCm.count).toBe(2);

      const resValColAliasCm = (await cmTools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        valueColumn: "my.col",
        distinct: 0,
      })) as { success: boolean; count: number };
      expect(resValColAliasCm.success).toBe(true);
      expect(resValColAliasCm.count).toBe(3);

      const resNullOpts = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: null,
        distinct: null,
      })) as { success: boolean; count: number };
      expect(resNullOpts.success).toBe(true);
      expect(resNullOpts.count).toBe(4);

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-count-api",
        scopes: ["read", "write", "admin"],
      } as never);
      const resApiSchemaCount = (await api.core["count"]?.(
        "main",
        "dot.count_tbl",
        "my.col",
        true,
      )) as { success: boolean; count: number };
      expect(resApiSchemaCount.success).toBe(true);
      expect(resApiSchemaCount.count).toBe(2);

      const resApiFieldOptCount = (await api.core["count"]?.("dot.count_tbl", {
        field: "my.col",
        distinct: true,
      })) as { success: boolean; count: number };
      expect(resApiFieldOptCount.success).toBe(true);
      expect(resApiFieldOptCount.count).toBe(2);

      const resApiDotted1Arg = (await api.core["count"]?.(
        "dot.count_tbl.my.col",
      )) as { success: boolean; count: number };
      expect(resApiDotted1Arg.success).toBe(true);
      expect(resApiDotted1Arg.count).toBe(3);

      const resApiDotted2Arg = (await api.core["count"]?.(
        "dot.count_tbl.my.col",
        true,
      )) as { success: boolean; count: number };
      expect(resApiDotted2Arg.success).toBe(true);
      expect(resApiDotted2Arg.count).toBe(2);

      const resApi3Part2Arg = (await api.core["count"]?.(
        "main.dot.count_tbl.my.col",
        "yes",
      )) as { success: boolean; count: number };
      expect(resApi3Part2Arg.success).toBe(true);
      expect(resApi3Part2Arg.count).toBe(2);

      const resApiSchemaDotted = (await api.core["count"]?.(
        "main",
        "dot.count_tbl.my.col",
        true,
      )) as { success: boolean; count: number };
      expect(resApiSchemaDotted.success).toBe(true);
      expect(resApiSchemaDotted.count).toBe(2);

      const resApiSwappedDotted = (await api.core["count"]?.(
        "dot.count_tbl.my.col",
        "main",
        true,
      )) as { success: boolean; count: number };
      expect(resApiSwappedDotted.success).toBe(true);
      expect(resApiSwappedDotted.count).toBe(2);

      const resApiOmittedTable = (await api.core["count"]?.({
        column: "dot.count_tbl.my.col",
        distinct: true,
      })) as { success: boolean; count: number };
      expect(resApiOmittedTable.success).toBe(true);
      expect(resApiOmittedTable.count).toBe(2);

      const resApi3ArgDistinctWhereOpt = (await api.core["count"]?.(
        "dot.count_tbl",
        "my.col",
        { distinct: true, where: '"id" <= 3' },
      )) as { success: boolean; count: number };
      expect(resApi3ArgDistinctWhereOpt.success).toBe(true);
      expect(resApi3ArgDistinctWhereOpt.count).toBe(2);

      const resApiInvalid3rdArg = (await api.core["count"]?.(
        "dot.count_tbl",
        "my.col",
        "invalid_bool",
      )) as { success: boolean; code?: string };
      expect(resApiInvalid3rdArg.success).toBe(false);
      expect(resApiInvalid3rdArg.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_exists", () => {
    it("should return true when rows exist", async () => {
      await adapter.executeWriteQuery("CREATE TABLE exists_test (id INTEGER)");
      await adapter.executeWriteQuery("INSERT INTO exists_test VALUES (1)");

      const result = (await tools.get("sqlite_exists")?.({
        table: "exists_test",
      })) as { success: boolean; exists: boolean };

      expect(result.success).toBe(true);
      expect(result.exists).toBe(true);
    });

    it("should return false when rows do not exist", async () => {
      await adapter.executeWriteQuery("CREATE TABLE exists_empty (id INTEGER)");

      const result = (await tools.get("sqlite_exists")?.({
        table: "exists_empty",
      })) as { success: boolean; exists: boolean };

      expect(result.success).toBe(true);
      expect(result.exists).toBe(false);
    });

    it("should support dotted/leading-dot tables, dotted columns in conditions, and validation errors", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_exists" ("id" INTEGER PRIMARY KEY, "my.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO ".lead_exists" ("id", "my.col") VALUES (1, 'present')`,
      );

      const resHit = (await tools.get("sqlite_exists")?.({
        table: ".lead_exists",
        where: { "my.col": "present" },
      })) as { success: boolean; exists: boolean };
      expect(resHit.success).toBe(true);
      expect(resHit.exists).toBe(true);

      const resMiss = (await tools.get("sqlite_exists")?.({
        table: ".lead_exists",
        condition: '"my.col" = \'absent\'',
      })) as { success: boolean; exists: boolean };
      expect(resMiss.success).toBe(true);
      expect(resMiss.exists).toBe(false);

      const resTrailingDot = (await tools.get("sqlite_exists")?.({
        table: "main.",
      })) as { success: boolean; code?: string };
      expect(resTrailingDot.success).toBe(false);
      expect(resTrailingDot.code).toBe("INVALID_IDENTIFIER");

      const resBadCondCol = (await tools.get("sqlite_exists")?.({
        table: ".lead_exists",
        conditions: [{ column: "nonexistent_col", operator: "=", value: "x" }],
      })) as { success: boolean; code?: string };
      expect(resBadCondCol.success).toBe(false);
      expect(resBadCondCol.code).toBe("COLUMN_NOT_FOUND");

      const resUnbalanced = (await tools.get("sqlite_exists")?.({
        table: ".lead_exists",
        whereClause: "1=1) OR (1=0",
        conditions: [{ column: "my.col", operator: "=", value: "absent" }],
      })) as { success: boolean; code?: string };
      expect(resUnbalanced.success).toBe(false);
      expect(resUnbalanced.code).toBe("UNSAFE_WHERE_CLAUSE");

      const circ: Record<string, unknown> = {};
      circ["self"] = circ;
      const resCircular = (await tools.get("sqlite_exists")?.({
        table: ".lead_exists",
        conditions: [{ column: "my.col", operator: "=", value: circ }],
      })) as { success: boolean; code?: string };
      expect(resCircular.success).toBe(false);
      expect(resCircular.code).toBe("VALIDATION_ERROR");

      const resWsTable = (await tools.get("sqlite_exists")?.({
        table: "   ",
      })) as { success: boolean; code?: string };
      expect(resWsTable.success).toBe(false);
      expect(resWsTable.code).toBe("VALIDATION_ERROR");

      const resWrongSchemaRowid = (await tools.get("sqlite_exists")?.({
        table: ".lead_exists",
        conditions: [
          { column: "wrong_schema..lead_exists.rowid", operator: "=", value: 1 },
        ],
      })) as { success: boolean; code?: string };
      expect(resWrongSchemaRowid.success).toBe(false);
      expect(resWrongSchemaRowid.code).toBe("COLUMN_NOT_FOUND");

      await adapter.executeWriteQuery(
        'CREATE TABLE "lit_exists_tbl" ("id" INTEGER PRIMARY KEY, "lit_exists_tbl.rowid" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "lit_exists_tbl" VALUES (1, 'hello')`,
      );
      const resLitExists = (await tools.get("sqlite_exists")?.({
        table: "lit_exists_tbl",
        conditions: [
          { column: '"lit_exists_tbl.rowid"', operator: "=", value: "hello" },
        ],
      })) as { success: boolean; exists: boolean };
      expect(resLitExists.success).toBe(true);
      expect(resLitExists.exists).toBe(true);

      const resNullExistsOpts = (await tools.get("sqlite_exists")?.({
        table: "lit_exists_tbl",
        conditions: null,
        whereClause: null,
      })) as { success: boolean; exists: boolean };
      expect(resNullExistsOpts.success).toBe(true);
      expect(resNullExistsOpts.exists).toBe(true);

      // Direct MCP rejects swapped (table, schema) and (table, whereClause) schema-name heuristics
      const resDirectSwappedExists = (await tools.get("sqlite_exists")?.({
        table: "main",
        schema: "lit_exists_tbl",
      })) as { success: boolean; code?: string };
      expect(resDirectSwappedExists.success).toBe(false);
      expect(resDirectSwappedExists.code).toBe("TABLE_NOT_FOUND");

      const resDirectWhereAsSchema = (await tools.get("sqlite_exists")?.({
        table: "main",
        whereClause: "lit_exists_tbl",
      })) as { success: boolean; code?: string };
      expect(resDirectWhereAsSchema.success).toBe(false);
      expect(resDirectWhereAsSchema.code).toBe("TABLE_NOT_FOUND");

      const resCmWhereAsSchema = (await cmTools.get("sqlite_exists")?.({
        table: "main",
        whereClause: "lit_exists_tbl",
      })) as { success: boolean; exists: boolean };
      expect(resCmWhereAsSchema.success).toBe(true);
      expect(resCmWhereAsSchema.exists).toBe(true);

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-exists-api",
        scopes: ["read", "write", "admin"],
      } as never);
      const resApiSchemaExists = (await api.core["exists"]?.(
        "main",
        "lit_exists_tbl",
        { id: 1 },
      )) as { success: boolean; exists: boolean };
      expect(resApiSchemaExists.success).toBe(true);
      expect(resApiSchemaExists.exists).toBe(true);
    });
  });

  describe("sqlite_truncate", () => {
    it("should delete all rows from a table", async () => {
      await adapter.executeWriteQuery("CREATE TABLE trunc_test (id INTEGER)");
      await adapter.executeWriteQuery("INSERT INTO trunc_test VALUES (1), (2)");

      const result = (await tools.get("sqlite_truncate")?.({
        table: "trunc_test",
      })) as { success: boolean; rowsAffected: number };

      expect(result.success).toBe(true);
      // DELETE FROM returns rows affected
      expect(result.rowsAffected).toBe(2);

      const selectResult = await adapter.executeReadQuery(
        "SELECT * FROM trunc_test",
      );
      expect(selectResult.rows?.length).toBe(0);
    });

    it("should restart identity in main even when temp.sqlite_sequence exists, and handle dotted and attached tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_seq_shadow (id INTEGER PRIMARY KEY AUTOINCREMENT, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.temp_seq_shadow (val) VALUES ('t1')",
      );

      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.trunc_seq" (id INTEGER PRIMARY KEY AUTOINCREMENT, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.trunc_seq" (val) VALUES (\'m1\'), (\'m2\')',
      );

      const truncRes = (await tools.get("sqlite_truncate")?.({
        name: "dot.trunc_seq",
        resetIdentity: true,
      })) as { success: boolean; rowsAffected: number };
      expect(truncRes.success).toBe(true);
      expect(truncRes.rowsAffected).toBe(2);

      await adapter.executeWriteQuery(
        'INSERT INTO "dot.trunc_seq" (val) VALUES (\'m3\')',
      );
      const nextMainRow = await adapter.executeReadQuery(
        'SELECT id FROM "dot.trunc_seq"',
      );
      expect(nextMainRow.rows?.[0]?.["id"]).toBe(1);

      const wsErr = (await tools.get("sqlite_truncate")?.({
        table: "   ",
      })) as { success: boolean; code?: string };
      expect(wsErr.success).toBe(false);
      expect(wsErr.code).toBe("VALIDATION_ERROR");

      const emptyQuoteErr = (await tools.get("sqlite_truncate")?.({
        table: '""',
      })) as { success: boolean; code?: string };
      expect(emptyQuoteErr.success).toBe(false);
      expect(emptyQuoteErr.code).toBe("INVALID_IDENTIFIER");

      // System table protection
      const sysErr1 = (await tools.get("sqlite_truncate")?.({
        table: "sqlite_master",
      })) as { success: boolean; code?: string; rowsAffected: number };
      expect(sysErr1.success).toBe(false);
      expect(sysErr1.code).toBe("SYSTEM_TABLE_PROTECTED");
      expect(sysErr1.rowsAffected).toBe(0);

      const sysErr2 = (await tools.get("sqlite_truncate")?.({
        table: "sqlite_sequence",
      })) as { success: boolean; code?: string; rowsAffected: number };
      expect(sysErr2.success).toBe(false);
      expect(sysErr2.code).toBe("SYSTEM_TABLE_PROTECTED");

      // Direct MCP rejects Code Mode swapped (table, schema), containers, boolean string coercion, and blank canonical overrides
      const directSwappedErr = (await tools.get("sqlite_truncate")?.({
        table: "main",
        schema: "dot.trunc_seq",
      })) as { success: boolean; code?: string; rowsAffected: number };
      expect(directSwappedErr.success).toBe(false);
      expect(directSwappedErr.code).toBe("INVALID_IDENTIFIER");
      expect(directSwappedErr.rowsAffected).toBe(0);

      const directSwappedTableErr = (await tools.get("sqlite_truncate")?.({
        table: "main",
        schema: "trunc_test",
      })) as { success: boolean; code?: string; rowsAffected: number };
      expect(directSwappedTableErr.success).toBe(false);
      expect(directSwappedTableErr.code).toBe("TABLE_NOT_FOUND");
      expect(directSwappedTableErr.rowsAffected).toBe(0);

      const directBoolStrErr = (await tools.get("sqlite_truncate")?.({
        table: "dot.trunc_seq",
        restartIdentity: "yes",
      })) as { success: boolean; code?: string; rowsAffected: number };
      expect(directBoolStrErr.success).toBe(false);
      expect(directBoolStrErr.code).toBe("VALIDATION_ERROR");
      expect(directBoolStrErr.rowsAffected).toBe(0);

      const directTupleErr = (await tools.get("sqlite_truncate")?.({
        table: ["main", "dot.trunc_seq"],
      })) as { success: boolean; code?: string; rowsAffected: number };
      expect(directTupleErr.success).toBe(false);
      expect(directTupleErr.code).toBe("VALIDATION_ERROR");
      expect(directTupleErr.rowsAffected).toBe(0);

      const directBlankOverrideErr = (await tools.get("sqlite_truncate")?.({
        table: "   ",
        name: "dot.trunc_seq",
      })) as { success: boolean; code?: string; rowsAffected: number };
      expect(directBlankOverrideErr.success).toBe(false);
      expect(directBlankOverrideErr.code).toBe("VALIDATION_ERROR");
      expect(directBlankOverrideErr.rowsAffected).toBe(0);

      const cmSwappedRes = (await cmTools.get("sqlite_truncate")?.({
        table: "main",
        schema: "dot.trunc_seq",
        restartIdentity: "yes",
      })) as { success: boolean; rowsAffected: number };
      expect(cmSwappedRes.success).toBe(true);
      expect(cmSwappedRes.rowsAffected).toBe(1);

      // Code Mode positional permutations and schema/table disambiguation
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-truncate-api",
        scopes: ["read", "write", "admin"],
      } as never);
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.trunc_seq" (val) VALUES (\'m4\')',
      );
      const posTruncRes = (await api.core["truncate"]?.(
        "main",
        "dot.trunc_seq",
        true,
      )) as { success: boolean; rowsAffected: number };
      expect(posTruncRes.success).toBe(true);
      expect(posTruncRes.rowsAffected).toBe(1);

      // Boolean string positional ("yes", "no", "on", "off") and 2-element Set/Array table tuple
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.trunc_seq" (val) VALUES (\'m5\'), (\'m6\')',
      );
      const yesTruncRes = (await api.core["truncate"]?.(
        "dot.trunc_seq",
        "yes",
      )) as { success: boolean; rowsAffected: number };
      expect(yesTruncRes.success).toBe(true);
      expect(yesTruncRes.rowsAffected).toBe(2);

      await adapter.executeWriteQuery(
        'INSERT INTO "dot.trunc_seq" (val) VALUES (\'m7\')',
      );
      const revOnTruncRes = (await api.core["truncate"]?.(
        "on",
        "dot.trunc_seq",
      )) as { success: boolean; rowsAffected: number };
      expect(revOnTruncRes.success).toBe(true);
      expect(revOnTruncRes.rowsAffected).toBe(1);

      await adapter.executeWriteQuery(
        'INSERT INTO "dot.trunc_seq" (val) VALUES (\'m8\')',
      );
      const tupleTruncRes = (await api.core["truncate"]?.({
        table: new Set(["dot.trunc_seq", "main"]),
        restartIdentity: "yes",
      })) as { success: boolean; rowsAffected: number };
      expect(tupleTruncRes.success).toBe(true);
      expect(tupleTruncRes.rowsAffected).toBe(1);
    });
  });
});
