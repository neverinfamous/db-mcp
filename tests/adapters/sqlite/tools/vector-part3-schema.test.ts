/**
 * Vector Part 3 (sqlite_vector_get & sqlite_vector_delete)
 * Dual-Schema MCP Registration, Strict Rejection, Domain Edge Cases & Code Mode Regression Suite
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import {
  VectorDeleteSchema,
  VectorDeleteValidationSchema,
  VectorDeleteDirectValidationSchema,
  VectorGetSchema,
  VectorGetValidationSchema,
  VectorGetDirectValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/vector.js";
import type { RequestContext, ToolDefinition } from "../../../../src/types/index.js";

function assertNoUndefinedValues(value: unknown, path = "root"): void {
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      assertNoUndefinedValues(item, `${path}[${idx}]`);
    });
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, val] of Object.entries(value)) {
      if (val === undefined) {
        throw new Error(`Unexpected undefined value at ${path}.${key}`);
      }
      assertNoUndefinedValues(val, `${path}.${key}`);
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value));
  }
  return {};
}

class CustomBox {
  table = "docs_part3";
  id = 1;
}

describe("Vector Part 3 Dual Schema, Strict Validation & Domain Audit", () => {
  let adapter: NativeSqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;

  async function callMcp(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    isError: boolean;
    parsed: Record<string, unknown>;
  }> {
    const res = await client.callTool({ name, arguments: args });
    if (
      res.structuredContent !== undefined &&
      res.structuredContent !== null &&
      typeof res.structuredContent === "object"
    ) {
      return {
        isError: res.isError === true,
        parsed: asRecord(res.structuredContent),
      };
    }
    const first = res.content[0];
    const text =
      first !== undefined && "text" in first && typeof first.text === "string"
        ? first.text
        : "{}";
    return {
      isError: res.isError === true,
      parsed: asRecord(JSON.parse(text)),
    };
  }

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    directTools = new Map();
    const ctx: RequestContext = {
      scopes: ["read", "write", "admin"],
      timestamp: new Date(),
      requestId: "vector-part3-test",
    };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p: unknown) => def.handler(p, ctx));
    }

    mcpServer = new McpServer({ name: "test-vector-part3", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "vector,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["vector"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
    clearToolScopes();
  });

  it("exposes pure ZodObject .strict() schemas with documented aliases and no required array in tools/list", async () => {
    expect(VectorGetSchema._zod.def.type).toBe("object");
    expect(VectorDeleteSchema._zod.def.type).toBe("object");

    const listed = await client.listTools();
    const getTool = listed.tools.find((t) => t.name === "sqlite_vector_get");
    const deleteTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_delete",
    );

    expect(getTool).toBeDefined();
    expect(deleteTool).toBeDefined();

    for (const tool of [getTool, deleteTool]) {
      expect(tool?.inputSchema.type).toBe("object");
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      assertNoUndefinedValues(tool?.inputSchema);
      const props = tool?.inputSchema.properties ?? {};
      expect(Object.keys(props).length).toBeGreaterThan(0);
      for (const [propName, propSchema] of Object.entries(props)) {
        const desc =
          typeof propSchema === "object" &&
          propSchema !== null &&
          "description" in propSchema
            ? propSchema.description
            : undefined;
        expect(
          typeof desc === "string" && desc.trim().length > 0,
          `Missing description for property '${propName}' on '${tool?.name}'`,
        ).toBe(true);
      }
    }

    const getProps = Object.keys(getTool?.inputSchema.properties ?? {});
    expect(getProps).toHaveLength(39);
    expect(getProps).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "schema",
        "database",
        "db",
        "alias",
        "idColumn",
        "pk",
        "vectorColumn",
        "vecCol",
        "embeddingCol",
        "id",
        "ids",
        "rowId",
        "vectorId",
      ]),
    );

    const deleteProps = Object.keys(deleteTool?.inputSchema.properties ?? {});
    expect(deleteProps).toHaveLength(27);
    expect(deleteProps).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "schema",
        "database",
        "db",
        "alias",
        "idColumn",
        "pk",
        "ids",
        "id",
        "rowId",
        "vectorIds",
        "values",
      ]),
    );
  });

  it("executes canonical, alias, and null-optional calls over McpServer and rejects unknown or conflicting keys", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE custom_part3 (doc_id TEXT PRIMARY KEY, emb TEXT NOT NULL, label TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO custom_part3 (doc_id, emb, label) VALUES ('doc_a', '[1, 0, 0]', 'alpha'), ('doc_b', '[0, 1, 0]', 'beta'), ('doc_c', '[0, 0, 1]', 'gamma')",
    );

    const aliasGet = await callMcp("sqlite_vector_get", {
      tableName: "custom_part3",
      schema: "main",
      id_col: "doc_id",
      vecCol: "emb",
      rowId: "doc_a",
    });
    expect(aliasGet.isError).toBe(false);
    expect(aliasGet.parsed["success"]).toBe(true);
    expect(aliasGet.parsed["id"]).toBe("doc_a");
    expect(aliasGet.parsed["vector"]).toEqual([1, 0, 0]);
    expect(aliasGet.parsed["metadata"]).toEqual({
      doc_id: "doc_a",
      label: "alpha",
    });

    await adapter.executeWriteQuery(
      "CREATE TABLE std_part3 (id INTEGER PRIMARY KEY, vector TEXT NOT NULL, note TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO std_part3 (id, vector, note) VALUES (1, '[0.25, 0.75]', 'one'), (2, '[0.75, 0.25]', 'two')",
    );

    const nullOptionalGet = await callMcp("sqlite_vector_get", {
      table: "std_part3",
      schema: null,
      idColumn: null,
      vectorColumn: null,
      ids: [1],
    });
    expect(nullOptionalGet.isError).toBe(false);
    expect(nullOptionalGet.parsed["id"]).toBe(1);
    expect(nullOptionalGet.parsed["vector"]).toEqual([0.25, 0.75]);

    const aliasDelete = await callMcp("sqlite_vector_delete", {
      tbl: "custom_part3",
      database: "main",
      pk: "doc_id",
      values: ["doc_b", "doc_b", "missing_doc"],
    });
    expect(aliasDelete.isError).toBe(false);
    expect(aliasDelete.parsed).toEqual({ success: true, deleted: 1 });

    const nullOptionalDelete = await callMcp("sqlite_vector_delete", {
      table: "std_part3",
      alias: null,
      idColumn: null,
      id: 2,
    });
    expect(nullOptionalDelete.isError).toBe(false);
    expect(nullOptionalDelete.parsed).toEqual({ success: true, deleted: 1 });

    // Unknown extra keys rejected at MCP layer
    for (const [tool, payload] of [
      ["sqlite_vector_get", { table: "std_part3", id: 1, extraKey: 123 }],
      [
        "sqlite_vector_delete",
        { table: "std_part3", ids: [1], unknownFlag: true },
      ],
    ] as const) {
      const badExtra = await callMcp(tool, payload);
      expect(badExtra.isError).toBe(true);
      expect(badExtra.parsed["code"]).toBe("VALIDATION_ERROR");
    }

    // Conflicting alias + canonical keys rejected cleanly
    const conflictingGet = await callMcp("sqlite_vector_get", {
      table: "std_part3",
      id: 1,
      rowId: 2,
    });
    expect(conflictingGet.parsed["success"]).toBe(false);
    expect(conflictingGet.parsed["code"]).toBe("VALIDATION_ERROR");

    const conflictingDelete = await callMcp("sqlite_vector_delete", {
      table: "std_part3",
      ids: [1],
      values: [2],
    });
    expect(conflictingDelete.parsed["success"]).toBe(false);
    expect(conflictingDelete.parsed["code"]).toBe("VALIDATION_ERROR");
  });

  it("rejects non-plain JS objects, dirty containers, Symbol/__proto__ keys, and disallowed TypedArrays while preserving binary ID coercion", async () => {
    const dirtyArr: unknown[] = ["t", 1];
    Reflect.set(dirtyArr, "extra", true);
    const dirtySet = new Set(["a"]);
    Reflect.set(dirtySet, "tag", "dirty");
    const dirtyMap = new Map<string, unknown>([
      ["table", "t"],
      ["id", 1],
    ]);
    Reflect.set(dirtyMap, "tag", "dirty");
    const protoPropObj: Record<string, unknown> = { table: "t", id: 1 };
    Object.defineProperty(protoPropObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    const invalidInputs: unknown[] = [
      new Date(),
      /abc/i,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
      new DataView(new ArrayBuffer(4)),
      dirtyArr,
      dirtySet,
      dirtyMap,
      { table: "t", id: 1, [Symbol("bad")]: 1 },
      protoPropObj,
      '{"table":"t","id":1,"__proto__":{"x":1}}',
      { table: new Uint8Array([1, 2]), id: 1 },
      { table: "t", schema: new Int32Array([1]), id: 1 },
      { table: "t", idColumn: new Uint8Array([1]), id: 1 },
      { table: "t", vectorColumn: new ArrayBuffer(4), id: 1 },
      { table: "t", id: new Date() },
      { table: "t", id: new CustomBox() },
    ];

    for (const payload of invalidInputs) {
      expect(VectorGetValidationSchema.safeParse(payload).success).toBe(false);
    }

    for (const payload of [
      new Date(),
      /abc/,
      new Uint8Array([1]),
      dirtyMap,
      { table: new Int32Array([1]), ids: [1] },
      { table: "t", idColumn: new Uint8Array([2]), ids: [1] },
      { table: "t", schema: new ArrayBuffer(4), ids: [1] },
      { table: "t", ids: [1], [Symbol("s")]: 1 },
      '{"table":"t","ids":[1],"__proto__":{}}',
    ]) {
      expect(VectorDeleteValidationSchema.safeParse(payload).success).toBe(
        false,
      );
    }

    // Direct handler calls also reject invalid inputs cleanly with VALIDATION_ERROR
    const getHandler = directTools.get("sqlite_vector_get");
    const delHandler = directTools.get("sqlite_vector_delete");
    expect(getHandler).toBeDefined();
    expect(delHandler).toBeDefined();
    if (getHandler && delHandler) {
      const gErr = asRecord(await getHandler(new Date()));
      expect(gErr["code"]).toBe("VALIDATION_ERROR");
      const dErr = asRecord(
        await delHandler({ table: new Uint8Array([1]), ids: [1] }),
      );
      expect(dErr["code"]).toBe("VALIDATION_ERROR");
    }

    // Preserved intentional TypedArray / Buffer / Set coercion on ID fields
    expect(
      VectorGetValidationSchema.parse({ table: "t", id: new Uint8Array([9]) })
        .id,
    ).toBe(9);
    expect(
      VectorGetValidationSchema.parse({ table: "t", id: new Int32Array([10]) })
        .id,
    ).toBe(10);
    expect(
      VectorGetValidationSchema.parse({
        table: "t",
        id: new Set(["doc_a"]),
      }).id,
    ).toBe("doc_a");
    expect(
      VectorDeleteValidationSchema.parse({
        table: "t",
        ids: new Int32Array([1, 2]),
      }).ids,
    ).toEqual([1, 2]);
    expect(
      VectorDeleteValidationSchema.parse({
        table: "t",
        values: new Uint8Array([3, 4]),
      }).ids,
    ).toEqual([3, 4]);
    expect(
      VectorDeleteValidationSchema.parse({
        table: "t",
        ids: new Set(["a", "b"]),
      }).ids,
    ).toEqual(["a", "b"]);
  });

  it("returns DATABASE_NOT_FOUND for explicit nonexistent schemas across MCP and Code Mode forms", async () => {
    const getHandler = directTools.get("sqlite_vector_get");
    const delHandler = directTools.get("sqlite_vector_delete");
    expect(getHandler).toBeDefined();
    expect(delHandler).toBeDefined();

    for (const schemaKey of ["schema", "database", "db", "alias"] as const) {
      const mcpGet = await callMcp("sqlite_vector_get", {
        table: "any_tbl",
        [schemaKey]: "missing_db",
        id: 1,
      });
      expect(mcpGet.parsed["success"]).toBe(false);
      expect(mcpGet.parsed["code"]).toBe("DATABASE_NOT_FOUND");

      const mcpDel = await callMcp("sqlite_vector_delete", {
        table: "any_tbl",
        [schemaKey]: "missing_db",
        ids: [1],
      });
      expect(mcpDel.parsed["success"]).toBe(false);
      expect(mcpDel.parsed["code"]).toBe("DATABASE_NOT_FOUND");
    }

    const emptyDelMissingDb = await callMcp("sqlite_vector_delete", {
      table: "any_tbl",
      schema: "missing_db",
      ids: [],
    });
    expect(emptyDelMissingDb.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    // Wrapped tuple / Map / JSON string are rejected with VALIDATION_ERROR in Direct MCP
    // and unwrapped to report DATABASE_NOT_FOUND in Code Mode
    const cmBadDbApi = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );
    if (getHandler && delHandler) {
      for (const variant of [
        [{ table: "any_tbl", schema: "missing_db", id: 1 }],
        new Map<string, unknown>([
          ["table", "any_tbl"],
          ["db", "missing_db"],
          ["id", 1],
        ]),
        JSON.stringify({ table: "any_tbl", database: "missing_db", id: 1 }),
      ]) {
        expect(asRecord(await getHandler(variant))["code"]).toBe(
          "VALIDATION_ERROR",
        );
        expect(
          asRecord(await cmBadDbApi.vector.get(variant))["code"],
        ).toBe("DATABASE_NOT_FOUND");
      }

      for (const variant of [
        [{ table: "any_tbl", schema: "missing_db", ids: [1] }],
        new Map<string, unknown>([
          ["table", "any_tbl"],
          ["alias", "missing_db"],
          ["ids", [1]],
        ]),
        JSON.stringify({ table: "any_tbl", schema: "missing_db", ids: [1] }),
      ]) {
        expect(asRecord(await delHandler(variant))["code"]).toBe(
          "VALIDATION_ERROR",
        );
        expect(
          asRecord(await cmBadDbApi.vector.delete(variant))["code"],
        ).toBe("DATABASE_NOT_FOUND");
      }
    }

    // Real non-main schema ('temp') succeeds for both get and delete
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE aux_items (id INTEGER PRIMARY KEY, vector TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.aux_items (id, vector) VALUES (5, '[0.1, 0.9]')",
    );

    const auxGet = await callMcp("sqlite_vector_get", {
      table: "aux_items",
      schema: "temp",
      id: 5,
    });
    expect(auxGet.isError).toBe(false);
    expect(auxGet.parsed["vector"]).toEqual([0.1, 0.9]);

    const auxDel = await callMcp("sqlite_vector_delete", {
      table: "aux_items",
      db: "temp",
      ids: [5],
    });
    expect(auxDel.isError).toBe(false);
    expect(auxDel.parsed).toEqual({ success: true, deleted: 1 });
  });

  it("handles get & delete domain edge cases and Code Mode calls", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE domain_part3 (id INTEGER PRIMARY KEY, vector TEXT NOT NULL, label TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO domain_part3 (id, vector, label) VALUES (1, '[1, 0, 0]', 'first'), (2, '[0, 1, 0]', 'second'), (9007199254740993, '[0, 0, 1]', 'big64')",
    );

    const notFound = await callMcp("sqlite_vector_get", {
      table: "domain_part3",
      id: 9999,
    });
    expect(notFound.parsed["success"]).toBe(false);
    expect(notFound.parsed["code"]).toBe("VECTOR_NOT_FOUND");

    const missingTbl = await callMcp("sqlite_vector_get", {
      table: "nonexistent_tbl",
      id: 1,
    });
    expect(missingTbl.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const badVecCol = await callMcp("sqlite_vector_get", {
      table: "domain_part3",
      vectorColumn: "no_such_vec",
      id: 1,
    });
    expect(badVecCol.parsed["code"]).toBe("VALIDATION_ERROR");

    const badIdCol = await callMcp("sqlite_vector_get", {
      table: "domain_part3",
      idColumn: "no_such_id",
      id: 1,
    });
    expect(badIdCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    const sameCol = await callMcp("sqlite_vector_get", {
      table: "domain_part3",
      idColumn: "vector",
      vectorColumn: "vector",
      id: 1,
    });
    expect(sameCol.parsed["code"]).toBe("INVALID_IDENTIFIER");

    const rowidGet = await callMcp("sqlite_vector_get", {
      table: "domain_part3",
      idColumn: "rowid",
      id: 2,
    });
    expect(rowidGet.isError).toBe(false);
    expect(rowidGet.parsed["vector"]).toEqual([0, 1, 0]);

    const unsafeIntGet = await callMcp("sqlite_vector_get", {
      table: "domain_part3",
      id: "9007199254740993",
    });
    expect(unsafeIntGet.isError).toBe(false);
    expect(unsafeIntGet.parsed["vector"]).toEqual([0, 0, 1]);

    // Non-finite numeric id rejected cleanly
    const getHandler = directTools.get("sqlite_vector_get");
    if (getHandler) {
      expect(
        asRecord(await getHandler({ table: "domain_part3", id: Infinity }))[
          "code"
        ],
      ).toBe("VALIDATION_ERROR");
    }

    // Delete edge cases
    const emptyDelete = await callMcp("sqlite_vector_delete", {
      table: "domain_part3",
      ids: [],
    });
    expect(emptyDelete.parsed).toEqual({ success: true, deleted: 0 });

    const badDeleteCol = await callMcp("sqlite_vector_delete", {
      table: "domain_part3",
      idColumn: "missing_pk",
      ids: [1],
    });
    expect(badDeleteCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    const mixedDelete = await callMcp("sqlite_vector_delete", {
      table: "domain_part3",
      ids: ["9007199254740993", 99999],
    });
    expect(mixedDelete.parsed).toEqual({ success: true, deleted: 1 });

    // Code Mode integration
    const api = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );
    const cmGet = asRecord(await api.vector.get("domain_part3", 1));
    expect(cmGet["success"]).toBe(true);
    expect(cmGet["vector"]).toEqual([1, 0, 0]);

    const cmGetTuple = asRecord(await api.vector.get(["domain_part3", 2]));
    expect(cmGetTuple["success"]).toBe(true);
    expect(cmGetTuple["vector"]).toEqual([0, 1, 0]);

    const cmGetMap = asRecord(
      await api.vector.get(
        new Map<string, unknown>([
          ["table", "domain_part3"],
          ["id", 1],
        ]),
      ),
    );
    expect(cmGetMap["success"]).toBe(true);

    const cmDelete = asRecord(await api.vector.delete("domain_part3", [2, 888]));
    expect(cmDelete).toEqual({ success: true, deleted: 1 });

    const cmDeleteSingle = asRecord(
      await api.vector.delete({ table: "domain_part3", values: "1" }),
    );
    expect(cmDeleteSingle).toEqual({ success: true, deleted: 1 });
  });

  it("does not misinterpret literal IDs colliding with column or schema names in direct MCP get/delete or Code Mode array IDs", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE collision_part3 (id TEXT PRIMARY KEY, vector TEXT NOT NULL, tag TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO collision_part3 (id, vector, tag) VALUES ('tag', '[1, 0]', 'alpha'), ('main', '[0, 1]', 'beta'), ('doc_a', '[1, 1]', 'gamma'), ('doc_b', '[0.5, 0.5]', 'delta'), ('doc_c', '[0.2, 0.8]', 'epsilon'), ('survivor', '[0.9, 0.1]', 'keep_me')",
    );

    // Direct MCP get with missing vectorColumn / idColumn when id matches a column name ('tag')
    const missingVecCol = await callMcp("sqlite_vector_get", {
      table: "collision_part3",
      vectorColumn: "missing_vec",
      id: "tag",
    });
    expect(missingVecCol.parsed["success"]).toBe(false);
    expect(missingVecCol.parsed["code"]).toBe("VALIDATION_ERROR");

    const missingIdCol = await callMcp("sqlite_vector_get", {
      table: "collision_part3",
      idColumn: "missing_id",
      id: "tag",
    });
    expect(missingIdCol.parsed["success"]).toBe(false);
    expect(missingIdCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    // Direct MCP delete where leading/trailing/schema-named IDs match column or database names
    const delColNameFirst = await callMcp("sqlite_vector_delete", {
      table: "collision_part3",
      ids: ["tag", "doc_a"],
    });
    expect(delColNameFirst.isError).toBe(false);
    expect(delColNameFirst.parsed).toEqual({ success: true, deleted: 2 });

    const delSchemaNameFirst = await callMcp("sqlite_vector_delete", {
      table: "collision_part3",
      ids: ["main", "doc_b"],
    });
    expect(delSchemaNameFirst.isError).toBe(false);
    expect(delSchemaNameFirst.parsed).toEqual({ success: true, deleted: 2 });

    // Non-matching IDs starting with a column name must NOT fall back to deleting by that column
    const delNoFalseFallback = await callMcp("sqlite_vector_delete", {
      table: "collision_part3",
      ids: ["tag", "keep_me"],
    });
    expect(delNoFalseFallback.isError).toBe(false);
    expect(delNoFalseFallback.parsed).toEqual({ success: true, deleted: 0 });

    const survivorCheck = await callMcp("sqlite_vector_get", {
      table: "collision_part3",
      id: "survivor",
    });
    expect(survivorCheck.isError).toBe(false);
    expect(survivorCheck.parsed["id"]).toBe("survivor");

    // Trailing column-name ID in 2-element direct delete
    await adapter.executeWriteQuery(
      "INSERT INTO collision_part3 (id, vector, tag) VALUES ('tag', '[1, 0]', 'alpha')",
    );
    const delColNameLast = await callMcp("sqlite_vector_delete", {
      table: "collision_part3",
      ids: ["doc_c", "tag"],
    });
    expect(delColNameLast.isError).toBe(false);
    expect(delColNameLast.parsed).toEqual({ success: true, deleted: 2 });

    // Code Mode explicit arrays with schema/column-name IDs
    await adapter.executeWriteQuery(
      "INSERT INTO collision_part3 (id, vector, tag) VALUES ('tag', '[1, 0]', 'alpha'), ('main', '[0, 1]', 'beta'), ('doc_a', '[1, 1]', 'gamma')",
    );
    const api = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );
    const cmDelCol = asRecord(
      await api.vector.delete("collision_part3", ["tag", "doc_a"]),
    );
    expect(cmDelCol).toEqual({ success: true, deleted: 2 });

    const cmDelMain = asRecord(
      await api.vector.delete("collision_part3", ["main", "survivor"]),
    );
    expect(cmDelMain).toEqual({ success: true, deleted: 2 });
  });

  it("gates Code Mode swapping, JSON-in-table, and omitted-table heuristics behind isCodeMode while validating Direct MCP literally", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE strict_part3_vecs (doc_id INTEGER PRIMARY KEY, emb TEXT NOT NULL, note TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO strict_part3_vecs (doc_id, emb, note) VALUES (1, '[1, 0, 0]', 'one'), (2, '[0, 1, 0]', 'two'), (3, '[0, 0, 1]', 'three')",
    );

    // Direct schemas reject omitted table with dotted idColumn/vectorColumn
    expect(
      VectorGetDirectValidationSchema.safeParse({
        vectorColumn: "strict_part3_vecs.emb",
        id: 1,
      }).success,
    ).toBe(false);
    expect(
      VectorDeleteDirectValidationSchema.safeParse({
        idColumn: "strict_part3_vecs.doc_id",
        ids: [1],
      }).success,
    ).toBe(false);

    // Direct MCP sqlite_vector_get: swapped schema/table, dotted swapped table, JSON-in-table, omitted table, swapped target/columns
    const directGetSwappedSchema = await callMcp("sqlite_vector_get", {
      table: "main",
      schema: "strict_part3_vecs",
      idColumn: "doc_id",
      vectorColumn: "emb",
      id: 1,
    });
    expect(directGetSwappedSchema.parsed["success"]).toBe(false);
    expect(directGetSwappedSchema.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const directGetDottedSwapped = await callMcp("sqlite_vector_get", {
      table: "strict_part3_vecs.main",
      idColumn: "doc_id",
      vectorColumn: "emb",
      id: 1,
    });
    expect(directGetDottedSwapped.parsed["success"]).toBe(false);
    expect(directGetDottedSwapped.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directGetJsonInTable = await callMcp("sqlite_vector_get", {
      table: '{"table":"strict_part3_vecs","idColumn":"doc_id","vectorColumn":"emb"}',
      id: 1,
    });
    expect(directGetJsonInTable.parsed["success"]).toBe(false);
    expect(directGetJsonInTable.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directGetJsonInTableWithSchema = await callMcp("sqlite_vector_get", {
      table: '{"table":"strict_part3_vecs","schema":"missing_db"}',
      id: 1,
    });
    expect(directGetJsonInTableWithSchema.parsed["success"]).toBe(false);
    expect(directGetJsonInTableWithSchema.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directGetOmittedTable = await callMcp("sqlite_vector_get", {
      vectorColumn: "strict_part3_vecs.emb",
      idColumn: "doc_id",
      id: 1,
    });
    expect(directGetOmittedTable.parsed["success"]).toBe(false);
    expect(directGetOmittedTable.parsed["code"]).toBe("VALIDATION_ERROR");

    const directGetSwappedTarget = await callMcp("sqlite_vector_get", {
      table: "main",
      idColumn: "strict_part3_vecs",
      vectorColumn: "emb",
      id: 1,
    });
    expect(directGetSwappedTarget.parsed["success"]).toBe(false);
    expect(directGetSwappedTarget.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directGetSwappedCols = await callMcp("sqlite_vector_get", {
      table: "strict_part3_vecs",
      idColumn: "emb",
      vectorColumn: "doc_id",
      id: 1,
    });
    expect(directGetSwappedCols.parsed["success"]).toBe(false);
    expect(directGetSwappedCols.parsed["code"]).toBe("VECTOR_NOT_FOUND");

    // Direct MCP sqlite_vector_delete: swapped schema/table, dotted swapped table, JSON-in-table, omitted table, swapped target
    const directDelSwappedSchema = await callMcp("sqlite_vector_delete", {
      table: "main",
      schema: "strict_part3_vecs",
      idColumn: "doc_id",
      ids: [1],
    });
    expect(directDelSwappedSchema.parsed["success"]).toBe(false);
    expect(directDelSwappedSchema.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const directDelDottedSwapped = await callMcp("sqlite_vector_delete", {
      table: "strict_part3_vecs.main",
      idColumn: "doc_id",
      ids: [1],
    });
    expect(directDelDottedSwapped.parsed["success"]).toBe(false);
    expect(directDelDottedSwapped.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directDelJsonInTable = await callMcp("sqlite_vector_delete", {
      table: '{"table":"strict_part3_vecs","idColumn":"doc_id"}',
      ids: [1],
    });
    expect(directDelJsonInTable.parsed["success"]).toBe(false);
    expect(directDelJsonInTable.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directDelJsonInTableWithSchema = await callMcp("sqlite_vector_delete", {
      table: '{"table":"strict_part3_vecs","schema":"missing_db"}',
      ids: [1],
    });
    expect(directDelJsonInTableWithSchema.parsed["success"]).toBe(false);
    expect(directDelJsonInTableWithSchema.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directDelOmittedTable = await callMcp("sqlite_vector_delete", {
      idColumn: "strict_part3_vecs.doc_id",
      ids: [1],
    });
    expect(directDelOmittedTable.parsed["success"]).toBe(false);
    expect(directDelOmittedTable.parsed["code"]).toBe("VALIDATION_ERROR");

    const directDelSwappedTarget = await callMcp("sqlite_vector_delete", {
      table: "main",
      idColumn: "strict_part3_vecs",
      ids: [1],
    });
    expect(directDelSwappedTarget.parsed["success"]).toBe(false);
    expect(directDelSwappedTarget.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directDelSwappedEmpty = await callMcp("sqlite_vector_delete", {
      table: "main",
      idColumn: "strict_part3_vecs",
      ids: [],
    });
    expect(directDelSwappedEmpty.parsed["success"]).toBe(false);
    expect(directDelSwappedEmpty.parsed["code"]).toBe("TABLE_NOT_FOUND");

    // Code Mode: swapped/omitted-table/swapped-column heuristics remain active when isCodeMode === true
    const api = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );

    const cmGetSwappedCols = asRecord(
      await api.vector.get({
        table: "strict_part3_vecs",
        idColumn: "emb",
        vectorColumn: "doc_id",
        id: 1,
      }),
    );
    expect(cmGetSwappedCols["success"]).toBe(true);
    expect(cmGetSwappedCols["vector"]).toEqual([1, 0, 0]);

    const cmGetOmittedTable = asRecord(
      await api.vector.get({
        vectorColumn: "strict_part3_vecs.emb",
        idColumn: "doc_id",
        id: 2,
      }),
    );
    expect(cmGetOmittedTable["success"]).toBe(true);
    expect(cmGetOmittedTable["vector"]).toEqual([0, 1, 0]);

    const cmGetSwappedTarget = asRecord(
      await api.vector.get({
        table: "strict_part3_vecs.main",
        idColumn: "doc_id",
        vectorColumn: "emb",
        id: 3,
      }),
    );
    expect(cmGetSwappedTarget["success"]).toBe(true);
    expect(cmGetSwappedTarget["vector"]).toEqual([0, 0, 1]);

    const cmDelOmittedTable = asRecord(
      await api.vector.delete({
        idColumn: "strict_part3_vecs.doc_id",
        ids: [2],
      }),
    );
    expect(cmDelOmittedTable).toEqual({ success: true, deleted: 1 });

    const cmDelSwappedTarget = asRecord(
      await api.vector.delete({
        table: "strict_part3_vecs.main",
        idColumn: "doc_id",
        ids: [3],
      }),
    );
    expect(cmDelSwappedTarget).toEqual({ success: true, deleted: 1 });
  });

  it("never leaks 'received symbol' on sentinel rejections and rejects cycles, sparse arrays, own constructor/prototype keys, and blank canonical overrides", async () => {
    const cyclicGet: Record<string, unknown> = { table: "tbl", id: 1 };
    cyclicGet["self"] = cyclicGet;
    const cyclicDelete: Record<string, unknown> = { table: "tbl", ids: [1] };
    cyclicDelete["self"] = cyclicDelete;

    const sparseIds: unknown[] = [];
    sparseIds[0] = 1;
    sparseIds[2] = 3;

    const ctorGet = Object.defineProperty(
      { table: "tbl", id: 1 },
      "constructor",
      { value: "evil", enumerable: true },
    );
    const protoGet = Object.defineProperty(
      { table: "tbl", id: 1 },
      "prototype",
      { value: "evil", enumerable: true },
    );
    const ctorDelete = Object.defineProperty(
      { table: "tbl", ids: [1] },
      "constructor",
      { value: "evil", enumerable: true },
    );
    const protoDelete = Object.defineProperty(
      { table: "tbl", ids: [1] },
      "prototype",
      { value: "evil", enumerable: true },
    );

    const getBadPayloads: unknown[] = [
      new Date(),
      cyclicGet,
      ctorGet,
      protoGet,
      { table: "tbl", ids: sparseIds },
      { table: "", tableName: "fallback_tbl", id: 1 },
      { table: "   ", tableName: "fallback_tbl", id: 1 },
      { table: "tbl", id: "", rowId: 1 },
      { table: "tbl", id: "   ", vectorId: 1 },
      { table: "tbl", id: 1, [Symbol("bad")]: true },
    ];

    for (const schema of [
      VectorGetValidationSchema,
      VectorGetDirectValidationSchema,
    ]) {
      for (const payload of getBadPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg.toLowerCase()).not.toContain("received symbol");
        }
      }
    }

    const deleteBadPayloads: unknown[] = [
      new Date(),
      cyclicDelete,
      ctorDelete,
      protoDelete,
      { table: "tbl", ids: sparseIds },
      { table: "", tableName: "fallback_tbl", ids: [1] },
      { table: "   ", tableName: "fallback_tbl", ids: [1] },
      { table: "tbl", ids: "", id: [1] },
      { table: "tbl", ids: "   ", values: [1] },
      { table: "tbl", ids: [1], [Symbol("bad")]: true },
    ];

    for (const schema of [
      VectorDeleteValidationSchema,
      VectorDeleteDirectValidationSchema,
    ]) {
      for (const payload of deleteBadPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg.toLowerCase()).not.toContain("received symbol");
        }
      }
    }

    const getHandler = directTools.get("sqlite_vector_get");
    const delHandler = directTools.get("sqlite_vector_delete");
    expect(getHandler).toBeDefined();
    expect(delHandler).toBeDefined();
    if (getHandler && delHandler) {
      const gErr = asRecord(await getHandler(new Date()));
      expect(gErr["code"]).toBe("VALIDATION_ERROR");
      expect(String(gErr["error"] ?? "").toLowerCase()).not.toContain(
        "received symbol",
      );

      const dErr = asRecord(await delHandler({ table: "tbl", ids: sparseIds }));
      expect(dErr["code"]).toBe("VALIDATION_ERROR");
      expect(String(dErr["error"] ?? "").toLowerCase()).not.toContain(
        "received symbol",
      );
    }

    // Direct validation schemas strictly reject null/undefined, Code Mode wrappers,
    // Map/Set/Array containers, BigInt/TypedArray on IDs, malformed JSON/CSV ids,
    // and empty canonical overrides while keeping strict scalar/array IDs & safe CSV/JSON ids
    const directGetRejects: unknown[] = [
      null,
      undefined,
      ["tbl", 1],
      new Set(["tbl", 1]),
      new Map<string, unknown>([
        ["table", "tbl"],
        ["id", 1],
      ]),
      '{"table":"tbl","id":1}',
      { table: ["tbl"], id: 1 },
      { table: new Set(["tbl"]), id: 1 },
      { table: new Map([["table", "tbl"]]), id: 1 },
      { table: "tbl", schema: ["temp"], id: 1 },
      { table: "tbl", idColumn: ["id"], id: 1 },
      { table: "tbl", vectorColumn: new Set(["vector"]), id: 1 },
      { table: "tbl", id: [1] },
      { table: "tbl", id: 1n },
      { table: "tbl", id: new Set(["doc_a"]) },
      { table: "tbl", id: new Uint8Array([9]) },
      { table: "tbl", id: new Int32Array([10]) },
      { table: "tbl", id: Number.NaN },
      { table: "tbl", id: Number.POSITIVE_INFINITY },
      { table: "tbl", ids: [] },
      { table: "tbl", ids: [1, 2] },
      { table: "tbl", ids: [[1]] },
      { table: "tbl", ids: [1n] },
      { table: "tbl", rowIds: new Set(["doc_a"]) },
      { table: "tbl", vectorIds: new Uint8Array([9]) },
    ];
    for (const payload of directGetRejects) {
      const res = VectorGetDirectValidationSchema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
    }

    const directDeleteRejects: unknown[] = [
      null,
      undefined,
      ["tbl", [1]],
      new Set(["tbl", [1]]),
      new Map<string, unknown>([
        ["table", "tbl"],
        ["ids", [1]],
      ]),
      '{"table":"tbl","ids":[1]}',
      { table: ["tbl"], ids: [1] },
      { table: new Set(["tbl"]), ids: [1] },
      { table: new Map([["table", "tbl"]]), ids: [1] },
      { table: "tbl", schema: ["temp"], ids: [1] },
      { table: "tbl", idColumn: ["id"], ids: [1] },
      { table: "tbl", ids: 1n },
      { table: "tbl", ids: [1n] },
      { table: "tbl", ids: new Set(["a", "b"]) },
      { table: "tbl", ids: new Int32Array([1, 2]) },
      { table: "tbl", values: new Uint8Array([3, 4]) },
      { table: "tbl", ids: [[1, 2]] },
      { table: "tbl", ids: [true] },
      { table: "tbl", ids: [null] },
      { table: "tbl", ids: [Number.POSITIVE_INFINITY] },
      { table: "tbl", ids: Number.NaN },
      { table: "tbl", ids: "" },
      { table: "tbl", ids: "   " },
      { table: "tbl", ids: "[500,]" },
      { table: "tbl", ids: "[1, 2" },
      { table: "tbl", ids: "['a']" },
      { table: "tbl", ids: "300, 400," },
      { table: "tbl", ids: '"1", "2"' },
      { table: "tbl", ids: [], id: [1] },
    ];
    for (const payload of directDeleteRejects) {
      const res = VectorDeleteDirectValidationSchema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
    }

    // Valid Direct MCP ID forms & precision preservation
    expect(
      VectorGetDirectValidationSchema.parse({ table: "t", ids: [-0] }).id,
    ).toBe(0);
    expect(
      VectorGetDirectValidationSchema.parse({ table: "t", rowIds: ["doc_a"] })
        .id,
    ).toBe("doc_a");
    expect(
      VectorDeleteDirectValidationSchema.parse({
        table: "t",
        ids: "[9007199254740993]",
      }).ids,
    ).toEqual(["9007199254740993"]);
    expect(
      VectorDeleteDirectValidationSchema.parse({
        table: "t",
        ids: "300, 400",
      }).ids,
    ).toEqual([300, 400]);
    expect(
      VectorDeleteDirectValidationSchema.parse({
        table: "t",
        ids: "Smith, John",
      }).ids,
    ).toEqual(["Smith, John"]);
    expect(
      VectorDeleteDirectValidationSchema.parse({
        table: "t",
        id: -0,
      }).ids,
    ).toEqual([0]);
  });
});

describe("Vector Part 3 Native + WASM Parity (McpServer + InMemoryTransport)", () => {
  const backends: Array<{
    label: string;
    create: () => NativeSqliteAdapter | SqliteAdapter;
  }> = [
    { label: "native", create: () => new NativeSqliteAdapter() },
    { label: "wasm", create: () => new SqliteAdapter() },
  ];

  for (const backend of backends) {
    describe(`${backend.label} backend`, () => {
      let adapter: NativeSqliteAdapter | SqliteAdapter;
      let mcpServer: McpServer;
      let client: Client;
      let callDirect: (
        name: string,
        params: unknown,
      ) => Promise<Record<string, unknown>>;

      async function callMcp(
        name: string,
        args: Record<string, unknown>,
      ): Promise<{ isError: boolean; parsed: Record<string, unknown> }> {
        const res = await client.callTool({ name, arguments: args });
        if (
          res.structuredContent !== undefined &&
          res.structuredContent !== null &&
          typeof res.structuredContent === "object"
        ) {
          return {
            isError: res.isError === true,
            parsed: asRecord(res.structuredContent),
          };
        }
        const first = res.content[0];
        const text =
          first !== undefined && "text" in first && typeof first.text === "string"
            ? first.text
            : "{}";
        return {
          isError: res.isError === true,
          parsed: asRecord(JSON.parse(text)),
        };
      }

      beforeEach(async () => {
        adapter = backend.create();
        await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
        const ctx: RequestContext = {
          scopes: ["read", "write", "admin"],
          timestamp: new Date(),
          requestId: `vector-part3-${backend.label}`,
        };
        const defs = new Map(
          adapter.getToolDefinitions().map((d) => [d.name, d] as const),
        );
        callDirect = async (name: string, params: unknown) => {
          const def = defs.get(name);
          if (!def) throw new Error(`Missing tool ${name}`);
          return asRecord(await def.handler(params, ctx));
        };

        mcpServer = new McpServer({
          name: `test-vector-part3-${backend.label}`,
          version: "1.0.0",
        });
        applyErrorPatch(mcpServer);
        adapter.registerTools(mcpServer, {
          raw: "vector,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["vector"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });

        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        client = new Client({
          name: `test-client-${backend.label}`,
          version: "1.0.0",
        });
        await mcpServer.connect(serverTransport);
        await client.connect(clientTransport);
      });

      afterEach(async () => {
        clearToolScopes();
        await client.close();
        await mcpServer.close();
        await adapter.disconnect();
      });

      it("supports main, temp, attached DBs, BigInt/BLOB/rowid/DQS, WITHOUT ROWID, and structured error parity", async () => {
        const listed = await client.listTools();
        const getSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_get",
        );
        const delSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_delete",
        );
        expect(getSchema?.inputSchema.additionalProperties).toBe(false);
        expect(delSchema?.inputSchema.additionalProperties).toBe(false);
        expect(getSchema?.inputSchema.required).toBeUndefined();
        expect(delSchema?.inputSchema.required).toBeUndefined();
        expect(
          Object.keys(getSchema?.inputSchema.properties ?? {}).length,
        ).toBe(39);
        expect(
          Object.keys(delSchema?.inputSchema.properties ?? {}).length,
        ).toBe(27);

        await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_vec");

        // Main table with INTEGER PK, BLOB metadata, unsafe 64-bit metadata, and NULL vector row
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p3_main (id INTEGER PRIMARY KEY, vector ANY, big_meta INTEGER, raw_blob BLOB, note TEXT)",
        );
        const f32Vec = new Uint8Array(new Float32Array([0.5, 1.5, 2.5]).buffer);
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p3_main (id, vector, big_meta, raw_blob, note) VALUES (0, '[1, 0, 0]', 9007199254740995, ?, 'zero'), (9007199254740992, '[0, 1, 0]', 10, NULL, 'keep64'), (9007199254740993, ?, 20, NULL, 'blob64'), (4, NULL, 30, NULL, 'null_vec')",
          [new Uint8Array([9, 8, 7]), f32Vec],
        );

        // Temp table with TEXT PK (including comma string ID and column-colliding ID)
        await adapter.executeWriteQuery(
          "CREATE TEMP TABLE parity_p3_temp (doc_id TEXT PRIMARY KEY, emb TEXT NOT NULL, tag TEXT)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO temp.parity_p3_temp (doc_id, emb, tag) VALUES ('Smith, John', '[1, 0]', 'comma'), ('tag', '[0, 1]', 'collide'), ('extra', '[1, 1]', 'drop')",
        );

        // Attached DB table with ANY PK
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_vec.parity_p3_aux (id ANY PRIMARY KEY, vector TEXT NOT NULL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO aux_vec.parity_p3_aux (id, vector) VALUES (300, '[1, 0]'), (400, '[0, 1]')",
        );

        // WITHOUT ROWID table
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p3_no_rowid (id INTEGER PRIMARY KEY, vector TEXT NOT NULL) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p3_no_rowid (id, vector) VALUES (1, '[1, 0]')",
        );

        // Get: -0 -> 0, unsafe 64-bit metadata recovery, BLOB metadata
        const getZero = await callMcp("sqlite_vector_get", {
          table: "parity_p3_main",
          id: -0,
        });
        expect(getZero.isError).toBe(false);
        expect(getZero.parsed["id"]).toBe(0);
        expect(getZero.parsed["vector"]).toEqual([1, 0, 0]);
        const zeroMeta = asRecord(getZero.parsed["metadata"]);
        expect(zeroMeta["big_meta"]).toBe("9007199254740995");
        expect(zeroMeta["raw_blob"]).toBeDefined();

        // Get: 64-bit unsafe ID + Float32Array BLOB vector
        const getBlob64 = await callMcp("sqlite_vector_get", {
          table: "parity_p3_main",
          id: "9007199254740993",
        });
        expect(getBlob64.isError).toBe(false);
        expect(getBlob64.parsed["id"]).toBe("9007199254740993");
        expect(getBlob64.parsed["vector"]).toEqual([0.5, 1.5, 2.5]);

        // Get: quoted "'0'" is NOT quote-stripped in Direct MCP
        const getQuoted = await callMcp("sqlite_vector_get", {
          table: "parity_p3_main",
          id: "'0'",
        });
        expect(getQuoted.parsed["success"]).toBe(false);
        expect(getQuoted.parsed["code"]).toBe("VECTOR_NOT_FOUND");

        // Get: temp schema + TEXT PK with comma + custom columns
        const getTemp = await callMcp("sqlite_vector_get", {
          table: "parity_p3_temp",
          schema: "temp",
          idColumn: "doc_id",
          vectorColumn: "emb",
          id: "Smith, John",
        });
        expect(getTemp.isError).toBe(false);
        expect(getTemp.parsed["vector"]).toEqual([1, 0]);

        // Get: attached DB via db alias + rowid
        const getAux = await callMcp("sqlite_vector_get", {
          table: "parity_p3_aux",
          db: "aux_vec",
          idColumn: "rowid",
          id: 1,
        });
        expect(getAux.isError).toBe(false);
        expect(getAux.parsed["vector"]).toEqual([1, 0]);

        // Get: NULL vector column returns VALIDATION_ERROR
        const getNullVec = await callMcp("sqlite_vector_get", {
          table: "parity_p3_main",
          id: 4,
        });
        expect(getNullVec.parsed["success"]).toBe(false);
        expect(getNullVec.parsed["code"]).toBe("VALIDATION_ERROR");

        // WASM DQS parity: missing idColumn with colliding id value must return COLUMN_NOT_FOUND
        const getDqsIdCol = await callMcp("sqlite_vector_get", {
          table: "parity_p3_temp",
          schema: "temp",
          idColumn: "no_such_id",
          vectorColumn: "emb",
          id: "no_such_id",
        });
        expect(getDqsIdCol.parsed["success"]).toBe(false);
        expect(getDqsIdCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        const getDqsVecCol = await callMcp("sqlite_vector_get", {
          table: "parity_p3_temp",
          schema: "temp",
          idColumn: "doc_id",
          vectorColumn: "no_such_vec",
          id: "tag",
        });
        expect(getDqsVecCol.parsed["success"]).toBe(false);
        expect(getDqsVecCol.parsed["code"]).toBe("VALIDATION_ERROR");

        const delDqsIdCol = await callMcp("sqlite_vector_delete", {
          table: "parity_p3_temp",
          schema: "temp",
          idColumn: "no_such_id",
          ids: ["no_such_id"],
        });
        expect(delDqsIdCol.parsed["success"]).toBe(false);
        expect(delDqsIdCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        // WITHOUT ROWID parity
        const noRowidGet = await callMcp("sqlite_vector_get", {
          table: "parity_p3_no_rowid",
          idColumn: "rowid",
          id: 1,
        });
        expect(noRowidGet.parsed["success"]).toBe(false);
        expect(noRowidGet.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        for (const noRowidIds of [[], [1]] as const) {
          const noRowidDel = await callMcp("sqlite_vector_delete", {
            table: "parity_p3_no_rowid",
            idColumn: "rowid",
            ids: [...noRowidIds],
          });
          expect(noRowidDel.parsed["success"]).toBe(false);
          expect(noRowidDel.parsed["code"]).toBe("COLUMN_NOT_FOUND");
        }

        // Delete: 64-bit unsafe integer via JSON array string deletes only 9007199254740993
        const del64 = await callMcp("sqlite_vector_delete", {
          table: "parity_p3_main",
          ids: "[9007199254740993]",
        });
        expect(del64.isError).toBe(false);
        expect(del64.parsed).toEqual({ success: true, deleted: 1 });

        const checkKeep64 = await callMcp("sqlite_vector_get", {
          table: "parity_p3_main",
          id: "9007199254740992",
        });
        expect(checkKeep64.isError).toBe(false);
        expect(checkKeep64.parsed["vector"]).toEqual([0, 1, 0]);

        // Delete: temp schema literal comma ID & colliding ID
        const delTemp = await callMcp("sqlite_vector_delete", {
          table: "parity_p3_temp",
          schema: "temp",
          idColumn: "doc_id",
          ids: ["Smith, John", "tag"],
        });
        expect(delTemp.isError).toBe(false);
        expect(delTemp.parsed).toEqual({ success: true, deleted: 2 });

        // Delete: attached DB via numeric CSV string
        const delAuxCsv = await callMcp("sqlite_vector_delete", {
          table: "parity_p3_aux",
          schema: "aux_vec",
          ids: "300, 400",
        });
        expect(delAuxCsv.isError).toBe(false);
        expect(delAuxCsv.parsed).toEqual({ success: true, deleted: 2 });

        // Delete: empty ids on valid table -> { success: true, deleted: 0 }
        const delEmpty = await callMcp("sqlite_vector_delete", {
          table: "parity_p3_aux",
          schema: "aux_vec",
          ids: [],
        });
        expect(delEmpty.isError).toBe(false);
        expect(delEmpty.parsed).toEqual({ success: true, deleted: 0 });

        // Structured error parity (zero raw -32602 leaks)
        for (const [toolName, args, expectedCode] of [
          [
            "sqlite_vector_get",
            { table: "parity_p3_main", schema: "missing_db", id: 0 },
            "DATABASE_NOT_FOUND",
          ],
          [
            "sqlite_vector_get",
            { table: "missing_tbl", id: 0 },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_vector_get",
            { table: "parity_p3_main", idColumn: "id", vectorColumn: "id", id: 0 },
            "INVALID_IDENTIFIER",
          ],
          [
            "sqlite_vector_get",
            { table: "parity_p3_main", id: 0, extraKey: 1 },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_delete",
            { table: "parity_p3_main", schema: "missing_db", ids: [] },
            "DATABASE_NOT_FOUND",
          ],
          [
            "sqlite_vector_delete",
            { table: "missing_tbl", ids: [1] },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_vector_delete",
            { table: "parity_p3_main", ids: [], id: [1] },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_delete",
            { table: "parity_p3_main", ids: "[500,]" },
            "VALIDATION_ERROR",
          ],
        ] as const) {
          const res = await callMcp(toolName, { ...args });
          expect(res.parsed["success"]).toBe(false);
          expect(res.parsed["code"]).toBe(expectedCode);
        }

        const nullGetDirect = await callDirect("sqlite_vector_get", null);
        expect(nullGetDirect["success"]).toBe(false);
        expect(nullGetDirect["code"]).toBe("VALIDATION_ERROR");

        const nullDelDirect = await callDirect("sqlite_vector_delete", null);
        expect(nullDelDirect["success"]).toBe(false);
        expect(nullDelDirect["code"]).toBe("VALIDATION_ERROR");
      });
    });
  }
});
