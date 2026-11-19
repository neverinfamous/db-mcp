import { z } from "zod";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { parseTableReference } from "../../../../utils/identifiers-quoting.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import { hasDirtyAdminValue } from "../admin/admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  nullToUndefined,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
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

const stripBalancedOuterQuotes = (trimmed: string): string => {
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

const coerceIntegerInput = (
  rawVal: unknown,
  treatNullAsUndefined: boolean,
): unknown => {
  const val = unwrapAdminScalarItem(rawVal);
  if (val === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  if (val === undefined) {
    return undefined;
  }
  if (val === null) {
    return treatNullAsUndefined ? undefined : null;
  }
  if (typeof val === "object") {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const rawTrimmed = val.trim();
    if (rawTrimmed === "") {
      return rawVal;
    }
    const trimmed = stripBalancedOuterQuotes(rawTrimmed);
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return rawVal;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      return rawVal;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/** Coerce scalar containers, `null`, safe bigints, and decimal integer strings for R-Tree `dimensions`. */
export const coerceRtreeDimensions = (rawVal: unknown): unknown =>
  coerceIntegerInput(rawVal, true);

/** Coerce scalar containers, `null`, safe bigints, and decimal integer strings for optional series integers. */
export const coerceOptionalSeriesInt = (rawVal: unknown): unknown =>
  coerceIntegerInput(rawVal, true);

/** Coerce scalar containers, safe bigints, and decimal integer strings for required series `start`/`stop`. */
export const coerceRequiredSeriesInt = (rawVal: unknown): unknown =>
  coerceIntegerInput(rawVal, false);

/** Registration and validation integer field for R-Tree `dimensions` without embedded default. */
export const OptionalRtreeDimensions = z.preprocess(
  coerceRtreeDimensions,
  z
    .number()
    .int()
    .min(1, "Dimensions must be at least 1")
    .max(5, "Dimensions cannot exceed 5")
    .optional(),
);

/** Post-preprocess R-Tree `dimensions` field defaulting to 2. */
export const RtreeDimensionsField = OptionalRtreeDimensions.default(2);

/** Registration integer field for series `start`, `stop`, and `step` without `.refine` or defaults. */
export const OptionalSeriesInt = z.preprocess(
  coerceOptionalSeriesInt,
  z.number().int().optional(),
);

/** Post-preprocess required integer field for series `start` and `stop`. */
export const RequiredSeriesInt = z.preprocess(
  coerceRequiredSeriesInt,
  z.number().int(),
);

/** Post-preprocess optional non-zero `step` alias field. */
export const OptionalNonZeroStepField = z.preprocess(
  coerceOptionalSeriesInt,
  z
    .number()
    .int()
    .refine((val) => val !== 0, { message: "Step cannot be zero" })
    .optional(),
);

/** Post-preprocess `step` field defaulting to 1 after null/undefined omission. */
export const SeriesStepField = OptionalNonZeroStepField.default(1);

const unwrapRtreeOrSeriesScalarString = (val: unknown): unknown =>
  val === undefined ? undefined : unwrapScalarFieldOrRejectObject(val, false);

/** Handler-side required table identifier field unwrapping clean scalar containers. */
export const rtreeSeriesTableNameField = z.preprocess(
  unwrapRtreeOrSeriesScalarString,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
);

/** Handler-side optional schema identifier field unwrapping clean scalar containers. */
export const rtreeSeriesSchemaField = z.preprocess(
  unwrapRtreeOrSeriesScalarString,
  z
    .string()
    .trim()
    .min(1, "Schema name cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters")
    .optional(),
);

/** Handler-side optional column identifier field unwrapping clean scalar containers. */
export const rtreeSeriesColumnField = z.preprocess(
  (val) => nullToUndefined(unwrapRtreeOrSeriesScalarString(val)),
  z
    .string()
    .trim()
    .min(1, "Column name cannot be empty")
    .max(100, "Column name exceeds maximum allowed length of 100 characters"),
);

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
  if (
    rawVal !== null &&
    rawVal !== undefined &&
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
  return deriveTableFromDottedCol(resolved, "idColumn");
}

/** Preprocess handler input for `sqlite_create_series_table`: reject non-plain objects, resolve aliases, and derive dotted targets. */
export function preprocessCreateSeriesInput(rawVal: unknown): unknown {
  if (
    rawVal !== null &&
    rawVal !== undefined &&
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
  return deriveTableFromDottedCol(resolved, "columnName");
}
