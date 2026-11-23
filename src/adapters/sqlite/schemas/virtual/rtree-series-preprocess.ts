import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { parseTableReference } from "../../../../utils/identifiers-quoting.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "../admin/admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  unwrapAdminScalarItem,
} from "../admin/backup-analyze-preprocess.js";
import {
  omitNullAndUndefinedKeys,
  preparePlainAdminObject,
} from "../admin/integrity-optimize-preprocess.js";
import {
  RTREE_ALIAS_MAP,
  RTREE_DIM_ALIAS_KEYS,
  RTREE_ID_COL_ALIAS_KEYS,
  RTREE_OPTIONAL_KEYS,
  RTREE_SNAKE_ALIASES,
  RTREE_TABLE_ALIAS_KEYS,
  SERIES_ALIAS_MAP,
  SERIES_COL_ALIAS_KEYS,
  SERIES_OPTIONAL_KEYS,
  SERIES_SNAKE_ALIASES,
  SERIES_STEP_ALIAS_KEYS,
} from "./rtree-series-aliases.js";
import {
  deduplicateMatchingRtreeCodeModeAliases,
  deduplicateMatchingSeriesCodeModeAliases,
} from "./rtree-series-fields.js";

export {
  coerceOptionalSeriesInt,
  coerceRequiredSeriesInt,
  coerceRtreeDimensions,
  OptionalNonZeroStepField,
  OptionalRtreeDimensions,
  OptionalSeriesInt,
  RequiredSeriesInt,
  RtreeDimensionsField,
  rtreeSeriesColumnField,
  rtreeSeriesSchemaField,
  rtreeSeriesTableNameField,
  SeriesStepField,
} from "./rtree-series-fields.js";

const unwrapPositionalList = (
  listVal: unknown[],
  mode: "rtree" | "series",
): unknown => {
  const filtered = listVal.some((a) => a !== undefined && a !== null)
    ? listVal.filter((a) => a !== undefined && a !== null)
    : listVal;
  if (filtered.length === 0) {
    return {};
  }
  if (filtered.length === 1) {
    const first = filtered[0];
    if (isMapValue(first)) {
      return extractSafeMapRecord(first);
    }
    if (isRecord(first)) {
      return isPlainZeroArgObject(first)
        ? copySafePlainRecord(first)
        : INVALID_ADMIN_INPUT;
    }
    return { tableName: first };
  }
  if (mode === "rtree") {
    if (filtered.length > 4) {
      return INVALID_ADMIN_INPUT;
    }
    return {
      tableName: filtered[0],
      ...(filtered[1] !== undefined ? { dimensions: filtered[1] } : {}),
      ...(filtered[2] !== undefined ? { idColumn: filtered[2] } : {}),
      ...(filtered[3] !== undefined ? { schema: filtered[3] } : {}),
    };
  }
  if (filtered.length > 6) {
    return INVALID_ADMIN_INPUT;
  }
  return {
    tableName: filtered[0],
    ...(filtered[1] !== undefined ? { start: filtered[1] } : {}),
    ...(filtered[2] !== undefined ? { stop: filtered[2] } : {}),
    ...(filtered[3] !== undefined ? { step: filtered[3] } : {}),
    ...(filtered[4] !== undefined ? { columnName: filtered[4] } : {}),
    ...(filtered[5] !== undefined ? { schema: filtered[5] } : {}),
  };
};

const unwrapRtreeOrSeriesCollectionInput = (
  val: unknown,
  mode: "rtree" | "series",
): unknown => {
  if (isMapValue(val)) {
    return extractSafeMapRecord(val);
  }
  if (
    isRecord(val) &&
    isPlainZeroArgObject(val) &&
    Object.getOwnPropertySymbols(val).length === 0 &&
    Object.keys(val).length === 1 &&
    val["tableName"] !== undefined &&
    isMapValue(val["tableName"])
  ) {
    return extractSafeMapRecord(val["tableName"]);
  }
  if (isSetValue(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return INVALID_ADMIN_INPUT;
    }
    return unwrapPositionalList(Array.from(val), mode);
  }
  if (isUnknownArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return INVALID_ADMIN_INPUT;
    }
    return unwrapPositionalList(val, mode);
  }
  return val;
};

interface BlankAliasGroup {
  canonical: string;
  aliases: readonly string[];
  stripWhenCanonicalUndefined?: boolean;
}

const stripBlankRtreeOrSeriesAliases = (
  val: Record<string, unknown>,
  groups: readonly BlankAliasGroup[],
): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...val };
  const isNonBlank = (v: unknown): boolean => {
    const unwrapped = unwrapAdminScalarItem(v);
    return (
      (typeof unwrapped === "string" && unwrapped.trim() !== "") ||
      typeof unwrapped === "boolean" ||
      typeof unwrapped === "number" ||
      typeof unwrapped === "bigint"
    );
  };
  const isBlankString = (v: unknown): boolean => {
    const unwrapped = unwrapAdminScalarItem(v);
    return typeof unwrapped === "string" && unwrapped.trim() === "";
  };

  for (const { canonical, aliases, stripWhenCanonicalUndefined } of groups) {
    const allKeys = [canonical, ...aliases];
    const hasValid = allKeys.some((k) => isNonBlank(copy[k]));
    if (hasValid) {
      if (isBlankString(copy[canonical])) {
        Reflect.deleteProperty(copy, canonical);
      }
      for (const alias of aliases) {
        if (isBlankString(copy[alias])) {
          Reflect.deleteProperty(copy, alias);
        }
      }
    } else if (
      stripWhenCanonicalUndefined === true &&
      (copy[canonical] === undefined || copy[canonical] === null)
    ) {
      for (const alias of aliases) {
        if (isBlankString(copy[alias])) {
          Reflect.deleteProperty(copy, alias);
        }
      }
    }
  }
  return copy;
};

const deriveTableFromDottedCol = (
  val: Record<string, unknown>,
  colKey: "idColumn" | "columnName",
): Record<string, unknown> => {
  if (val["tableName"] !== undefined) {
    return val;
  }
  const rawCol = val[colKey];
  if (typeof rawCol !== "string") {
    return val;
  }
  const trimmed = rawCol.trim();
  const unquoted = unquoteIdentifier(trimmed);
  const candidate =
    parseTableReference(trimmed).schema !== undefined ? trimmed : unquoted;
  const parsed = parseTableReference(candidate);
  if (
    parsed.schema !== undefined &&
    parsed.schema.trim() !== "" &&
    parsed.table.trim() !== ""
  ) {
    const innerParsed = parseTableReference(parsed.table);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== ""
    ) {
      const derivedSchema = parsed.schema.trim();
      const derivedTable = innerParsed.schema.trim();
      const derivedCol = innerParsed.table.trim();
      if (val["schema"] === undefined) {
        return {
          ...val,
          schema: derivedSchema,
          tableName: derivedTable,
          [colKey]: derivedCol,
        };
      }
      const existingSchema =
        typeof val["schema"] === "string"
          ? unquoteIdentifier(val["schema"].trim()).trim().toLowerCase()
          : undefined;
      if (existingSchema === derivedSchema.toLowerCase()) {
        return {
          ...val,
          tableName: derivedTable,
          [colKey]: derivedCol,
        };
      }
      const combinedTable =
        !derivedSchema.includes(".") && !derivedTable.includes(".")
          ? `${derivedSchema}.${derivedTable}`
          : `"${derivedSchema.replace(/"/g, '""')}"."${derivedTable.replace(/"/g, '""')}"`;
      return {
        ...val,
        tableName: combinedTable,
        [colKey]: derivedCol,
      };
    }
    return {
      ...val,
      tableName: parsed.schema.trim(),
      [colKey]: parsed.table.trim(),
    };
  }
  return val;
};

const deleteUndefinedKeys = (
  obj: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> => {
  for (const key of keys) {
    if (obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  return obj;
};

/** Preprocess handler input for `sqlite_create_rtree_table`: reject non-plain objects, resolve aliases, and derive dotted targets. */
export function preprocessCreateRtreeInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal) || rawVal === undefined) {
    return INVALID_ADMIN_INPUT;
  }
  if (
    rawVal !== null &&
    typeof rawVal === "object" &&
    hasDirtyAdminValue(rawVal, new WeakSet(), true, true)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const unwrapped = unwrapRtreeOrSeriesCollectionInput(rawVal, "rtree");
  const safeObj = preparePlainAdminObject(unwrapped);
  if (!isRecord(safeObj)) {
    return safeObj;
  }
  const withoutNulls = omitNullAndUndefinedKeys(safeObj, RTREE_OPTIONAL_KEYS);
  if (!isRecord(withoutNulls)) {
    return withoutNulls;
  }
  const pre = stripBlankRtreeOrSeriesAliases(withoutNulls, [
    { canonical: "tableName", aliases: RTREE_TABLE_ALIAS_KEYS },
    { canonical: "schema", aliases: ADMIN_SCH_KEYS },
    { canonical: "dimensions", aliases: RTREE_DIM_ALIAS_KEYS },
    { canonical: "idColumn", aliases: RTREE_ID_COL_ALIAS_KEYS },
  ]);
  const resolved = resolveAliasesMoved(pre, RTREE_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return resolved;
  }
  deleteUndefinedKeys(resolved, RTREE_SNAKE_ALIASES);
  deduplicateMatchingRtreeCodeModeAliases(resolved);
  const derived = deriveTableFromDottedCol(resolved, "idColumn");
  deduplicateMatchingRtreeCodeModeAliases(derived);
  return derived;
}

/** Preprocess handler input for `sqlite_create_series_table`: reject non-plain objects, resolve aliases, and derive dotted targets. */
export function preprocessCreateSeriesInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal) || rawVal === undefined) {
    return INVALID_ADMIN_INPUT;
  }
  if (
    rawVal !== null &&
    typeof rawVal === "object" &&
    hasDirtyAdminValue(rawVal, new WeakSet(), true, true)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const unwrapped = unwrapRtreeOrSeriesCollectionInput(rawVal, "series");
  const safeObj = preparePlainAdminObject(unwrapped);
  if (!isRecord(safeObj)) {
    return safeObj;
  }
  const withoutNulls = omitNullAndUndefinedKeys(safeObj, SERIES_OPTIONAL_KEYS);
  if (!isRecord(withoutNulls)) {
    return withoutNulls;
  }
  const pre = stripBlankRtreeOrSeriesAliases(withoutNulls, [
    { canonical: "tableName", aliases: RTREE_TABLE_ALIAS_KEYS },
    { canonical: "schema", aliases: ADMIN_SCH_KEYS },
    {
      canonical: "step",
      aliases: SERIES_STEP_ALIAS_KEYS,
      stripWhenCanonicalUndefined: true,
    },
    { canonical: "columnName", aliases: SERIES_COL_ALIAS_KEYS },
  ]);
  const resolved = resolveAliasesMoved(pre, SERIES_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return resolved;
  }
  deleteUndefinedKeys(resolved, SERIES_SNAKE_ALIASES);
  deduplicateMatchingSeriesCodeModeAliases(resolved);
  const derived = deriveTableFromDottedCol(resolved, "columnName");
  deduplicateMatchingSeriesCodeModeAliases(derived);
  return derived;
}
