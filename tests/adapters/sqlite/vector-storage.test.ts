/**
 * Vector Storage Tools Unit Tests
 *
 * Tests for sqlite_vector_create_table and sqlite_vector_store edge cases,
 * including single-arg Map/JSON-string normalization in Code Mode and
 * dotted table prefix stripping vs literal preservation in additionalColumns.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../utils/test-adapter.js";
import { createSqliteApi } from "../../../src/codemode/api.js";

describe("Vector Storage Tools (createTable & store)", () => {
  let adapter: TestAdapter;
  let api: ReturnType<typeof createSqliteApi>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
    } as never);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("supports single-arg Map and JSON string inputs with aliases in createTable and store", async () => {
    const ctMapRes = (await api.vector["createTable"]?.(
      new Map<string, unknown>([
        ["schema", "temp"],
        ["tableName", "adv_vec_map_arg"],
        ["dims", 2],
        ["id_type", "ANY"],
        ["additionalColumns", { label: null }],
      ]),
    )) as { success: boolean; sql?: string };
    expect(ctMapRes.success).toBe(true);
    expect(ctMapRes.sql).toContain("id ANY PRIMARY KEY");
    expect(ctMapRes.sql).toContain('"label" TEXT');

    const ctJsonRes = (await api.vector["createTable"]?.(
      JSON.stringify({
        db: "temp",
        tbl: "adv_vec_json_arg",
        dims: 3,
        columns: ["tag TEXT"],
      }),
    )) as { success: boolean; sql?: string };
    expect(ctJsonRes.success).toBe(true);
    expect(ctJsonRes.sql).toContain('"temp"."adv_vec_json_arg"');

    const storeMapRes = (await api.vector["store"]?.(
      new Map<string, unknown>([
        ["schema", "temp"],
        ["tableName", "adv_vec_map_arg"],
        ["rowId", 10],
        ["vec", [1, 2]],
        ["meta", { label: "from_map" }],
      ]),
    )) as { success: boolean; id?: number };
    expect(storeMapRes.success).toBe(true);
    expect(storeMapRes.id).toBe(10);

    const storeJsonRes = (await api.vector["store"]?.(
      JSON.stringify({
        db: "temp",
        tbl: "adv_vec_map_arg",
        vectorId: 11,
        embedding: [3, 4],
        meta: { label: "from_json" },
      }),
    )) as { success: boolean; id?: number };
    expect(storeJsonRes.success).toBe(true);
    expect(storeJsonRes.id).toBe(11);
  });

  it("strips unquoted dotted-table prefixes while preserving outer-quoted literal column names in createTable", async () => {
    const ctDottedRes = (await api.vector["createTable"]?.({
      tableName: '"dot.adv_vec_ct"',
      dimensions: 3,
      additionalColumns: [
        { name: "dot.adv_vec_ct.prefixed_col", type: "TEXT" },
        { name: '"literal.dot.col"', type: "VARCHAR(50)" },
      ],
    })) as { success: boolean; sql?: string };
    expect(ctDottedRes.success).toBe(true);
    expect(ctDottedRes.sql).toContain('"prefixed_col" TEXT');
    expect(ctDottedRes.sql).toContain('"literal.dot.col" ANY');
  });

  it("supports single-arg Array/Set tuples, 1-element field unwrapping, quoted numeric IDs on STRICT INTEGER PKs, and DATABASE_NOT_FOUND on unknown explicit schema", async () => {
    const ctTupleRes = (await api.vector["createTable"]?.([
      "adv_vec_tuple_tbl",
      2,
      "int",
      "tag TEXT, count INTEGER",
    ])) as { success: boolean; sql?: string };
    expect(ctTupleRes.success).toBe(true);
    expect(ctTupleRes.sql).toContain("id INTEGER PRIMARY KEY");

    const ctSetRes = (await api.vector["createTable"]?.(
      new Set(["adv_vec_set_tbl", 3]),
    )) as { success: boolean };
    expect(ctSetRes.success).toBe(true);

    const ctSingleElemFieldsRes = (await api.vector["createTable"]?.({
      tableName: ["adv_vec_single_elem"],
      dimensions: [3],
      idType: ["TEXT"],
    })) as { success: boolean; sql?: string };
    expect(ctSingleElemFieldsRes.success).toBe(true);
    expect(ctSingleElemFieldsRes.sql).toContain("id TEXT PRIMARY KEY");

    const storeTupleRes = (await api.vector["store"]?.([
      "adv_vec_tuple_tbl",
      20,
      [0.1, 0.2],
      { tag: "tuple" },
    ])) as { success: boolean; id?: number };
    expect(storeTupleRes.success).toBe(true);
    expect(storeTupleRes.id).toBe(20);

    const storeSetRes = (await api.vector["store"]?.(
      new Set(["adv_vec_tuple_tbl", 21, [0.3, 0.4]]),
    )) as { success: boolean; id?: number };
    expect(storeSetRes.success).toBe(true);
    expect(storeSetRes.id).toBe(21);

    const storeSingleElemIdRes = (await api.vector["store"]?.({
      table: "adv_vec_tuple_tbl",
      id: [22],
      vector: [0.5, 0.6],
    })) as { success: boolean; id?: number };
    expect(storeSingleElemIdRes.success).toBe(true);
    expect(storeSingleElemIdRes.id).toBe(22);

    const storeQuotedIntIdRes = (await api.vector["store"]?.(
      "adv_vec_tuple_tbl",
      "'44'",
      [0.7, 0.8],
      { tag: "quoted_int" },
    )) as { success: boolean };
    expect(storeQuotedIntIdRes.success).toBe(true);

    const unknownSchemaRes = (await api.vector["createTable"]?.({
      schema: "nonexistent_db_alias",
      tableName: "some_vec_tbl",
      dimensions: 3,
    })) as { success: boolean; code?: string };
    expect(unknownSchemaRes.success).toBe(false);
    expect(unknownSchemaRes.code).toBe("DATABASE_NOT_FOUND");
  });
});
