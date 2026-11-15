/**
 * Json Valid & Extract Preprocessing Helpers
 *
 * Dual-schema companion module: rejects non-plain top-level objects and dirty
 * containers (`Array`/`Set`/`Map` with extra properties, Symbols, or own
 * `__proto__`), enforces canonical precedence over aliases, unwraps clean
 * container wrappers, folds explicit `schema` qualifiers for `json_extract`,
 * and normalizes path/condition/integer inputs safely.
 */

import { isPlainZeroArgObject } from "../../../../codemode/normalization/primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  applySchemaToTable,
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import {
  type AliasGroup,
  promoteAliasGroups,
  unwrapCleanListContainer,
} from "./admin-collection-coercers.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { coerceJsonConditionsValue } from "./select-query-preprocess.js";

export const VALIDATE_JSON_ALIAS_GROUPS: readonly AliasGroup[] = [
  {
    canonical: "json",
    aliases: ["data", "value", "text", "str", "input", "doc", "document"],
  },
] as const;

export const JSON_EXTRACT_ALIAS_GROUPS: readonly AliasGroup[] = [
  {
    canonical: "table",
    aliases: [
      "tableName",
      "table_name",
      "name",
      "tbl",
      "collection",
      "collectionName",
      "collection_name",
    ],
  },
  {
    canonical: "schema",
    aliases: ["database", "db", "alias"],
  },
  {
    canonical: "column",
    aliases: [
      "columnName",
      "column_name",
      "col",
      "field",
      "jsonColumn",
      "json_column",
      "dataColumn",
      "data_column",
    ],
  },
  {
    canonical: "path",
    aliases: [
      "jsonPath",
      "json_path",
      "selectPath",
      "select_path",
      "selectPaths",
      "select_paths",
      "paths",
      "expr",
      "expression",
      "targetPath",
      "target_path",
      "objectPath",
      "object_path",
      "arrayPath",
      "array_path",
    ],
  },
  {
    canonical: "conditions",
    aliases: ["condition", "filter"],
  },
  {
    canonical: "whereClause",
    aliases: ["where", "where_clause"],
  },
  {
    canonical: "limit",
    aliases: [
      "maxResults",
      "max_results",
      "maxRows",
      "max_rows",
      "topK",
      "top_k",
    ],
  },
  {
    canonical: "offset",
    aliases: ["skip", "pageOffset", "page_offset"],
  },
] as const;

const extractSafeTopLevelRecord = (
  rawVal: unknown,
  singleMapKeys: readonly string[] = [],
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  const topMap = extractSafeMapRecord(rawVal);
  if (typeof topMap === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (topMap !== undefined) {
    return topMap;
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safe = copySafePlainRecord(rawVal);
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (singleMapKeys.length > 0) {
    const keys = Object.keys(safe);
    if (keys.length === 1) {
      const onlyKey = keys[0];
      if (onlyKey !== undefined && singleMapKeys.includes(onlyKey)) {
        const innerMap = extractSafeMapRecord(safe[onlyKey]);
        if (typeof innerMap === "symbol") {
          return INVALID_JSON_CORE_INPUT;
        }
        if (innerMap !== undefined) {
          return innerMap;
        }
      }
    }
  }
  return safe;
};

/** Unwrap clean 1-element string containers (preserving `""`/`"   "` literals). */
export const coerceNullableStringPreservingBlank = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined || rawVal === null) {
    return undefined;
  }
  if (typeof rawVal === "string") {
    const trimmed = rawVal.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.length === 1 &&
          typeof parsed[0] === "string"
        ) {
          return parsed[0];
        }
      } catch {
        // Literal non-JSON bracketed strings remain untouched for path/SQL error paths
      }
    }
    return rawVal;
  }
  const items = unwrapCleanListContainer(rawVal);
  if (typeof items === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (items !== undefined) {
    return items.length === 1 && typeof items[0] === "string"
      ? items[0]
      : INVALID_JSON_CORE_INPUT;
  }
  return rawVal;
};

const unwrapExtractIdentifiers = (target: Record<string, unknown>): boolean => {
  for (const key of ["schema", "table", "column"] as const) {
    let raw = target[key];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            raw = parsed;
          }
        } catch {
          // Literal non-JSON bracketed identifier remains unchanged
        }
      }
      if (typeof raw === "string") {
        continue;
      }
    }
    const items = unwrapCleanListContainer(raw);
    if (typeof items === "symbol") {
      return false;
    }
    if (items !== undefined) {
      if (items.length === 1 && typeof items[0] === "string") {
        target[key] = items[0];
        continue;
      }
      if (
        key === "column" &&
        typeof target["table"] === "string" &&
        target["table"].includes(".") &&
        target["conditions"] === undefined &&
        items.length > 0 &&
        items.every((item) => isPlainZeroArgObject(item) && isRecord(item))
      ) {
        // Leave dotted-table positional condition array untouched for resolveDottedTableColumnParam
        continue;
      }
      if (
        key === "table" &&
        items.length === 2 &&
        typeof items[0] === "string" &&
        typeof items[1] === "string" &&
        target["schema"] === undefined
      ) {
        target["schema"] = items[0];
        target["table"] = items[1];
        continue;
      }
      return false;
    }
  }
  return true;
};

/** Trim leading/trailing whitespace only around `$` JSON paths to preserve missing-`$` errors. */
export const normalizeJsonExtractPath = (
  val: string | undefined,
): string | undefined =>
  val === undefined ? undefined : val.trim().startsWith("$") ? val.trim() : val;

/** Coerce optional conditions on registration/validation while treating `null` as omitted. */
export const coerceOptionalExtractConditions = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : coerceJsonConditionsValue(val);

/** Preprocess `sqlite_json_valid` parameters after optional single-arg wrapping. */
export const preprocessValidateJsonInput = (rawVal: unknown): unknown => {
  const safe = extractSafeTopLevelRecord(rawVal);
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }
  promoteAliasGroups(safe, VALIDATE_JSON_ALIAS_GROUPS);
  // Omit explicit `{ json: undefined }` so missing-parameter guards treat both shapes uniformly
  if (Object.hasOwn(safe, "json") && safe["json"] === undefined) {
    Reflect.deleteProperty(safe, "json");
  }
  return safe;
};

/** Preprocess `sqlite_json_extract` parameters before attached-DB/dotted-column resolution. */
export const preprocessJsonExtractInput = (rawVal: unknown): unknown => {
  const safe = extractSafeTopLevelRecord(rawVal, ["table", "tableName"]);
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroups(safe, JSON_EXTRACT_ALIAS_GROUPS);

  if (!unwrapExtractIdentifiers(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    typeof safe["schema"] === "string" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    applySchemaToTable(safe);
    Reflect.deleteProperty(safe, "schema");
  } else if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  for (const nullableKey of [
    "path",
    "conditions",
    "whereClause",
    "limit",
    "offset",
  ] as const) {
    if (safe[nullableKey] === null || safe[nullableKey] === undefined) {
      Reflect.deleteProperty(safe, nullableKey);
    }
  }

  if (safe["path"] !== undefined) {
    const unwrappedPath = coerceNullableStringPreservingBlank(safe["path"]);
    if (typeof unwrappedPath === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    safe["path"] = unwrappedPath;
  }

  if (safe["whereClause"] !== undefined) {
    const unwrappedWhere = coerceNullableStringPreservingBlank(
      safe["whereClause"],
    );
    if (typeof unwrappedWhere === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    safe["whereClause"] = unwrappedWhere;
  }

  return safe;
};
