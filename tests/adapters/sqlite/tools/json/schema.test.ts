/**
 * JSON Helper Tools Tests - Schema
 *
 * Tests for SQLite JSON schema tools:
 * analyze schema, create collection.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";

describe("JSON Schema Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create a test table with JSON column
    await adapter.executeWriteQuery(`
      CREATE TABLE documents (
        id INTEGER PRIMARY KEY,
        data TEXT
      )
    `);

    // Get tools as a map for easy access
    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_json_analyze_schema", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (1, '{"name": "Alice", "age": 30, "tags": ["a", "b"]}'),
         (2, '{"name": "Bob", "age": 25, "email": "bob@test.com"}'),
         (3, '{"name": "Charlie", "age": null}')`,
      );
    });

    it("should analyze JSON schema", async () => {
      const result = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "documents",
        column: "data",
        sampleSize: 10,
      })) as {
        success: boolean;
        schema: {
          type: string;
          properties: Record<
            string,
            { type: string; nullable: boolean; count: number }
          >;
          sampleSize: number;
        };
      };

      expect(result.success).toBe(true);
      expect(result.schema.type).toBe("object");
      expect(result.schema.sampleSize).toBe(3);

      // Check properties
      expect(result.schema.properties.name.type).toBe("string");
      expect(result.schema.properties.name.count).toBe(3);

      expect(result.schema.properties.age.nullable).toBe(true);

      expect(result.schema.properties.email.nullable).toBe(true);
      expect(result.schema.properties.email.count).toBe(1);

      expect(result.schema.properties.tags.type).toBe("array");
    });

    it("should handle mixed types in property values", async () => {
      await adapter.executeWriteQuery("DELETE FROM documents");
      // Insert data where 'value' has different types
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (1, '{"value": "string"}'),
         (2, '{"value": 42}'),
         (3, '{"value": true}')`,
      );

      const result = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "documents",
        column: "data",
        sampleSize: 10,
      })) as {
        success: boolean;
        schema: {
          properties: Record<string, { type: string }>;
        };
      };

      expect(result.success).toBe(true);
      // Should detect mixed types
      expect(result.schema.properties.value.type).toBe("mixed");
    });

    it("should handle null JSON data gracefully", async () => {
      await adapter.executeWriteQuery("DELETE FROM documents");
      // Null data and valid data
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (1, null),
         (2, null),
         (3, '{"name": "Valid"}')`,
      );

      const result = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "documents",
        column: "data",
        sampleSize: 10,
      })) as {
        success: boolean;
        schema: {
          sampleSize: number;
          nullCount: number;
        };
      };

      expect(result.success).toBe(true);
      expect(result.schema.nullCount).toBe(2);
    });

    it("should safely analyze Object.prototype property names without prototype pollution", async () => {
      await adapter.executeWriteQuery("DELETE FROM documents");
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (1, '{"toString": "hello", "valueOf": 42, "hasOwnProperty": true}')`,
      );

      const result = (await tools.get("sqlite_json_analyze_schema")?.({
        tableName: "documents",
        columnName: "data",
        limit: 5,
      })) as {
        success: boolean;
        schema: {
          properties: Record<
            string,
            { type: string; nullable: boolean; count: number }
          >;
        };
      };

      expect(result.success).toBe(true);
      expect(result.schema.properties["toString"]?.type).toBe("string");
      expect(result.schema.properties["valueOf"]?.type).toBe("number");
      expect(result.schema.properties["hasOwnProperty"]?.type).toBe("boolean");
      expect(
        "count" in (Object.prototype.toString as unknown as Record<string, unknown>),
      ).toBe(false);
    });

    it("should distinguish valid ISO calendar dates from impossible date strings", async () => {
      await adapter.executeWriteQuery("DELETE FROM documents");
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (1, '{"validDate": "2026-03-19", "validDt": "2026-03-19T12:30:00Z", "badDate": "9999-99-99", "feb30": "2026-02-30"}')`,
      );

      const result = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "documents",
        column: "data",
      })) as {
        success: boolean;
        schema: {
          properties: Record<string, { type: string }>;
        };
      };

      expect(result.success).toBe(true);
      expect(result.schema.properties["validDate"]?.type).toBe("date");
      expect(result.schema.properties["validDt"]?.type).toBe("datetime");
      expect(result.schema.properties["badDate"]?.type).toBe("string");
      expect(result.schema.properties["feb30"]?.type).toBe("string");
    });

    it("should handle dotted table names, leading-dot tables, dotted columns, and reject invalid identifiers", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.analyze_tbl" (id INTEGER PRIMARY KEY, "my.doc" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.analyze_tbl" (id, "my.doc") VALUES (1, '{"x": 1}')`,
      );

      const dottedRes = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "dot.analyze_tbl",
        column: "my.doc",
      })) as {
        success: boolean;
        schema: { properties: Record<string, { type: string }> };
      };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.schema.properties["x"]?.type).toBe("number");

      const emptyIdent = (await tools.get("sqlite_json_analyze_schema")?.({
        table: '""',
        column: "data",
      })) as { success: boolean; code: string };
      expect(emptyIdent.success).toBe(false);
      expect(emptyIdent.code).toBe("INVALID_IDENTIFIER");

      const hexSample = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "documents",
        column: "data",
        sampleSize: "0x10",
      })) as { success: boolean; code: string };
      expect(hexSample.success).toBe(false);
      expect(hexSample.code).toBe("VALIDATION_ERROR");
    });

    it("should count JSON5 and non-finite numbers (1e999 / Infinity) as errors", async () => {
      await adapter.executeWriteQuery("DELETE FROM documents");
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (1, '{unquoted: 1}'),
         (2, '{"trailing": 1,}'),
         (3, '{"inf": 1e999}'),
         (4, 1e999)`,
      );

      const allInvalid = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "documents",
        column: "data",
      })) as { success: boolean; code: string };
      expect(allInvalid.success).toBe(false);
      expect(allInvalid.code).toBe("MALFORMED_JSON");

      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (5, '{"ok": true}')`,
      );
      const mixedRes = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "documents",
        column: "data",
      })) as {
        success: boolean;
        schema: {
          sampleSize: number;
          errorCount: number;
          properties: Record<string, { type: string }>;
        };
      };
      expect(mixedRes.success).toBe(true);
      expect(mixedRes.schema.sampleSize).toBe(5);
      expect(mixedRes.schema.errorCount).toBe(4);
      expect(mixedRes.schema.properties["ok"]?.type).toBe("boolean");
    });
  });

  describe("sqlite_create_json_collection", () => {
    it("should create a JSON collection table", async () => {
      const result = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "users",
      })) as {
        success: boolean;
        message: string;
        sql: string[];
        indexCount: number;
      };

      expect(result.success).toBe(true);
      expect(result.message).toContain("users");
      expect(result.sql.length).toBeGreaterThan(0);

      // Verify table exists
      const check = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='users'",
      );
      expect(check.rows?.length).toBe(1);
    });

    it("should create with timestamps", async () => {
      const result = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "events",
        timestamps: true,
      })) as {
        success: boolean;
        sql: string[];
      };

      expect(result.success).toBe(true);
      expect(result.sql[0]).toContain("created_at");
      expect(result.sql[0]).toContain("updated_at");
    });

    it("should create with indexes", async () => {
      const result = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "products",
        indexes: [
          { path: "$.name" },
          { path: "$.category", name: "idx_category" },
        ],
      })) as {
        success: boolean;
        indexCount: number;
        sql: string[];
      };

      expect(result.success).toBe(true);
      expect(result.indexCount).toBe(2);
      expect(result.sql.length).toBe(3); // CREATE TABLE + 2 indexes
    });

    it("should use custom column names", async () => {
      const result = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "custom",
        idColumn: "doc_id",
        dataColumn: "content",
      })) as {
        success: boolean;
        sql: string[];
      };

      expect(result.success).toBe(true);
      expect(result.sql[0]).toContain("doc_id");
      expect(result.sql[0]).toContain("content");
    });

    it("should reject invalid index paths", async () => {
      const result = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "bad",
        indexes: [{ path: "name" }],
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("JSON path must start with $");
    });

    it("should preserve active caller transactions using SAVEPOINT", async () => {
      await adapter.executeScript("BEGIN");
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (99, '{"inTx": true}')`,
      );

      const okRes = (await tools.get("sqlite_create_json_collection")?.({
        table: "tx_collection",
        index: [{ path: "$.type" }],
      })) as { success: boolean; indexCount: number };
      expect(okRes.success).toBe(true);
      expect(okRes.indexCount).toBe(1);

      await adapter.executeScript("COMMIT");

      const docCheck = await adapter.executeReadQuery(
        "SELECT id FROM documents WHERE id = 99",
      );
      expect(docCheck.rows?.length).toBe(1);
    });

    it("should handle dotted/quoted table names, index aliases, and reject case-insensitive column or index collisions", async () => {
      const dottedRes = (await tools.get("sqlite_create_json_collection")?.({
        tableName: '"dot.col_test"',
        idColumn: '"doc_id"',
        dataColumn: '"payload"',
        indexes: [{ path: "$.type" }],
      })) as {
        success: boolean;
        sql: string[];
        indexCount: number;
      };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.indexCount).toBe(1);
      expect(dottedRes.sql[0]).toContain('"doc_id"');
      expect(dottedRes.sql[1]).toContain('"idx_dot_col_test___type"');

      const colCollision = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "bad_col_collision",
        idColumn: "ID",
        dataColumn: "id",
      })) as { success: boolean; code: string };
      expect(colCollision.success).toBe(false);
      expect(colCollision.code).toBe("VALIDATION_ERROR");

      const tsCollision = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "bad_ts_collision",
        idColumn: "CREATED_AT",
        timestamps: true,
      })) as { success: boolean; code: string };
      expect(tsCollision.success).toBe(false);
      expect(tsCollision.code).toBe("VALIDATION_ERROR");

      const dupIdx = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "bad_idx_collision",
        indexes: [
          { path: "$.a", name: "idx_dup" },
          { path: "$.b", name: "IDX_DUP" },
        ],
      })) as { success: boolean; code: string };
      expect(dupIdx.success).toBe(false);
      expect(dupIdx.code).toBe("INDEX_CREATION_FAILED");

      const badBool = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "bad_bool_col",
        timestamps: "not_a_boolean",
      })) as { success: boolean; code: string };
      expect(badBool.success).toBe(false);
      expect(badBool.code).toBe("VALIDATION_ERROR");
    });

    it("should reject wildcard, negative array, and append index paths, and whitespace-only identifier segments", async () => {
      for (const badPath of ["$.items[*].name", "$.items[-1]", "$.items[#]"]) {
        const res = (await tools.get("sqlite_create_json_collection")?.({
          tableName: "bad_idx_path_col",
          indexes: [{ path: badPath }],
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_JSON_PATH");
      }

      for (const badTable of [".   ", "main.   ", '"   ".tbl']) {
        const res = (await tools.get("sqlite_create_json_collection")?.({
          tableName: badTable,
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
      }

      const directAliasIdxRejected = (await tools.get(
        "sqlite_create_json_collection",
      )?.({
        tableName: "direct_alias_idx_bad",
        paths: [{ jsonPath: "$.type", indexName: "idx_custom_type" }],
      })) as { success: boolean; code: string };
      expect(directAliasIdxRejected.success).toBe(false);
      expect(directAliasIdxRejected.code).toBe("VALIDATION_ERROR");

      const aliasIdxRes = (await codeModeTools.get(
        "sqlite_create_json_collection",
      )?.({
        tableName: "alias_idx_col",
        paths: [
          { jsonPath: "$.type", indexName: "idx_custom_type" },
          { field: '$."a[*]b"' },
        ],
      })) as { success: boolean; indexCount: number; sql: string[] };
      expect(aliasIdxRes.success).toBe(true);
      expect(aliasIdxRes.indexCount).toBe(2);
      expect(aliasIdxRes.sql[1]).toContain('"idx_custom_type"');
    });

    it("should avoid auto-index collisions across tables or reserved explicit names and support JSON/CSV index strings and Code Mode positional boolean strings", async () => {
      // 1. Cross-table sanitized auto-index name collision ("coll_edge_1" vs "coll-edge.1")
      const firstTbl = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "coll_edge_1",
        indexes: [{ path: "$.x" }],
      })) as { success: boolean; sql: string[] };
      expect(firstTbl.success).toBe(true);
      expect(firstTbl.sql[1]).toContain('"idx_coll_edge_1___x"');

      const secondTbl = (await tools.get("sqlite_create_json_collection")?.({
        tableName: '"coll-edge.1"',
        indexes: [{ path: "$.x" }],
      })) as { success: boolean; sql: string[] };
      expect(secondTbl.success).toBe(true);
      expect(secondTbl.sql[1]).toContain('"idx_coll_edge_1___x_1"');

      // 2. Auto-generated index name avoids colliding with a later explicit index name in the same call
      const reservedRes = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "coll_res",
        indexes: [
          { path: "$.x" },
          { path: "$.y", name: "idx_coll_res___x" },
        ],
      })) as { success: boolean; sql: string[] };
      expect(reservedRes.success).toBe(true);
      expect(reservedRes.sql[1]).toContain('"idx_coll_res___x_1"');
      expect(reservedRes.sql[2]).toContain('"idx_coll_res___x"');

      // 3. JSON-serialized array string and comma-separated string coercion for indexes (Code Mode only; Direct MCP rejects shorthands)
      const directJsonStrBad = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "coll_json_str_direct_bad",
        indexes: '["$.a", {"path": "$.b", "name": "idx_b_custom"}]',
      })) as { success: boolean; code: string };
      expect(directJsonStrBad.success).toBe(false);
      expect(directJsonStrBad.code).toBe("VALIDATION_ERROR");

      const jsonStrRes = (await codeModeTools.get("sqlite_create_json_collection")?.({
        tableName: "coll_json_str",
        indexes: '["$.a", {"path": "$.b", "name": "idx_b_custom"}]',
      })) as { success: boolean; indexCount: number; sql: string[] };
      expect(jsonStrRes.success).toBe(true);
      expect(jsonStrRes.indexCount).toBe(2);
      expect(jsonStrRes.sql[2]).toContain('"idx_b_custom"');

      const csvStrRes = (await codeModeTools.get("sqlite_create_json_collection")?.({
        tableName: "coll_csv_str",
        indexes: "$.alpha, $.beta",
      })) as { success: boolean; indexCount: number };
      expect(csvStrRes.success).toBe(true);
      expect(csvStrRes.indexCount).toBe(2);

      // 4. Code Mode positional string boolean ("false") for timestamps and JSON-serialized indexes
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const createCollFn = api.json["createJsonCollection"] as (
        ...args: unknown[]
      ) => Promise<{
        success: boolean;
        indexCount: number;
        sql: string[];
      }>;
      const cmRes = await createCollFn(
        "coll_cm_pos",
        "pk",
        "doc",
        "false",
        '["$.tag"]',
      );
      expect(cmRes.success).toBe(true);
      expect(cmRes.indexCount).toBe(1);
      expect(cmRes.sql[0]).not.toContain("created_at");

      // 5. collectionName, indexedPaths, and broken view TABLE_EXISTS
      const directContainerAliasBad = (await tools.get(
        "sqlite_create_json_collection",
      )?.({
        collectionName: ["coll_alias_direct_bad"],
        idColumn: ["doc_id"],
      })) as { success: boolean; code: string };
      expect(directContainerAliasBad.success).toBe(false);
      expect(directContainerAliasBad.code).toBe("VALIDATION_ERROR");

      const collAliasRes = (await codeModeTools.get(
        "sqlite_create_json_collection",
      )?.({
        collectionName: ["coll_alias_test"],
        idColumn: ["doc_id"],
        dataColumn: '["payload"]',
        indexedPaths: { column: "$.nested.key", name: "idx_nested_key" },
      })) as { success: boolean; indexCount: number; sql: string[] };
      expect(collAliasRes.success).toBe(true);
      expect(collAliasRes.indexCount).toBe(1);
      expect(collAliasRes.sql[1]).toContain('"idx_nested_key"');

      await adapter.executeWriteQuery("CREATE TABLE temp_src_v (id INT)");
      await adapter.executeWriteQuery(
        "CREATE VIEW broken_v AS SELECT * FROM temp_src_v",
      );
      await adapter.executeWriteQuery("DROP TABLE temp_src_v");
      const brokenViewRes = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "broken_v",
      })) as { success: boolean; code: string };
      expect(brokenViewRes.success).toBe(false);
      expect(brokenViewRes.code).toBe("TABLE_EXISTS");

      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (1, '{"a": 1}'), (2, '{"a": 2}'), (3, '{"a": 3}')`,
      );
      const directAnalyzeContainerBad = (await tools.get(
        "sqlite_json_analyze_schema",
      )?.({
        collectionName: ["documents"],
        field: "data",
      })) as { success: boolean; code: string };
      expect(directAnalyzeContainerBad.success).toBe(false);
      expect(directAnalyzeContainerBad.code).toBe("VALIDATION_ERROR");

      const analyzeAliasRes = (await codeModeTools.get(
        "sqlite_json_analyze_schema",
      )?.({
        collectionName: ["documents"],
        field: '["data"]',
        sampleSize: 2n,
      })) as { success: boolean; schema: { sampleSize: number } };
      expect(analyzeAliasRes.success).toBe(true);
      expect(analyzeAliasRes.schema.sampleSize).toBe(2);

      // 6. Dotted table with 2-part and 3-part qualified dotted column names
      const dottedQualRes = (await tools.get("sqlite_create_json_collection")?.({
        tableName: '"dot.tbl2"',
        idColumn: '"dot.tbl2"."id.col"',
        dataColumn: '"main"."dot.tbl2"."data.col"',
        timestamps: false,
      })) as { success: boolean; sql: string[] };
      expect(dottedQualRes.success).toBe(true);
      expect(dottedQualRes.sql[0]).toContain('"id.col"');
      expect(dottedQualRes.sql[0]).toContain('"data.col"');

      // 7. Attached database Code Mode schema-first positional args for createJsonCollection and analyzeSchema
      await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_mem;");
      try {
        const cmAuxColl = await createCollFn(
          "aux_mem",
          "coll_aux",
          "id",
          "payload",
          false,
          ["$.a"],
        );
        expect(cmAuxColl.success).toBe(true);
        await adapter.executeWriteQuery(
          `INSERT INTO aux_mem.coll_aux (id, payload) VALUES ('1', '{"a": "ok"}')`,
        );
        const analyzeFn = api.json["analyzeSchema"] as (
          ...args: unknown[]
        ) => Promise<{
          success: boolean;
          schema: { properties: Record<string, { type: string }> };
        }>;
        const cmAuxAnalyze = await analyzeFn(
          "aux_mem",
          "coll_aux",
          "payload",
          5,
        );
        expect(cmAuxAnalyze.success).toBe(true);
        expect(cmAuxAnalyze.schema.properties["a"]?.type).toBe("string");

        // 8. Attached database Code Mode 2-arg and 3-arg schema-first with trailing options object, numeric/bigint timestamps, and Set indexes
        const cmAuxColl2 = await createCollFn("aux_mem", {
          tableName: "coll_aux2",
          idColumn: "doc_id",
          dataColumn: "doc_body",
          timestamps: 0,
          indexes: new Set(["$.b"]),
        });
        expect(cmAuxColl2.success).toBe(true);
        expect(cmAuxColl2.indexCount).toBe(1);
        expect(cmAuxColl2.sql[0]).not.toContain("created_at");

        const cmAuxColl3 = await createCollFn(
          "aux_mem",
          "coll_aux3",
          {
            idColumn: "id3",
            dataColumn: "body3",
            timestamps: 1n,
          },
        );
        expect(cmAuxColl3.success).toBe(true);
        expect(cmAuxColl3.sql[0]).toContain("created_at");

        await adapter.executeWriteQuery(
          `INSERT INTO aux_mem.coll_aux2 (doc_id, doc_body) VALUES ('1', '{"b": 42}')`,
        );
        const cmAuxAnalyze2 = await analyzeFn("aux_mem", {
          table: "coll_aux2",
          column: "doc_body",
        });
        expect(cmAuxAnalyze2.success).toBe(true);
        expect(cmAuxAnalyze2.schema.properties["b"]?.type).toBe("number");

        const cmAuxAnalyze3 = await analyzeFn("aux_mem", "coll_aux2", {
          column: "doc_body",
          sampleSize: 5,
        });
        expect(cmAuxAnalyze3.success).toBe(true);
        expect(cmAuxAnalyze3.schema.properties["b"]?.type).toBe("number");

        // 9. Swapped (table, schema), (schema, "table.column"), ("table.column", schema), outer-quoted '"schema.table.column"', quoted boolean timestamps, whitespace-padded index paths, and reserved sqlite_ names
        const cmAnalyzeSchemaDot = await analyzeFn("main", "documents.data", 2);
        expect(cmAnalyzeSchemaDot.success).toBe(true);

        const cmAnalyzeSwappedDot = await analyzeFn("documents.data", "main");
        expect(cmAnalyzeSwappedDot.success).toBe(true);

        const cmAnalyzeSwapped3 = await analyzeFn("documents", "main", "data");
        expect(cmAnalyzeSwapped3.success).toBe(true);

        const cmAnalyzeSchemaColDot = await analyzeFn("main", {
          column: "documents.data",
          sampleSize: '"2"',
        });
        expect(cmAnalyzeSchemaColDot.success).toBe(true);

        const cmAnalyzeOuterQuoted = await analyzeFn(
          '"main.documents.data"',
          '"2"',
        );
        expect(cmAnalyzeOuterQuoted.success).toBe(true);

        const cmSwappedTempColl = await createCollFn(
          "swapped_temp_coll",
          "temp",
          '"false"',
          [
            "  $.padded_a  ",
            { path: '  $."key[*]name"[0]  ', name: "  idx_padded_b  " },
          ],
        );
        expect(cmSwappedTempColl.success).toBe(true);
        expect(cmSwappedTempColl.indexCount).toBe(2);
        expect(cmSwappedTempColl.sql[0]).toContain('"temp"."swapped_temp_coll"');
        expect(cmSwappedTempColl.sql[0]).not.toContain("created_at");
        expect(cmSwappedTempColl.sql[2]).toContain('"idx_padded_b"');

        const cmSwappedAuxColl = await createCollFn(
          "swapped_aux_coll",
          "aux_mem",
        );
        expect(cmSwappedAuxColl.success).toBe(true);
        expect(cmSwappedAuxColl.sql[0]).toContain(
          '"aux_mem"."swapped_aux_coll"',
        );

        const cmSingleIdxObjColl = await createCollFn(
          "coll_single_idx_obj",
          { path: "$.a", name: "idx_single_a" },
        );
        expect(cmSingleIdxObjColl.success).toBe(true);
        expect(cmSingleIdxObjColl.indexCount).toBe(1);
        expect(cmSingleIdxObjColl.sql[0]).toContain('"coll_single_idx_obj"');
        expect(cmSingleIdxObjColl.sql[1]).toContain('"idx_single_a"');

        const cmSwappedAuxOpts = await createCollFn(
          "coll_swapped_opts",
          "aux_mem",
          { idColumn: "cid", timestamps: 0n },
        );
        expect(cmSwappedAuxOpts.success).toBe(true);
        expect(cmSwappedAuxOpts.sql[0]).toContain('"aux_mem"."coll_swapped_opts"');
        expect(cmSwappedAuxOpts.sql[0]).toContain('"cid"');

        const cmSwappedAux6Arg = await createCollFn(
          "my.dotted.aux_coll",
          "aux_mem",
          "cid",
          "cdata",
          false,
          ["$.a"],
        );
        expect(cmSwappedAux6Arg.success).toBe(true);
        expect(cmSwappedAux6Arg.sql[0]).toContain(
          '"aux_mem"."my.dotted.aux_coll"',
        );

        await adapter.executeWriteQuery(
          `INSERT INTO aux_mem."my.dotted.aux_coll" (cid, cdata) VALUES ('1', '{"a": 123}')`,
        );
        const cmSwappedDottedAnalyze3 = await analyzeFn(
          "my.dotted.aux_coll",
          "aux_mem",
          "cdata",
        );
        expect(cmSwappedDottedAnalyze3.success).toBe(true);
        expect(cmSwappedDottedAnalyze3.schema.properties["a"]?.type).toBe(
          "number",
        );

        const cmSwappedDottedAnalyze4 = await analyzeFn(
          "my.dotted.aux_coll",
          "aux_mem",
          "cdata",
          5,
        );
        expect(cmSwappedDottedAnalyze4.success).toBe(true);
        expect(cmSwappedDottedAnalyze4.schema.properties["a"]?.type).toBe(
          "number",
        );

        const cmSwappedDottedAnalyzeOpts = await analyzeFn(
          "my.dotted.aux_coll",
          "aux_mem",
          { column: "cdata", sampleSize: 5 },
        );
        expect(cmSwappedDottedAnalyzeOpts.success).toBe(true);
        expect(cmSwappedDottedAnalyzeOpts.schema.properties["a"]?.type).toBe(
          "number",
        );

        const reservedTblRes = (await tools.get(
          "sqlite_create_json_collection",
        )?.({
          tableName: "sqlite_reserved_coll",
        })) as { success: boolean; code: string };
        expect(reservedTblRes.success).toBe(false);
        expect(reservedTblRes.code).toBe("VALIDATION_ERROR");

        const reservedIdxRes = (await tools.get(
          "sqlite_create_json_collection",
        )?.({
          tableName: "valid_coll_for_res_idx",
          indexes: [{ path: "$.a", name: "sqlite_reserved_idx" }],
        })) as { success: boolean; code: string };
        expect(reservedIdxRes.success).toBe(false);
        expect(reservedIdxRes.code).toBe("VALIDATION_ERROR");

        // 10. Attached-DB schema-first with table named "data" or "created_at", and explicit nonexistent schema rejection
        const cmAuxDataTbl = await createCollFn("aux_mem", "data");
        expect(cmAuxDataTbl.success).toBe(true);
        expect(cmAuxDataTbl.sql[0]).toContain('"aux_mem"."data"');

        const cmAuxCreatedAtTbl = await createCollFn("aux_mem", "created_at");
        expect(cmAuxCreatedAtTbl.success).toBe(true);
        expect(cmAuxCreatedAtTbl.sql[0]).toContain('"aux_mem"."created_at"');

        const badExplicitSchemaRes = (await tools.get(
          "sqlite_create_json_collection",
        )?.({
          schema: "nonexistent_schema_xyz",
          tableName: "some_coll",
        })) as { success: boolean; code: string };
        expect(badExplicitSchemaRes.success).toBe(false);
        expect(badExplicitSchemaRes.code).toBe("DATABASE_NOT_FOUND");
      } finally {
        await adapter.executeScript("DETACH DATABASE aux_mem;");
      }
    });
  });
});
