/**
 * Vector Part 6 (`sqlite_vector_distance`) & Full 11-Tool Vector Registration Schema Sweep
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
  VECTOR_DISTANCE_ALIASES,
  VectorDistanceSchema,
  VectorDistanceValidationSchema,
  VectorDistanceDirectValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/vector.js";
import type { RequestContext } from "../../../../src/types/index.js";

const ALL_VECTOR_TOOL_NAMES = [
  "sqlite_vector_create_table",
  "sqlite_vector_store",
  "sqlite_vector_batch_store",
  "sqlite_vector_search",
  "sqlite_vector_get",
  "sqlite_vector_delete",
  "sqlite_vector_count",
  "sqlite_vector_stats",
  "sqlite_vector_dimensions",
  "sqlite_vector_normalize",
  "sqlite_vector_distance",
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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

class CustomDistanceInput {
  vector1 = [1, 2];
  vector2 = [3, 4];
}

describe("Vector Part 6 (sqlite_vector_distance) Dual Schema, 11-Tool Sweep & Domain Audit", () => {
  let adapter: NativeSqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;

  async function callDirect(
    name: string,
    params: unknown,
  ): Promise<Record<string, unknown>> {
    const fn = directTools.get(name);
    if (!fn) {
      throw new Error(`Direct tool '${name}' not registered`);
    }
    const raw = await fn(params);
    return isPlainObject(raw) ? raw : {};
  }

  async function callMcp(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    isError: boolean;
    parsed: Record<string, unknown>;
  }> {
    const res = await client.callTool({ name, arguments: args });
    if (isPlainObject(res.structuredContent)) {
      return {
        isError: res.isError === true,
        parsed: res.structuredContent,
      };
    }
    const first = Array.isArray(res.content) ? res.content[0] : undefined;
    const text =
      isPlainObject(first) && typeof first["text"] === "string"
        ? first["text"]
        : "{}";
    const parsedRaw: unknown = JSON.parse(text);
    return {
      isError: res.isError === true,
      parsed: isPlainObject(parsedRaw) ? parsedRaw : {},
    };
  }

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    directTools = new Map();
    const ctx: RequestContext = {
      scopes: ["read", "write", "admin"],
      timestamp: new Date(),
      requestId: "vector-part6-test",
    };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p: unknown) => def.handler(p, ctx));
    }

    mcpServer = new McpServer({ name: "test-vector-part6", version: "1.0.0" });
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
      name: "test-vector-part6-client",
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

  it("completes the full 11-tool vector registration schema sweep with strict ZodObjects, documented properties, and zero required keys", async () => {
    expect(VectorDistanceSchema._zod.def.type).toBe("object");

    const listed = await client.listTools();
    const listedByName = new Map(listed.tools.map((tool) => [tool.name, tool]));
    expect(listed.tools.length).toBe(ALL_VECTOR_TOOL_NAMES.length);

    for (const toolName of ALL_VECTOR_TOOL_NAMES) {
      const tool = listedByName.get(toolName);
      expect(tool, `Missing '${toolName}' in tools/list`).toBeDefined();
      if (tool === undefined) {
        continue;
      }

      expect(tool.inputSchema.type, `${toolName} inputSchema.type`).toBe(
        "object",
      );
      expect(
        tool.inputSchema.additionalProperties,
        `${toolName} additionalProperties`,
      ).toBe(false);
      expect(
        tool.inputSchema.required,
        `${toolName} required array must be omitted`,
      ).toBeUndefined();
      assertNoUndefinedValues(tool.inputSchema, `${toolName}.inputSchema`);

      const props = tool.inputSchema.properties ?? {};
      const propEntries = Object.entries(props);
      expect(
        propEntries.length,
        `${toolName} exported properties must be non-empty`,
      ).toBeGreaterThan(0);

      for (const [propName, propSchema] of propEntries) {
        const desc =
          isPlainObject(propSchema) &&
          typeof propSchema["description"] === "string"
            ? propSchema["description"]
            : undefined;
        expect(
          typeof desc === "string" && desc.trim().length > 0,
          `Missing description for '${propName}' on '${toolName}'`,
        ).toBe(true);
      }
    }

    const distTool = listedByName.get("sqlite_vector_distance");
    expect(distTool).toBeDefined();
    const distPropKeys = Object.keys(distTool?.inputSchema.properties ?? {});
    const expectedKeys = new Set([
      "vector1",
      "vector2",
      "vectors",
      "metric",
      ...Object.keys(VECTOR_DISTANCE_ALIASES),
    ]);
    expect(distPropKeys.length).toBe(expectedKeys.size);
    for (const expectedKey of expectedKeys) {
      expect(
        distPropKeys,
        `Missing alias '${expectedKey}' on sqlite_vector_distance`,
      ).toContain(expectedKey);
    }
  });

  it("executes sqlite_vector_distance over MCP across metrics, aliases, tuples, null optionals, math edge cases, and strict applyErrorPatch errors", async () => {
    const cosineIdentical = await callMcp("sqlite_vector_distance", {
      vector1: [1, 0, 0],
      vector2: [1, 0, 0],
    });
    expect(cosineIdentical.isError).toBe(false);
    expect(cosineIdentical.parsed).toEqual({
      success: true,
      metric: "cosine",
      distance: 0,
    });
    assertNoUndefinedValues(cosineIdentical.parsed);

    const cosineScaled = await callMcp("sqlite_vector_distance", {
      vector1: [1, 2],
      vector2: [3, 6],
      metric: null,
    });
    expect(cosineScaled.isError).toBe(false);
    expect(cosineScaled.parsed["metric"]).toBe("cosine");
    expect(Number(cosineScaled.parsed["distance"])).toBeCloseTo(0, 10);

    const cosineOrthogonal = await callMcp("sqlite_vector_distance", {
      v1: [1, 0],
      v2: [0, 1],
      distanceMetric: "cos_sim",
    });
    expect(cosineOrthogonal.isError).toBe(false);
    expect(cosineOrthogonal.parsed).toEqual({
      success: true,
      metric: "cosine",
      distance: 1,
    });

    const cosineOpposite = await callMcp("sqlite_vector_distance", {
      leftVector: [1, 0],
      rightVector: [-1, 0],
      type: "cosine_distance",
    });
    expect(cosineOpposite.isError).toBe(false);
    expect(cosineOpposite.parsed).toEqual({
      success: true,
      metric: "cosine",
      distance: 2,
    });

    const euclideanTriangle = await callMcp("sqlite_vector_distance", {
      pair: [
        [0, 0],
        [3, 4],
      ],
      similarityMetric: "l2_distance",
    });
    expect(euclideanTriangle.isError).toBe(false);
    expect(euclideanTriangle.parsed).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });

    const euclideanZeroVec = await callMcp("sqlite_vector_distance", {
      items: [
        [0, 0],
        [3, 4],
      ],
      mode: "euclidean",
    });
    expect(euclideanZeroVec.isError).toBe(false);
    expect(euclideanZeroVec.parsed).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });

    const dotPositive = await callMcp("sqlite_vector_distance", {
      queryVector: [1, 2, 3],
      targetVector: [4, 5, 6],
      measure: "dot_product",
    });
    expect(dotPositive.isError).toBe(false);
    expect(dotPositive.parsed).toEqual({
      success: true,
      metric: "dot",
      distance: 32,
    });

    const dotZeroVec = await callMcp("sqlite_vector_distance", {
      a: [0, 0],
      b: [3, 4],
      algo: "dot",
    });
    expect(dotZeroVec.isError).toBe(false);
    expect(dotZeroVec.parsed).toEqual({
      success: true,
      metric: "dot",
      distance: 0,
    });

    const dotNegative = await callMcp("sqlite_vector_distance", {
      vector1: "[1, -2]",
      vector2: "3, 4",
      algorithm: "scalar_product",
    });
    expect(dotNegative.isError).toBe(false);
    expect(dotNegative.parsed).toEqual({
      success: true,
      metric: "dot",
      distance: -5,
    });

    const wrappedMcp = await callMcp("sqlite_vector_distance", {
      vector1: { vector: [3, 0], type: "article", id: 1 },
      vector2: { normalized: [0, 4], mode: "published" },
      method: "euclidean",
    });
    expect(wrappedMcp.isError).toBe(false);
    expect(wrappedMcp.parsed).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });

    // Structured domain error cases
    const cosineZeroErr = await callMcp("sqlite_vector_distance", {
      vector1: [0, 0],
      vector2: [1, 0],
      metric: "cosine",
    });
    expect(cosineZeroErr.parsed["success"]).toBe(false);
    expect(cosineZeroErr.parsed["code"]).toBe("ZERO_VECTOR");

    const mismatchErr = await callMcp("sqlite_vector_distance", {
      vector1: [1, 2],
      vector2: [1, 2, 3],
    });
    expect(mismatchErr.parsed["success"]).toBe(false);
    expect(mismatchErr.parsed["code"]).toBe("DIMENSION_MISMATCH");

    const overflowErr = await callMcp("sqlite_vector_distance", {
      vector1: [1e308, 1e308],
      vector2: [2, 2],
      metric: "dot",
    });
    expect(overflowErr.parsed["success"]).toBe(false);
    expect(overflowErr.parsed["code"]).toBe("VECTOR_CALCULATION_ERROR");

    // Validation rejections caught at MCP SDK pre-parse (via applyErrorPatch -> isError: true)
    const sdkRejectCases: Record<string, unknown>[] = [
      { vector1: [], vector2: [1, 2] },
      { vector1: [1, 2], vector2: [] },
      { vector1: [1, 2], vector2: [1, 2], metric: "manhattan" },
      { vector1: [1, 2], vector2: [1, 2], extraKey: true },
      { v1: [1, 2], v2: [3, 4], unknownFlag: 1 },
      { vector1: [1, 2], vector2: [3, 4], schema: "main" },
    ];
    for (const invalidArgs of sdkRejectCases) {
      const errRes = await callMcp("sqlite_vector_distance", invalidArgs);
      expect(
        errRes.isError,
        `Expected SDK pre-parse error for ${JSON.stringify(invalidArgs)}`,
      ).toBe(true);
      expect(errRes.parsed["success"]).toBe(false);
      expect(errRes.parsed["code"]).toBe("VALIDATION_ERROR");
      expect(errRes.parsed["category"]).toBe("validation");
    }

    // Validation rejections caught inside VectorDistanceValidationSchema (empty / conflicting aliases / empty objects)
    const handlerRejectCases: Record<string, unknown>[] = [
      {},
      { vector1: {}, vector2: [1, 2] },
      { vector1: [1, 2], vector2: {} },
      { vector1: {}, vector2: "[[1, 2], [3, 4]]" },
      { vector1: {}, vector2: { vector1: [1, 2], vector2: [3, 4] } },
      { vector1: [1, 2], v1: [3, 4], vector2: [5, 6] },
      { v1: [1, 2], vec1: [3, 4], v2: [5, 6] },
      { vector1: [1, 2], vector2: [3, 4], metric: "dot", distanceMetric: "cosine" },
    ];
    for (const invalidArgs of handlerRejectCases) {
      const errRes = await callMcp("sqlite_vector_distance", invalidArgs);
      expect(
        errRes.parsed["success"],
        `Expected handler validation failure for ${JSON.stringify(invalidArgs)}`,
      ).toBe(false);
      expect(errRes.parsed["code"]).toBe("VALIDATION_ERROR");
      expect(errRes.parsed["category"]).toBe("validation");
    }

    const emptyV1Err = await callMcp("sqlite_vector_distance", {
      vector1: {},
      vector2: [1, 2],
    });
    expect(String(emptyV1Err.parsed["error"])).toContain("vector1");
    expect(String(emptyV1Err.parsed["error"])).not.toContain("vector2");

    const emptyV2Err = await callMcp("sqlite_vector_distance", {
      vector1: [1, 2],
      vector2: {},
    });
    expect(String(emptyV2Err.parsed["error"])).toContain("vector2");
    expect(String(emptyV2Err.parsed["error"])).toContain("received object");
  });

  it("enforces strict non-plain, dirty container, Symbol, __proto__, Map key, and binary field boundaries while preserving coercion", async () => {
    const dirtyArr = Object.assign([1, 2], { extra: 1 });
    const dirtySet = Object.assign(new Set([1, 2]), { extra: 1 });
    const dirtyMap = Object.assign(
      new Map<string, unknown>([
        ["vector1", [1, 2]],
        ["vector2", [3, 4]],
      ]),
      { extra: 1 },
    );
    const dirtyTyped = Object.assign(new Float32Array([1, 2]), { extra: 1 });

    const symObj: Record<string | symbol, unknown> = {
      vector1: [1, 2],
      vector2: [3, 4],
    };
    symObj[Symbol("secret")] = 1;

    const protoObj: Record<string, unknown> = {
      vector1: [1, 2],
      vector2: [3, 4],
    };
    Object.defineProperty(protoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    const invalidInputs: unknown[] = [
      null,
      42,
      () => [1, 2],
      Symbol("distance"),
      new Date(),
      new RegExp("cos"),
      new Error("boom"),
      new URL("https://example.com"),
      new CustomDistanceInput(),
      { vector1: new Date(), vector2: [1, 2] },
      { vector1: [1, 2], vector2: new RegExp("x") },
      { vector1: [1, 2], vector2: [3, 4], metric: new Error("bad") },
      { vector1: [1, 2], vector2: new CustomDistanceInput() },
      { vector1: [1, 2], vector2: [3, 4], metric: new Uint8Array([1]) },
      [{ vector1: [1, 2], vector2: [3, 4], metric: new Uint8Array([1]) }],
      new Float32Array([1, 2]),
      new Uint8Array([1, 2]),
      Buffer.from([1, 2]),
      new DataView(new ArrayBuffer(8)),
      new ArrayBuffer(8),
      dirtyArr,
      { vector1: dirtyArr, vector2: [1, 2] },
      { vector1: dirtySet, vector2: [1, 2] },
      dirtyMap,
      { vector1: dirtyTyped, vector2: [1, 2] },
      symObj,
      protoObj,
      '{"__proto__":{"polluted":true},"vector1":[1,2],"vector2":[3,4]}',
      ['{"__proto__":{"polluted":true},"vector1":[1,2],"vector2":[3,4]}'],
      new Map<unknown, unknown>([
        [123, [1, 2]],
        ["vector2", [3, 4]],
      ]),
      new Map<unknown, unknown>([
        ["__proto__", { bad: 1 }],
        ["vector1", [1, 2]],
        ["vector2", [3, 4]],
      ]),
      { vector1: [NaN, 1], vector2: [1, 2] },
      { vector1: [1, Infinity], vector2: [1, 2] },
      { vector1: [1, 2], vector2: [3, 4], extraKey: 1 },
      { vectors: [[1, 2], [3, 4], "cosine"], extraKey: 1 },
      { vector1: { v1: [1, 2], v2: [3, 4] }, extraKey: 1 },
      { vector1: {}, vector2: [1, 2] },
      { vector1: [1, 2], vector2: {} },
      { vector1: {}, vector2: "[[1, 2], [3, 4]]" },
      [[1, 2], [3, 4], "cosine", "extraPositional"],
    ];

    for (const invalidInput of invalidInputs) {
      expect(
        VectorDistanceValidationSchema.safeParse(invalidInput).success,
      ).toBe(false);
      const res = await callDirect("sqlite_vector_distance", invalidInput);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    // Valid binary/Set/BigInt/DataView/Buffer/string/Map/wrapped coercions must succeed
    const f32 = new Float32Array([0, 0]);
    const f64 = new Float64Array([3, 4]);
    const dvBuf = new ArrayBuffer(8);
    const dv = new DataView(dvBuf);
    dv.setFloat32(0, 3, true);
    dv.setFloat32(4, 4, true);

    const f32Bytes = Buffer.from(new Float32Array([0, 0]).buffer);
    const u8Bytes = new Uint8Array(new Float32Array([3, 4]).buffer);
    const u8Json = new TextEncoder().encode("[3, 4]");
    const validTypedCases: unknown[] = [
      { vector1: f32, vector2: f64, metric: "euclidean" },
      { vector1: new Int16Array([0, 0]), vector2: new Uint16Array([3, 4]), metric: "euclidean" },
      { vector1: new Uint8ClampedArray([0, 0]), vector2: u8Bytes, metric: "euclidean" },
      { vector1: new Int16Array([0, 0]), vector2: u8Json, metric: "euclidean" },
      { vector1: new BigInt64Array([0n, 0n]), vector2: new BigInt64Array([3n, 4n]), metric: "euclidean" },
      { vector1: f32Bytes, vector2: dv, metric: "euclidean" },
      [new Float32Array([0, 0]), new Float32Array([3, 4])],
      { vector1: { vector: new Float32Array([0, 0]) }, vector2: { embedding: dv }, metric: "euclidean" },
    ];
    for (const validCase of validTypedCases) {
      const parsed = VectorDistanceValidationSchema.parse(validCase);
      expect(parsed.vector1).toEqual([0, 0]);
      expect(parsed.vector2).toEqual([3, 4]);
    }
    const parsedSetCase = VectorDistanceValidationSchema.parse({
      vector1: new Set([0, 1]),
      vector2: new Set([3, 4]),
      metric: "euclidean",
    });
    expect(parsedSetCase.vector1).toEqual([0, 1]);
    expect(parsedSetCase.vector2).toEqual([3, 4]);
  });

  it("supports Code Mode api.vector.distance / dist / vectorDistance parity and rejects invalid shapes", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions());

    expect(await api.vector.distance([1, 0], [0, 1])).toEqual({
      success: true,
      metric: "cosine",
      distance: 1,
    });
    expect(await api.vector.dist("euclidean", [0, 0], [3, 4])).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });
    expect(await api.vector.vectorDistance([1, 2], "dot", [3, 4])).toEqual({
      success: true,
      metric: "dot",
      distance: 11,
    });
    expect(
      await api.vector.distance(new Float32Array([0, 0]), new Float32Array([3, 4]), "euclidean"),
    ).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });
    expect(
      await api.vector.distance({ v1: [0, 0], v2: [3, 4], type: "l2_distance" }),
    ).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });
    expect(
      await api.vector.distance([[3, 0], [0, 4]], null, "euclidean"),
    ).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });

    const cmExtraKey = (await api.vector.distance({
      vector1: [1, 2],
      vector2: [3, 4],
      extraKey: 1,
    })) as Record<string, unknown>;
    expect(cmExtraKey["success"]).toBe(false);
    expect(cmExtraKey["code"]).toBe("VALIDATION_ERROR");

    const cmExtraArg = (await api.vector.distance(
      [1, 2],
      [3, 4],
      "cosine",
      "extraArg",
    )) as Record<string, unknown>;
    expect(cmExtraArg["success"]).toBe(false);
    expect(cmExtraArg["code"]).toBe("VALIDATION_ERROR");

    const cmLeadingEmptyObj = (await api.vector.distance(
      {},
      [1, 2],
      [3, 4],
    )) as Record<string, unknown>;
    expect(cmLeadingEmptyObj["success"]).toBe(false);
    expect(cmLeadingEmptyObj["code"]).toBe("VALIDATION_ERROR");

    const cmTrailingEmptyObj = (await api.vector.distance(
      [1, 2],
      [3, 4],
      {},
    )) as Record<string, unknown>;
    expect(cmTrailingEmptyObj["success"]).toBe(false);
    expect(cmTrailingEmptyObj["code"]).toBe("VALIDATION_ERROR");

    const cmZeroCosine = (await api.vector.distance([0, 0], [1, 0])) as Record<
      string,
      unknown
    >;
    expect(cmZeroCosine["success"]).toBe(false);
    expect(cmZeroCosine["code"]).toBe("ZERO_VECTOR");
  });

  it("gates Code Mode positional, container-unpacking, and slot-swapping heuristics behind isCodeMode while validating Direct MCP literally", async () => {
    const directRejectCases: Record<string, unknown>[] = [
      { v1: [0, 0], vector1: "euclidean", vector2: [3, 4] },
      { vector1: "euclidean", vectors: [[0, 0], [3, 4]] },
      { vector1: "[[0, 0], [3, 4]]", vector2: "euclidean" },
      { vector1: "[[0, 0], [3, 4]]" },
      { vector2: "[[0, 0], [3, 4]]" },
      { vector1: '[[0, 0], [3, 4], "euclidean"]' },
      { vector1: { vector1: [0, 0], vector2: [3, 4], metric: "euclidean" } },
      { vectors: ["euclidean", "[0, 0]", "[3, 4]"] },
      { vectors: ["[0, 0]", "[3, 4]", "euclidean"] },
      { vectors: [[0, 0], [3, 4]], vector2: "euclidean" },
      { vectors: [[0, 0], [3, 4]], vector1: [1, 2] },
    ];
    for (const invalidArgs of directRejectCases) {
      const mcpRes = await callMcp("sqlite_vector_distance", invalidArgs);
      expect(
        mcpRes.parsed["success"],
        `Expected Direct MCP rejection for ${JSON.stringify(invalidArgs)}`,
      ).toBe(false);
      expect(mcpRes.parsed["code"]).toBe("VALIDATION_ERROR");

      const directRes = await callDirect("sqlite_vector_distance", invalidArgs);
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
    }

    const wrappedInvalidV1 = await callMcp("sqlite_vector_distance", {
      vector1: { vector: [1, 2], vector2: [3, 4] },
      vector2: [5, 6],
    });
    expect(wrappedInvalidV1.parsed["success"]).toBe(false);
    expect(wrappedInvalidV1.parsed["code"]).toBe("VALIDATION_ERROR");
    expect(String(wrappedInvalidV1.parsed["error"])).toContain("vector1");
    expect(String(wrappedInvalidV1.parsed["error"])).not.toContain("metric");

    // Direct MCP wrapped document metadata like `type: "dot"` must not hijack omitted metric
    const wrappedMetaNoHijack = await callMcp("sqlite_vector_distance", {
      vector1: { vector: [3, 0], type: "dot" },
      vector2: { vector: [0, 4] },
    });
    expect(wrappedMetaNoHijack.isError).toBe(false);
    expect(wrappedMetaNoHijack.parsed).toEqual({
      success: true,
      metric: "cosine",
      distance: 1,
    });

    // Direct validation schema rejects Code Mode tuples, Maps, JSON roots, slot swaps, and fallback keys
    const directSchemaRejectInputs: unknown[] = [
      [[0, 0], [3, 4]],
      [[0, 0], [3, 4], "euclidean"],
      [{ vector1: [0, 0], vector2: [3, 4] }],
      new Map<string, unknown>([
        ["vector1", [0, 0]],
        ["vector2", [3, 4]],
      ]),
      '{"vector1":[0,0],"vector2":[3,4]}',
      { vector1: "euclidean", vector2: [0, 0], metric: [3, 4] },
      { vector1: [0, 0], vector2: "euclidean", metric: [3, 4] },
      { vector1: [0, 0], vector: [3, 4] },
      { vectors: [[[0, 0], [3, 4]]] },
      { vectors: [[0, 0], [3, 4]], vector1: null },
      { vector1: [{ vector: [3, 0] }], vector2: [0, 4] },
    ];
    for (const invalidDirectInput of directSchemaRejectInputs) {
      expect(
        VectorDistanceDirectValidationSchema.safeParse(invalidDirectInput)
          .success,
      ).toBe(false);
      const directRes = await callDirect(
        "sqlite_vector_distance",
        invalidDirectInput,
      );
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
    }

    // Code Mode retains positional, tuple, slot-swapping, and wrapped metric heuristics
    const api = createSqliteApi(adapter.getToolDefinitions());

    expect(await api.vector.distance([[0, 0], [3, 4]], "euclidean")).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });
    expect(
      await api.vector.distance({
        v1: [0, 0],
        vector1: "euclidean",
        vector2: [3, 4],
      }),
    ).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });
    expect(
      await api.vector.distance({
        vector1: "euclidean",
        vectors: [
          [0, 0],
          [3, 4],
        ],
      }),
    ).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });
    expect(
      await api.vector.distance({
        vector1: "[[0, 0], [3, 4]]",
        vector2: "euclidean",
      }),
    ).toEqual({
      success: true,
      metric: "euclidean",
      distance: 5,
    });
    expect(
      await api.vector.distance({
        vector1: { vector: [3, 0], type: "dot" },
        vector2: { vector: [0, 4] },
      }),
    ).toEqual({
      success: true,
      metric: "dot",
      distance: 0,
    });
  });

  it("rejects sentinel symbol leaks, cycles, sparse arrays, unsafe keys, and blank canonical overrides without falling back to aliases", async () => {
    const cyclicObj: Record<string, unknown> = { vector2: [0, 1] };
    cyclicObj["vector1"] = cyclicObj;

    // eslint-disable-next-line no-sparse-arrays
    const sparseArr: unknown[] = [1, , 3];

    const ctorObj: Record<string, unknown> = {
      vector1: [1, 0],
      vector2: [0, 1],
    };
    Object.defineProperty(ctorObj, "constructor", {
      value: "polluted",
      enumerable: true,
      configurable: true,
    });

    const prototypeObj: Record<string, unknown> = {
      vector1: [1, 0],
      vector2: [0, 1],
    };
    Object.defineProperty(prototypeObj, "prototype", {
      value: "polluted",
      enumerable: true,
      configurable: true,
    });

    const sentinelRejectInputs: unknown[] = [
      new Date(),
      new CustomDistanceInput(),
      Symbol("distance"),
      cyclicObj,
      { vector1: sparseArr, vector2: [1, 2, 3] },
      ctorObj,
      prototypeObj,
      new Map<unknown, unknown>([
        ["constructor", "polluted"],
        ["vector1", [1, 0]],
        ["vector2", [0, 1]],
      ]),
    ];

    for (const invalidInput of sentinelRejectInputs) {
      const directParse =
        VectorDistanceDirectValidationSchema.safeParse(invalidInput);
      expect(directParse.success).toBe(false);
      if (!directParse.success) {
        expect(directParse.error.message).not.toContain("received symbol");
      }

      const codeModeParse =
        VectorDistanceValidationSchema.safeParse(invalidInput);
      expect(codeModeParse.success).toBe(false);
      if (!codeModeParse.success) {
        expect(codeModeParse.error.message).not.toContain("received symbol");
      }

      const directRes = await callDirect("sqlite_vector_distance", invalidInput);
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directRes["error"])).not.toContain("received symbol");
    }

    // Blank or empty canonical overrides must never fall back to aliases
    const blankCanonicalInputs: Record<string, unknown>[] = [
      { vector1: "", v1: [1, 0], vector2: [0, 1] },
      { vector1: "   ", v1: [1, 0], vector2: [0, 1] },
      { vector1: [], v1: [1, 0], vector2: [0, 1] },
      { vector1: {}, v1: [1, 0], vector2: [0, 1] },
      { vector2: "", v2: [0, 1], vector1: [1, 0] },
      { vector2: "   ", v2: [0, 1], vector1: [1, 0] },
      { vector2: [], v2: [0, 1], vector1: [1, 0] },
      { vector2: {}, v2: [0, 1], vector1: [1, 0] },
      { vectors: "", pair: [[1, 0], [0, 1]] },
      { vectors: [], pair: [[1, 0], [0, 1]] },
      { vectors: {}, pair: [[1, 0], [0, 1]] },
      { vector1: [1, 0], vector2: [0, 1], metric: "", distanceMetric: "euclidean" },
      { vector1: [1, 0], vector2: [0, 1], metric: "   ", type: "euclidean" },
      { vector1: [1, 0], vector2: [0, 1], metric: {}, distanceMetric: "euclidean" },
      { vector1: [1, 0], vector2: [0, 1], metric: [], distanceMetric: "euclidean" },
      { vectors: '[{"__proto__":{"polluted":true},"vector":[1,0]},[0,1]]' },
      { vectors: '[{"vector":[1,0],"nested":{"__proto__":{"polluted":true}}},[0,1]]' },
      { vectors: '[{"constructor":"bad","vector":[1,0]},[0,1]]' },
    ];

    const api = createSqliteApi(adapter.getToolDefinitions());
    for (const blankInput of blankCanonicalInputs) {
      const mcpRes = await callMcp("sqlite_vector_distance", blankInput);
      expect(
        mcpRes.parsed["success"],
        `Expected MCP rejection for ${JSON.stringify(blankInput)}`,
      ).toBe(false);
      expect(mcpRes.parsed["code"]).toBe("VALIDATION_ERROR");
      expect(String(mcpRes.parsed["error"])).not.toContain("received symbol");

      const directRes = await callDirect("sqlite_vector_distance", blankInput);
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directRes["error"])).not.toContain("received symbol");

      const cmRes = (await api.vector.distance(blankInput)) as Record<
        string,
        unknown
      >;
      expect(cmRes["success"]).toBe(false);
      expect(cmRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(cmRes["error"])).not.toContain("received symbol");
    }

    for (const nullMetricConflict of [
      { vector1: [1, 0], vector2: [0, 1], metric: null, distanceMetric: "euclidean" },
      { vector1: [1, 0], vector2: [0, 1], metric: "euclidean", distanceMetric: null },
    ]) {
      expect(
        VectorDistanceDirectValidationSchema.safeParse(nullMetricConflict).success,
      ).toBe(false);
      expect(
        VectorDistanceValidationSchema.safeParse(nullMetricConflict).success,
      ).toBe(false);
      const directRes = await callDirect(
        "sqlite_vector_distance",
        nullMetricConflict,
      );
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      const cmRes = (await api.vector.distance(nullMetricConflict)) as Record<
        string,
        unknown
      >;
      expect(cmRes["success"]).toBe(false);
      expect(cmRes["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("enforces strict Direct MCP container, prototype, type, null-override, and wrapped-payload hygiene while preserving valid Direct numeric TypedArrays", async () => {
    const directStrictRejects: unknown[] = [
      null,
      undefined,
      new Set([1, 2]),
      new Set([[1, 0], [0, 1]]),
      { vector1: new Set([1, 0]), vector2: [0, 1] },
      { vector1: [1, 0], vector2: new Set([0, 1]) },
      { vectors: [new Set([1, 0]), new Set([0, 1])] },
      { vector1: [1, 0], vector2: [0, 1], metric: new Set(["euclidean"]) },
      { vector1: [1, 0], vector2: [0, 1], metric: ["euclidean"] },
      { vector1: new BigInt64Array([1n, 0n]), vector2: [0, 1] },
      { vector1: new BigUint64Array([1n, 0n]), vector2: [0, 1] },
      { vector1: [1n, 0n], vector2: [0, 1] },
      { vector1: ["1", "0"], vector2: [0, 1] },
      { vector1: [[1, 0]], vector2: [0, 1] },
      { vector1: "[1, 0,]", vector2: [0, 1] },
      { vector1: '"1", "0"', vector2: [0, 1] },
      { vector1: { vector: ["1", "0"] }, vector2: [0, 1] },
      { vector1: { vector: [[1, 0]] }, vector2: [0, 1] },
      { vector1: { vector: new Set([1, 0]) }, vector2: [0, 1] },
      { vector1: { vector: [], vec: [1, 0] }, vector2: [0, 1] },
      { vector1: { vector: "bad", vec: [1, 0] }, vector2: [0, 1] },
      { vector1: null, v1: [1, 0], vector2: [0, 1] },
      { vector1: [1, 0], v1: null, vector2: [0, 1] },
      { vector1: [1, 0], vector2: null, v2: [0, 1] },
      { vector1: [1, 0], vector2: [0, 1], v2: null },
      { vectors: null, pair: [[1, 0], [0, 1]] },
      { vectors: [[1, 0], [0, 1]], pair: null },
      { vector1: [1, 0], vector2: [0, 1], vectors: null },
      { vector1: [new Float32Array([0, 0])], vector2: [3, 4] },
      { vectors: new Float32Array([0, 0]) },
    ];
    for (const invalidDirect of directStrictRejects) {
      const parsed =
        VectorDistanceDirectValidationSchema.safeParse(invalidDirect);
      expect(
        parsed.success,
        `Expected VectorDistanceDirectValidationSchema rejection for ${String(invalidDirect)}`,
      ).toBe(false);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
      const directRes = await callDirect("sqlite_vector_distance", invalidDirect);
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directRes["error"] ?? "").toLowerCase()).not.toContain(
        "received symbol",
      );
    }

    const mcpStrictRejects: Record<string, unknown>[] = [
      { vector1: [1, 0], vector2: [0, 1], metric: ["euclidean"] },
      { vector1: "[1, 0,]", vector2: [0, 1] },
      { vector1: '"1", "0"', vector2: [0, 1] },
      { vector1: { vector: ["1", "0"] }, vector2: [0, 1] },
      { vector1: { vector: [[1, 0]] }, vector2: [0, 1] },
      { vector1: { vector: [], vec: [1, 0] }, vector2: [0, 1] },
      { vector1: { vector: "bad", vec: [1, 0] }, vector2: [0, 1] },
    ];
    for (const invalidMcp of mcpStrictRejects) {
      const mcpRes = await callMcp("sqlite_vector_distance", invalidMcp);
      expect(
        mcpRes.parsed["success"],
        `Expected MCP rejection for ${JSON.stringify(invalidMcp)}`,
      ).toBe(false);
      expect(mcpRes.parsed["code"]).toBe("VALIDATION_ERROR");
      expect(String(mcpRes.parsed["error"] ?? "").toLowerCase()).not.toContain(
        "received symbol",
      );
    }

    // Valid Direct MCP numeric TypedArrays, DataView, Buffer, and JSON-string vectors pair
    const dvBuf = new ArrayBuffer(8);
    const dv = new DataView(dvBuf);
    dv.setFloat32(0, 3, true);
    dv.setFloat32(4, 4, true);

    expect(
      await callDirect("sqlite_vector_distance", {
        vector1: new Float32Array([0, 0]),
        vector2: dv,
        metric: "euclidean",
      }),
    ).toEqual({ success: true, metric: "euclidean", distance: 5 });

    expect(
      await callDirect("sqlite_vector_distance", {
        vectors: [new Float32Array([0, 0]), new Float64Array([3, 4])],
        metric: "euclidean",
      }),
    ).toEqual({ success: true, metric: "euclidean", distance: 5 });

    expect(
      await callDirect("sqlite_vector_distance", {
        vector1: Buffer.from("[0, 0]"),
        vector2: new Int32Array([3, 4]),
        metric: "euclidean",
      }),
    ).toEqual({ success: true, metric: "euclidean", distance: 5 });

    expect(
      await callMcp("sqlite_vector_distance", {
        vectors: '[{"vector":[3,0]},[0,4]]',
        metric: "euclidean",
      }),
    ).toMatchObject({
      isError: false,
      parsed: { success: true, metric: "euclidean", distance: 5 },
    });

    const parsedNegZero = VectorDistanceDirectValidationSchema.parse({
      vector1: [-0, 1],
      vector2: "-0, 1",
    });
    expect(Object.is(parsedNegZero.vector1[0], -0)).toBe(false);
    expect(Object.is(parsedNegZero.vector2[0], -0)).toBe(false);
  });
});

describe("Vector Part 6 Native + WASM Parity (McpServer + InMemoryTransport)", () => {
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
        if (isPlainObject(res.structuredContent)) {
          if (res.isError !== true && res.structuredContent["success"] !== false) {
            assertNoUndefinedValues(res.structuredContent);
          }
          return {
            isError: res.isError === true,
            parsed: res.structuredContent,
          };
        }
        const first = Array.isArray(res.content) ? res.content[0] : undefined;
        const text =
          isPlainObject(first) && typeof first["text"] === "string"
            ? first["text"]
            : "{}";
        const parsedRaw: unknown = JSON.parse(text);
        const parsed = isPlainObject(parsedRaw) ? parsedRaw : {};
        if (res.isError !== true && parsed["success"] !== false) {
          assertNoUndefinedValues(parsed);
        }
        return {
          isError: res.isError === true,
          parsed,
        };
      }

      beforeEach(async () => {
        adapter = backend.create();
        await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
        const ctx: RequestContext = {
          scopes: ["read", "write", "admin"],
          timestamp: new Date(),
          requestId: `vector-part6-${backend.label}`,
        };
        const defs = new Map(
          adapter.getToolDefinitions().map((d) => [d.name, d.handler]),
        );
        callDirect = async (name: string, params: unknown) => {
          const handler = defs.get(name);
          if (!handler) {
            throw new Error(`Direct tool '${name}' not registered`);
          }
          const raw = await handler(params, ctx);
          return isPlainObject(raw) ? raw : {};
        };

        mcpServer = new McpServer({
          name: `test-vector-part6-${backend.label}`,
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
          name: `test-vector-part6-client-${backend.label}`,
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

      it("matches Native and WASM behavior across metrics, numerical boundaries, structured domain errors, and Direct input hygiene", async () => {
        const listed = await client.listTools();
        const distTool = listed.tools.find(
          (t) => t.name === "sqlite_vector_distance",
        );
        expect(distTool).toBeDefined();
        expect(distTool?.inputSchema.type).toBe("object");
        expect(distTool?.inputSchema.additionalProperties).toBe(false);
        expect(distTool?.inputSchema.required).toBeUndefined();

        expect(
          (
            await callMcp("sqlite_vector_distance", {
              vector1: [1, 0, 0],
              vector2: [-1, 0, 0],
              metric: "cosine",
            })
          ).parsed,
        ).toEqual({ success: true, metric: "cosine", distance: 2 });

        expect(
          (
            await callMcp("sqlite_vector_distance", {
              vectors: [
                [0, 0],
                [3, 4],
              ],
              distanceMetric: "l2_distance",
            })
          ).parsed,
        ).toEqual({ success: true, metric: "euclidean", distance: 5 });

        expect(
          (
            await callMcp("sqlite_vector_distance", {
              vector1: [1e308, -1e308],
              vector2: [2, 2],
              metric: "dot",
            })
          ).parsed,
        ).toEqual({ success: true, metric: "dot", distance: 0 });

        expect(
          (
            await callMcp("sqlite_vector_distance", {
              vector1: [Number.MIN_VALUE, 0],
              vector2: [Number.MIN_VALUE, 0],
              metric: "cosine",
            })
          ).parsed,
        ).toEqual({ success: true, metric: "cosine", distance: 0 });

        for (const [args, expectedCode] of [
          [{ vector1: [0, 0], vector2: [1, 0], metric: "cosine" }, "ZERO_VECTOR"],
          [{ vector1: [1, 2], vector2: [1, 2, 3] }, "DIMENSION_MISMATCH"],
          [
            { vector1: [1e308, 1e308], vector2: [2, 2], metric: "dot" },
            "VECTOR_CALCULATION_ERROR",
          ],
          [
            {
              vector1: [1e308, 1e308],
              vector2: [-1e308, -1e308],
              metric: "euclidean",
            },
            "VECTOR_CALCULATION_ERROR",
          ],
          [{ vector1: [1, 2], vector2: [3, 4], metric: ["euclidean"] }, "VALIDATION_ERROR"],
          [{ vector1: {}, v1: [1, 0], vector2: [0, 1] }, "VALIDATION_ERROR"],
        ] as const) {
          const res = await callMcp("sqlite_vector_distance", { ...args });
          expect(res.parsed["success"]).toBe(false);
          expect(res.parsed["code"]).toBe(expectedCode);
          expect(String(res.parsed["error"] ?? "").toLowerCase()).not.toContain(
            "received symbol",
          );
        }

        for (const badDirect of [
          null,
          undefined,
          new Date(),
          new Set([1, 2]),
          { vector1: new Set([1, 0]), vector2: [0, 1] },
          { vector1: new BigInt64Array([1n, 0n]), vector2: [0, 1] },
          { vector1: ["1", "0"], vector2: [0, 1] },
          { vector1: null, v1: [1, 0], vector2: [0, 1] },
        ] as const) {
          const res = await callDirect("sqlite_vector_distance", badDirect);
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(String(res["error"] ?? "").toLowerCase()).not.toContain(
            "received symbol",
          );
        }
      });
    });
  }
});
