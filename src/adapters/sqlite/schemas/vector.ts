import { OptionalWhereConditionsSchema } from "./where.js";
/**
 * Vector/Semantic Search Tool Output Schemas (11 tools + Legacy)
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "./error-mixin.js";
import { resolveAliases } from "../types.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";

const stripOuterQuotes = (s: string): string => {
  const trimmed = s.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
};

const isDecimalNumberString = (s: string): boolean => {
  const trimmed = stripOuterQuotes(s);
  if (trimmed === "" || /^0[xbo]/i.test(trimmed)) return false;
  return Number.isFinite(Number(trimmed));
};

const toNum = (v: unknown): unknown => {
  if (
    typeof v === "bigint" &&
    v >= BigInt(Number.MIN_SAFE_INTEGER) &&
    v <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return Number(v);
  }
  const res =
    typeof v === "string" && isDecimalNumberString(v)
      ? Number(stripOuterQuotes(v))
      : v;
  return typeof res === "number" && Object.is(res, -0) ? 0 : res;
};

const isRawArrayBuffer = (val: unknown): val is ArrayBuffer =>
  val instanceof ArrayBuffer ||
  Object.prototype.toString.call(val) === "[object ArrayBuffer]" ||
  Object.prototype.toString.call(val) === "[object SharedArrayBuffer]";

const NUMERIC_TYPED_ARRAY_TAGS = new Set([
  "[object Float32Array]",
  "[object Float64Array]",
  "[object Int8Array]",
  "[object Uint8ClampedArray]",
  "[object Int16Array]",
  "[object Uint16Array]",
  "[object Int32Array]",
  "[object Uint32Array]",
]);

const isNumericTypedArray = (val: unknown): val is ArrayLike<number> => {
  if (val === null || typeof val !== "object") return false;
  if (
    val instanceof Float32Array ||
    val instanceof Float64Array ||
    val instanceof Int8Array ||
    val instanceof Uint8ClampedArray ||
    val instanceof Int16Array ||
    val instanceof Uint16Array ||
    val instanceof Int32Array ||
    val instanceof Uint32Array
  ) {
    return true;
  }
  return NUMERIC_TYPED_ARRAY_TAGS.has(Object.prototype.toString.call(val));
};

const isBigIntTypedArray = (val: unknown): val is ArrayLike<bigint> => {
  if (val === null || typeof val !== "object") return false;
  if (val instanceof BigInt64Array || val instanceof BigUint64Array) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return tag === "[object BigInt64Array]" || tag === "[object BigUint64Array]";
};

const isBinaryBufferOrView = (
  val: unknown,
): val is ArrayBuffer | ArrayBufferView => {
  if (val === null || typeof val !== "object") return false;
  if (
    (typeof Buffer !== "undefined" && Buffer.isBuffer(val)) ||
    val instanceof Uint8Array ||
    val instanceof ArrayBuffer ||
    val instanceof DataView
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Uint8Array]" ||
    tag === "[object ArrayBuffer]" ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]"
  );
};

const coerceNumberArray = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    return (val as unknown[]).map(toNum);
  }
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    return Array.from(val as Iterable<unknown>, toNum);
  }
  if (typeof val === "string") {
    try {
      const parsed: unknown = JSON.parse(val);
      if (Array.isArray(parsed)) {
        return (parsed as unknown[]).map(toNum);
      }
    } catch {
      /* ignore */
    }
    if (val.includes(",")) {
      const trimmed = val.trim();
      const cleaned = (
        /^\[.*\]$/s.test(trimmed) ? trimmed.slice(1, -1) : trimmed
      )
        .trim()
        .replace(/,\s*$/, "");
      if (cleaned.length > 0) {
        const parts = cleaned.split(",").map((s) => s.trim());
        return parts.map(toNum);
      }
    }
  } else if (isNumericTypedArray(val)) {
    return Array.from(val, (n) => (Object.is(n, -0) ? 0 : n));
  } else if (isBigIntTypedArray(val)) {
    return Array.from(val, (n) => toNum(n));
  } else if (isBinaryBufferOrView(val)) {
    try {
      const bytes = isRawArrayBuffer(val)
        ? new Uint8Array(val)
        : new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
      if (bytes.byteLength === 0) {
        return [];
      }
      let str = "";
      // Prevent OOM by slicing huge buffers. If it's a massive valid JSON array, it's out of scope for text parsing here anyway.
      if (bytes.byteLength > 10 * 1024 * 1024) {
        str = new TextDecoder().decode(bytes.subarray(0, 1024));
      } else {
        str = new TextDecoder().decode(bytes);
      }

      try {
        const parsed: unknown = JSON.parse(str);
        if (Array.isArray(parsed)) {
          return (parsed as unknown[]).map(toNum);
        }
        return val;
      } catch {
        if (str.includes(",")) {
          const trimmed = str.trim();
          const cleaned = (
            /^\[.*\]$/s.test(trimmed) ? trimmed.slice(1, -1) : trimmed
          )
            .trim()
            .replace(/,\s*$/, "");
          if (cleaned.length > 0) {
            const parts = cleaned.split(",").map((s) => s.trim());
            if (parts.length > 0 && parts.every(isDecimalNumberString)) {
              return parts.map(toNum);
            }
          }
        }
        // If JSON parsing fails, check if it's clearly a text string before falling back to binary.
        const isPrintableAscii = /^[\t\n\r\x20-\x7E]*$/.test(str);
        if (
          isPrintableAscii &&
          !str.includes("\uFFFD") &&
          (bytes.byteLength % 4 !== 0 ||
            /^[{[]/.test(str.trimStart()) ||
            /^[a-zA-Z0-9_\s,.;:!'"+-]*$/.test(str))
        ) {
          return val; // It's just a string, let Zod fail it.
        }
      }

      try {
        const buffer = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        );
        const floatArray = new Float32Array(buffer);
        if (floatArray.length > 0) {
          if (
            /^[\t\n\r\x20-\x7E]*$/.test(str) &&
            !str.includes("\uFFFD") &&
            !floatArray.every(
              (n) =>
                Number.isFinite(n) &&
                (n === 0 || (Math.abs(n) >= 1e-6 && Math.abs(n) <= 1e6)),
            )
          ) {
            return val;
          }
          return Array.from(floatArray, (n) => (Object.is(n, -0) ? 0 : n));
        }
      } catch {
        // ignore
      }
    } catch {
      // ignore TextDecoder failures
    }
  }
  return val;
};
const coerceArray = (val: unknown): unknown => {
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val) as unknown;
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* ignore */
    }
    if (val.trim() !== "") return [val];
  } else if (typeof val === "number" && !isNaN(val)) {
    return [val];
  }
  return val;
};

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

const coerceVectorId = (val: unknown): unknown => {
  if (typeof val === "number" && Object.is(val, -0)) {
    return 0;
  }
  if (typeof val === "bigint") {
    if (val < MIN_SQLITE_INT64 || val > MAX_SQLITE_INT64) {
      return val;
    }
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return String(val);
  }
  return val;
};

const toSafeIdNum = (v: unknown): unknown => {
  if (typeof v !== "string" || !isDecimalNumberString(v)) return v;
  const trimmed = v.trim();
  const num = Number(trimmed);
  if (/^[+-]?\d+$/.test(trimmed) && !Number.isSafeInteger(num)) {
    return trimmed;
  }
  return Object.is(num, -0) ? 0 : num;
};

const isUint8IdView = (v: unknown): v is Uint8Array =>
  v instanceof Uint8Array ||
  Object.prototype.toString.call(v) === "[object Uint8Array]";

const coerceUint8DeleteIds = (bytes: Uint8Array): unknown[] => {
  if (bytes.byteLength >= 2) {
    try {
      const str = new TextDecoder().decode(bytes).trim();
      if (str.startsWith("[") && str.endsWith("]")) {
        const parsed = coerceDeleteIds(str);
        if (Array.isArray(parsed)) {
          return parsed as unknown[];
        }
      }
    } catch {
      /* fall through to byte elements */
    }
  }
  return Array.from(bytes).map(coerceVectorId);
};

const flattenDeleteIdItem = (item: unknown, out: unknown[]): void => {
  if (Array.isArray(item)) {
    for (const sub of item as unknown[]) {
      flattenDeleteIdItem(sub, out);
    }
    return;
  }
  if (
    item instanceof Set ||
    Object.prototype.toString.call(item) === "[object Set]"
  ) {
    for (const sub of item as Iterable<unknown>) {
      flattenDeleteIdItem(sub, out);
    }
    return;
  }
  if (isUint8IdView(item)) {
    for (const sub of coerceUint8DeleteIds(item)) {
      out.push(sub);
    }
    return;
  }
  if (isNumericTypedArray(item) || isBigIntTypedArray(item)) {
    for (const sub of Array.from(item as ArrayLike<unknown>)) {
      out.push(coerceVectorId(sub));
    }
    return;
  }
  out.push(coerceVectorId(item));
};

const coerceGetVectorId = (val: unknown): unknown => {
  if (
    Array.isArray(val) ||
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]" ||
    isUint8IdView(val) ||
    isNumericTypedArray(val) ||
    isBigIntTypedArray(val)
  ) {
    const flattened: unknown[] = [];
    flattenDeleteIdItem(val, flattened);
    if (flattened.length === 1) {
      return flattened[0];
    }
    return val;
  }
  return coerceVectorId(val);
};

const coerceDeleteIds = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    const flattened: unknown[] = [];
    for (const item of val as unknown[]) {
      flattenDeleteIdItem(item, flattened);
    }
    return flattened;
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const flattened: unknown[] = [];
    for (const item of val as Iterable<unknown>) {
      flattenDeleteIdItem(item, flattened);
    }
    return flattened;
  }
  if (isUint8IdView(val)) {
    return coerceUint8DeleteIds(val);
  }
  if (isNumericTypedArray(val) || isBigIntTypedArray(val)) {
    return Array.from(val as ArrayLike<unknown>).map(coerceVectorId);
  }
  if (typeof val === "bigint") {
    const coerced = coerceVectorId(val);
    return typeof coerced === "bigint" ? val : [coerced];
  }
  if (typeof val === "string") {
    const hasUnsafeIntToken = /(?<!["'\w.-])[+-]?\d{16,}(?!["'\w.-])/.test(val);
    if (!hasUnsafeIntToken) {
      try {
        const parsed = JSON.parse(val) as unknown;
        if (Array.isArray(parsed)) {
          return (parsed as unknown[]).map(coerceVectorId);
        }
      } catch {
        /* ignore */
      }
    }
    const trimmed = val.trim();
    if (/^\[.*\]$/s.test(trimmed)) {
      const inner = trimmed.slice(1, -1).trim();
      if (inner === "") return [];
      const parts = inner
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parts.length > 0) {
        return parts.map((p) => {
          if (
            (p.startsWith('"') && p.endsWith('"')) ||
            (p.startsWith("'") && p.endsWith("'"))
          ) {
            return p.slice(1, -1);
          }
          return toSafeIdNum(p);
        });
      }
    }
    if (trimmed.includes(",")) {
      const parts = trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      const isQuotedPart = (p: string): boolean =>
        (p.startsWith('"') && p.endsWith('"') && p.length >= 2) ||
        (p.startsWith("'") && p.endsWith("'") && p.length >= 2);
      if (
        parts.length > 1 &&
        parts.every((p) => isDecimalNumberString(p) || isQuotedPart(p))
      ) {
        return parts.map((p) =>
          isQuotedPart(p) ? p.slice(1, -1) : toSafeIdNum(p),
        );
      }
    }
    if (trimmed !== "") return [val];
  } else if (typeof val === "number" && !isNaN(val)) {
    return [coerceVectorId(val)];
  }
  return val;
};

const coerceReturnColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    try {
      const parsed = JSON.parse(val) as unknown;
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* ignore */
    }
    if (val.includes(",") && !val.includes('"') && !val.includes("[")) {
      const parts = val
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      return parts.length > 0 ? parts : undefined;
    }
    return [val];
  } else if (typeof val === "number" && !isNaN(val)) {
    return [String(val)];
  }
  return val;
};

const coerceVectorMetadata = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of (val as Map<unknown, unknown>).entries()) {
      out[String(k)] = v;
    }
    return out;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed)
        ) {
          return parsed;
        }
      } catch {
        /* fall through to let Zod report expected record */
      }
    }
  }
  return val;
};

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    if (!isDecimalNumberString(val)) return val;
    const n = Number(stripOuterQuotes(val));
    return Object.is(n, -0) ? 0 : n;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return val;
};

// =============================================================================
// Vector/Semantic Search Tool Output Schemas (11 tools)
// =============================================================================

/**
 * sqlite_vector_store output
 */
export const VectorStoreOutputSchema = z
  .object({
    success: z.boolean(),
    id: z.union([z.string(), z.number()]).optional(),
    dimensions: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_vector_batch_store output
 */
export const VectorBatchStoreOutputSchema = z
  .object({
    success: z.boolean(),
    stored: z.number().optional(),
    dimensions: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_vector_get output
 */
export const VectorGetOutputSchema = z
  .object({
    success: z.boolean(),
    id: z.union([z.string(), z.number()]).optional(),
    dimensions: z.number().optional(),
    vector: z.array(z.number()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Result item with _similarity for vector search
 */
const VectorSearchResultSchema = z
  .object({
    _similarity: z.number(),
    _distance: z.number().optional(),
  })
  .loose();

/**
 * sqlite_vector_search output
 */
export const VectorSearchOutputSchema = z
  .object({
    success: z.boolean(),
    metric: z.string().optional(),
    count: z.number().optional(),
    rows: z.array(VectorSearchResultSchema).optional(),
    skipped: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_vector_delete output
 */
export const VectorDeleteOutputSchema = z
  .object({
    success: z.boolean(),
    deleted: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_vector_count output
 */
export const VectorCountOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Magnitude statistics for vector stats
 */
const MagnitudeStatsSchema = z.object({
  min: z.number(),
  max: z.number(),
  avg: z.number(),
});

/**
 * sqlite_vector_stats output
 */
export const VectorStatsOutputSchema = z
  .object({
    success: z.boolean(),
    sampleSize: z.number().optional(),
    dimensions: z.number().optional(),
    magnitudeStats: MagnitudeStatsSchema.optional(),
    count: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_vector_dimensions output
 */
export const VectorDimensionsOutputSchema = z
  .object({
    success: z.boolean(),
    dimensions: z.number().nullable().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_vector_normalize output
 */
export const VectorNormalizeOutputSchema = z
  .object({
    success: z.boolean(),
    original: z.array(z.number()).optional(),
    normalized: z.array(z.number()).optional(),
    originalMagnitude: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_vector_distance output
 */
export const VectorDistanceOutputSchema = z
  .object({
    success: z.boolean(),
    metric: z.string().optional(),
    distance: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Input Schemas
// =============================================================================

const scopeVectorTableName = (
  rawTableValue: string,
  rawSchemaTrimmed: string,
): string => {
  const rawTableTrimmed = rawTableValue.trim();
  if (rawSchemaTrimmed === "") {
    return `"".${rawTableTrimmed}`;
  }
  const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
  const rawTable = unquoteIdentifier(rawTableTrimmed);
  if (rawSchema.trim() === "") {
    return `"".${rawTableTrimmed}`;
  }
  const parsed = parseTableReference(rawTableTrimmed);
  if (parsed.schema === undefined) {
    const isSimple =
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
    return isSimple
      ? `${rawSchema}.${rawTable}`
      : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  }
  if (
    parsed.schema === "" ||
    parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
  ) {
    return `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  }
  return rawTableValue;
};

const applyVectorTableScope = (val: unknown): unknown => {
  if (typeof val !== "object" || val === null || Array.isArray(val)) {
    return val;
  }
  const record = { ...(val as Record<string, unknown>) };
  if (
    (record["table"] === undefined || record["table"] === null) &&
    (record["tableName"] === undefined || record["tableName"] === null)
  ) {
    for (const colKey of ["idColumn", "vectorColumn"] as const) {
      const colVal = record[colKey];
      if (typeof colVal === "string" && colVal.includes(".")) {
        const rawTrimmed = colVal.trim();
        let colParsed = parseTableReference(rawTrimmed);
        const wasOuterQuoted =
          colParsed.schema === undefined && colParsed.table.includes(".");
        if (wasOuterQuoted) {
          colParsed = parseTableReference(colParsed.table);
        }
        if (
          colParsed.schema !== undefined &&
          colParsed.schema.trim() !== "" &&
          colParsed.table.trim() !== ""
        ) {
          const subParsed = parseTableReference(colParsed.table);
          const isThreePart =
            subParsed.schema !== undefined &&
            subParsed.schema.trim() !== "" &&
            subParsed.table.trim() !== "";
          record["table"] = isThreePart
            ? `${colParsed.schema}.${subParsed.schema}`
            : colParsed.schema;
          delete record["tableName"];
          if (wasOuterQuoted) {
            record[colKey] = isThreePart ? subParsed.table : colParsed.table;
          }
          break;
        }
      }
    }
  }
  if (typeof record["schema"] === "string") {
    const rawSchemaTrimmed = record["schema"].trim();
    for (const targetKey of ["table", "tableName"] as const) {
      const currentVal = record[targetKey];
      if (typeof currentVal === "string" && currentVal.trim() !== "") {
        record[targetKey] = scopeVectorTableName(currentVal, rawSchemaTrimmed);
      }
    }
  }
  return record;
};

export const VectorStoreSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(val, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        idCol: "idColumn",
        id_col: "idColumn",
        id_column: "idColumn",
        pk: "idColumn",
        primaryKey: "idColumn",
        primary_key: "idColumn",
        vectorCol: "vectorColumn",
        vector_column: "vectorColumn",
        vecCol: "vectorColumn",
        vec_col: "vectorColumn",
        embeddingColumn: "vectorColumn",
        embedding_column: "vectorColumn",
        embeddingCol: "vectorColumn",
        embedding_col: "vectorColumn",
        vecColumn: "vectorColumn",
        vec_column: "vectorColumn",
        column: "vectorColumn",
        col: "vectorColumn",
        rowId: "id",
        row_id: "id",
        vectorId: "id",
        vector_id: "id",
        vec: "vector",
        embedding: "vector",
        meta: "metadata",
      }),
    ),
  z.object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z.string().optional().default("id").describe("ID column name"),
    ),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z.string().optional().default("vector").describe("Vector column name"),
    ),
    id: z.preprocess(
      coerceVectorId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
    vector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Vector data as array of numbers"),
    ),
    metadata: z.preprocess(
      coerceVectorMetadata,
      z.record(z.string(), z.unknown()).optional().describe("Additional columns to store"),
    ),
  }),
);

const normalizeVectorWhereFields = (val: unknown): unknown => {
  const scoped = applyVectorTableScope(val);
  if (typeof scoped !== "object" || scoped === null || Array.isArray(scoped)) {
    return scoped;
  }
  const obj = { ...(scoped as Record<string, unknown>) };
  if (obj["conditions"] === null) {
    delete obj["conditions"];
  }
  if (obj["whereClause"] === null) {
    delete obj["whereClause"];
  }
  if (
    typeof obj["whereClause"] === "object" &&
    obj["whereClause"] !== null &&
    obj["conditions"] === undefined
  ) {
    obj["conditions"] = obj["whereClause"];
    delete obj["whereClause"];
  }
  if (
    typeof obj["conditions"] === "string" &&
    obj["whereClause"] === undefined
  ) {
    const trimmed = obj["conditions"].trim();
    const isJsonCond =
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"));
    if (
      !isJsonCond &&
      trimmed !== "" &&
      /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(trimmed)
    ) {
      obj["whereClause"] = obj["conditions"];
      delete obj["conditions"];
    }
  }
  return obj;
};

const normalizeVectorMetric = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    let unquoted = stripOuterQuotes(val);
    while (
      unquoted.length >= 2 &&
      ((unquoted.startsWith('"') && unquoted.endsWith('"')) ||
        (unquoted.startsWith("'") && unquoted.endsWith("'")) ||
        (unquoted.startsWith("`") && unquoted.endsWith("`")))
    ) {
      unquoted = stripOuterQuotes(unquoted);
    }
    const lower = unquoted.toLowerCase().replace(/[\s-]+/g, "_");
    if (
      lower === "cosine" ||
      lower === "cos" ||
      lower === "cosine_similarity" ||
      lower === "cosinesimilarity" ||
      lower === "cosine_distance" ||
      lower === "cosinedistance" ||
      lower === "cos_sim" ||
      lower === "cossim" ||
      lower === "cos_dist" ||
      lower === "cosdist" ||
      lower === "cosine_sim" ||
      lower === "cosinesim" ||
      lower === "cosine_dist" ||
      lower === "cosinedist"
    ) {
      return "cosine";
    }
    if (
      lower === "euclidean" ||
      lower === "l2" ||
      lower === "l2_norm" ||
      lower === "l2norm" ||
      lower === "l2_distance" ||
      lower === "l2distance" ||
      lower === "l2_dist" ||
      lower === "l2dist" ||
      lower === "euclidean_distance" ||
      lower === "euclideandistance" ||
      lower === "euclid" ||
      lower === "euclidean_norm" ||
      lower === "euclideannorm"
    ) {
      return "euclidean";
    }
    if (
      lower === "dot" ||
      lower === "dot_product" ||
      lower === "dotproduct" ||
      lower === "inner_product" ||
      lower === "innerproduct" ||
      lower === "ip" ||
      lower === "scalar_product" ||
      lower === "scalarproduct" ||
      lower === "scalar"
    ) {
      return "dot";
    }
    return unquoted.toLowerCase();
  }
  return val;
};

const isMapInstance = (v: unknown): v is Map<unknown, unknown> =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

const isVectorLikeValue = (v: unknown): boolean =>
  Array.isArray(v) ||
  v instanceof Set ||
  Object.prototype.toString.call(v) === "[object Set]" ||
  isNumericTypedArray(v) ||
  isBigIntTypedArray(v) ||
  isBinaryBufferOrView(v) ||
  (typeof v === "string" && (v.trim().startsWith("[") || v.includes(",")));

const extractWrappedVector = (v: unknown): unknown => {
  if (
    typeof v !== "object" ||
    v === null ||
    Array.isArray(v) ||
    isVectorLikeValue(v) ||
    isMapInstance(v)
  ) {
    return undefined;
  }
  const rec = v as Record<string, unknown>;
  const hasDistanceVectorAlias = Object.keys(rec).some(
    (k) =>
      k === "vector1" ||
      k === "vector2" ||
      k === "vectors" ||
      (k in VECTOR_DISTANCE_ALIASES &&
        VECTOR_DISTANCE_ALIASES[k] !== "metric"),
  );
  if (hasDistanceVectorAlias) return undefined;
  for (const key of ["vector", "vec", "embedding", "values", "normalized"]) {
    if (isVectorLikeValue(rec[key])) {
      return rec[key];
    }
  }
  return undefined;
};

const extractMetricFromWrappedVector = (v: unknown): unknown => {
  if (
    typeof v !== "object" ||
    v === null ||
    Array.isArray(v) ||
    isVectorLikeValue(v) ||
    isMapInstance(v)
  ) {
    return undefined;
  }
  const rec = resolveAliases(v, VECTOR_DISTANCE_ALIASES) as Record<
    string,
    unknown
  >;
  return rec["metric"];
};

const isVectorOrWrappedVector = (v: unknown): boolean =>
  isVectorLikeValue(v) || extractWrappedVector(v) !== undefined;

const isMetricLikeString = (v: unknown): v is string =>
  typeof v === "string" &&
  v.trim() !== "" &&
  !v.trim().startsWith("[") &&
  !v.trim().startsWith("{") &&
  !v.includes(",") &&
  !isDecimalNumberString(v);

const extractVectorPairTuple = (v: unknown): [unknown, unknown] | undefined => {
  let candidate: unknown = v;
  if (
    v instanceof Set ||
    Object.prototype.toString.call(v) === "[object Set]"
  ) {
    candidate = Array.from(v as Iterable<unknown>);
  } else if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      candidate = JSON.parse(v.trim());
    } catch {
      return undefined;
    }
  }
  if (
    Array.isArray(candidate) &&
    candidate.length === 2 &&
    isVectorOrWrappedVector(candidate[0]) &&
    isVectorOrWrappedVector(candidate[1])
  ) {
    return [
      extractWrappedVector(candidate[0]) ?? candidate[0],
      extractWrappedVector(candidate[1]) ?? candidate[1],
    ];
  }
  return undefined;
};

const VECTOR_DISTANCE_ALIASES: Record<string, string> = {
  v1: "vector1",
  v2: "vector2",
  vec1: "vector1",
  vec2: "vector2",
  vector_1: "vector1",
  vector_2: "vector2",
  vec_1: "vector1",
  vec_2: "vector2",
  vectorA: "vector1",
  vectorB: "vector2",
  vector_a: "vector1",
  vector_b: "vector2",
  vecA: "vector1",
  vecB: "vector2",
  vec_a: "vector1",
  vec_b: "vector2",
  a: "vector1",
  b: "vector2",
  x: "vector1",
  y: "vector2",
  first: "vector1",
  second: "vector2",
  firstVector: "vector1",
  secondVector: "vector2",
  first_vector: "vector1",
  second_vector: "vector2",
  left: "vector1",
  right: "vector2",
  leftVector: "vector1",
  rightVector: "vector2",
  left_vector: "vector1",
  right_vector: "vector2",
  source: "vector1",
  target: "vector2",
  sourceVector: "vector1",
  targetVector: "vector2",
  source_vector: "vector1",
  target_vector: "vector2",
  from: "vector1",
  to: "vector2",
  fromVector: "vector1",
  toVector: "vector2",
  from_vector: "vector1",
  to_vector: "vector2",
  embedding1: "vector1",
  embedding2: "vector2",
  embedding_1: "vector1",
  embedding_2: "vector2",
  embeddingA: "vector1",
  embeddingB: "vector2",
  embedding_a: "vector1",
  embedding_b: "vector2",
  emb1: "vector1",
  emb2: "vector2",
  emb_1: "vector1",
  emb_2: "vector2",
  embA: "vector1",
  embB: "vector2",
  emb_a: "vector1",
  emb_b: "vector2",
  queryVector: "vector1",
  query_vector: "vector1",
  pair: "vectors",
  items: "vectors",
  tuple: "vectors",
  distanceMetric: "metric",
  similarityMetric: "metric",
  distance_metric: "metric",
  similarity_metric: "metric",
  type: "metric",
  method: "metric",
  algorithm: "metric",
  algo: "metric",
  mode: "metric",
  measure: "metric",
};

const fillSingleFallbackVectorKey = (target: Record<string, unknown>): void => {
  if (target["vector1"] !== undefined && target["vector2"] === undefined) {
    for (const key of ["vector", "vec", "embedding", "values", "normalized"]) {
      if (isVectorLikeValue(target[key])) {
        target["vector2"] = target[key];
        Reflect.deleteProperty(target, key);
        break;
      }
    }
  } else if (
    target["vector2"] !== undefined &&
    target["vector1"] === undefined
  ) {
    for (const key of ["vector", "vec", "embedding", "values", "normalized"]) {
      if (isVectorLikeValue(target[key])) {
        target["vector1"] = target[key];
        Reflect.deleteProperty(target, key);
        break;
      }
    }
  }
};

const coerceDistanceOptionsRecord = (
  v: unknown,
): Record<string, unknown> | undefined => {
  let candidate: unknown = v;
  if (isMapInstance(v)) {
    candidate = Object.fromEntries(v as Iterable<[unknown, unknown]>);
  } else if (
    typeof v === "string" &&
    v.trim().startsWith("{") &&
    v.trim().endsWith("}")
  ) {
    try {
      candidate = JSON.parse(v.trim());
    } catch {
      return undefined;
    }
  }
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate) ||
    isVectorOrWrappedVector(candidate) ||
    extractVectorPairTuple(candidate) !== undefined
  ) {
    return undefined;
  }
  const resolved = resolveAliases(
    candidate,
    VECTOR_DISTANCE_ALIASES,
  ) as Record<string, unknown>;
  fillSingleFallbackVectorKey(resolved);
  if (
    resolved["vector1"] !== undefined ||
    resolved["vector2"] !== undefined ||
    resolved["vectors"] !== undefined ||
    resolved["metric"] !== undefined ||
    Object.keys(candidate).length === 0
  ) {
    return resolved;
  }
  return undefined;
};

const mergeDistanceOptionsWithPositional = (
  optionsResolved: Record<string, unknown>,
  positionalArgs: unknown[],
): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...optionsResolved };
  fillSingleFallbackVectorKey(merged);
  for (const rem of positionalArgs) {
    if (rem === undefined || rem === null) continue;
    if (isMetricLikeString(rem) && merged["metric"] === undefined) {
      merged["metric"] = rem;
    } else if (
      extractVectorPairTuple(rem) !== undefined &&
      merged["vector1"] === undefined &&
      merged["vector2"] === undefined &&
      merged["vectors"] === undefined
    ) {
      merged["vectors"] = rem;
    } else if (merged["vector1"] === undefined) {
      merged["vector1"] = rem;
    } else if (merged["vector2"] === undefined) {
      merged["vector2"] = rem;
    } else if (merged["metric"] === undefined) {
      merged["metric"] = rem;
    }
  }
  return merged;
};

const normalizeVectorDistanceInput = (val: unknown): unknown => {
  const directTuple = extractVectorPairTuple(val);
  if (directTuple !== undefined) {
    return { vector1: directTuple[0], vector2: directTuple[1] };
  }
  let rootVal: unknown = val;
  if (isMapInstance(rootVal)) {
    rootVal = Object.fromEntries(rootVal as Iterable<[unknown, unknown]>);
  } else if (
    typeof rootVal === "string" &&
    rootVal.trim().startsWith("{") &&
    rootVal.trim().endsWith("}")
  ) {
    try {
      rootVal = JSON.parse(rootVal.trim());
    } catch {
      return val;
    }
  }
  if (typeof rootVal !== "object" || rootVal === null || Array.isArray(rootVal)) {
    return rootVal;
  }
  const rawObj = { ...(rootVal as Record<string, unknown>) };
  if (isMetricLikeString(rawObj["vector1"]) && rawObj["metric"] === undefined) {
    const hasAltVectorKey = Object.entries(VECTOR_DISTANCE_ALIASES).some(
      ([aliasKey, targetKey]) =>
        (targetKey === "vector1" || targetKey === "vectors") &&
        rawObj[aliasKey] !== undefined &&
        rawObj[aliasKey] !== null,
    );
    if (hasAltVectorKey || rawObj["vectors"] !== undefined) {
      rawObj["metric"] = rawObj["vector1"];
      delete rawObj["vector1"];
    }
  }
  let obj = resolveAliases(rawObj, VECTOR_DISTANCE_ALIASES) as Record<
    string,
    unknown
  >;
  fillSingleFallbackVectorKey(obj);

  // Handle Code Mode options object(s) mixed with positional args in any slot
  const v1Opts = coerceDistanceOptionsRecord(obj["vector1"]);
  const v2Opts = coerceDistanceOptionsRecord(obj["vector2"]);
  const mOpts = coerceDistanceOptionsRecord(obj["metric"]);
  const extraSlotList = Array.isArray(obj["extraOptions"])
    ? (obj["extraOptions"] as unknown[])
    : [];
  delete obj["extraOptions"];
  if (
    v1Opts !== undefined ||
    v2Opts !== undefined ||
    mOpts !== undefined ||
    extraSlotList.length > 0
  ) {
    const mergedOpts: Record<string, unknown> = {};
    const positionalRem: unknown[] = [];
    const allSlots: [unknown, Record<string, unknown> | undefined][] = [
      [obj["vector1"], v1Opts],
      [obj["vector2"], v2Opts],
      [obj["metric"], mOpts],
      ...extraSlotList.map(
        (s): [unknown, Record<string, unknown> | undefined] => [
          s,
          coerceDistanceOptionsRecord(s),
        ],
      ),
    ];
    for (const [rawSlot, optsRec] of allSlots) {
      if (optsRec !== undefined) {
        for (const [k, v] of Object.entries(optsRec)) {
          if (
            v !== undefined &&
            (mergedOpts[k] === undefined || mergedOpts[k] === null)
          ) {
            mergedOpts[k] = v;
          }
        }
      } else if (rawSlot !== undefined && rawSlot !== null) {
        positionalRem.push(rawSlot);
      }
    }
    obj = mergeDistanceOptionsWithPositional(mergedOpts, positionalRem);
  }

  const v1Tuple =
    obj["vector2"] === undefined || isMetricLikeString(obj["vector2"])
      ? extractVectorPairTuple(obj["vector1"])
      : undefined;
  const v2Tuple =
    v1Tuple === undefined &&
    isMetricLikeString(obj["vector1"]) &&
    obj["metric"] === undefined
      ? (extractVectorPairTuple(obj["vector2"]) ??
        extractVectorPairTuple(obj["vectors"]))
      : undefined;
  const vectorsTuple =
    v1Tuple === undefined &&
    v2Tuple === undefined &&
    obj["vector1"] === undefined &&
    obj["vector2"] === undefined
      ? extractVectorPairTuple(obj["vectors"])
      : undefined;
  const tupleCandidate = v1Tuple ?? v2Tuple ?? vectorsTuple;

  if (tupleCandidate !== undefined) {
    if (isMetricLikeString(obj["vector2"]) && obj["metric"] === undefined) {
      obj["metric"] = obj["vector2"];
    } else if (
      v2Tuple !== undefined &&
      isMetricLikeString(obj["vector1"]) &&
      obj["metric"] === undefined
    ) {
      obj["metric"] = obj["vector1"];
    }
    obj["vector1"] = tupleCandidate[0];
    obj["vector2"] = tupleCandidate[1];
    delete obj["vectors"];
  }

  if (
    isMetricLikeString(obj["vector1"]) &&
    isVectorOrWrappedVector(obj["vector2"]) &&
    isVectorOrWrappedVector(obj["metric"])
  ) {
    const metricVal = obj["vector1"];
    obj["vector1"] = obj["vector2"];
    obj["vector2"] = obj["metric"];
    obj["metric"] = metricVal;
  } else if (
    isVectorOrWrappedVector(obj["vector1"]) &&
    isMetricLikeString(obj["vector2"]) &&
    isVectorOrWrappedVector(obj["metric"])
  ) {
    const metricVal = obj["vector2"];
    obj["vector2"] = obj["metric"];
    obj["metric"] = metricVal;
  }

  const wrapped1 = extractWrappedVector(obj["vector1"]);
  if (wrapped1 !== undefined) {
    if (obj["metric"] === undefined) {
      const wMetric1 = extractMetricFromWrappedVector(obj["vector1"]);
      if (wMetric1 !== undefined) {
        obj["metric"] = wMetric1;
      }
    }
    obj["vector1"] = wrapped1;
  }
  const wrapped2 = extractWrappedVector(obj["vector2"]);
  if (wrapped2 !== undefined) {
    if (obj["metric"] === undefined) {
      const wMetric2 = extractMetricFromWrappedVector(obj["vector2"]);
      if (wMetric2 !== undefined) {
        obj["metric"] = wMetric2;
      }
    }
    obj["vector2"] = wrapped2;
  }

  return obj;
};

export const VectorSearchSchema = z.preprocess(
  (val) =>
    normalizeVectorWhereFields(
      resolveAliases(val, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        vectorCol: "vectorColumn",
        vector_column: "vectorColumn",
        vecCol: "vectorColumn",
        vec_col: "vectorColumn",
        embeddingColumn: "vectorColumn",
        embedding_column: "vectorColumn",
        embeddingCol: "vectorColumn",
        embedding_col: "vectorColumn",
        vecColumn: "vectorColumn",
        vec_column: "vectorColumn",
        column: "vectorColumn",
        col: "vectorColumn",
        vector: "queryVector",
        vec: "queryVector",
        embedding: "queryVector",
        query_vector: "queryVector",
        query: "queryVector",
        distanceMetric: "metric",
        similarityMetric: "metric",
        distance_metric: "metric",
        similarity_metric: "metric",
        topK: "limit",
        top_k: "limit",
        k: "limit",
        top: "limit",
        maxResults: "limit",
        max_results: "limit",
        maxRows: "limit",
        max_rows: "limit",
        selectColumns: "returnColumns",
        select_columns: "returnColumns",
        return_columns: "returnColumns",
        columns: "returnColumns",
        cols: "returnColumns",
        fields: "returnColumns",
        columnNames: "returnColumns",
        column_names: "returnColumns",
        select: "returnColumns",
        condition: "conditions",
        filter: "conditions",
        where: "whereClause",
        where_clause: "whereClause",
        min_similarity: "minSimilarity",
        similarityThreshold: "minSimilarity",
        similarity_threshold: "minSimilarity",
        threshold: "minSimilarity",
        max_distance: "maxDistance",
        distanceThreshold: "maxDistance",
        distance_threshold: "maxDistance",
        maxDist: "maxDistance",
        max_dist: "maxDistance",
        include_vector: "includeVector",
        returnVector: "includeVector",
        return_vector: "includeVector",
        withVector: "includeVector",
        with_vector: "includeVector",
      }),
    ),
  z.object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
    queryVector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Query vector"),
    ),
    metric: z.preprocess(
      normalizeVectorMetric,
      z.enum(["cosine", "euclidean", "dot"]).optional().default("cosine"),
    ).describe("Distance metric"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(100).optional().default(10).describe("Max results"),
    ),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    minSimilarity: z.preprocess(
      coerceNumber,
      z.number().optional().describe("Minimum similarity threshold"),
    ),
    maxDistance: z.preprocess(
      coerceNumber,
      z.number().optional().describe("Maximum distance threshold"),
    ),
    returnColumns: z.preprocess(
      coerceReturnColumns,
      z
        .array(z.string())
        .optional()
        .describe("Columns to return (default: all)"),
    ),
    includeVector: z.preprocess(
      (val: unknown) => (val === null ? undefined : coerceBoolean(val)),
      z.boolean().optional().default(false).describe("Include vector in returned rows"),
    ),
  }),
);

const VECTOR_COLUMN_ITEM_NAME_KEYS = [
  "name",
  "column",
  "col",
  "field",
  "columnName",
  "column_name",
  "colName",
  "col_name",
] as const;
const VECTOR_COLUMN_ITEM_TYPE_KEYS = [
  "type",
  "dataType",
  "data_type",
  "colType",
  "col_type",
  "columnType",
  "column_type",
] as const;
const VECTOR_COLUMN_ITEM_ALL_KEYS = new Set<string>([
  ...VECTOR_COLUMN_ITEM_NAME_KEYS,
  ...VECTOR_COLUMN_ITEM_TYPE_KEYS,
]);

function splitVectorColumnDefStrings(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of input) {
    if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")" && depth > 0) {
      depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const finalTrimmed = current.trim();
  if (finalTrimmed.length > 0) parts.push(finalTrimmed);
  return parts;
}

const VectorAdditionalColumnItemSchema = z.preprocess(
  (raw: unknown) => {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      const spaceIdx = trimmed.search(/\s/);
      if (spaceIdx > 0) {
        return {
          name: trimmed.slice(0, spaceIdx).trim(),
          type: trimmed.slice(spaceIdx + 1).trim(),
        };
      }
      return { name: trimmed, type: "TEXT" };
    }
    if (
      Array.isArray(raw) &&
      raw.length >= 1 &&
      raw.length <= 2 &&
      typeof raw[0] === "string"
    ) {
      const firstElem = raw[0];
      const secondElem: unknown = raw.length > 1 ? raw[1] : undefined;
      if (
        secondElem === undefined ||
        secondElem === null ||
        typeof secondElem === "string"
      ) {
        return {
          name: firstElem,
          ...(typeof secondElem === "string" ? { type: secondElem } : {}),
        };
      }
    }
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      const record: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
      if (!("name" in record) || record["name"] === undefined) {
        for (const k of VECTOR_COLUMN_ITEM_NAME_KEYS) {
          if (k in record && record[k] !== undefined) {
            record["name"] = record[k];
            break;
          }
        }
      }
      if (!("type" in record) || record["type"] === undefined) {
        for (const k of VECTOR_COLUMN_ITEM_TYPE_KEYS) {
          if (k in record && record[k] !== undefined) {
            record["type"] = record[k];
            break;
          }
        }
      }
      if (record["type"] === null) {
        delete record["type"];
      }
      return record;
    }
    return raw;
  },
  z.object({
    name: z.string(),
    type: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z.string().optional().default("TEXT"),
    ),
  }),
);

const coerceVectorAdditionalColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return coerceVectorAdditionalColumns(parsed);
      } catch {
        // Fall through to comma-split
      }
    }
    return splitVectorColumnDefStrings(trimmed);
  }
  if (typeof val === "object" && !Array.isArray(val)) {
    if (
      val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]"
    ) {
      return Array.from(val as Iterable<unknown>);
    }
    if (
      val instanceof Map ||
      Object.prototype.toString.call(val) === "[object Map]"
    ) {
      return Array.from(
        (val as Map<unknown, unknown>).entries(),
        ([name, type]) => ({
          name,
          type: type ?? "TEXT",
        }),
      );
    }
    const record = val as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0) return [];
    const hasNameKey = VECTOR_COLUMN_ITEM_NAME_KEYS.some(
      (k) => k in record && typeof record[k] === "string",
    );
    if (hasNameKey && keys.every((k) => VECTOR_COLUMN_ITEM_ALL_KEYS.has(k))) {
      return [record];
    }
    if (
      keys.every(
        (k) =>
          typeof record[k] === "string" ||
          record[k] === null ||
          record[k] === undefined,
      )
    ) {
      return keys.map((name) => ({
        name,
        type: record[name] ?? "TEXT",
      }));
    }
  }
  return val;
};

export const VectorCreateTableSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(val, {
        table: "tableName",
        table_name: "tableName",
        name: "tableName",
        tbl: "tableName",
        database: "schema",
        db: "schema",
        alias: "schema",
        dims: "dimensions",
        dimension: "dimensions",
        dim: "dimensions",
        id_type: "idType",
        columns: "additionalColumns",
        extraColumns: "additionalColumns",
        extra_columns: "additionalColumns",
        additional_columns: "additionalColumns",
        fields: "additionalColumns",
      }),
    ),
  z.object({
    tableName: z.string().describe("Name of the vector table"),
    dimensions: z.preprocess(
      coerceNumber,
      z.number().int().min(1).describe("Number of dimensions for vectors"),
    ),
    idType: z
      .preprocess(
        (val: unknown) => {
          if (val === null) return undefined;
          if (typeof val === "string") {
            const upper = stripOuterQuotes(val).toUpperCase();
            return upper === "INT" ? "INTEGER" : upper;
          }
          return val;
        },
        z.enum(["INTEGER", "TEXT", "ANY"]).optional().default("INTEGER"),
      )
      .describe("Type of the ID column (INTEGER, TEXT, ANY)"),
    additionalColumns: z.preprocess(
      coerceVectorAdditionalColumns,
      z
        .array(VectorAdditionalColumnItemSchema)
        .optional()
        .default([])
        .describe("Additional columns"),
    ),
  }),
);

export const VectorNormalizeSchema = z.preprocess(
  (val) =>
    resolveAliases(val, {
      vec: "vector",
      v: "vector",
      embedding: "vector",
      values: "vector",
      data: "vector",
      input: "vector",
    }),
  z.object({
    vector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Vector to normalize"),
    ),
  }),
);

export const VectorDistanceSchema = z.preprocess(
  normalizeVectorDistanceInput,
  z.object({
    vector1: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("First vector"),
    ),
    vector2: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Second vector"),
    ),
    metric: z.preprocess(
      normalizeVectorMetric,
      z.enum(["cosine", "euclidean", "dot"]).optional().default("cosine"),
    ).describe("Distance metric"),
  }),
);

const BATCH_ITEM_ALIASES: Record<string, string> = {
  rowId: "id",
  row_id: "id",
  pk: "id",
  primaryKey: "id",
  primary_key: "id",
  vectorId: "id",
  vector_id: "id",
  key: "id",
  vec: "vector",
  v: "vector",
  embedding: "vector",
  values: "vector",
  meta: "metadata",
  data: "metadata",
  extra: "metadata",
  attributes: "metadata",
  properties: "metadata",
};

const coerceBatchStoreItem = (item: unknown): unknown => {
  let candidate = item;
  if (typeof candidate === "string") {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object") {
        candidate = parsed;
      }
    } catch {
      /* ignore */
    }
  }
  if (
    Array.isArray(candidate) &&
    candidate.length >= 2 &&
    candidate.length <= 3
  ) {
    const tupleItem: Record<string, unknown> = {
      id: candidate[0],
      vector: candidate[1],
    };
    if (candidate[2] !== undefined) {
      tupleItem["metadata"] = candidate[2];
    }
    return tupleItem;
  }
  return resolveAliases(candidate, BATCH_ITEM_ALIASES);
};

const isPlainItemObject = (v: unknown): v is Record<string, unknown> =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  !(v instanceof Set) &&
  Object.prototype.toString.call(v) !== "[object Set]" &&
  !(v instanceof Map) &&
  Object.prototype.toString.call(v) !== "[object Map]" &&
  !isNumericTypedArray(v) &&
  !isBigIntTypedArray(v) &&
  !isBinaryBufferOrView(v);

const isSingleTupleBatchItem = (val: unknown): boolean =>
  Array.isArray(val) &&
  (val.length === 2 || val.length === 3) &&
  (typeof val[0] === "number" ||
    typeof val[0] === "bigint" ||
    (typeof val[0] === "string" &&
      !val[0].trim().startsWith("{") &&
      !val[0].trim().startsWith("["))) &&
  isVectorLikeValue(val[1]) &&
  (val.length === 2 || isPlainItemObject(val[2]) || val[2] === undefined);

const expandDictionaryItemObject = (
  target: Record<string, unknown>,
): Record<string, unknown>[] | null => {
  const aliased = resolveAliases(target, BATCH_ITEM_ALIASES) as Record<
    string,
    unknown
  >;
  if ("id" in aliased || "vector" in aliased) {
    return null;
  }
  const entries = Object.entries(target);
  if (
    entries.length > 0 &&
    entries.every(([, v]) => {
      if (isVectorLikeValue(v)) return true;
      if (!isPlainItemObject(v)) return false;
      const aliasedV = resolveAliases(v, BATCH_ITEM_ALIASES);
      return (
        isPlainItemObject(aliasedV) &&
        ("vector" in aliasedV || "id" in aliasedV)
      );
    })
  ) {
    return entries.map(([k, v]) =>
      isPlainItemObject(v) && !isVectorLikeValue(v)
        ? { id: toSafeIdNum(k), ...v }
        : { id: toSafeIdNum(k), vector: v },
    );
  }
  return null;
};

const coerceBatchStoreItems = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    if (isSingleTupleBatchItem(val)) {
      return [val];
    }
    return (val as unknown[]).flatMap((item): unknown[] => {
      if (isPlainItemObject(item)) {
        const expanded = expandDictionaryItemObject(item);
        if (expanded !== null) {
          return expanded;
        }
      }
      return [item];
    });
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Array.from(
      (val as Map<unknown, unknown>).entries(),
      ([k, v]): Record<string, unknown> =>
        isPlainItemObject(v) ? { id: k, ...v } : { id: k, vector: v },
    );
  }
  let target = val;
  if (typeof target === "string") {
    try {
      const parsed: unknown = JSON.parse(target);
      if (Array.isArray(parsed)) return coerceBatchStoreItems(parsed);
      if (parsed !== null && typeof parsed === "object") {
        target = parsed;
      }
    } catch {
      /* ignore */
    }
    if (typeof target === "string") {
      return coerceArray(target);
    }
  }
  if (isPlainItemObject(target)) {
    const aliased = resolveAliases(target, BATCH_ITEM_ALIASES) as Record<
      string,
      unknown
    >;
    if ("id" in aliased || "vector" in aliased) {
      return [aliased];
    }
    const expanded = expandDictionaryItemObject(target);
    if (expanded !== null) {
      return expanded;
    }
  }
  return coerceArray(target);
};

const normalizeBatchStoreInput = (val: unknown): unknown => {
  const scoped = applyVectorTableScope(
    resolveAliases(val, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      idCol: "idColumn",
      id_col: "idColumn",
      id_column: "idColumn",
      pk: "idColumn",
      primaryKey: "idColumn",
      primary_key: "idColumn",
      vectorCol: "vectorColumn",
      vector_column: "vectorColumn",
      vecCol: "vectorColumn",
      vec_col: "vectorColumn",
      embeddingColumn: "vectorColumn",
      embedding_column: "vectorColumn",
      embeddingCol: "vectorColumn",
      embedding_col: "vectorColumn",
      vecColumn: "vectorColumn",
      vec_column: "vectorColumn",
      column: "vectorColumn",
      col: "vectorColumn",
      rows: "items",
      vectors: "items",
      data: "items",
      records: "items",
      entries: "items",
      batch: "items",
    }),
  );
  if (!isPlainItemObject(scoped)) {
    return scoped;
  }
  const obj = { ...scoped };
  if (obj["items"] === undefined) {
    const itemCandidate = resolveAliases(obj, BATCH_ITEM_ALIASES) as Record<
      string,
      unknown
    >;
    if (
      itemCandidate["id"] !== undefined &&
      itemCandidate["vector"] !== undefined
    ) {
      const singleItem: Record<string, unknown> = {
        id: itemCandidate["id"],
        vector: itemCandidate["vector"],
      };
      if (itemCandidate["metadata"] !== undefined) {
        singleItem["metadata"] = itemCandidate["metadata"];
      }
      obj["items"] = [singleItem];
    }
  }
  return obj;
};

export const VectorBatchStoreSchema = z.preprocess(
  normalizeBatchStoreInput,
  z.object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("id")
        .describe("ID column name (default: 'id')"),
    ),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
    items: z.preprocess(
      coerceBatchStoreItems,
      z.array(
        z.preprocess(
          coerceBatchStoreItem,
          z.object({
            id: z.preprocess(
              coerceVectorId,
              z.union([z.string(), z.number()]).describe("Row identifier"),
            ),
            vector: z
              .preprocess(
                coerceNumberArray,
                z
                  .array(z.number())
                  .min(1)
                  .describe("Vector data as array of numbers"),
              )
              .describe("Vector data"),
            metadata: z.preprocess(
              coerceVectorMetadata,
              z
                .record(z.string(), z.unknown())
                .optional()
                .describe("Additional columns to store"),
            ),
          }),
        ),
      ),
    ).describe("Array of items to store"),
  }),
);

export const VectorDeleteSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(val, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        idCol: "idColumn",
        id_col: "idColumn",
        id_column: "idColumn",
        pk: "idColumn",
        primaryKey: "idColumn",
        primary_key: "idColumn",
        id: "ids",
        rowId: "ids",
        row_id: "ids",
        rowIds: "ids",
        row_ids: "ids",
        vectorId: "ids",
        vector_id: "ids",
        vectorIds: "ids",
        vector_ids: "ids",
        values: "ids",
      }),
    ),
  z.object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("id")
        .describe("ID column name (default: 'id')"),
    ),
    ids: z.preprocess(
      coerceDeleteIds,
      z.array(z.union([z.string(), z.number()])).describe("IDs to delete"),
    ),
  }),
);

export const VectorGetSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(val, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        idCol: "idColumn",
        id_col: "idColumn",
        id_column: "idColumn",
        pk: "idColumn",
        primaryKey: "idColumn",
        primary_key: "idColumn",
        vectorCol: "vectorColumn",
        vector_column: "vectorColumn",
        vecCol: "vectorColumn",
        vec_col: "vectorColumn",
        embeddingColumn: "vectorColumn",
        embedding_column: "vectorColumn",
        embeddingCol: "vectorColumn",
        embedding_col: "vectorColumn",
        vecColumn: "vectorColumn",
        vec_column: "vectorColumn",
        column: "vectorColumn",
        col: "vectorColumn",
        ids: "id",
        rowId: "id",
        row_id: "id",
        rowIds: "id",
        row_ids: "id",
        vectorId: "id",
        vector_id: "id",
        vectorIds: "id",
        vector_ids: "id",
      }),
    ),
  z.object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("id")
        .describe("ID column name (default: 'id')"),
    ),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
    id: z.preprocess(
      coerceGetVectorId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
  }),
);

export const VectorCountSchema = z.preprocess(
  (val) =>
    normalizeVectorWhereFields(
      resolveAliases(val, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        vectorCol: "vectorColumn",
        vector_column: "vectorColumn",
        vecCol: "vectorColumn",
        vec_col: "vectorColumn",
        embeddingColumn: "vectorColumn",
        embedding_column: "vectorColumn",
        embeddingCol: "vectorColumn",
        embedding_col: "vectorColumn",
        vecColumn: "vectorColumn",
        vec_column: "vectorColumn",
        column: "vectorColumn",
        col: "vectorColumn",
        dims: "dimensions",
        dimension: "dimensions",
        condition: "conditions",
        filter: "conditions",
        where: "whereClause",
        where_clause: "whereClause",
      }),
    ),
  z.object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .describe(
          "Vector column name (required if filtering by dimensions and table lacks a dimensions column)",
        ),
    ),
    dimensions: z.preprocess(
      coerceNumber,
      z.number().int().min(1).optional().describe("Filter by dimension count"),
    ),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
  }),
);

export const VectorStatsSchema = z.preprocess(
  (val) =>
    normalizeVectorWhereFields(
      resolveAliases(val, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        vectorCol: "vectorColumn",
        vector_column: "vectorColumn",
        vecCol: "vectorColumn",
        vec_col: "vectorColumn",
        embeddingColumn: "vectorColumn",
        embedding_column: "vectorColumn",
        embeddingCol: "vectorColumn",
        embedding_col: "vectorColumn",
        vecColumn: "vectorColumn",
        vec_column: "vectorColumn",
        column: "vectorColumn",
        col: "vectorColumn",
        sample: "sampleSize",
        sample_size: "sampleSize",
        limit: "sampleSize",
        maxRows: "sampleSize",
        max_rows: "sampleSize",
        condition: "conditions",
        filter: "conditions",
        where: "whereClause",
        where_clause: "whereClause",
      }),
    ),
  z.object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
    sampleSize: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(100000).optional().default(100),
      )
      .describe("Sample size for stats calculation"),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
  }),
);

export const VectorDimensionsSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(val, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        vectorCol: "vectorColumn",
        vector_column: "vectorColumn",
        vecCol: "vectorColumn",
        vec_col: "vectorColumn",
        embeddingColumn: "vectorColumn",
        embedding_column: "vectorColumn",
        embeddingCol: "vectorColumn",
        embedding_col: "vectorColumn",
        vecColumn: "vectorColumn",
        vec_column: "vectorColumn",
        column: "vectorColumn",
        col: "vectorColumn",
      }),
    ),
  z.object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
  }),
);

// =============================================================================
// Types
// =============================================================================

export type VectorStoreInput = z.infer<typeof VectorStoreSchema>;
export type VectorSearchInput = z.infer<typeof VectorSearchSchema>;
export type VectorCreateTableInput = z.infer<typeof VectorCreateTableSchema>;
export type VectorNormalizeInput = z.infer<typeof VectorNormalizeSchema>;
export type VectorDistanceInput = z.infer<typeof VectorDistanceSchema>;
export type VectorBatchStoreInput = z.infer<typeof VectorBatchStoreSchema>;
export type VectorDeleteInput = z.infer<typeof VectorDeleteSchema>;
export type VectorGetInput = z.infer<typeof VectorGetSchema>;
export type VectorCountInput = z.infer<typeof VectorCountSchema>;
export type VectorStatsInput = z.infer<typeof VectorStatsSchema>;
export type VectorDimensionsInput = z.infer<typeof VectorDimensionsSchema>;
