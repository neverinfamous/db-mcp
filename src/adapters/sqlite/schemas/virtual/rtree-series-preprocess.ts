import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { parseTableReference } from "../../../../utils/identifiers-quoting.js";
import {
  hasExtraContainerProperties,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "../admin/admin-input-guards.js";
import { moveCodeModeAliases } from "../admin/backup-analyze-conflict-helpers.js";
import {
  ADMIN_SCH_KEYS,
  INVALID_ADMIN_INPUT,
  isSetValue,
  isUnknownArray,
  unwrapAdminScalarItem,
} from "../admin/backup-analyze-preprocess.js";
import { omitNullAndUndefinedKeys } from "../admin/integrity-optimize-preprocess.js";
import {
  RTREE_ALIAS_MAP,
  RTREE_ALL_TABLE_KEYS,
  RTREE_DIM_ALIAS_KEYS,
  RTREE_ID_COL_ALIAS_KEYS,
  RTREE_OPTIONAL_KEYS,
  RTREE_TABLE_ALIAS_KEYS,
  SERIES_ALIAS_MAP,
  SERIES_COL_ALIAS_KEYS,
  SERIES_OPTIONAL_KEYS,
  SERIES_STEP_ALIAS_KEYS,
} from "./rtree-series-aliases.js";
import { unwrapRtreeOrSeriesSequence } from "./rtree-series-container.js";
import {
  deduplicateMatchingRtreeCodeModeAliases,
  deduplicateMatchingSeriesCodeModeAliases,
} from "./rtree-series-fields.js";
import {
  defineSafeProp,
  RTREE_STRING_CAMEL_KEYS,
  SERIES_STRING_CAMEL_KEYS,
  unwrapRtreeOrSeriesSingleContainer,
} from "./rtree-series-object-helpers.js";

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

const OPTIONAL_SCHEMA_ALIASES = ["database", "db", "alias"] as const;

const unwrapRtreeOrSeriesCollectionInput = (
  val: unknown,
  mode: "rtree" | "series",
): unknown => {
  const stringCamelKeys =
    mode === "rtree" ? RTREE_STRING_CAMEL_KEYS : SERIES_STRING_CAMEL_KEYS;
  if (isUnknownArray(val) || isSetValue(val)) {
    const isArr = isUnknownArray(val);
    if (hasExtraContainerProperties(val, isArr)) {
      return INVALID_ADMIN_INPUT;
    }
    const items = isArr ? val : Array.from(val);
    if (items.length === 0) return {};
    if (items.length === 1) {
      const first = items[0];
      if (first === undefined || first === null) {
        return INVALID_ADMIN_INPUT;
      }
      if (typeof first === "object") {
        const unwrappedObj = unwrapRtreeOrSeriesSingleContainer(
          first,
          stringCamelKeys,
        );
        return typeof unwrappedObj === "symbol"
          ? { tableName: first }
          : unwrappedObj;
      }
      return { tableName: first };
    }
    return unwrapRtreeOrSeriesSequence(items, mode, stringCamelKeys, false);
  }
  return unwrapRtreeOrSeriesSingleContainer(val, stringCamelKeys);
};

interface BlankAliasGroup {
  canonical: string;
  aliases: readonly string[];
  stripWhenCanonicalUndefined?: boolean;
}

const isNonBlankScalarOrVal = (v: unknown): boolean => {
  const unwrapped = unwrapAdminScalarItem(v);
  return (
    (typeof unwrapped === "string" && unwrapped.trim() !== "") ||
    typeof unwrapped === "boolean" ||
    typeof unwrapped === "number" ||
    typeof unwrapped === "bigint"
  );
};

const isBlankStringScalar = (v: unknown): boolean => {
  const unwrapped = unwrapAdminScalarItem(v);
  return typeof unwrapped === "string" && unwrapped.trim() === "";
};

const stripBlankRtreeOrSeriesAliases = (
  val: Record<string, unknown>,
  groups: readonly BlankAliasGroup[],
  hasValidTarget: boolean,
  optionalUnsetStripKeys: readonly string[],
): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    defineSafeProp(copy, k, v);
  }

  for (const { canonical, aliases, stripWhenCanonicalUndefined } of groups) {
    const allKeys = [canonical, ...aliases];
    const hasValid = allKeys.some((k) => isNonBlankScalarOrVal(copy[k]));
    if (hasValid) {
      if (isBlankStringScalar(copy[canonical])) {
        Reflect.deleteProperty(copy, canonical);
      }
      for (const alias of aliases) {
        if (isBlankStringScalar(copy[alias])) {
          Reflect.deleteProperty(copy, alias);
        }
      }
    } else if (
      stripWhenCanonicalUndefined === true &&
      (copy[canonical] === undefined || copy[canonical] === null)
    ) {
      for (const alias of aliases) {
        if (isBlankStringScalar(copy[alias])) {
          Reflect.deleteProperty(copy, alias);
        }
      }
    }
  }

  if (hasValidTarget) {
    if (copy["schema"] === undefined) {
      for (const alias of OPTIONAL_SCHEMA_ALIASES) {
        if (isBlankStringScalar(copy[alias])) {
          Reflect.deleteProperty(copy, alias);
        }
      }
    }
    for (const alias of optionalUnsetStripKeys) {
      if (isBlankStringScalar(copy[alias])) {
        Reflect.deleteProperty(copy, alias);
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
  const rawCol = unwrapAdminScalarItem(val[colKey]);
  if (typeof rawCol !== "string") {
    return val;
  }
  const trimmed = rawCol.trim();
  const unquoted = unquoteIdentifier(trimmed);
  const candidate =
    parseTableReference(trimmed).schema !== undefined ? trimmed : unquoted;
  const parsed = parseTableReference(candidate);
  if (
    parsed.schema === undefined ||
    parsed.schema.trim() === "" ||
    parsed.table.trim() === ""
  ) {
    return val;
  }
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
    const rawExistingSchema = unwrapAdminScalarItem(val["schema"]);
    const existingSchema =
      typeof rawExistingSchema === "string"
        ? unquoteIdentifier(rawExistingSchema.trim()).trim().toLowerCase()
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
};

const hasValidTargetKey = (
  record: Record<string, unknown>,
  colKeys: readonly string[],
): boolean =>
  RTREE_ALL_TABLE_KEYS.some((k) => {
    const u = unwrapAdminScalarItem(record[k]);
    return typeof u === "string" && u.trim() !== "";
  }) ||
  colKeys.some((k) => {
    const u = unwrapAdminScalarItem(record[k]);
    return typeof u === "string" && u.includes(".");
  });

/** Preprocess handler input for `sqlite_create_rtree_table`: reject non-plain objects, resolve aliases, and derive dotted targets. */
export function preprocessCreateRtreeInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal) || rawVal === undefined) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true, true)) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapRtreeOrSeriesCollectionInput(rawVal, "rtree");
  if (!isRecord(candidate)) {
    return candidate;
  }
  const withoutNulls = omitNullAndUndefinedKeys(candidate, RTREE_OPTIONAL_KEYS);
  if (!isRecord(withoutNulls)) {
    return withoutNulls;
  }
  const hasTarget = hasValidTargetKey(withoutNulls, [
    "idColumn",
    ...RTREE_ID_COL_ALIAS_KEYS,
  ]);
  const optionalColAliases =
    withoutNulls["idColumn"] === undefined ? RTREE_ID_COL_ALIAS_KEYS : [];
  const pre = stripBlankRtreeOrSeriesAliases(
    withoutNulls,
    [
      { canonical: "tableName", aliases: RTREE_TABLE_ALIAS_KEYS },
      { canonical: "schema", aliases: ADMIN_SCH_KEYS },
      { canonical: "dimensions", aliases: RTREE_DIM_ALIAS_KEYS },
      { canonical: "idColumn", aliases: RTREE_ID_COL_ALIAS_KEYS },
    ],
    hasTarget,
    optionalColAliases,
  );
  const resolved = moveCodeModeAliases(pre, RTREE_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return resolved;
  }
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
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true, true)) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapRtreeOrSeriesCollectionInput(rawVal, "series");
  if (!isRecord(candidate)) {
    return candidate;
  }
  const withoutNulls = omitNullAndUndefinedKeys(candidate, SERIES_OPTIONAL_KEYS);
  if (!isRecord(withoutNulls)) {
    return withoutNulls;
  }
  const hasTarget = hasValidTargetKey(withoutNulls, [
    "columnName",
    ...SERIES_COL_ALIAS_KEYS,
  ]);
  const optionalColAliases =
    withoutNulls["columnName"] === undefined ? SERIES_COL_ALIAS_KEYS : [];
  const pre = stripBlankRtreeOrSeriesAliases(
    withoutNulls,
    [
      { canonical: "tableName", aliases: RTREE_TABLE_ALIAS_KEYS },
      { canonical: "schema", aliases: ADMIN_SCH_KEYS },
      {
        canonical: "step",
        aliases: SERIES_STEP_ALIAS_KEYS,
        stripWhenCanonicalUndefined: true,
      },
      { canonical: "columnName", aliases: SERIES_COL_ALIAS_KEYS },
    ],
    hasTarget,
    optionalColAliases,
  );
  const resolved = moveCodeModeAliases(pre, SERIES_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return resolved;
  }
  deduplicateMatchingSeriesCodeModeAliases(resolved);
  const derived = deriveTableFromDottedCol(resolved, "columnName");
  deduplicateMatchingSeriesCodeModeAliases(derived);
  return derived;
}
