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
});
