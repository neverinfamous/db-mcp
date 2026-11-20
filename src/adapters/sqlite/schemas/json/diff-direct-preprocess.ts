/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_json_diff`.
 *
 * Cycle-free companion module (no imports from `tools/`, `codemode/`, or
 * `diff-preprocess.ts`). Enforces deterministic literal Direct MCP input
 * hygiene (`allowSwappedMainTemp = false`), canonical key precedence
 * (preserving blank canonical overrides), leading `WHERE` SQL stripping,
 * and strict container/prototype/cycle checks.
 */

import { mergeConditionStringIntoWhereClause } from "../../../../utils/conditions-polymorphism.js";
import { hasExtraContainerProperties, isRecord } from "../../../../utils/type-guards.js";
import { splitTopLevelCommaPaths } from "../../../../utils/validate-json-path.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import {
  hasDirtyCoreDirectValue,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import {
  defineDirectProp,
  extractTopLevelDirectRecord,
  foldDirectSchemaIntoTable,
  hasSparseArrayDeep,
  promoteAliasGroupCanonicalWins,
  stripLeadingWhereSql,
  validateDirectScalarAndUnknownKeys,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  JSON_DIFF_COLUMN_ALIASES,
  JSON_DIFF_CONDITIONS_ALIASES,
  JSON_DIFF_LIMIT_ALIASES,
  JSON_DIFF_OFFSET_ALIASES,
  JSON_DIFF_ONLY_DIFF_ALIASES,
  JSON_DIFF_PATH1_ALIASES,
  JSON_DIFF_PATH2_ALIASES,
  JSON_DIFF_PATHS_ALIASES,
  JSON_DIFF_SCHEMA_ALIASES,
  JSON_DIFF_TABLE_ALIASES,
  JSON_DIFF_WHERE_ALIASES,
} from "./diff-aliases.js";

const JSON_DIFF_NULLABLE_KEYS = new Set<string>([
  "table",
  ...JSON_DIFF_TABLE_ALIASES,
  "schema",
  ...JSON_DIFF_SCHEMA_ALIASES,
  "column",
  ...JSON_DIFF_COLUMN_ALIASES,
  "path1",
  ...JSON_DIFF_PATH1_ALIASES,
  "path2",
  ...JSON_DIFF_PATH2_ALIASES,
  "paths",
  ...JSON_DIFF_PATHS_ALIASES,
  "conditions",
  ...JSON_DIFF_CONDITIONS_ALIASES,
  "whereClause",
  ...JSON_DIFF_WHERE_ALIASES,
  "limit",
  ...JSON_DIFF_LIMIT_ALIASES,
  "offset",
  ...JSON_DIFF_OFFSET_ALIASES,
  "onlyDifferences",
  ...JSON_DIFF_ONLY_DIFF_ALIASES,
]);

const JSON_DIFF_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "path1",
  "path2",
  "paths",
  "conditions",
  "whereClause",
  "limit",
  "offset",
  "onlyDifferences",
]);

const JSON_DIFF_SCALAR_KEYS = [
  "table",
  "schema",
  "column",
  "path1",
  "path2",
  "whereClause",
] as const;

const normalizeDirectDiffFilters = (safe: Record<string, unknown>): boolean => {
  promoteAliasGroupCanonicalWins(safe, "conditions", JSON_DIFF_CONDITIONS_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "whereClause", ["where_clause"]);

  if (Object.prototype.hasOwnProperty.call(safe, "where")) {
    const whereVal = safe["where"];
    Reflect.deleteProperty(safe, "where");
    if (
      hasDirtyConditionPayload(whereVal, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(whereVal)
    ) {
      return false;
    }
    if (typeof whereVal === "string") {
      if (safe["whereClause"] === undefined) {
        defineDirectProp(safe, "whereClause", whereVal);
      }
    } else if (Array.isArray(whereVal) || isRecord(whereVal)) {
      if (safe["conditions"] === undefined) {
        defineDirectProp(safe, "conditions", whereVal);
      }
    } else if (safe["whereClause"] === undefined) {
      defineDirectProp(safe, "whereClause", whereVal);
    }
  }

  if (Object.prototype.hasOwnProperty.call(safe, "whereClause")) {
    const whereClauseVal = safe["whereClause"];
    if (
      Array.isArray(whereClauseVal) ||
      hasDirtyCoreDirectValue(whereClauseVal, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(whereClauseVal)
    ) {
      return false;
    }
    if (typeof whereClauseVal === "string") {
      defineDirectProp(
        safe,
        "whereClause",
        stripLeadingWhereSql(whereClauseVal),
      );
    }
  }

  if (Object.prototype.hasOwnProperty.call(safe, "conditions")) {
    const condVal = safe["conditions"];
    if (
      hasDirtyConditionPayload(condVal, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(condVal)
    ) {
      return false;
    }
    if (typeof condVal === "string") {
      let parsedIsStructured = false;
      try {
        const parsed: unknown = JSON.parse(condVal);
        parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
      } catch {
        // Non-JSON string in conditions is treated as SQL WHERE clause when unset
      }
      if (!parsedIsStructured && condVal.trim().length > 0) {
        defineDirectProp(safe, "conditions", stripLeadingWhereSql(condVal));
      }
      mergeConditionStringIntoWhereClause(safe);
    }
  }

  return true;
};

const hasDirtyDiffPathsArray = (
  items: readonly unknown[],
  seen: WeakSet<object>,
): boolean => {
  if (
    hasExtraContainerProperties(items, true) ||
    hasForbiddenCoreOwnKeys(items) ||
    hasSparseArrayDeep(items)
  ) {
    return true;
  }
  return items.some(
    (item) =>
      typeof item === "bigint" || hasDirtyCoreDirectValue(item, seen, false),
  );
};

const parseDirectStringPaths = (
  rawStr: string,
  seen: WeakSet<object>,
): unknown[] | null => {
  const trimmed = rawStr.trim();
  if (trimmed === "") {
    return [];
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const items: unknown[] = parsed;
        if (hasDirtyDiffPathsArray(items, seen)) {
          return null;
        }
        return items;
      }
    } catch {
      // Fall through to treat malformed JSON array text as a single invalid path
    }
    return [trimmed];
  }
  if (trimmed.includes(",")) {
    return splitTopLevelCommaPaths(trimmed).filter((s) => s.length > 0);
  }
  return [trimmed];
};

const sanitizeDirectDiffPaths = (safe: Record<string, unknown>): boolean => {
  if (!Object.prototype.hasOwnProperty.call(safe, "paths")) {
    return true;
  }
  const rawPaths = safe["paths"];
  const seen = new WeakSet([safe]);

  if (Array.isArray(rawPaths)) {
    const items: unknown[] = rawPaths;
    if (hasDirtyDiffPathsArray(items, seen)) {
      return false;
    }
  } else if (typeof rawPaths !== "string") {
    if (
      typeof rawPaths === "bigint" ||
      hasDirtyCoreDirectValue(rawPaths, seen, false)
    ) {
      return false;
    }
  }

  if (safe["path1"] !== undefined && safe["path2"] !== undefined) {
    Reflect.deleteProperty(safe, "paths");
    return true;
  }

  if (safe["path1"] === undefined && safe["path2"] === undefined) {
    let resolved: unknown[] | undefined;
    if (typeof rawPaths === "string") {
      const parsed = parseDirectStringPaths(rawPaths, seen);
      if (parsed === null) {
        return false;
      }
      resolved = parsed;
    } else if (Array.isArray(rawPaths)) {
      const rawItems: unknown[] = rawPaths;
      resolved = [...rawItems];
    }
    if (resolved !== undefined) {
      if (
        resolved.length === 2 &&
        typeof resolved[0] === "string" &&
        typeof resolved[1] === "string"
      ) {
        defineDirectProp(safe, "path1", resolved[0]);
        defineDirectProp(safe, "path2", resolved[1]);
        Reflect.deleteProperty(safe, "paths");
      } else {
        defineDirectProp(safe, "paths", resolved);
      }
    }
  }

  return true;
};

/** Direct MCP preprocessor for `sqlite_json_diff`. */
export const preprocessJsonDiffDirectInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelDirectRecord(rawVal, JSON_DIFF_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", JSON_DIFF_TABLE_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "schema", JSON_DIFF_SCHEMA_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "column", JSON_DIFF_COLUMN_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "path1", JSON_DIFF_PATH1_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "path2", JSON_DIFF_PATH2_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "paths", JSON_DIFF_PATHS_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "limit", JSON_DIFF_LIMIT_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "offset", JSON_DIFF_OFFSET_ALIASES);
  promoteAliasGroupCanonicalWins(
    safe,
    "onlyDifferences",
    JSON_DIFF_ONLY_DIFF_ALIASES,
  );

  for (const sk of JSON_DIFF_SCALAR_KEYS) {
    if (Array.isArray(safe[sk])) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (!normalizeDirectDiffFilters(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["table", "schema", "column", "path1", "path2", "limit", "offset", "onlyDifferences"],
      JSON_DIFF_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const intKey of ["limit", "offset"] as const) {
    if (Object.prototype.hasOwnProperty.call(safe, intKey)) {
      const numVal = safe[intKey];
      if (
        typeof numVal === "object" ||
        typeof numVal === "boolean" ||
        typeof numVal === "bigint"
      ) {
        return INVALID_JSON_CORE_INPUT;
      }
      if (typeof numVal === "number" && Object.is(numVal, -0)) {
        defineDirectProp(safe, intKey, 0);
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(safe, "onlyDifferences")) {
    const flagVal = safe["onlyDifferences"];
    if (typeof flagVal === "object" || typeof flagVal === "bigint") {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (!sanitizeDirectDiffPaths(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};
