import {
  coerceBindParams as coreCoerceBindParams,
  extractSafeCoreQueryRecord,
  INVALID_CORE_QUERY_INPUT,
} from "../../../sqlite/schemas/core/queries-preprocess.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { coerceSingleString } from "./schema-coercers.js";

const FORBIDDEN_OWN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const QUERY_ALIASES = [
  "sql",
  "statement",
  "q",
  "sqlQuery",
  "sql_query",
] as const;

const PARAMS_ALIASES = [
  "parameters",
  "values",
  "args",
  "queryParams",
  "query_params",
] as const;

const LIMIT_ALIASES = [
  "maxRows",
  "max_rows",
  "maxResults",
  "max_results",
] as const;

const ANALYSIS_TYPE_ALIASES = [
  "type",
  "analysis",
  "op",
  "operation",
  "action",
  "mode",
  "analysis_type",
] as const;

const SOURCE_TABLE_ALIASES = [
  "table",
  "tableName",
  "tbl",
  "source",
  "table_name",
  "source_table",
] as const;

const TARGET_TABLE_ALIASES = ["target", "target_table"] as const;

const GEOMETRY_COLUMN_ALIASES = [
  "geomColumn",
  "column",
  "col",
  "geom",
  "geometry",
  "sourceGeometryColumn",
  "sourceColumn",
  "geometry_column",
  "geom_column",
  "source_geometry_column",
  "source_column",
] as const;

const TARGET_GEOMETRY_COLUMN_ALIASES = [
  "targetGeomColumn",
  "targetColumn",
  "targetCol",
  "targetGeom",
  "target_geometry_column",
  "target_geom_column",
  "target_column",
  "target_col",
  "target_geom",
] as const;

const SCHEMA_ALIASES = ["database", "db", "alias"] as const;

export function hasForbiddenContainerKey(rawVal: unknown): boolean {
  if (typeof rawVal !== "object" || rawVal === null) {
    return false;
  }
  if (
    rawVal instanceof Map ||
    Object.prototype.toString.call(rawVal) === "[object Map]"
  ) {
    for (const [k] of (rawVal as Map<unknown, unknown>).entries()) {
      if (
        typeof k === "symbol" ||
        (typeof k === "string" && FORBIDDEN_OWN_KEYS.has(k))
      ) {
        return true;
      }
    }
    return false;
  }
  for (const key of FORBIDDEN_OWN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawVal, key)) {
      return true;
    }
  }
  return false;
}

export function extractSafeSpatialRecord(rawVal: unknown): unknown {
  if (hasForbiddenContainerKey(rawVal)) {
    return INVALID_CORE_QUERY_INPUT;
  }
  return extractSafeCoreQueryRecord(rawVal);
}

/**
 * Bind-parameter coercer preserving empty/whitespace SpatiaLite strings as `undefined`
 * while applying strict container & prototype-pollution checks from core query preprocessing.
 */
export function coerceSpatialBindParams(val: unknown): unknown {
  if (typeof val === "string" && val.trim() === "") {
    return undefined;
  }
  return coreCoerceBindParams(val);
}

function isUnsetOrBlank(val: unknown): boolean {
  return (
    val === undefined ||
    val === null ||
    (typeof val === "string" && val.trim() === "")
  );
}

function unwrapIfStringAlias(val: unknown): unknown {
  const unwrapped = coerceSingleString(val);
  return typeof unwrapped === "string" ? unwrapped : val;
}

export interface AliasResolutionOptions {
  unwrapSingleString?: boolean;
  stripIfEmpty?: boolean;
}

export function resolveAliasGroup(
  record: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
  options: AliasResolutionOptions = {},
): void {
  const { unwrapSingleString = false, stripIfEmpty = false } = options;

  if (unwrapSingleString && record[canonical] !== undefined) {
    record[canonical] = unwrapIfStringAlias(record[canonical]);
  }

  if (isUnsetOrBlank(record[canonical])) {
    let replacement: unknown;
    let hasReplacement = false;
    for (const alias of aliases) {
      if (!(alias in record)) continue;
      const rawAliasVal = record[alias];
      if (rawAliasVal === undefined || rawAliasVal === null) continue;
      const candidate = unwrapSingleString
        ? unwrapIfStringAlias(rawAliasVal)
        : rawAliasVal;
      if (!isUnsetOrBlank(candidate)) {
        replacement = candidate;
        hasReplacement = true;
        break;
      }
      if (!hasReplacement) {
        replacement = candidate;
        hasReplacement = true;
      }
    }
    if (
      hasReplacement &&
      !(record[canonical] === "" && isUnsetOrBlank(replacement))
    ) {
      record[canonical] = replacement;
    }
  }

  for (const alias of aliases) {
    Reflect.deleteProperty(record, alias);
  }

  if (
    stripIfEmpty &&
    (record[canonical] === undefined ||
      record[canonical] === null ||
      (typeof record[canonical] === "string" &&
        record[canonical].trim() === ""))
  ) {
    Reflect.deleteProperty(record, canonical);
  }
}

export function preprocessSpatialQueryInput(rawVal: unknown): unknown {
  const safe = extractSafeSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  resolveAliasGroup(safe, "query", QUERY_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "params", PARAMS_ALIASES, {
    stripIfEmpty: true,
  });
  resolveAliasGroup(safe, "limit", LIMIT_ALIASES, {
    stripIfEmpty: true,
  });

  if (safe["query"] === null || safe["query"] === undefined) {
    Reflect.deleteProperty(safe, "query");
  }

  return safe;
}

export function preprocessSpatialAnalysisInput(rawVal: unknown): unknown {
  const safe = extractSafeSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  resolveAliasGroup(safe, "analysisType", ANALYSIS_TYPE_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "sourceTable", SOURCE_TABLE_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "targetTable", TARGET_TABLE_ALIASES, {
    unwrapSingleString: true,
    stripIfEmpty: true,
  });
  resolveAliasGroup(safe, "geometryColumn", GEOMETRY_COLUMN_ALIASES, {
    unwrapSingleString: true,
    stripIfEmpty: true,
  });
  resolveAliasGroup(safe, "targetGeometryColumn", TARGET_GEOMETRY_COLUMN_ALIASES, {
    unwrapSingleString: true,
    stripIfEmpty: true,
  });
  resolveAliasGroup(safe, "limit", LIMIT_ALIASES, {
    stripIfEmpty: true,
  });
  resolveAliasGroup(safe, "excludeSelf", ["exclude_self"], {
    stripIfEmpty: true,
  });
  resolveAliasGroup(safe, "includeGeometry", ["include_geometry"], {
    stripIfEmpty: true,
  });
  resolveAliasGroup(safe, "schema", SCHEMA_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "sourceSchema", ["source_schema"], {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "targetSchema", ["target_schema"], {
    unwrapSingleString: true,
  });

  for (const key of [
    "analysisType",
    "sourceTable",
    "schema",
    "sourceSchema",
    "targetSchema",
  ] as const) {
    if (safe[key] === null || safe[key] === undefined) {
      Reflect.deleteProperty(safe, key);
    }
  }

  return safe;
}
