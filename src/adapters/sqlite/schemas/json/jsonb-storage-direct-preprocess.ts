/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_jsonb_convert`
 * and `sqlite_json_storage_info`.
 *
 * Cycle-free companion module (no imports from `tools/`, `codemode/`, or
 * `jsonb-storage-preprocess.ts`). Enforces deterministic literal Direct MCP
 * input hygiene (`allowSwappedMainTemp = false`), canonical key precedence
 * (preserving blank canonical overrides), leading `WHERE` SQL stripping,
 * and strict container/prototype/cycle checks.
 */

import { mergeConditionStringIntoWhereClause } from "../../../../utils/conditions-polymorphism.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import { hasDirtyCoreDirectValue } from "../core/queries-direct-preprocess.js";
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
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSON_STORAGE_SAMPLE_SIZE_ALIASES,
} from "./jsonb-storage-aliases.js";

const SHARED_NULLABLE_KEYS = [
  "table",
  ...JSONB_TABLE_ALIASES,
  "schema",
  ...JSONB_SCHEMA_ALIASES,
  "column",
  ...JSONB_COLUMN_ALIASES,
  "conditions",
  ...JSONB_CONDITIONS_ALIASES,
  "whereClause",
  "where_clause",
  "where",
] as const;

const JSONB_CONVERT_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  "expectedVersion",
  ...JSONB_CONVERT_VERSION_ALIASES,
]);

const JSON_STORAGE_INFO_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  "sampleSize",
  ...JSON_STORAGE_SAMPLE_SIZE_ALIASES,
]);

const JSONB_CONVERT_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "conditions",
  "whereClause",
  "expectedVersion",
]);

const JSON_STORAGE_INFO_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "sampleSize",
  "conditions",
  "whereClause",
]);

const normalizeDirectJsonbFilters = (safe: Record<string, unknown>): boolean => {
  promoteAliasGroupCanonicalWins(safe, "conditions", JSONB_CONDITIONS_ALIASES);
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

/** Options configuring Direct MCP preprocessing for JSON filter/storage/transform tools. */
export interface DirectJsonFilterPreprocessOptions {
  readonly nullableKeys: ReadonlySet<string>;
  readonly canonicalKeys: ReadonlySet<string>;
  readonly scalarKeys: readonly string[];
  readonly numericKey: "expectedVersion" | "sampleSize";
  readonly numericAliases: readonly string[];
  readonly extraAliasGroups?: readonly {
    readonly canonical: string;
    readonly aliases: readonly string[];
  }[];
}

/** Shared Direct MCP preprocessor for JSONB storage, normalize, and security-scan tools. */
export const prepareDirectJsonFilterInput = (
  rawVal: unknown,
  options: DirectJsonFilterPreprocessOptions,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  const {
    nullableKeys,
    canonicalKeys,
    scalarKeys,
    numericKey,
    numericAliases,
    extraAliasGroups,
  } = options;
  const safe = extractTopLevelDirectRecord(rawVal, nullableKeys);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", JSONB_TABLE_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "schema", JSONB_SCHEMA_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "column", JSONB_COLUMN_ALIASES);
  promoteAliasGroupCanonicalWins(safe, numericKey, numericAliases);
  if (extraAliasGroups !== undefined) {
    for (const group of extraAliasGroups) {
      promoteAliasGroupCanonicalWins(safe, group.canonical, group.aliases);
    }
  }

  for (const sk of scalarKeys) {
    if (Array.isArray(safe[sk])) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      [...scalarKeys, numericKey],
      canonicalKeys,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (Object.prototype.hasOwnProperty.call(safe, numericKey)) {
    const numVal = safe[numericKey];
    if (
      typeof numVal === "object" ||
      typeof numVal === "boolean" ||
      typeof numVal === "bigint"
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (typeof numVal === "number" && Object.is(numVal, -0)) {
      defineDirectProp(safe, numericKey, 0);
    }
  }

  if (!normalizeDirectJsonbFilters(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};

/** Direct MCP preprocessor for `sqlite_jsonb_convert`. */
export const preprocessJsonbConvertDirectInput = (rawVal: unknown): unknown =>
  prepareDirectJsonFilterInput(rawVal, {
    nullableKeys: JSONB_CONVERT_NULLABLE_KEYS,
    canonicalKeys: JSONB_CONVERT_CANONICAL_KEYS,
    scalarKeys: ["table", "schema", "column", "whereClause"],
    numericKey: "expectedVersion",
    numericAliases: JSONB_CONVERT_VERSION_ALIASES,
  });

/** Direct MCP preprocessor for `sqlite_json_storage_info`. */
export const preprocessJsonStorageInfoDirectInput = (
  rawVal: unknown,
): unknown =>
  prepareDirectJsonFilterInput(rawVal, {
    nullableKeys: JSON_STORAGE_INFO_NULLABLE_KEYS,
    canonicalKeys: JSON_STORAGE_INFO_CANONICAL_KEYS,
    scalarKeys: ["table", "schema", "column", "whereClause"],
    numericKey: "sampleSize",
    numericAliases: JSON_STORAGE_SAMPLE_SIZE_ALIASES,
  });
