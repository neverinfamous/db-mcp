/**
 * Group-Array Field Normalization Helpers for `json/aggregations-preprocess.ts`
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import { unwrapCleanListContainer } from "./admin-collection-coercers.js";
import { stripLeadingWhereSql } from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  coerceNullableStringPreservingBlank,
  isPlainRecord,
  normalizeCleanMapCondition,
} from "./validate-extract-preprocess.js";

const GROUP_ARRAY_CONDITION_KEYS = [
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
] as const;

export const normalizeGroupArrayConditionMaps = (
  safe: Record<string, unknown>,
): void => {
  for (const condKey of GROUP_ARRAY_CONDITION_KEYS) {
    if (!Object.hasOwn(safe, condKey)) {
      continue;
    }
    const condVal = safe[condKey];
    if (condVal === undefined || condVal === null) {
      continue;
    }
    if (Array.isArray(condVal)) {
      const rawMap: unknown = Reflect.get(condVal, "_rawConditionMap");
      const mapped = condVal.map(normalizeCleanMapCondition);
      if (rawMap !== undefined) {
        Object.defineProperty(mapped, "_rawConditionMap", {
          value: rawMap,
          enumerable: false,
        });
      }
      safe[condKey] = mapped;
    } else {
      safe[condKey] = normalizeCleanMapCondition(condVal);
    }
  }
};

export const coerceGroupArrayStringSlots = (
  safe: Record<string, unknown>,
): boolean => {
  for (const strKey of [
    "schema",
    "table",
    "valueColumn",
    "groupByColumn",
    "whereClause",
  ] as const) {
    const raw = safe[strKey];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw === "string") {
      const unwrapped = coerceNullableStringPreservingBlank(raw);
      if (typeof unwrapped === "symbol") {
        return false;
      }
      safe[strKey] = unwrapped;
      continue;
    }
    const items = unwrapCleanListContainer(raw);
    if (typeof items === "symbol") {
      return false;
    }
    if (items !== undefined) {
      if (items.length === 1 && typeof items[0] === "string") {
        safe[strKey] = items[0];
      } else if (
        !(strKey === "whereClause" && items.some((i) => isPlainRecord(i)))
      ) {
        // Leave non-string or multi-element identifier containers untouched for Zod rejection
        safe[strKey] = raw;
      }
    }
  }
  return true;
};

export const finalizeGroupArrayTailFields = (
  safe: Record<string, unknown>,
): boolean => {
  if (
    typeof safe["schema"] === "string" &&
    safe["schema"].trim() !== "" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    applySchemaToTable(safe, true);
    Reflect.deleteProperty(safe, "schema");
  } else if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  for (const nullableKey of [
    "groupByColumn",
    "conditions",
    "whereClause",
    "allowExpressions",
    "limit",
    "offset",
  ] as const) {
    if (safe[nullableKey] === null || safe[nullableKey] === undefined) {
      Reflect.deleteProperty(safe, nullableKey);
    }
  }

  if (typeof safe["whereClause"] === "string") {
    safe["whereClause"] = stripLeadingWhereSql(safe["whereClause"]);
  }
  if (typeof safe["conditions"] === "string") {
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(safe["conditions"]);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Non-JSON string in conditions is treated as SQL WHERE clause
    }
    if (!parsedIsStructured && safe["conditions"].trim().length > 0) {
      safe["conditions"] = stripLeadingWhereSql(safe["conditions"]);
    }
  }

  if (
    safe["allowExpressions"] !== undefined &&
    typeof safe["allowExpressions"] === "object"
  ) {
    return false;
  }
  for (const intKey of ["limit", "offset"] as const) {
    const v = safe[intKey];
    if (v !== undefined && (typeof v === "object" || typeof v === "boolean")) {
      return false;
    }
  }
  return true;
};

export const GROUP_ARRAY_PREPROCESS_ERROR = INVALID_JSON_CORE_INPUT;
