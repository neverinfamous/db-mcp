/**
 * Json AnalyzeSchema & CreateJsonCollection Preprocessing Helpers
 *
 * Dual-schema companion module: rejects non-plain top-level objects and dirty
 * containers (`Array`/`Set`/`Map` with extra properties, Symbols, or own
 * `__proto__`), enforces canonical precedence over aliases, unwraps clean
 * container wrappers, folds explicit `schema` qualifiers for `analyze_schema`,
 * and provides strict coercers for `sampleSize`, `timestamps`, and `indexes`.
 */

import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import {
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  coerceCreateCollectionIndexes,
  promoteAliasGroups,
  unwrapCleanListContainer,
} from "./admin-collection-coercers.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

export {
  INVALID_JSON_CORE_INPUT,
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  coerceCreateCollectionIndexes,
};

export const ANALYZE_SCHEMA_ALIAS_GROUPS = [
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
    canonical: "sampleSize",
    aliases: [
      "sample_size",
      "limit",
      "sample",
      "maxRows",
      "max_rows",
      "maxResults",
      "max_results",
      "topK",
      "top_k",
    ],
  },
] as const;

export const CREATE_COLLECTION_ALIAS_GROUPS = [
  {
    canonical: "tableName",
    aliases: [
      "table",
      "table_name",
      "tbl",
      "name",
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
    canonical: "idColumn",
    aliases: [
      "id",
      "idCol",
      "id_col",
      "id_column",
      "pk",
      "primaryKey",
      "primary_key",
    ],
  },
  {
    canonical: "dataColumn",
    aliases: [
      "data",
      "dataCol",
      "data_col",
      "data_column",
      "column",
      "columnName",
      "column_name",
      "jsonColumn",
      "json_column",
      "col",
    ],
  },
  {
    canonical: "timestamps",
    aliases: [
      "timestamp",
      "withTimestamps",
      "with_timestamps",
      "includeTimestamps",
      "include_timestamps",
    ],
  },
  {
    canonical: "indexes",
    aliases: [
      "index",
      "paths",
      "indexPaths",
      "index_paths",
      "indexedPaths",
      "indexed_paths",
      "path",
      "jsonPath",
      "json_path",
    ],
  },
] as const;

const extractPlainOrWrappedMapRecord = (
  rawVal: unknown,
  singleMapKeys: readonly string[],
  isCodeMode = false,
): Record<string, unknown> | symbol => {
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safe = copySafePlainRecord(rawVal);
  if (safe === INVALID_CORE_UPSERT_BATCH_INPUT || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const keys = Object.keys(safe);
  if (keys.length === 1) {
    const onlyKey = keys[0];
    if (onlyKey !== undefined && singleMapKeys.includes(onlyKey)) {
      const maybeMap = extractSafeMapRecord(safe[onlyKey]);
      if (maybeMap === INVALID_CORE_UPSERT_BATCH_INPUT) {
        return INVALID_JSON_CORE_INPUT;
      }
      if (isCodeMode && maybeMap !== undefined) {
        return maybeMap;
      }
    }
  }
  return safe;
};

/** Unwrap clean 1-element string Array/Set containers (and optional 2-element `[schema, table]`). */
const unwrapIdentifierContainers = (
  target: Record<string, unknown>,
  keys: readonly string[],
  tupleTableKey?: string,
): boolean => {
  for (const key of keys) {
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
          // Literal non-JSON bracketed string stays unchanged
        }
      }
      if (typeof raw === "string") {
        continue;
      }
    }
    if (extractSafeMapRecord(raw) !== undefined) {
      return false;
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
        key === tupleTableKey &&
        items.length === 2 &&
        typeof items[0] === "string" &&
        typeof items[1] === "string" &&
        target["schema"] === undefined
      ) {
        target["schema"] = items[0];
        target[key] = items[1];
        continue;
      }
      return false;
    }
  }
  return true;
};

/** Preprocess `sqlite_json_analyze_schema` parameters with container, alias, and schema guards. */
export const preprocessAnalyzeJsonSchemaInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = extractPlainOrWrappedMapRecord(
    rawVal,
    ["table", "tableName"],
    isCodeMode,
  );
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  // Handle single-key 3-element positional tuple `{ table: [table, column, sampleSize] }` in Code Mode
  const initialKeys = Object.keys(safe);
  if (isCodeMode && initialKeys.length === 1 && initialKeys[0] === "table") {
    const tupleItems = unwrapCleanListContainer(safe["table"]);
    if (typeof tupleItems === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    if (tupleItems !== undefined && tupleItems.length >= 3) {
      if (tupleItems.length > 3) {
        return INVALID_JSON_CORE_INPUT;
      }
      const tupleRecord: Record<string, unknown> = {
        table: tupleItems[0],
        column: tupleItems[1],
        sampleSize: tupleItems[2],
      };
      return preprocessAnalyzeJsonSchemaInput(tupleRecord, true);
    }
  }

  promoteAliasGroups(safe, ANALYZE_SCHEMA_ALIAS_GROUPS);

  if (
    !unwrapIdentifierContainers(
      safe,
      ["schema", "table", "column"],
      isCodeMode ? "table" : undefined,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    typeof safe["schema"] === "string" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    applySchemaToTable(safe, isCodeMode);
    Reflect.deleteProperty(safe, "schema");
  } else if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  return safe;
};

/** Preprocess `sqlite_create_json_collection` parameters before schema/attached-DB resolution. */
export const preprocessCreateJsonCollectionInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = extractPlainOrWrappedMapRecord(
    rawVal,
    ["tableName", "table"],
    isCodeMode,
  );
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroups(safe, CREATE_COLLECTION_ALIAS_GROUPS);

  if (
    !unwrapIdentifierContainers(
      safe,
      ["schema", "tableName", "idColumn", "dataColumn"],
      isCodeMode ? "tableName" : undefined,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  return safe;
};
