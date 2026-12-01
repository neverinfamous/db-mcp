import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  coerceEnumValues,
  coerceNumber,
  resolveWindowTableViaPragmaList,
  ROWID_ALIASES,
} from "./table-coercion-helpers.js";

export { coerceEnumValues, coerceNumber, ROWID_ALIASES };

function normalizeSchemaSystemTable(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "sqlite_master") return "sqlite_schema";
  if (lower === "sqlite_temp_master") return "sqlite_temp_schema";
  return name;
}

/**
 * Validate table exists in database (format + existence check)
 */
export async function validateWindowTableExists(
  adapter: NativeSqliteAdapter,
  table: string,
  allowSwappedSchema = false,
): Promise<{ schema?: string; table: string }> {
  const unquoted = unquoteIdentifier(table);
  const parsed = parseTableReference(table);
  const explicitSchema =
    parsed.schema !== undefined && parsed.schema !== ""
      ? parsed.schema
      : undefined;
  const candidateTable = parsed.schema === "" ? unquoted : parsed.table;
  const mappedTable = normalizeSchemaSystemTable(candidateTable);

  const pragmaMatch = await resolveWindowTableViaPragmaList(
    adapter,
    unquoted,
    candidateTable,
    mappedTable,
    explicitSchema,
    allowSwappedSchema,
  );
  if (pragmaMatch !== null) {
    return pragmaMatch;
  }

  const { schema, table: tableName } = parsed;
  quoteSingleIdentifier(tableName);
  if (schema) quoteSingleIdentifier(schema);

  let result: { rows?: unknown[] } | undefined;
  try {
    result = await adapter.executeReadQuery(
      `SELECT 1 FROM pragma_table_xinfo(?, ?) LIMIT 1`,
      [tableName, schema ?? null],
    );
  } catch {
    // Schema may not exist
  }
  if (result?.rows && result.rows.length > 0) {
    return schema ? { schema, table: tableName } : { table: tableName };
  }

  try {
    result = await adapter.executeReadQuery(
      `SELECT 1 FROM pragma_table_xinfo(?) LIMIT 1`,
      [unquoted],
    );
    if (result?.rows && result.rows.length > 0) {
      return { table: unquoted };
    }
  } catch {
    // Ignore error
  }

  const checkMaster =
    explicitSchema !== undefined && explicitSchema.toLowerCase() !== "main"
      ? await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?) LIMIT 1`,
          [unquoted],
        )
      : await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND (LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)) LIMIT 1`,
          [tableName, unquoted],
        );
  const firstRow = checkMaster.rows?.[0];
  if (firstRow) {
    return { table: String(firstRow["name"]) };
  }

  throw new ResourceNotFoundError(
    `Table '${table}' does not exist`,
    "TABLE_NOT_FOUND",
    {
      suggestion:
        "Table not found. Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: table,
    },
  );
}

function detectThreePartQualifiedCol(
  colParsed: { schema?: string; table: string },
  resolvedTable: string,
  resolvedSchema: string | null,
  prefix: string,
): { matched: true; bareCol: string } | { matched: false } {
  if (
    colParsed.schema === undefined ||
    colParsed.schema === "" ||
    (resolvedSchema !== null &&
      colParsed.schema.toLowerCase() !== resolvedSchema.toLowerCase())
  ) {
    return { matched: false };
  }
  const innerUnquoted = unquoteIdentifier(colParsed.table);
  if (
    innerUnquoted.toLowerCase().startsWith(prefix) &&
    innerUnquoted.length > prefix.length
  ) {
    return {
      matched: true,
      bareCol: unquoteIdentifier(innerUnquoted.slice(prefix.length)),
    };
  }
  const innerParsed = parseTableReference(colParsed.table);
  if (
    innerParsed.schema !== undefined &&
    innerParsed.schema !== "" &&
    innerParsed.schema.toLowerCase() === resolvedTable.toLowerCase() &&
    innerParsed.table !== ""
  ) {
    return {
      matched: true,
      bareCol: unquoteIdentifier(innerParsed.table),
    };
  }
  return { matched: false };
}

function parseQualifiedWindowColumn(
  column: string,
  resolvedTable: string,
  resolvedSchema: string | null,
): {
  unquotedCol: string;
  bareCol: string;
  colParsed: { schema?: string; table: string };
  isTableQualified: boolean;
  isThreePartSchemaTableQualified: boolean;
} {
  const unquotedCol = unquoteIdentifier(column);
  if (unquotedCol.trim() === "") {
    quoteSingleIdentifier("");
  }
  quoteSingleIdentifier(unquotedCol);

  const colParsed = parseTableReference(column);
  if (colParsed.schema !== undefined && colParsed.table === "") {
    quoteSingleIdentifier("");
  }
  const prefix = `${resolvedTable.toLowerCase()}.`;
  const schemaTablePrefix = resolvedSchema
    ? `${resolvedSchema.toLowerCase()}.${prefix}`
    : "";
  const hasSchemaTablePrefix =
    schemaTablePrefix !== "" &&
    unquotedCol.toLowerCase().startsWith(schemaTablePrefix) &&
    unquotedCol.length > schemaTablePrefix.length;
  const hasTablePrefix =
    !hasSchemaTablePrefix &&
    unquotedCol.toLowerCase().startsWith(prefix) &&
    unquotedCol.length > prefix.length;

  let isThreePartSchemaTableQualified = hasSchemaTablePrefix;
  let threePartBareCol = hasSchemaTablePrefix
    ? unquoteIdentifier(unquotedCol.slice(schemaTablePrefix.length))
    : "";
  if (!isThreePartSchemaTableQualified) {
    const threePart = detectThreePartQualifiedCol(
      colParsed,
      resolvedTable,
      resolvedSchema,
      prefix,
    );
    if (threePart.matched) {
      isThreePartSchemaTableQualified = true;
      threePartBareCol = threePart.bareCol;
    }
  }

  const isTableQualified =
    hasTablePrefix ||
    (colParsed.schema !== undefined &&
      colParsed.schema !== "" &&
      colParsed.schema.toLowerCase() === resolvedTable.toLowerCase()) ||
    isThreePartSchemaTableQualified;
  const bareCol = isThreePartSchemaTableQualified
    ? threePartBareCol
    : hasTablePrefix
      ? unquoteIdentifier(unquotedCol.slice(prefix.length))
      : isTableQualified
        ? colParsed.table
        : unquotedCol;

  return {
    unquotedCol,
    bareCol,
    colParsed,
    isTableQualified,
    isThreePartSchemaTableQualified,
  };
}

async function queryMatchedColumnName(
  adapter: NativeSqliteAdapter,
  resolvedTable: string,
  resolvedSchema: string | null,
  unquotedCol: string,
  bareCol: string,
  colParsed: { schema?: string; table: string },
): Promise<string | null> {
  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT name FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)`,
      [resolvedTable, resolvedSchema, unquotedCol, bareCol],
    );
  } catch {
    // Fallback to pragma_table_info if pragma_table_xinfo is unavailable
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT name FROM pragma_table_info(?, ?) WHERE LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)`,
        [resolvedTable, resolvedSchema, unquotedCol, bareCol],
      );
    } catch {
      // Ignore
    }
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    return null;
  }

  const exactMatch = tableInfo.rows.find(
    (r) => rowString(r, "name").toLowerCase() === unquotedCol.toLowerCase(),
  );
  const bareMatch = tableInfo.rows.find(
    (r) => rowString(r, "name").toLowerCase() === bareCol.toLowerCase(),
  );
  if (colParsed.schema === undefined || colParsed.schema === "") {
    if (exactMatch) return rowString(exactMatch, "name");
    if (bareMatch) return rowString(bareMatch, "name");
  } else {
    if (bareMatch) return rowString(bareMatch, "name");
    if (exactMatch) return rowString(exactMatch, "name");
  }
  const firstName = rowString(tableInfo.rows[0] ?? {}, "name");
  return firstName !== "" ? firstName : bareCol;
}

export interface WindowTableMetadata {
  readonly table: string;
  readonly schema: string | null;
  readonly columnsByLower: Map<string, string> | null;
}

/**
 * Fetch resolved table metadata and column name map in 1 table lookup + 1 pragma_table_xinfo query.
 * Reused across multi-column ORDER BY, PARTITION BY, and SELECT column validation in a single call.
 */
export async function resolveWindowTableMetadata(
  adapter: NativeSqliteAdapter,
  table: string,
  allowSwappedSchema = false,
): Promise<WindowTableMetadata> {
  const tableCheck = await validateWindowTableExists(
    adapter,
    table,
    allowSwappedSchema,
  );
  const resolvedTable = tableCheck.table;
  const resolvedSchema = tableCheck.schema ?? null;

  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT name FROM pragma_table_xinfo(?, ?)`,
      [resolvedTable, resolvedSchema],
    );
  } catch {
    // Fallback to pragma_table_info if pragma_table_xinfo is unavailable
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT name FROM pragma_table_info(?, ?)`,
        [resolvedTable, resolvedSchema],
      );
    } catch {
      // Ignore
    }
  }

  let columnsByLower: Map<string, string> | null = null;
  if (tableInfo?.rows && tableInfo.rows.length > 0) {
    columnsByLower = new Map<string, string>();
    for (const r of tableInfo.rows) {
      const colName = rowString(r, "name");
      if (colName !== "") {
        columnsByLower.set(colName.toLowerCase(), colName);
      }
    }
  }

  return { table: resolvedTable, schema: resolvedSchema, columnsByLower };
}

function matchColumnFromMap(
  columnsByLower: Map<string, string>,
  unquotedCol: string,
  bareCol: string,
  colParsed: { schema?: string; table: string },
): string | null {
  const exactMatch = columnsByLower.get(unquotedCol.toLowerCase());
  const bareMatch = columnsByLower.get(bareCol.toLowerCase());
  if (colParsed.schema === undefined || colParsed.schema === "") {
    if (exactMatch !== undefined) return exactMatch;
    if (bareMatch !== undefined) return bareMatch;
  } else {
    if (bareMatch !== undefined) return bareMatch;
    if (exactMatch !== undefined) return exactMatch;
  }
  return null;
}

/**
 * Validate column exists in table (supports literal dotted columns, table-qualified columns, and rowid aliases).
 * Optionally reuses pre-fetched `resolvedMeta` so multi-column clauses avoid duplicate metadata queries.
 */
export async function validateColumnInTable(
  adapter: NativeSqliteAdapter,
  table: string,
  column: string,
  allowSwappedSchema = false,
  resolvedMeta?: WindowTableMetadata,
): Promise<string> {
  let resolvedTable: string;
  let resolvedSchema: string | null;
  let cachedCols: Map<string, string> | null = null;
  if (resolvedMeta !== undefined) {
    resolvedTable = resolvedMeta.table;
    resolvedSchema = resolvedMeta.schema;
    cachedCols = resolvedMeta.columnsByLower;
  } else {
    const tableCheck = await validateWindowTableExists(
      adapter,
      table,
      allowSwappedSchema,
    );
    resolvedTable = tableCheck.table;
    resolvedSchema = tableCheck.schema ?? null;
  }

  const {
    unquotedCol,
    bareCol,
    colParsed,
    isTableQualified,
    isThreePartSchemaTableQualified,
  } = parseQualifiedWindowColumn(column, resolvedTable, resolvedSchema);

  const matched =
    cachedCols !== null
      ? matchColumnFromMap(cachedCols, unquotedCol, bareCol, colParsed)
      : await queryMatchedColumnName(
          adapter,
          resolvedTable,
          resolvedSchema,
          unquotedCol,
          bareCol,
          colParsed,
        );
  if (matched !== null) {
    return matched;
  }

  if (ROWID_ALIASES.has(bareCol.toLowerCase())) {
    const safeTable = resolvedSchema
      ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(resolvedTable)}`
      : quoteSingleIdentifier(resolvedTable);
    try {
      await adapter.executeReadQuery(
        `SELECT ${bareCol.toLowerCase()} FROM ${safeTable} LIMIT 0`,
      );
      return bareCol;
    } catch {
      // WITHOUT ROWID table or invalid
    }
  }

  const reportedCol =
    isTableQualified && !isThreePartSchemaTableQualified ? bareCol : unquotedCol;
  throw new ResourceNotFoundError(
    `Column '${reportedCol}' not found in table '${table}'`,
    "COLUMN_NOT_FOUND",
    {
      suggestion:
        "Column not found. Use sqlite_describe_table to see available columns.",
      resourceType: "column",
      resourceName: reportedCol,
    },
  );
}
