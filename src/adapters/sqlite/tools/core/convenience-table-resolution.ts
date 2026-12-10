import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ErrorCategory,
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

// =============================================================================
// Table Existence Validation (P154 Pattern)
// =============================================================================

/**
 * Find the schema of a table whose name literally contains a dot (e.g. "dot.test").
 */
export async function findLiteralDottedTableSchema(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<string | null> {
  const literalName = unquoteIdentifier(tableName);
  const fallbackResult = await adapter.executeReadQuery(
    `SELECT schema FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)`,
    [literalName],
  );
  const rows = fallbackResult.rows ?? [];
  if (rows.length === 0) return null;
  const tempRow = rows.find((r) => String(r["schema"]).toLowerCase() === "temp");
  if (tempRow) return "temp";
  const mainRow = rows.find((r) => String(r["schema"]).toLowerCase() === "main");
  if (mainRow) return "main";
  const firstSchema = rows[0]?.["schema"];
  return typeof firstSchema === "string" && firstSchema !== "" ? firstSchema : "main";
}

const TABLE_LIST_SQL =
  "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1";

interface ResolvedTableTarget {
  safeTable: string;
  schema: string;
  table: string;
}

function isQuotedIdentifierRef(trimmed: string): boolean {
  return (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  );
}

function mapSqliteMasterName(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "sqlite_master") return "sqlite_schema";
  if (lower === "sqlite_temp_master") return "sqlite_temp_schema";
  return name;
}

function formatLiteralTarget(
  literalName: string,
  schema: string,
): ResolvedTableTarget {
  const safeTable =
    schema === "main" || schema === "temp"
      ? quoteSingleIdentifier(literalName)
      : `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(literalName)}`;
  return { safeTable, schema, table: literalName };
}

async function tryResolveOuterQuotedTarget(
  adapter: SqliteAdapter,
  literalName: string,
): Promise<ResolvedTableTarget | null> {
  const innerParsed = parseTableReference(literalName);
  if (
    innerParsed.schema === undefined ||
    innerParsed.schema.trim() === "" ||
    innerParsed.table.trim() === "" ||
    /^\.+$/.test(innerParsed.table.trim())
  ) {
    return null;
  }
  const innerMappedTable = mapSqliteMasterName(innerParsed.table);
  const innerCheck = await adapter.executeReadQuery(TABLE_LIST_SQL, [
    innerMappedTable,
    innerParsed.schema,
  ]);
  const firstRow = innerCheck.rows?.[0];
  if (!firstRow) return null;

  const rowSchema =
    typeof firstRow["schema"] === "string"
      ? firstRow["schema"]
      : innerParsed.schema;
  const rowName =
    typeof firstRow["name"] === "string" &&
    !/^sqlite_(?:temp_)?master$/i.test(innerParsed.table)
      ? firstRow["name"]
      : innerParsed.table;
  return {
    safeTable: `${quoteSingleIdentifier(rowSchema)}.${quoteSingleIdentifier(rowName)}`,
    schema: rowSchema,
    table: rowName,
  };
}

async function resolveQualifiedTableTarget(
  adapter: SqliteAdapter,
  tableName: string,
  parsedSchema: string,
  parsedTable: string,
  allowSwappedSchema: boolean,
): Promise<ResolvedTableTarget> {
  const mappedTargetTable = mapSqliteMasterName(parsedTable);
  const schemaCheck = await adapter.executeReadQuery(
    "SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1",
    [mappedTargetTable, parsedSchema],
  );
  if ((schemaCheck.rows?.length ?? 0) === 0) {
    const foundSchema = await findLiteralDottedTableSchema(adapter, tableName);
    if (foundSchema !== null) {
      return formatLiteralTarget(unquoteIdentifier(tableName), foundSchema);
    }
    if (allowSwappedSchema) {
      const swappedMappedTable = mapSqliteMasterName(parsedSchema);
      const swappedCheck = await adapter.executeReadQuery(TABLE_LIST_SQL, [
        swappedMappedTable,
        parsedTable,
      ]);
      const swappedRow = swappedCheck.rows?.[0];
      if (swappedRow) {
        const rowSchema =
          typeof swappedRow["schema"] === "string"
            ? swappedRow["schema"]
            : parsedTable;
        const rowName =
          typeof swappedRow["name"] === "string" &&
          !/^sqlite_(?:temp_)?master$/i.test(parsedSchema)
            ? swappedRow["name"]
            : parsedSchema;
        return {
          safeTable: `${quoteSingleIdentifier(rowSchema)}.${quoteSingleIdentifier(rowName)}`,
          schema: rowSchema,
          table: rowName,
        };
      }
    }
  }
  return {
    safeTable: quoteIdentifier(tableName),
    schema: parsedSchema,
    table: parsedTable,
  };
}

/**
 * Resolve a table reference for convenience tools, returning the safe SQL reference,
 * resolved schema ("temp", "main", or attached alias), and unquoted table name.
 */
export async function resolveConvenienceTableTarget(
  adapter: SqliteAdapter,
  tableName: string,
  allowSwappedSchema = false,
): Promise<ResolvedTableTarget> {
  const trimmed = tableName.trim();
  const isQuoted = isQuotedIdentifierRef(trimmed);
  const parsed = parseTableReference(tableName);

  if (parsed.schema) {
    return resolveQualifiedTableTarget(
      adapter,
      tableName,
      parsed.schema,
      parsed.table,
      allowSwappedSchema,
    );
  }

  const literalName = unquoteIdentifier(tableName);
  const foundLiteralSchema = await findLiteralDottedTableSchema(
    adapter,
    tableName,
  );
  if (foundLiteralSchema === null && isQuoted) {
    const outerTarget = await tryResolveOuterQuotedTarget(adapter, literalName);
    if (outerTarget !== null) return outerTarget;
  }
  return formatLiteralTarget(literalName, foundLiteralSchema ?? "main");
}

/**
 * Quote a table reference for convenience tools, preserving literal dots when the table exists.
 */
export async function quoteConvenienceTable(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<string> {
  return (await resolveConvenienceTableTarget(adapter, tableName)).safeTable;
}

function parseAndValidateTableSyntax(
  tableName: string,
  trimmed: string,
  isQuoted: boolean,
): { schema: string | null; table: string; rawUnquoted: string } {
  if (!isQuoted && /^\.+$/.test(trimmed)) {
    quoteSingleIdentifier("");
  }
  const rawUnquoted = unquoteIdentifier(tableName);
  if (rawUnquoted.trim() === "") {
    quoteSingleIdentifier("");
  }
  quoteSingleIdentifier(rawUnquoted);
  const parsed = parseTableReference(tableName);
  if (parsed.schema !== undefined) {
    if (
      parsed.table.trim() === "" ||
      (!isQuoted && /^\.+$/.test(parsed.table.trim()))
    ) {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema !== "" || /^(""|''|``|\[\])\./.test(trimmed)) {
      if (
        parsed.schema.trim() === "" ||
        (!isQuoted && /^\.+$/.test(parsed.schema.trim()))
      ) {
        quoteSingleIdentifier("");
      }
      quoteSingleIdentifier(parsed.schema);
    }
  }
  return {
    schema: parsed.schema && parsed.schema !== "" ? parsed.schema : null,
    table: parsed.schema === "" ? rawUnquoted : parsed.table,
    rawUnquoted,
  };
}

async function checkTableExistenceFallbacks(
  adapter: SqliteAdapter,
  tableName: string,
  rawUnquoted: string,
  schema: string | null,
  table: string,
  isQuoted: boolean,
  allowSwappedSchema: boolean,
): Promise<boolean> {
  if (schema && (await findLiteralDottedTableSchema(adapter, tableName)) !== null) {
    return true;
  }
  if (allowSwappedSchema && schema) {
    const swappedMappedTable = mapSqliteMasterName(schema);
    const swappedResult = await adapter.executeReadQuery(TABLE_LIST_SQL, [
      swappedMappedTable,
      table,
    ]);
    if (
      swappedResult.rows?.some(
        (r) =>
          r["schema"] === undefined ||
          (typeof r["schema"] === "string" &&
            r["schema"].toLowerCase() === table.toLowerCase()),
      )
    ) {
      return true;
    }
  }
  if (isQuoted && !schema) {
    const innerParsed = parseTableReference(rawUnquoted);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== "" &&
      !/^\.+$/.test(innerParsed.table.trim())
    ) {
      const innerMappedTable = mapSqliteMasterName(innerParsed.table);
      const innerResult = await adapter.executeReadQuery(
        "SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1",
        [innerMappedTable, innerParsed.schema],
      );
      if (innerResult.rows && innerResult.rows.length > 0) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Validate that a table exists before executing operations.
 * Returns a structured ErrorResponse instead of letting raw SQLite
 * "no such table" errors propagate.
 */
export async function validateConvenienceTableExists(
  adapter: SqliteAdapter,
  tableName: string,
  allowSwappedSchema = false,
): Promise<ErrorResponse | null> {
  const trimmed = tableName.trim();
  const isQuoted = isQuotedIdentifierRef(trimmed);
  let syntaxRes: { schema: string | null; table: string; rawUnquoted: string };
  try {
    syntaxRes = parseAndValidateTableSyntax(tableName, trimmed, isQuoted);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  const { schema, table, rawUnquoted } = syntaxRes;
  const mappedTable = mapSqliteMasterName(table);

  let tableSql =
    "SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)";
  const params: unknown[] = [mappedTable];
  if (schema) {
    tableSql += " AND LOWER(schema) = LOWER(?)";
    params.push(schema);
  }
  tableSql += " LIMIT 1";

  const result = await adapter.executeReadQuery(tableSql, params);
  if (result.rows && result.rows.length > 0) return null;

  const foundViaFallback = await checkTableExistenceFallbacks(
    adapter,
    tableName,
    rawUnquoted,
    schema,
    table,
    isQuoted,
    allowSwappedSchema,
  );
  if (foundViaFallback) return null;

  return {
    success: false,
    error: `Table '${tableName}' does not exist`,
    code: "TABLE_NOT_FOUND",
    category: ErrorCategory.RESOURCE,
    suggestion:
      "Table or view does not exist. Run sqlite_list_tables to see available tables.",
    details: undefined,
    recoverable: false,
  };
}
