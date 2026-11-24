/**
 * Direct MCP Input Preprocessor for `sqlite_detect_query_anomalies`
 *
 * Cycle-free companion module (imports only `utils/`, `schemas/where.js`, and
 * `anomaly-dirty-guards.js`).
 */

import {
  splitDottedTableColumn,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import {
  CONDITION_SLOT_KEYS,
  FORBIDDEN_ANOMALY_OWN_KEYS,
  defineCleanAnomalyProp,
  hasDeepDirtyNonConditionValue,
  hasDirtyDirectConditionPayload,
  hasForbiddenAnomalyOwnKeys,
} from "./anomaly-dirty-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects, cycles, or dirty inputs. */
export const INVALID_ANOMALY_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-anomaly-direct-input",
);

const TABLE_SLOT_KEYS = ["table", "tableName", "tbl", "name"] as const;
const SCHEMA_SLOT_KEYS = ["schema", "database", "db", "alias"] as const;
const COLUMN_SLOT_KEYS = ["column", "columnName", "col"] as const;

const DOCUMENTED_DIRECT_ANOMALY_KEYS = new Set<string>([
  ...TABLE_SLOT_KEYS,
  ...SCHEMA_SLOT_KEYS,
  ...COLUMN_SLOT_KEYS,
  "columns",
  "threshold",
  "limit",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
]);

/** Direct registration preprocessor for `DetectAnomaliesSchema.conditions` rejecting Sets, Maps, dirty/cyclic payloads. */
export const coerceDirectAnomalyConditionsReg = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDirtyDirectConditionPayload(val, new WeakSet())) {
    return val;
  }
  return normalizeConditions(val);
};

const promoteCanonicalWins = (
  rec: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  if (rec[canonicalKey] !== undefined) {
    return;
  }
  for (const aliasKey of aliasKeys) {
    const val = rec[aliasKey];
    if (val !== undefined) {
      defineCleanAnomalyProp(rec, canonicalKey, val);
      return;
    }
  }
};

const collectCleanDirectAnomalyEntries = (
  rawVal: Record<string, unknown>,
  seen: WeakSet<object>,
): Record<string, unknown> | typeof INVALID_ANOMALY_DIRECT_INPUT => {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (FORBIDDEN_ANOMALY_OWN_KEYS.has(k)) {
      return INVALID_ANOMALY_DIRECT_INPUT;
    }
    if (DOCUMENTED_DIRECT_ANOMALY_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      if (CONDITION_SLOT_KEYS.has(k)) {
        if (k === "where" && typeof v === "string") {
          defineCleanAnomalyProp(clean, k, v);
          continue;
        }
        if (hasDirtyDirectConditionPayload(v, seen)) {
          return INVALID_ANOMALY_DIRECT_INPUT;
        }
        defineCleanAnomalyProp(clean, k, v);
        continue;
      }
      if (k === "whereClause") {
        if (typeof v === "object" || hasDeepDirtyNonConditionValue(v, seen)) {
          return INVALID_ANOMALY_DIRECT_INPUT;
        }
        defineCleanAnomalyProp(clean, k, v);
        continue;
      }
      if (hasDeepDirtyNonConditionValue(v, seen)) {
        return INVALID_ANOMALY_DIRECT_INPUT;
      }
      if (
        (k === "threshold" || k === "limit") &&
        typeof v === "number" &&
        Object.is(v, -0)
      ) {
        defineCleanAnomalyProp(clean, k, 0);
        continue;
      }
      defineCleanAnomalyProp(clean, k, v);
      continue;
    }

    if (hasDeepDirtyNonConditionValue(v, seen)) {
      return INVALID_ANOMALY_DIRECT_INPUT;
    }
    defineCleanAnomalyProp(clean, k, v);
  }
  return clean;
};

const resolveDirectAnomalyTableAndFilters = (
  clean: Record<string, unknown>,
): void => {
  const hasExplicitTableSlot = TABLE_SLOT_KEYS.some((k) =>
    Object.hasOwn(clean, k),
  );
  promoteCanonicalWins(clean, "table", ["tableName", "tbl", "name"]);
  promoteCanonicalWins(clean, "schema", ["database", "db", "alias"]);
  promoteCanonicalWins(clean, "column", ["columnName", "col"]);

  if (!hasExplicitTableSlot && clean["table"] === undefined) {
    if (typeof clean["column"] === "string") {
      const rawCol = clean["column"].trim();
      const unqCol = unquoteIdentifier(rawCol);
      const split =
        splitDottedTableColumn(rawCol) ??
        (unqCol !== rawCol ? splitDottedTableColumn(unqCol) : null);
      if (split !== null) {
        defineCleanAnomalyProp(clean, "table", split.table);
        defineCleanAnomalyProp(clean, "column", split.column);
      }
    } else if (
      Array.isArray(clean["columns"]) &&
      clean["columns"].length > 0 &&
      typeof clean["columns"][0] === "string"
    ) {
      const firstCol = clean["columns"][0].trim();
      const unqFirst = unquoteIdentifier(firstCol);
      const split =
        splitDottedTableColumn(firstCol) ??
        (unqFirst !== firstCol ? splitDottedTableColumn(unqFirst) : null);
      if (split !== null) {
        defineCleanAnomalyProp(clean, "table", split.table);
      }
    }
  }

  for (const condAlias of ["condition", "filter"] as const) {
    if (!Object.hasOwn(clean, condAlias)) continue;
    const aliasVal = clean[condAlias];
    if (clean["conditions"] === undefined) {
      defineCleanAnomalyProp(clean, "conditions", aliasVal);
    }
    Reflect.deleteProperty(clean, condAlias);
  }

  if (Object.hasOwn(clean, "where")) {
    const whereVal = clean["where"];
    Reflect.deleteProperty(clean, "where");
    if (typeof whereVal === "string") {
      if (clean["whereClause"] === undefined) {
        defineCleanAnomalyProp(clean, "whereClause", whereVal);
      }
    } else if (Array.isArray(whereVal) || isRecord(whereVal)) {
      if (clean["conditions"] === undefined) {
        defineCleanAnomalyProp(clean, "conditions", whereVal);
      }
    } else if (clean["whereClause"] === undefined) {
      defineCleanAnomalyProp(clean, "whereClause", whereVal);
    }
  }

  if (typeof clean["conditions"] === "string") {
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(clean["conditions"]);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Non-JSON predicate string flows into whereClause when unset
    }
    if (!parsedIsStructured && clean["whereClause"] === undefined) {
      defineCleanAnomalyProp(clean, "whereClause", clean["conditions"]);
      Reflect.deleteProperty(clean, "conditions");
    }
  }

  if (clean["conditions"] !== undefined) {
    defineCleanAnomalyProp(
      clean,
      "conditions",
      normalizeConditions(clean["conditions"]),
    );
  }
};

/**
 * Direct MCP preprocessor for `sqlite_detect_query_anomalies`.
 * Rejects non-plain objects, containers (`Set`/`Map`/tuples), Symbols, functions,
 * BigInt, non-finite numbers, own `__proto__`/`constructor`/`prototype` keys,
 * cyclic references, and blank canonical overrides while preserving literal
 * documented aliases and omitted-`table` dotted `column` resolution.
 */
export const preprocessDetectAnomaliesDirectInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenAnomalyOwnKeys(rawVal)
  ) {
    return INVALID_ANOMALY_DIRECT_INPUT;
  }

  const clean = collectCleanDirectAnomalyEntries(rawVal, new WeakSet([rawVal]));
  if (typeof clean === "symbol") {
    return clean;
  }
  resolveDirectAnomalyTableAndFilters(clean);
  return clean;
};
