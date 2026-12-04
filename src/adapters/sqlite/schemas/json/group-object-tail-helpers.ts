/**
 * Condition-Map & Tail Normalization Helpers for `json/group-object-preprocess.ts`
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import {
  coerceCreateCollectionBoolean,
  unwrapCleanListContainer,
} from "./admin-collection-coercers.js";
import { stripLeadingWhereSql } from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { GROUP_OBJECT_CONDITION_KEYS } from "./group-object-aliases.js";
import { coerceJsonSelectQueryInt } from "./select-query-preprocess.js";
import { normalizeCleanMapCondition } from "./validate-extract-preprocess.js";

function defineProp(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function normalizeGroupObjectConditionMaps(
  safe: Record<string, unknown>,
): void {
  for (const condKey of GROUP_OBJECT_CONDITION_KEYS) {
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
      defineProp(safe, condKey, mapped);
    } else {
      const setItems = unwrapCleanListContainer(condVal);
      defineProp(
        safe,
        condKey,
        Array.isArray(setItems) ? setItems : normalizeCleanMapCondition(condVal),
      );
    }
  }
}

export function applyGroupObjectSchemaAndSqlPrefix(
  safe: Record<string, unknown>,
  isCodeMode: boolean,
): void {
  // Fold schema + table; only allow swapped (table, main|temp) in Code Mode.
  // Preserve blank schema so JsonGroupObjectPostPreprocessSchema reports VALIDATION_ERROR.
  if (
    typeof safe["schema"] === "string" &&
    safe["schema"].trim() !== "" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    applySchemaToTable(safe, isCodeMode);
    Reflect.deleteProperty(safe, "schema");
  } else if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  if (typeof safe["whereClause"] === "string") {
    defineProp(safe, "whereClause", stripLeadingWhereSql(safe["whereClause"]));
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
      defineProp(safe, "conditions", stripLeadingWhereSql(safe["conditions"]));
    }
  }
}

export function coerceGroupObjectTailScalars(
  safe: Record<string, unknown>,
): boolean {
  if (safe["allowExpressions"] !== undefined) {
    if (typeof safe["allowExpressions"] === "object") {
      return false;
    }
    const coercedBool = coerceCreateCollectionBoolean(safe["allowExpressions"]);
    if (coercedBool === INVALID_JSON_CORE_INPUT) {
      return false;
    }
    defineProp(safe, "allowExpressions", coercedBool);
  }

  for (const intKey of ["limit", "offset"] as const) {
    const v = safe[intKey];
    if (v !== undefined) {
      if (typeof v === "object" || typeof v === "boolean") {
        return false;
      }
      defineProp(safe, intKey, coerceJsonSelectQueryInt(v));
    }
  }
  return true;
}
