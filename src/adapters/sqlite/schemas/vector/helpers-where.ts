/**
 * Shared Strict Preprocessing Helpers for Vector Where-Filtered Schemas
 * Centralizes `_rawConditionMap` sanitization and JSON WHERE validation
 * across `search`, `count`, and `stats` validation schemas.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../codemode/normalization/primitives.js";
import { nullToUndefined } from "../text/search-helpers.js";
import { WhereConditionSchema } from "../where.js";
import { normalizeVectorWhereFields } from "./helpers-id-meta.js";
import {
  hasInvalidVectorInputValue,
  INVALID_VECTOR_INPUT,
  preprocessStrictVectorParams,
} from "./helpers-strict.js";
import { unwrapVectorTupleOrMapParams } from "./helpers-unwrap.js";

export const NullableOptionalString = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);

export const VectorConditionsFieldSchema = z.preprocess(
  nullToUndefined,
  z
    .union([
      z.array(WhereConditionSchema),
      z.record(z.string(), z.unknown()),
      z.string(),
    ])
    .optional(),
);

export const VectorWhereFieldSchema = z.preprocess(
  nullToUndefined,
  z
    .union([
      z.string(),
      z.record(z.string(), z.unknown()),
      z.array(WhereConditionSchema),
    ])
    .optional(),
);

/**
 * Validate and strip Code Mode's non-enumerable `_rawConditionMap` marker from
 * `conditions` arrays so strict own-key checks allow legitimate Code Mode calls
 * while still rejecting arbitrary dirty containers or unsafe map values.
 */
export function stripInternalConditionMapMarker(val: unknown): unknown {
  if (
    typeof val !== "object" ||
    val === null ||
    Array.isArray(val) ||
    !isPlainZeroArgObject(val) ||
    !("conditions" in val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.prototype.hasOwnProperty.call(val, "__proto__") ||
    Object.getOwnPropertyNames(val).includes("__proto__")
  ) {
    return val;
  }
  const cond: unknown = Reflect.get(val, "conditions");
  if (!Array.isArray(cond)) {
    return val;
  }
  const desc = Object.getOwnPropertyDescriptor(cond, "_rawConditionMap");
  if (
    desc === undefined ||
    desc.enumerable ||
    !desc.configurable ||
    desc.writable ||
    Object.getOwnPropertySymbols(cond).length > 0 ||
    Object.prototype.hasOwnProperty.call(cond, "__proto__")
  ) {
    return val;
  }
  const ownNames = Object.getOwnPropertyNames(cond);
  for (const key of ownNames) {
    if (key === "length" || key === "_rawConditionMap") {
      continue;
    }
    const idx = Number(key);
    if (
      !Number.isInteger(idx) ||
      idx < 0 ||
      idx >= cond.length ||
      String(idx) !== key
    ) {
      return val;
    }
  }
  if (hasInvalidVectorInputValue(desc.value)) {
    return INVALID_VECTOR_INPUT;
  }
  return {
    ...Object.fromEntries(Object.entries(val)),
    conditions: Array.from(cond),
  };
}

/**
 * Run strict vector preprocessing + WHERE normalization + JSON string condition
 * container validation for vector tools that support `conditions`/`whereClause`.
 */
export function preprocessStrictVectorWhereParams(
  val: unknown,
  options: {
    aliasMap: Record<string, string>;
    methodName: "search" | "count" | "stats";
    allowedBinaryKeys?: ReadonlySet<string>;
    isCodeMode?: boolean;
  },
): unknown {
  const cleanVal = stripInternalConditionMapMarker(val);
  if (cleanVal === INVALID_VECTOR_INPUT) {
    return INVALID_VECTOR_INPUT;
  }
  const isCodeMode = options.isCodeMode ?? true;
  return preprocessStrictVectorParams(cleanVal, {
    aliasMap: options.aliasMap,
    unwrap: (input) =>
      stripInternalConditionMapMarker(
        unwrapVectorTupleOrMapParams(input, options.methodName, "table"),
      ),
    ...(options.allowedBinaryKeys !== undefined
      ? { allowedBinaryKeys: options.allowedBinaryKeys }
      : {}),
    ...(options.isCodeMode !== undefined
      ? { isCodeMode: options.isCodeMode }
      : {}),
    postUnwrapNormalize: (record) => {
      const normalized = normalizeVectorWhereFields(record, isCodeMode);
      if (!isPlainZeroArgObject(normalized)) {
        return normalized;
      }
      const out = Object.fromEntries(Object.entries(normalized));
      for (const whereKey of ["conditions", "whereClause"] as const) {
        const rawWhere = out[whereKey];
        if (typeof rawWhere === "string") {
          const trimmed = rawWhere.trim();
          if (
            (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
            (trimmed.startsWith("[") && trimmed.endsWith("]"))
          ) {
            try {
              const parsedWhere: unknown = JSON.parse(trimmed);
              if (
                typeof parsedWhere === "object" &&
                parsedWhere !== null &&
                hasInvalidVectorInputValue(parsedWhere)
              ) {
                return INVALID_VECTOR_INPUT;
              }
            } catch {
              // Allow invalid JSON / SQL whereClause to proceed to Zod or SQL validation
            }
          }
        }
      }
      return out;
    },
  });
}
