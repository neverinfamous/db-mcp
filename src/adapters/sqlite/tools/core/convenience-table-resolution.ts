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

/**
 * Resolve a table reference for convenience tools, returning the safe SQL reference,
 * resolved schema ("temp", "main", or attached alias), and unquoted table name.
 */
export async function resolveConvenienceTableTarget(
  adapter: SqliteAdapter,
  tableName: string,
  allowSwappedSchema = true,
): Promise<{ safeTable: string; schema: string; table: string }> {
  const trimmed = tableName.trim();
  const isQuoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  const parsed = parseTableReference(tableName);
  if (parsed.schema === "") {
    const literalName = unquoteIdentifier(tableName);
    const foundLiteralSchema = await findLiteralDottedTableSchema(
      adapter,
      tableName,
    );
    if (foundLiteralSchema === null && isQuoted) {
      const innerParsed = parseTableReference(literalName);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema.trim() !== "" &&
        innerParsed.table.trim() !== "" &&
        !/^\.+$/.test(innerParsed.table.trim())
      ) {
        let innerMappedTable = innerParsed.table;
        if (innerMappedTable.toLowerCase() === "sqlite_master")
          innerMappedTable = "sqlite_schema";
        if (innerMappedTable.toLowerCase() === "sqlite_temp_master")
          innerMappedTable = "sqlite_temp_schema";
        const innerCheck = await adapter.executeReadQuery(
          `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
          [innerMappedTable, innerParsed.schema],
        );
        if (innerCheck.rows && innerCheck.rows.length > 0) {
          const rowSchema =
            typeof innerCheck.rows[0]?.["schema"] === "string"
              ? innerCheck.rows[0]["schema"]
              : innerParsed.schema;
          const rowName =
            typeof innerCheck.rows[0]?.["name"] === "string" &&
            !/^sqlite_(?:temp_)?master$/i.test(innerParsed.table)
              ? innerCheck.rows[0]["name"]
              : innerParsed.table;
          return {
            safeTable: `${quoteSingleIdentifier(rowSchema)}.${quoteSingleIdentifier(rowName)}`,
            schema: rowSchema,
            table: rowName,
          };
        }
      }
    }
    const foundSchema = foundLiteralSchema ?? "main";
    const safeTable =
      foundSchema === "main" || foundSchema === "temp"
        ? quoteSingleIdentifier(literalName)
        : `${quoteSingleIdentifier(foundSchema)}.${quoteSingleIdentifier(literalName)}`;
    return { safeTable, schema: foundSchema, table: literalName };
  }
  if (parsed.schema) {
    let mappedTargetTable = parsed.table;
    if (mappedTargetTable.toLowerCase() === "sqlite_master")
      mappedTargetTable = "sqlite_schema";
    if (mappedTargetTable.toLowerCase() === "sqlite_temp_master")
      mappedTargetTable = "sqlite_temp_schema";
    const schemaCheck = await adapter.executeReadQuery(
      `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
      [mappedTargetTable, parsed.schema],
    );
    if ((schemaCheck.rows?.length ?? 0) === 0) {
      const foundSchema = await findLiteralDottedTableSchema(
        adapter,
        tableName,
      );
      if (foundSchema !== null) {
        const literalName = unquoteIdentifier(tableName);
        const safeTable =
          foundSchema === "main" || foundSchema === "temp"
            ? quoteSingleIdentifier(literalName)
            : `${quoteSingleIdentifier(foundSchema)}.${quoteSingleIdentifier(literalName)}`;
        return { safeTable, schema: foundSchema, table: literalName };
      }
      if (allowSwappedSchema) {
        let swappedMappedTable = parsed.schema;
        if (swappedMappedTable.toLowerCase() === "sqlite_master")
          swappedMappedTable = "sqlite_schema";
        if (swappedMappedTable.toLowerCase() === "sqlite_temp_master")
          swappedMappedTable = "sqlite_temp_schema";
        const swappedCheck = await adapter.executeReadQuery(
          `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
          [swappedMappedTable, parsed.table],
        );
        if (swappedCheck.rows && swappedCheck.rows.length > 0) {
          const rowSchema =
            typeof swappedCheck.rows[0]?.["schema"] === "string"
              ? swappedCheck.rows[0]["schema"]
              : parsed.table;
          const rowName =
            typeof swappedCheck.rows[0]?.["name"] === "string" &&
            !/^sqlite_(?:temp_)?master$/i.test(parsed.schema)
              ? swappedCheck.rows[0]["name"]
              : parsed.schema;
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
      schema: parsed.schema,
      table: parsed.table,
    };
  }
  const literalName = unquoteIdentifier(tableName);
  const foundLiteralSchema = await findLiteralDottedTableSchema(
    adapter,
    tableName,
  );
  if (foundLiteralSchema === null && isQuoted) {
    const innerParsed = parseTableReference(literalName);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== "" &&
      !/^\.+$/.test(innerParsed.table.trim())
    ) {
      let innerMappedTable = innerParsed.table;
      if (innerMappedTable.toLowerCase() === "sqlite_master")
        innerMappedTable = "sqlite_schema";
      if (innerMappedTable.toLowerCase() === "sqlite_temp_master")
        innerMappedTable = "sqlite_temp_schema";
      const innerCheck = await adapter.executeReadQuery(
        `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
        [innerMappedTable, innerParsed.schema],
      );
      if (innerCheck.rows && innerCheck.rows.length > 0) {
        const rowSchema =
          typeof innerCheck.rows[0]?.["schema"] === "string"
            ? innerCheck.rows[0]["schema"]
            : innerParsed.schema;
        const rowName =
          typeof innerCheck.rows[0]?.["name"] === "string" &&
          !/^sqlite_(?:temp_)?master$/i.test(innerParsed.table)
            ? innerCheck.rows[0]["name"]
            : innerParsed.table;
        return {
          safeTable: `${quoteSingleIdentifier(rowSchema)}.${quoteSingleIdentifier(rowName)}`,
          schema: rowSchema,
          table: rowName,
        };
      }
    }
  }
  const foundSchema = foundLiteralSchema ?? "main";
  const safeTable =
    foundSchema === "main" || foundSchema === "temp"
      ? quoteSingleIdentifier(literalName)
      : `${quoteSingleIdentifier(foundSchema)}.${quoteSingleIdentifier(literalName)}`;
  return {
    safeTable,
    schema: foundSchema,
    table: literalName,
  };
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

/**
 * Validate that a table exists before executing operations.
 * Throws a high-signal error instead of letting raw SQLite
 * "no such table" errors propagate.
 */
export async function validateConvenienceTableExists(
  adapter: SqliteAdapter,
  tableName: string,
  allowSwappedSchema = true,
): Promise<ErrorResponse | null> {
  const trimmed = tableName.trim();
  const isQuoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  let rawUnquoted: string;
  let parsed: { schema?: string; table: string };
  try {
    if (!isQuoted && /^\.+$/.test(trimmed)) {
      quoteSingleIdentifier("");
    }
    rawUnquoted = unquoteIdentifier(tableName);
    if (rawUnquoted.trim() === "") {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(rawUnquoted);
    parsed = parseTableReference(tableName);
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
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  let schema: string | null = null;
  const table = parsed.schema === "" ? rawUnquoted : parsed.table;
  if (parsed.schema) {
    schema = parsed.schema;
  }

  let mappedTable = table;
  if (table.toLowerCase() === "sqlite_master") mappedTable = "sqlite_schema";
  if (table.toLowerCase() === "sqlite_temp_master") mappedTable = "sqlite_temp_schema";

  let tableSql = `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)`;
  const params: unknown[] = [mappedTable];
  if (schema) {
    tableSql += " AND LOWER(schema) = LOWER(?)";
    params.push(schema);
  }
  tableSql += " LIMIT 1";

  const result = await adapter.executeReadQuery(tableSql, params);

  if (!result.rows || result.rows.length === 0) {
    if (schema && (await findLiteralDottedTableSchema(adapter, tableName)) !== null) {
      return null;
    }
    if (allowSwappedSchema && schema) {
      let swappedMappedTable = schema;
      if (swappedMappedTable.toLowerCase() === "sqlite_master")
        swappedMappedTable = "sqlite_schema";
      if (swappedMappedTable.toLowerCase() === "sqlite_temp_master")
        swappedMappedTable = "sqlite_temp_schema";
      const swappedResult = await adapter.executeReadQuery(
        `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
        [swappedMappedTable, table],
      );
      if (
        swappedResult.rows?.some(
          (r) =>
            r["schema"] === undefined ||
            (typeof r["schema"] === "string" &&
              r["schema"].toLowerCase() === table.toLowerCase()),
        )
      ) {
        return null;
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
        let innerMappedTable = innerParsed.table;
        if (innerMappedTable.toLowerCase() === "sqlite_master")
          innerMappedTable = "sqlite_schema";
        if (innerMappedTable.toLowerCase() === "sqlite_temp_master")
          innerMappedTable = "sqlite_temp_schema";
        const innerResult = await adapter.executeReadQuery(
          `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
          [innerMappedTable, innerParsed.schema],
        );
        if (innerResult.rows && innerResult.rows.length > 0) {
          return null;
        }
      }
    }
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
  return null;
}
