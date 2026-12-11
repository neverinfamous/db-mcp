import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { extractTrailingIndexModifiers } from "../../../../utils/sql-comments.js";
import { validateSafeExpression } from "../../../../utils/validate-json-path.js";
import { extractVirtualTableModule } from "../virtual/helpers.js";
import type { ReadAdapter } from "./schema-resolution.js";

const SPATIALITE_SYSTEM_PREFIXES = [
  "geometry_columns", "spatial_ref_sys", "spatialite_history", "sql_statements_log",
  "views_geometry_columns", "virts_geometry_columns", "vector_layers", "data_licenses",
  "geom_cols_ref_sys", "ElementaryGeometries", "SpatialIndex", "KNN", "KNN2",
];

const SPATIALITE_SYSTEM_INDEX_PREFIXES = [
  "idx_spatial_ref_sys", "idx_srid_geocols", "idx_viewsjoin",
  "idx_virtssrid", "idx_vector_layers", "idx_geometry_columns",
];

const SPATIALITE_SYSTEM_PREFIXES_LOWER = SPATIALITE_SYSTEM_PREFIXES.map((p) => p.toLowerCase());
const SPATIALITE_SYSTEM_INDEX_PREFIXES_LOWER = SPATIALITE_SYSTEM_INDEX_PREFIXES.map((p) => p.toLowerCase());

function extractBaseIdentifier(name: string): string {
  return unquoteIdentifier(parseTableReference(name.trim()).table.trim())
    .trim()
    .toLowerCase();
}

export function isSpatialiteSystemIndex(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_INDEX_PREFIXES_LOWER.some((prefix) => baseName.startsWith(prefix));
}

export function isSpatialiteSystemTable(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_PREFIXES_LOWER.some(
    (prefix) => baseName === prefix || baseName.startsWith(`${prefix}_`),
  );
}

const SPATIALITE_SYSTEM_VIEWS = [
  "geom_cols_ref_sys", "spatial_ref_sys_all", "spatial_ref_sys_aux",
  "vector_layers", "vector_layers_auth", "vector_layers_field_infos",
  "vector_layers_statistics", "views_geometry_columns", "virts_geometry_columns",
];

const SPATIALITE_SYSTEM_VIEW_PREFIXES = [
  "v_spatial_", "views_geometry_columns_", "virts_geometry_columns_", "vector_layers_",
];

export function isSpatialiteSystemView(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return (
    SPATIALITE_SYSTEM_VIEWS.includes(baseName) ||
    SPATIALITE_SYSTEM_VIEW_PREFIXES.some((prefix) => baseName.startsWith(prefix))
  );
}

const SPATIALITE_SYSTEM_TRIGGER_PREFIXES = [
  "ggd_", "ggi_", "ggs_", "ggu_", "gid_", "gii_", "giu_", "tmd_", "tmi_", "tmu_", "gcau_",
  "gcfi_", "gcs_", "gctm_", "geometry_columns_", "iso_metadata_", "vtgc_", "vtgcau_", "vtgcfi_",
  "vtgcs_", "vwgc_", "vwgcau_", "vwgcfi_", "vwgcs_",
];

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
  const trimmedRaw = raw.trim();
  const rawUnquoted = unquoteIdentifier(trimmedRaw);
  if (rawUnquoted.trim() === "") {
    throw new Error(`${label} name cannot be empty or whitespace`);
  }
  quoteSingleIdentifier(rawUnquoted);
  quoteIdentifier(trimmedRaw);

  const parsed = parseTableReference(trimmedRaw);
  const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedRaw);
  if (
    label.toLowerCase() === "schema" &&
    (parsed.schema !== undefined ||
      (!entirelyQuoted && trimmedRaw.includes(".")))
  ) {
    throw new Error("Schema name cannot contain unquoted dots");
  }
  const cleanSchema =
    parsed.schema !== undefined
      ? unquoteIdentifier(parsed.schema.trim())
      : undefined;
  const cleanTable = unquoteIdentifier(parsed.table.trim());
  if (cleanSchema?.trim() === "") {
    if (
      parsed.schema !== "" ||
      !trimmedRaw.startsWith(".") ||
      rawUnquoted.slice(1).trim() === "" ||
      (!entirelyQuoted &&
        (/^[.\s]+$/.test(rawUnquoted) ||
          rawUnquoted.endsWith(".") ||
          rawUnquoted.includes("..")))
    ) {
      throw new Error(`Schema or ${label.toLowerCase()} name cannot be empty`);
    }
  } else if (
    cleanSchema !== undefined &&
    !entirelyQuoted &&
    /^[.\s]+$/.test(cleanSchema)
  ) {
    throw new Error(`Schema or ${label.toLowerCase()} name cannot be empty`);
  }
  const dotIdx = parsed.schema !== undefined ? trimmedRaw.indexOf(".") : -1;
  const tablePartQuoted =
    dotIdx >= 0 &&
    isEntirelyQuotedIdentifier(trimmedRaw.slice(dotIdx + 1).trim());
  if (
    cleanTable.trim() === "" ||
    (!entirelyQuoted &&
      !tablePartQuoted &&
      (/^[.\s]+$/.test(cleanTable) ||
        (parsed.schema !== undefined && cleanTable.trim().startsWith(".")) ||
        cleanTable.trim().endsWith(".") ||
        cleanTable.trim().includes("..")))
  ) {
    throw new Error(`${label} name cannot be empty or whitespace`);
  }
}

export function stripRedundantColumnQualifier(
  colRef: string,
  tableColumnsLower: Set<string>,
  actualTableName?: string,
  targetSchema?: string,
): string | undefined {
  if (
    actualTableName === undefined ||
    tableColumnsLower.has(colRef.toLowerCase()) ||
    colRef.includes("(")
  ) {
    return undefined;
  }

  const tryStripTablePrefix = (candidate: string): string | undefined => {
    const parsed = parseTableReference(candidate);
    if (
      parsed.schema?.toLowerCase() === actualTableName.toLowerCase() &&
      parsed.table.trim() !== ""
    ) {
      return unquoteIdentifier(parsed.table);
    }
    const unquotedCandidate = unquoteIdentifier(candidate);
    const tablePrefix = `${actualTableName.toLowerCase()}.`;
    if (
      unquotedCandidate.toLowerCase().startsWith(tablePrefix) &&
      unquotedCandidate.length > tablePrefix.length
    ) {
      const rest = unquotedCandidate.slice(tablePrefix.length).trim();
      if (rest !== "") {
        return unquoteIdentifier(rest);
      }
    }
    return undefined;
  };

  const directMatch = tryStripTablePrefix(colRef);
  if (directMatch !== undefined) {
    return directMatch;
  }

  const parsedOuter = parseTableReference(colRef);
  if (
    parsedOuter.schema !== undefined &&
    parsedOuter.schema !== "" &&
    (targetSchema !== undefined
      ? parsedOuter.schema.toLowerCase() === targetSchema.toLowerCase()
      : ["main", "temp"].includes(parsedOuter.schema.toLowerCase()))
  ) {
    const innerMatch = tryStripTablePrefix(parsedOuter.table);
    if (innerMatch !== undefined) {
      return innerMatch;
    }
  }

  return undefined;
}

function extractIndexColumnModifiers(trimmed: string): {
  working: string;
  dirSuffix: string;
  collateSuffix: string;
} {
  return extractTrailingIndexModifiers(trimmed);
}

function resolveQuotedIndexColumn(
  quotedInput: string,
  tableColumnsLower: Set<string>,
  actualTableName: string | undefined,
  targetSchema: string | undefined,
  suffixes: string,
): { sql: string; exprSql: string; columnName: string } {
  const unquoted = unquoteIdentifier(quotedInput);
  if (unquoted.trim() === "") {
    throw new ValidationError(
      "Invalid index column: column name cannot be empty or whitespace",
    );
  }
  const stripped = stripRedundantColumnQualifier(
    unquoted,
    tableColumnsLower,
    actualTableName,
    targetSchema,
  );
  const resolvedCol =
    stripped !== undefined &&
    (tableColumnsLower.size === 0 ||
      tableColumnsLower.has(stripped.toLowerCase()))
      ? stripped
      : unquoted;
  const quoted = quoteSingleIdentifier(resolvedCol);
  return { sql: `${quoted}${suffixes}`, exprSql: quoted, columnName: resolvedCol };
}

export function formatIndexColumn(
  rawCol: string,
  tableColumnsLower: Set<string>,
  actualTableName?: string,
  targetSchema?: string,
): { sql: string; exprSql: string; columnName?: string } {
  const trimmed = rawCol.trim();
  if (trimmed === "" || trimmed.includes("\0")) {
    throw new ValidationError(
      "Invalid index column: column name cannot be empty or contain null bytes",
    );
  }
  if (isEntirelyQuotedIdentifier(trimmed)) {
    return resolveQuotedIndexColumn(
      trimmed,
      tableColumnsLower,
      actualTableName,
      targetSchema,
      "",
    );
  }

  const { working, dirSuffix, collateSuffix } =
    extractIndexColumnModifiers(trimmed);
  const suffixes = `${collateSuffix}${dirSuffix}`;

  if (isEntirelyQuotedIdentifier(working)) {
    return resolveQuotedIndexColumn(
      working,
      tableColumnsLower,
      actualTableName,
      targetSchema,
      suffixes,
    );
  }

  // Strip redundant table/schema qualifier (e.g. "users.email", "main.users.email", "dot.users.email")
  // when it matches the target table and the table does not have a literal column with that dotted name.
  const strippedCol = stripRedundantColumnQualifier(
    working,
    tableColumnsLower,
    actualTableName,
    targetSchema,
  );
  if (strippedCol !== undefined) {
    const quoted = quoteSingleIdentifier(strippedCol);
    return { sql: `${quoted}${suffixes}`, exprSql: quoted, columnName: strippedCol };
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
      !working.includes("..") &&
      !/^current_(?:timestamp|date|time)$/i.test(working))
  ) {
    const quoted = quoteSingleIdentifier(working);
    return { sql: `${quoted}${suffixes}`, exprSql: quoted, columnName: working };
  }

  if (
    /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(working) ||
    /^0x[0-9a-f]+$/i.test(working)
  ) {
    throw new ValidationError(
      `Invalid index column '${rawCol}': index column cannot be a constant numeric literal`,
      "INVALID_EXPRESSION",
    );
  }

  validateSafeExpression(working, "index column");
  return { sql: `${working}${suffixes}`, exprSql: working };
}

const shadowTablesCacheByAdapter = new WeakMap<
  ReadAdapter,
  Map<string, Set<string>>
>();
const shadowCacheBoundAdapters = new WeakSet<ReadAdapter>();

function hasSchemaEvents(
  adapter: ReadAdapter,
): adapter is ReadAdapter & { on: (ev: string, cb: () => void) => unknown } {
  return "on" in adapter && typeof adapter.on === "function";
}

function getCachedShadowTables(
  adapter: ReadAdapter,
  schemaKey: string,
): Set<string> | undefined {
  if (!hasSchemaEvents(adapter)) return undefined;
  if (!shadowCacheBoundAdapters.has(adapter)) {
    shadowCacheBoundAdapters.add(adapter);
    adapter.on("schemaChanged", () => {
      shadowTablesCacheByAdapter.delete(adapter);
    });
  }
  return shadowTablesCacheByAdapter.get(adapter)?.get(schemaKey);
}

function setCachedShadowTables(
  adapter: ReadAdapter,
  schemaKey: string,
  value: Set<string>,
): void {
  if (!hasSchemaEvents(adapter)) return;
  let bySchema = shadowTablesCacheByAdapter.get(adapter);
  if (bySchema === undefined) {
    bySchema = new Map();
    shadowTablesCacheByAdapter.set(adapter, bySchema);
  }
  bySchema.set(schemaKey, value);
}

// [INVARIANT] Collect virtual-table shadow tables via both pragma_table_list
// (Native + SQLite 3.37+) and sqlite_master virtual-table module inspection (WASM parity).
export async function collectShadowTablesInSchema(
  adapter: ReadAdapter,
  schemaName: string,
): Promise<Set<string>> {
  const schemaKey = schemaName.toLowerCase();
  const cached = getCachedShadowTables(adapter, schemaKey);
  if (cached !== undefined) {
    return cached;
  }

  const shadowTablesLower = new Set<string>();
  const masterTable =
    schemaName.toLowerCase() === "temp"
      ? "sqlite_temp_master"
      : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;

  const [shadowOutcome, masterOutcome] = await Promise.allSettled([
    adapter.executeReadQuery(
      `SELECT name FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND type = 'shadow'`,
      [schemaName],
    ),
    adapter.executeReadQuery(
      `SELECT name, sql FROM ${masterTable} WHERE type = 'table' AND sql LIKE '%VIRTUAL%'`,
    ),
  ]);

  if (shadowOutcome.status === "fulfilled") {
    for (const row of shadowOutcome.value.rows ?? []) {
      const name = row["name"];
      if (typeof name === "string" && name !== "") {
        shadowTablesLower.add(name.toLowerCase());
      }
    }
  }

  if (masterOutcome.status === "fulfilled") {
    for (const row of masterOutcome.value.rows ?? []) {
      const rawName = row["name"];
      const rawSql = row["sql"];
      if (typeof rawName !== "string" || typeof rawSql !== "string") continue;
      const stripped = rawSql
        .replace(/^(?:\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/))*\s*/, "")
        .trim();
      if (!/^CREATE\s+VIRTUAL\s+TABLE\b/i.test(stripped)) continue;
      const baseLower = rawName.toLowerCase();
      const moduleName = extractVirtualTableModule(rawSql).toLowerCase();
      if (moduleName.startsWith("fts")) {
        for (const suffix of [
          "_data",
          "_idx",
          "_content",
          "_docsize",
          "_config",
          "_segments",
          "_segdir",
          "_stat",
        ]) {
          shadowTablesLower.add(`${baseLower}${suffix}`);
        }
      } else if (
        moduleName === "rtree" ||
        moduleName === "rtree_i32" ||
        moduleName === "geopoly"
      ) {
        for (const suffix of ["_node", "_parent", "_rowid"]) {
          shadowTablesLower.add(`${baseLower}${suffix}`);
        }
      }
    }
  }

  setCachedShadowTables(adapter, schemaKey, shadowTablesLower);
  return shadowTablesLower;
}

/**
 * Match a SQL LIKE / glob wildcard pattern (`%` or `*` = 0+ chars, `_` = 1 char)
 * case-insensitively in bounded polynomial time without regex backtracking.
 */
export function matchSqlWildcard(text: string, pattern: string): boolean {
  const s = text.toLowerCase();
  const p = pattern.toLowerCase();
  let si = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (si < s.length) {
    const pc = p[pi];
    if (pc === "%" || pc === "*") {
      starIdx = pi;
      matchIdx = si;
      pi++;
    } else if (pc === "_" || pc === s[si]) {
      si++;
      pi++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx++;
      si = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && (p[pi] === "%" || p[pi] === "*")) {
    pi++;
  }
  return pi === p.length;
}

export * from "./schema-resolution.js";
