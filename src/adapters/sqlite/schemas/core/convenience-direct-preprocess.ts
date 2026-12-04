/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_count` and `sqlite_exists`.
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, blank canonical overrides, and Code Mode positional/dotted/
 * scalar coercions, while resolving documented registration aliases literally.
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  applySchemaToTable,
  copySafePlainRecord,
} from "./upsert-and-batch-coercion.js";
import {
  COUNT_ALIAS_MAP,
  EXISTS_ALIAS_MAP,
  INVALID_CORE_CONVENIENCE_INPUT,
} from "./convenience-preprocess.js";
import {
  coerceDirectOptionalRegistrationConditions,
  directNullToUndefined,
  hasDeepDirtyDirectValue,
} from "./direct-dirty-guards.js";

export {
  coerceDirectOptionalRegistrationConditions,
  directNullToUndefined,
  hasDeepDirtyDirectValue,
};

export const TABLE_DIRECT_KEYS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
] as const;

export const SCHEMA_DIRECT_KEYS = ["schema", "database", "db", "alias"] as const;

const COLUMN_DIRECT_KEYS = [
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "valueColumn",
  "value_column",
  "targetColumn",
  "target_column",
] as const;

export const FILTER_DIRECT_KEYS = [
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where_clause",
  "where",
] as const;

const EXISTS_DIRECT_KEYS: readonly string[] = [
  ...TABLE_DIRECT_KEYS,
  ...SCHEMA_DIRECT_KEYS,
  ...FILTER_DIRECT_KEYS,
];

const COUNT_DIRECT_KEYS: readonly string[] = [
  ...EXISTS_DIRECT_KEYS,
  ...COLUMN_DIRECT_KEYS,
  "distinct",
];

export const TABLE_ALIAS_ONLY = TABLE_DIRECT_KEYS.filter((k) => k !== "table");
export const SCHEMA_ALIAS_ONLY = SCHEMA_DIRECT_KEYS.filter(
  (k) => k !== "schema",
);
const COLUMN_ALIAS_ONLY = COLUMN_DIRECT_KEYS.filter((k) => k !== "column");

export const omitNullishDocumentedKeys = (
  obj: Record<string, unknown>,
  documentedKeys: readonly string[],
): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (documentedKeys.includes(k) && (v === null || v === undefined)) {
      continue;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

export const stripBlankAliasesWhenCanonicalPopulated = (
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  const canon = obj[canonicalKey];
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  for (const k of aliasKeys) {
    const val = obj[k];
    if (typeof val === "string" && val.trim() === "") {
      Reflect.deleteProperty(obj, k);
    }
  }
};

export const resolveDocumentedAliasesMoved = (
  obj: Record<string, unknown>,
  aliasMap: Record<string, string>,
): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (!(alias in copy) || copy[alias] === undefined) {
      continue;
    }
    if (copy[canonical] === undefined) {
      Object.defineProperty(copy, canonical, {
        value: copy[alias],
        enumerable: true,
        writable: true,
        configurable: true,
      });
      Reflect.deleteProperty(copy, alias);
    } else if (Object.is(copy[alias], copy[canonical])) {
      Reflect.deleteProperty(copy, alias);
    }
  }
  return copy;
};

export const normalizeDirectFilterSlots = (
  target: Record<string, unknown>,
): void => {
  for (const condAlias of ["condition", "filter"] as const) {
    if (!(condAlias in target)) {
      continue;
    }
    const aliasVal = target[condAlias];
    if (target["conditions"] === undefined) {
      target["conditions"] = aliasVal;
      Reflect.deleteProperty(target, condAlias);
    } else if (Object.is(aliasVal, target["conditions"])) {
      Reflect.deleteProperty(target, condAlias);
    }
  }

  if ("where" in target) {
    const whereVal = target["where"];
    if (typeof whereVal === "string") {
      if (target["whereClause"] === undefined) {
        target["whereClause"] = whereVal;
        Reflect.deleteProperty(target, "where");
      } else if (Object.is(whereVal, target["whereClause"])) {
        Reflect.deleteProperty(target, "where");
      }
    } else if (Array.isArray(whereVal) || isRecord(whereVal)) {
      if (target["conditions"] === undefined) {
        target["conditions"] = whereVal;
        Reflect.deleteProperty(target, "where");
      }
    } else if (target["whereClause"] === undefined) {
      target["whereClause"] = whereVal;
      Reflect.deleteProperty(target, "where");
    }
  }

  if (typeof target["conditions"] === "string") {
    const condStr = target["conditions"];
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(condStr);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Non-JSON conditions strings are raw SQL WHERE predicates
    }
    if (!parsedIsStructured && target["whereClause"] === undefined) {
      target["whereClause"] = condStr;
      Reflect.deleteProperty(target, "conditions");
    }
  }

  if (typeof target["whereClause"] === "string") {
    if (/^\s*where\s*$/i.test(target["whereClause"])) {
      target["whereClause"] = "";
    } else if (/^\s*where(?:\s+\S|\s*\()/i.test(target["whereClause"])) {
      target["whereClause"] = target["whereClause"]
        .replace(/^\s*where(?:\s+|(?=\())/i, "")
        .trim();
    }
  }
};

const preprocessDirectConvenienceObject = (
  rawVal: unknown,
  documentedKeys: readonly string[],
  aliasMap: Record<string, string>,
  includeColumnFields: boolean,
): unknown => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasDeepDirtyDirectValue(rawVal)
  ) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  const cleaned = omitNullishDocumentedKeys(safeObj, documentedKeys);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "schema", SCHEMA_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "whereClause", [
    "where_clause",
  ]);
  if (includeColumnFields) {
    stripBlankAliasesWhenCanonicalPopulated(
      cleaned,
      "column",
      COLUMN_ALIAS_ONLY,
    );
  }

  const directAliasMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(aliasMap)) {
    if (k !== "condition" && k !== "filter" && k !== "where") {
      directAliasMap[k] = v;
    }
  }

  const resolved = resolveDocumentedAliasesMoved(cleaned, directAliasMap);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "schema", SCHEMA_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "whereClause", [
    "where_clause",
  ]);
  if (includeColumnFields) {
    stripBlankAliasesWhenCanonicalPopulated(
      resolved,
      "column",
      COLUMN_ALIAS_ONLY,
    );
  }

  normalizeDirectFilterSlots(resolved);

  // [INVARIANT] Fold valid non-blank `schema` into `table` literally (`allowSwappedMainTemp = false`).
  if (
    typeof resolved["schema"] === "string" &&
    resolved["schema"].trim().length > 0 &&
    typeof resolved["table"] === "string" &&
    resolved["table"].trim().length > 0
  ) {
    applySchemaToTable(resolved, false);
    Reflect.deleteProperty(resolved, "schema");
  }

  return resolved;
};

/** Direct MCP preprocessor for `sqlite_count`. */
export const preprocessCountDirectInput = (rawVal: unknown): unknown =>
  preprocessDirectConvenienceObject(rawVal, COUNT_DIRECT_KEYS, COUNT_ALIAS_MAP, true);

/** Direct MCP preprocessor for `sqlite_exists`. */
export const preprocessExistsDirectInput = (rawVal: unknown): unknown =>
  preprocessDirectConvenienceObject(
    rawVal,
    EXISTS_DIRECT_KEYS,
    EXISTS_ALIAS_MAP,
    false,
  );
