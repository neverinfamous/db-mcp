import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { validateSafeExpression } from "../../../../utils/validate-json-path.js";
/**
 * SpatiaLite system table prefixes to exclude when filtering
 */
const SPATIALITE_SYSTEM_PREFIXES = [
  "geometry_columns",
  "spatial_ref_sys",
  "spatialite_history",
  "sql_statements_log",
  "views_geometry_columns",
  "virts_geometry_columns",
  "vector_layers",
  "data_licenses",
  "geom_cols_ref_sys",
  "ElementaryGeometries",
  "SpatialIndex",
  "KNN",
  "KNN2",
];

/**
 * SpatiaLite system index prefixes to exclude when filtering
 */
const SPATIALITE_SYSTEM_INDEX_PREFIXES = [
  "idx_spatial_ref_sys",
  "idx_srid_geocols",
  "idx_viewsjoin",
  "idx_virtssrid",
  "idx_vector_layers",
  "idx_geometry_columns",
];

/**
 * Helper to extract base identifier by stripping schema prefix and quotes
 */
function extractBaseIdentifier(name: string): string {
  return parseTableReference(name).table.toLowerCase();
}

/**
 * Check if an index name is a SpatiaLite system index
 */
export function isSpatialiteSystemIndex(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_INDEX_PREFIXES.some(
    (prefix) => baseName === prefix.toLowerCase() || baseName.startsWith(prefix.toLowerCase()),
  );
}

/**
 * Check if a table name is a SpatiaLite system table
 */
export function isSpatialiteSystemTable(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_PREFIXES.some(
    (prefix) => baseName === prefix.toLowerCase() || baseName.startsWith(`${prefix.toLowerCase()}_`),
  );
}

/**
 * SpatiaLite system views to exclude when filtering
 */
const SPATIALITE_SYSTEM_VIEWS = [
  "geom_cols_ref_sys",
  "spatial_ref_sys_all",
  "vector_layers",
  "vector_layers_auth",
  "vector_layers_field_infos",
  "vector_layers_statistics",
  "views_geometry_columns",
  "virts_geometry_columns",
];

/**
 * SpatiaLite system view prefixes to exclude when filtering
 */
const SPATIALITE_SYSTEM_VIEW_PREFIXES = [
  "v_spatial_",
];

/**
 * Check if a view name is a SpatiaLite system view
 */
export function isSpatialiteSystemView(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return (
    SPATIALITE_SYSTEM_VIEWS.includes(baseName) ||
    SPATIALITE_SYSTEM_VIEW_PREFIXES.some((prefix) => baseName.startsWith(prefix))
  );
}

/**
 * SpatiaLite system trigger prefixes to exclude when filtering
 */
const SPATIALITE_SYSTEM_TRIGGER_PREFIXES = [
  "ggi_",
  "ggu_",
  "gid_",
  "gii_",
  "giu_",
  "tmd_",
  "tmi_",
  "tmu_",
  "gcau_",
  "gcfi_",
  "gcs_",
  "gctm_",
  "geometry_columns_",
  "vtgc_",
  "vtgcau_",
  "vtgcfi_",
  "vtgcs_",
  "vwgc_",
  "vwgcau_",
  "vwgcfi_",
  "vwgcs_",
];

/**
 * Check if a trigger name is a SpatiaLite system trigger
 */
export function isSpatialiteSystemTrigger(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_TRIGGER_PREFIXES.some((prefix) =>
    baseName.startsWith(prefix)
  );
}

export function isEntirelyQuotedIdentifier(str: string): boolean {
  if (str.length < 2) return false;
  const first = str[0];
  const last = str[str.length - 1];
  if (first === "[" && last === "]") {
    return !str.slice(1, -1).includes("]");
  }
  if ((first === '"' || first === "'" || first === "`") && last === first) {
    let i = 1;
    while (i < str.length - 1) {
      if (str[i] === first) {
        if (str[i + 1] === first) {
          i += 2;
          continue;
        }
        return false;
      }
      i++;
    }
    return i === str.length - 1;
  }
  return false;
}

export function validateTargetIdentifier(raw: string, label: string): void {
  const rawUnquoted = unquoteIdentifier(raw);
  if (rawUnquoted.trim() === "") {
    throw new Error(`${label} name cannot be empty or whitespace`);
  }
  quoteSingleIdentifier(rawUnquoted);
  quoteIdentifier(raw);

  const parsed = parseTableReference(raw);
  if (parsed.schema?.trim() === "") {
    if (parsed.schema !== "" || !raw.trim().startsWith(".") || rawUnquoted.slice(1).trim() === "") {
      throw new Error(`Schema or ${label.toLowerCase()} name cannot be empty`);
    }
  }
  if (parsed.table.trim() === "") {
    throw new Error(`${label} name cannot be empty or whitespace`);
  }
}

export function formatIndexColumn(
  rawCol: string,
  tableColumnsLower: Set<string>,
): { sql: string; columnName?: string } {
  const trimmed = rawCol.trim();
  if (trimmed === "" || trimmed.includes("\0")) {
    throw new ValidationError(
      "Invalid index column: column name cannot be empty or contain null bytes",
    );
  }
  if (isEntirelyQuotedIdentifier(trimmed)) {
    const unquoted = unquoteIdentifier(trimmed);
    if (unquoted.trim() === "") {
      throw new ValidationError(
        "Invalid index column: column name cannot be empty or whitespace",
      );
    }
    return { sql: quoteSingleIdentifier(unquoted), columnName: unquoted };
  }

  let working = trimmed;
  let dirSuffix = "";
  let collateSuffix = "";

  const dirMatch = /^(.*?)\s+(ASC|DESC)$/i.exec(working);
  if (dirMatch?.[1] !== undefined && dirMatch[2] !== undefined) {
    working = dirMatch[1].trim();
    dirSuffix = ` ${dirMatch[2].toUpperCase()}`;
  }

  const collateMatch = /^(.*?)\s+COLLATE\s+([A-Za-z_][A-Za-z0-9_]*)$/i.exec(
    working,
  );
  if (collateMatch?.[1] !== undefined && collateMatch[2] !== undefined) {
    working = collateMatch[1].trim();
    collateSuffix = ` COLLATE ${collateMatch[2]}`;
  }

  if (dirSuffix === "") {
    const dirMatch2 = /^(.*?)\s+(ASC|DESC)$/i.exec(working);
    if (dirMatch2?.[1] !== undefined && dirMatch2[2] !== undefined) {
      working = dirMatch2[1].trim();
      dirSuffix = ` ${dirMatch2[2].toUpperCase()}`;
    }
  }

  if (isEntirelyQuotedIdentifier(working)) {
    const unquoted = unquoteIdentifier(working);
    if (unquoted.trim() === "") {
      throw new ValidationError(
        "Invalid index column: column name cannot be empty or whitespace",
      );
    }
    return {
      sql: `${quoteSingleIdentifier(unquoted)}${collateSuffix}${dirSuffix}`,
      columnName: unquoted,
    };
  }

  if (
    !tableColumnsLower.has(working.toLowerCase()) &&
    (/^(ASC|DESC)$/i.test(working) || /^COLLATE(?:\s|$)/i.test(working))
  ) {
    throw new ValidationError(
      `Invalid index column '${rawCol}': missing column name before sort or collation modifier`,
    );
  }

  if (
    tableColumnsLower.has(working.toLowerCase()) ||
    (/^[A-Za-z_\u0080-\uffff][A-Za-z0-9_.\u0080-\uffff]*$/.test(working) &&
      !working.endsWith(".") &&
      !working.includes(".."))
  ) {
    return {
      sql: `${quoteSingleIdentifier(working)}${collateSuffix}${dirSuffix}`,
      columnName: working,
    };
  }

  validateSafeExpression(working, "index column");
  return { sql: `${working}${collateSuffix}${dirSuffix}` };
}

export async function getDatabaseSchemas(adapter: {
  executeReadQuery: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows?: Record<string, unknown>[] }>;
}): Promise<string[]> {
  const dbsResult = await adapter.executeReadQuery("pragma database_list");
  const schemas = (dbsResult.rows ?? []).map((row) =>
    typeof row["name"] === "string" ? row["name"] : "",
  ).filter((s) => s !== "");
  if (!schemas.some((s) => s.toLowerCase() === "temp")) {
    schemas.push("temp");
  }
  return schemas;
}

export async function loadIndexTableMetadata(
  adapter: {
    executeReadQuery: (
      sql: string,
      params?: unknown[],
    ) => Promise<{ rows?: Record<string, unknown>[] }>;
  },
  targetSchema: string,
  actualTableName: string,
  rawTableInput: string,
  indexSchema: string | undefined,
): Promise<{ tableColumnsLower: Set<string>; fullIndexPrefix: string }> {
  const tableColumnsLower = new Set<string>(["rowid", "_rowid_", "oid"]);
  try {
    const escapedTable = actualTableName.replace(/"/g, '""');
    const colInfo = await adapter.executeReadQuery(
      `PRAGMA ${quoteIdentifier(targetSchema)}.table_xinfo("${escapedTable}")`,
    );
    for (const row of colInfo.rows ?? []) {
      const colName = typeof row["name"] === "string" ? row["name"] : "";
      if (colName !== "") {
        tableColumnsLower.add(colName.toLowerCase());
      }
    }
  } catch {
    // Fallback if table_xinfo is unavailable
  }

  const parsedTableInput = parseTableReference(rawTableInput);
  let qualifyMainSchema =
    parsedTableInput.schema?.toLowerCase() === "main" ||
    indexSchema?.toLowerCase() === "main";
  if (!qualifyMainSchema && targetSchema.toLowerCase() === "main") {
    try {
      const tempShadow = await adapter.executeReadQuery(
        "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
        [actualTableName],
      );
      if ((tempShadow.rows?.length ?? 0) > 0) {
        qualifyMainSchema = true;
      }
    } catch {
      // ignore
    }
  }

  const fullIndexPrefix =
    targetSchema.toLowerCase() !== "main" || qualifyMainSchema
      ? `${quoteSingleIdentifier(targetSchema)}.`
      : "";

  return { tableColumnsLower, fullIndexPrefix };
}
