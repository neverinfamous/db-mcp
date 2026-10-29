import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { validateSafeExpression } from "../../../../utils/validate-json-path.js";
import { validateTableExists } from "../column-validation.js";

const SPATIALITE_SYSTEM_PREFIXES = [
  "geometry_columns", "spatial_ref_sys", "spatialite_history", "sql_statements_log",
  "views_geometry_columns", "virts_geometry_columns", "vector_layers", "data_licenses",
  "geom_cols_ref_sys", "ElementaryGeometries", "SpatialIndex", "KNN", "KNN2",
];

const SPATIALITE_SYSTEM_INDEX_PREFIXES = [
  "idx_spatial_ref_sys", "idx_srid_geocols", "idx_viewsjoin",
  "idx_virtssrid", "idx_vector_layers", "idx_geometry_columns",
];

function extractBaseIdentifier(name: string): string {
  return unquoteIdentifier(parseTableReference(name.trim()).table.trim())
    .trim()
    .toLowerCase();
}

export function isSpatialiteSystemIndex(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_INDEX_PREFIXES.some(
    (prefix) => baseName === prefix.toLowerCase() || baseName.startsWith(prefix.toLowerCase()),
  );
}

export function isSpatialiteSystemTable(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_PREFIXES.some(
    (prefix) => baseName === prefix.toLowerCase() || baseName.startsWith(`${prefix.toLowerCase()}_`),
  );
}

const SPATIALITE_SYSTEM_VIEWS = [
  "geom_cols_ref_sys", "spatial_ref_sys_all", "vector_layers", "vector_layers_auth",
  "vector_layers_field_infos", "vector_layers_statistics", "views_geometry_columns", "virts_geometry_columns",
];

const SPATIALITE_SYSTEM_VIEW_PREFIXES = ["v_spatial_"];

export function isSpatialiteSystemView(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return (
    SPATIALITE_SYSTEM_VIEWS.includes(baseName) ||
    SPATIALITE_SYSTEM_VIEW_PREFIXES.some((prefix) => baseName.startsWith(prefix))
  );
}

const SPATIALITE_SYSTEM_TRIGGER_PREFIXES = [
  "ggi_", "ggu_", "gid_", "gii_", "giu_", "tmd_", "tmi_", "tmu_", "gcau_",
  "gcfi_", "gcs_", "gctm_", "geometry_columns_", "vtgc_", "vtgcau_", "vtgcfi_",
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
  if (label.toLowerCase() === "schema" && parsed.schema !== undefined) {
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
      (!isEntirelyQuotedIdentifier(trimmedRaw) && /^[.\s]+$/.test(rawUnquoted))
    ) {
      throw new Error(`Schema or ${label.toLowerCase()} name cannot be empty`);
    }
  } else if (
    cleanSchema !== undefined &&
    !isEntirelyQuotedIdentifier(trimmedRaw) &&
    /^[.\s]+$/.test(cleanSchema)
  ) {
    throw new Error(`Schema or ${label.toLowerCase()} name cannot be empty`);
  }
  if (
    cleanTable.trim() === "" ||
    (!isEntirelyQuotedIdentifier(trimmedRaw) && /^[.\s]+$/.test(cleanTable))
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
    const unquoted = unquoteIdentifier(trimmed);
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
    return { sql: quoted, exprSql: quoted, columnName: resolvedCol };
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
    return {
      sql: `${quoted}${collateSuffix}${dirSuffix}`,
      exprSql: quoted,
      columnName: resolvedCol,
    };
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
    return {
      sql: `${quoted}${collateSuffix}${dirSuffix}`,
      exprSql: quoted,
      columnName: strippedCol,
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
      !working.includes("..") &&
      !/^current_(?:timestamp|date|time)$/i.test(working))
  ) {
    const quoted = quoteSingleIdentifier(working);
    return {
      sql: `${quoted}${collateSuffix}${dirSuffix}`,
      exprSql: quoted,
      columnName: working,
    };
  }

  if (
    /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(working) ||
    /^0x[0-9a-f]+$/i.test(working)
  ) {
    throw new ValidationError(
      `Invalid index column '${rawCol}': index column cannot be a constant numeric literal`,
      "INVALID_EXPRESSION",
    );
  }

  validateSafeExpression(working, "index column");
  return {
    sql: `${working}${collateSuffix}${dirSuffix}`,
    exprSql: working,
  };
}

interface ReadAdapter {
  executeReadQuery: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows?: Record<string, unknown>[] }>;
}

export async function getDatabaseSchemas(adapter: ReadAdapter): Promise<string[]> {
  const dbsResult = await adapter.executeReadQuery("pragma database_list");
  const schemas = (dbsResult.rows ?? []).map((row) =>
    typeof row["name"] === "string" ? row["name"] : "",
  ).filter((s) => s !== "");
  if (!schemas.some((s) => s.toLowerCase() === "temp")) {
    schemas.push("temp");
  }
  return schemas;
}

export async function resolveScopedTableRef(
  adapter: SqliteAdapter,
  rawTableInput: string,
  explicitSchema?: string | null,
): Promise<{ schema: string; table: string; tableRefToValidate: string }> {
  const trimmedTableInput = rawTableInput.trim();
  const parsedTable = parseTableReference(trimmedTableInput);
  const rawUnquoted = unquoteIdentifier(trimmedTableInput);
  const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedTableInput);

  if (explicitSchema !== undefined && explicitSchema !== null) {
    const literalQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(rawUnquoted)}`;

    if (!entirelyQuoted && parsedTable.schema !== undefined && parsedTable.schema !== "") {
      if (parsedTable.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
        try {
          const literalResolved = await validateTableExists(adapter, literalQualifiedRef);
          if (literalResolved.schema.toLowerCase() === explicitSchema.toLowerCase()) {
            return { schema: literalResolved.schema, table: literalResolved.table, tableRefToValidate: literalQualifiedRef };
          }
        } catch (err: unknown) {
          if (!(err instanceof ResourceNotFoundError)) throw err;
        }
        const schemas = await getDatabaseSchemas(adapter);
        if (schemas.some((s) => s.toLowerCase() === parsedTable.schema?.toLowerCase())) {
          throw new ValidationError(
            `Schema mismatch: table schema '${parsedTable.schema}' does not match schema '${explicitSchema}'`,
          );
        }
      } else {
        const schemaQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsedTable.table)}`;
        try {
          const resolved = await validateTableExists(adapter, schemaQualifiedRef);
          if (resolved.schema.toLowerCase() === explicitSchema.toLowerCase()) {
            return { schema: resolved.schema, table: resolved.table, tableRefToValidate: rawTableInput };
          }
        } catch (err: unknown) {
          if (!(err instanceof ResourceNotFoundError)) throw err;
        }
      }
    }

    try {
      const resolved = await validateTableExists(adapter, literalQualifiedRef);
      if (resolved.schema.toLowerCase() === explicitSchema.toLowerCase()) {
        return { schema: resolved.schema, table: resolved.table, tableRefToValidate: literalQualifiedRef };
      }
    } catch (err: unknown) {
      if (!(err instanceof ResourceNotFoundError)) throw err;
    }

    if (entirelyQuoted) {
      const parsedUnquoted = parseTableReference(rawUnquoted);
      if (
        parsedUnquoted.schema !== undefined &&
        parsedUnquoted.schema !== "" &&
        parsedUnquoted.table.trim() !== ""
      ) {
        if (parsedUnquoted.schema.toLowerCase() === explicitSchema.toLowerCase()) {
          const schemaQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsedUnquoted.table)}`;
          try {
            const resolved = await validateTableExists(adapter, schemaQualifiedRef);
            if (resolved.schema.toLowerCase() === explicitSchema.toLowerCase()) {
              return { schema: resolved.schema, table: resolved.table, tableRefToValidate: schemaQualifiedRef };
            }
          } catch (err: unknown) {
            if (!(err instanceof ResourceNotFoundError)) throw err;
          }
        } else {
          const schemas = await getDatabaseSchemas(adapter);
          if (schemas.some((s) => s.toLowerCase() === parsedUnquoted.schema?.toLowerCase())) {
            throw new ValidationError(
              `Schema mismatch: table schema '${parsedUnquoted.schema}' does not match schema '${explicitSchema}'`,
            );
          }
        }
      }
    }

    throw new ResourceNotFoundError(`Table '${rawTableInput}' does not exist`, "TABLE_NOT_FOUND", {
      suggestion: "Table not found. Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: rawTableInput,
    });
  }

  try {
    const resolved = await validateTableExists(adapter, rawTableInput);
    return { schema: resolved.schema, table: resolved.table, tableRefToValidate: rawTableInput };
  } catch (err: unknown) {
    if (!(err instanceof ResourceNotFoundError)) throw err;
    if (
      !entirelyQuoted &&
      parsedTable.schema !== undefined &&
      parsedTable.schema !== ""
    ) {
      const schemas = await getDatabaseSchemas(adapter);
      if (
        !schemas.some(
          (s) => s.toLowerCase() === parsedTable.schema?.toLowerCase(),
        )
      ) {
        throw databaseNotFoundError(
          parsedTable.schema,
          dottedNameSuggestion(parsedTable.schema, parsedTable.table),
        );
      }
      throw err;
    }
    if (!entirelyQuoted) throw err;
    const parsedUnquoted = parseTableReference(rawUnquoted);
    if (
      parsedUnquoted.schema !== undefined &&
      parsedUnquoted.schema !== "" &&
      parsedUnquoted.table.trim() !== ""
    ) {
      const schemas = await getDatabaseSchemas(adapter);
      const matchedSchema = schemas.find(
        (s) => s.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
      );
      if (matchedSchema !== undefined) {
        const schemaQualifiedRef = `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(parsedUnquoted.table)}`;
        const resolved = await validateTableExists(adapter, schemaQualifiedRef);
        if (resolved.schema.toLowerCase() === matchedSchema.toLowerCase()) {
          return {
            schema: resolved.schema,
            table: resolved.table,
            tableRefToValidate: schemaQualifiedRef,
          };
        }
      }
    }
    throw err;
  }
}

export async function loadIndexTableMetadata(
  adapter: ReadAdapter,
  targetSchema: string,
  actualTableName: string,
  rawTableInput: string,
  indexSchema: string | undefined,
): Promise<{ tableColumnsLower: Set<string>; fullIndexPrefix: string }> {
  const tableColumnsLower = new Set<string>();
  try {
    const escapedTable = actualTableName.replace(/"/g, '""');
    const colInfo = await adapter.executeReadQuery(
      `PRAGMA ${quoteSingleIdentifier(targetSchema)}.table_xinfo("${escapedTable}")`,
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

export async function resolveExplicitSchema(
  adapter: ReadAdapter,
  rawSchemaInput: string,
): Promise<string> {
  try {
    validateTargetIdentifier(rawSchemaInput, "Schema");
  } catch (err: unknown) {
    const errorMsg =
      err instanceof Error
        ? err.message
        : `Invalid schema name '${rawSchemaInput}': must be a non-empty string without null bytes`;
    throw new ValidationError(errorMsg);
  }
  const rawSchema = unquoteIdentifier(rawSchemaInput).trim();
  const schemas = await getDatabaseSchemas(adapter);
  const matched = schemas.find(
    (s) => s.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (matched === undefined) {
    throw databaseNotFoundError(rawSchema);
  }
  return matched;
}

/**
 * Canonical "unknown schema / database alias" error shared by all schema tools.
 * Every tool reports an unattached schema as `DATABASE_NOT_FOUND`.
 */
export function databaseNotFoundError(
  rawSchema: string,
  suggestion = "Database alias not found. Check if the database was attached or if the alias is correct (run sqlite_pragma_database_list).",
): ResourceNotFoundError {
  return new ResourceNotFoundError(
    `Database '${rawSchema}' not found`,
    "DATABASE_NOT_FOUND",
    {
      suggestion,
      resourceType: "database",
      resourceName: rawSchema,
    },
  );
}

/**
 * Suggestion used when an UNQUOTED `prefix.name` target names a schema that is
 * not attached. Literal dotted identifiers must be quoted explicitly.
 */
export function dottedNameSuggestion(prefix: string, name: string): string {
  const literal = `${prefix}.${name}`.replace(/"/g, '""');
  return `'${prefix}' is not an attached database (see sqlite_pragma_database_list). To create a table whose name literally contains a dot, quote it: '"${literal}"'.`;
}

export async function validateExistingIndexTarget(
  adapter: ReadAdapter,
  targetSchema: string,
  actualTableName: string,
  tableColumnsLower: Set<string>,
  formattedColumns: { sql: string; exprSql: string; columnName?: string }[],
  condition: string,
): Promise<void> {
  if (tableColumnsLower.size > 0) {
    for (const item of formattedColumns) {
      if (
        item.columnName !== undefined &&
        !tableColumnsLower.has(item.columnName.toLowerCase())
      ) {
        throw new ResourceNotFoundError(
          `Column '${item.columnName}' not found in table '${actualTableName}'`,
          "COLUMN_NOT_FOUND",
          {
            suggestion:
              "Column not found. Use sqlite_describe_table to see available columns.",
            resourceType: "column",
            resourceName: item.columnName,
          },
        );
      }
    }
  }
  if (
    condition !== "" ||
    formattedColumns.some(
      (c) => c.columnName === undefined || /\bCOLLATE\b/i.test(c.sql),
    )
  ) {
    const colSqlList = formattedColumns.map((c) => c.sql).join(", ");
    const probeSql = `EXPLAIN CREATE INDEX ${quoteSingleIdentifier(targetSchema)}."__mcp_idx_probe__" ON ${quoteSingleIdentifier(actualTableName)} (${colSqlList})${condition}`;
    await adapter.executeReadQuery(probeSql);
  }
}
