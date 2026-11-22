/**
 * Direct MCP Validation Schemas for Vector Part 1
 * (`sqlite_vector_create_table` and `sqlite_vector_store`)
 *
 * Cycle-free (zero imports from `codemode/` or `tools/`), strictly validates
 * literal Direct MCP payloads without Code Mode container/wrapper heuristics.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceNumberArray,
  isBinaryBufferOrView,
  isNumericTypedArray,
} from "./helpers-coercion.js";
import {
  cleanupStrictVectorRecord,
  INVALID_VECTOR_INPUT,
} from "./helpers-strict.js";
import {
  coerceVectorAdditionalColumns,
  VECTOR_CREATE_TABLE_ALIASES,
  VectorAdditionalColumnItemSchema,
} from "./create-table-schema.js";
import { VECTOR_STORE_ALIASES } from "./store-schema.js";
import {
  applyDirectLiteralTableScope,
  extractDirectExplicitVectorSchema,
  hasInvalidDirectInputValue,
  validateDirectRootContainer,
} from "./direct-strict-guards.js";

export { extractDirectExplicitVectorSchema };

const STRICT_NUMERIC_TOKEN_RE =
  /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const STRICT_DECIMAL_INT_RE = /^[+-]?\d+$/;

const DIRECT_STORE_BINARY_KEYS: ReadonlySet<string> = new Set([
  "vector",
  "vec",
  "embedding",
]);

function preprocessDirectCreateTableParams(val: unknown): unknown {
  const checked = validateDirectRootContainer(
    val,
    VECTOR_CREATE_TABLE_ALIASES,
    ["tableName", "schema", "dimensions", "idType", "additionalColumns"],
    new Set(),
  );
  if (checked.kind === "passthrough") return checked.value;

  const moved = resolveAliasesMoved(checked.record, VECTOR_CREATE_TABLE_ALIASES);
  if (!isPlainZeroArgObject(moved)) return moved;

  const scoped = applyDirectLiteralTableScope(moved, "tableName");
  return cleanupStrictVectorRecord(scoped, VECTOR_CREATE_TABLE_ALIASES);
}

const coerceDirectDimensions = (val: unknown): unknown => {
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "" || !STRICT_DECIMAL_INT_RE.test(trimmed)) {
      return val;
    }
    const n = Number(trimmed);
    return Object.is(n, -0) ? 0 : n;
  }
  return val;
};

const coerceDirectIdType = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const upper = val.toUpperCase();
    return upper === "INT" ? "INTEGER" : upper;
  }
  return val;
};

const coerceDirectAdditionalColumnsField = (val: unknown): unknown => {
  if (val === null) return undefined;
  const parsed = coerceVectorAdditionalColumns(val, true);
  if (
    parsed !== INVALID_VECTOR_INPUT &&
    hasInvalidDirectInputValue(parsed, { allowedBinaryKeys: new Set() })
  ) {
    return INVALID_VECTOR_INPUT;
  }
  return parsed;
};

export const VectorCreateTableDirectPostPreprocessSchema = z
  .object({
    tableName: z.string().describe("Name of the vector table"),
    dimensions: z.preprocess(
      coerceDirectDimensions,
      z.number().int().min(1).describe("Number of dimensions for vectors"),
    ),
    idType: z
      .preprocess(
        coerceDirectIdType,
        z.enum(["INTEGER", "TEXT", "ANY"]).optional().default("INTEGER"),
      )
      .describe("Type of the ID column (INTEGER, TEXT, ANY)"),
    additionalColumns: buildValidatedPreprocessSchema(
      coerceDirectAdditionalColumnsField,
      INVALID_VECTOR_INPUT,
      z
        .array(VectorAdditionalColumnItemSchema)
        .optional()
        .default([])
        .describe("Additional columns"),
      "Invalid additionalColumns: expected an array of column definitions or column-type map",
    )
      .optional()
      .default([]),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_create_table`. */
export const VectorCreateTableDirectValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDirectCreateTableParams,
    INVALID_VECTOR_INPUT,
    VectorCreateTableDirectPostPreprocessSchema,
  );

const coerceDirectStoreId = (val: unknown): unknown =>
  typeof val === "number" && Object.is(val, -0) ? 0 : val;

const coerceDirectStoreVector = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    return val.map((item: unknown) =>
      typeof item === "number" && Object.is(item, -0) ? 0 : item,
    );
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return val;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.every(
            (el: unknown) => typeof el === "number" && Number.isFinite(el),
          )
        ) {
          return parsed.map((el: number) => (Object.is(el, -0) ? 0 : el));
        }
      } catch {
        return val;
      }
      return val;
    }
    if (trimmed.includes(",") && !trimmed.startsWith("{")) {
      const parts = trimmed.split(",").map((s) => s.trim());
      if (parts.some((p) => p.length === 0)) return val;
      const nums: number[] = [];
      for (const part of parts) {
        if (!STRICT_NUMERIC_TOKEN_RE.test(part)) return val;
        const n = Number(part);
        if (!Number.isFinite(n)) return val;
        nums.push(Object.is(n, -0) ? 0 : n);
      }
      return nums;
    }
    return val;
  }
  if (isNumericTypedArray(val) || isBinaryBufferOrView(val)) {
    return coerceNumberArray(val);
  }
  return val;
};

function parseDirectStoreMetadataString(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "") return raw;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        isPlainZeroArgObject(parsed) &&
        !hasInvalidDirectInputValue(parsed, {
          allowedBinaryKeys: new Set(),
          insideMetadata: true,
        })
      ) {
        return parsed;
      }
      if (isPlainZeroArgObject(parsed)) {
        return INVALID_VECTOR_INPUT;
      }
    } catch {
      return raw;
    }
  }
  return raw;
}

function preprocessDirectStoreParams(val: unknown): unknown {
  const checked = validateDirectRootContainer(
    val,
    VECTOR_STORE_ALIASES,
    ["table", "schema", "idColumn", "vectorColumn", "id", "vector", "metadata"],
    DIRECT_STORE_BINARY_KEYS,
  );
  if (checked.kind === "passthrough") return checked.value;

  const moved = resolveAliasesMoved(checked.record, VECTOR_STORE_ALIASES);
  if (!isPlainZeroArgObject(moved)) return moved;

  const scoped = applyDirectLiteralTableScope(moved, "table");
  const cleaned = cleanupStrictVectorRecord(scoped, VECTOR_STORE_ALIASES);
  if (!isPlainZeroArgObject(cleaned)) return cleaned;

  const out = Object.fromEntries(Object.entries(cleaned));
  if (out["metadata"] === null) {
    Reflect.deleteProperty(out, "metadata");
  } else if (typeof out["metadata"] === "string") {
    const parsedMeta = parseDirectStoreMetadataString(out["metadata"]);
    if (parsedMeta === INVALID_VECTOR_INPUT) {
      return INVALID_VECTOR_INPUT;
    }
    out["metadata"] = parsedMeta;
  }
  return out;
}

export const VectorStoreDirectPostPreprocessSchema = z
  .object({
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
      coerceDirectStoreId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
    vector: z.preprocess(
      coerceDirectStoreVector,
      z.array(z.number()).min(1).describe("Vector data as array of numbers"),
    ),
    metadata: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Additional columns to store"),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_store`. */
export const VectorStoreDirectValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDirectStoreParams,
    INVALID_VECTOR_INPUT,
    VectorStoreDirectPostPreprocessSchema,
  );
