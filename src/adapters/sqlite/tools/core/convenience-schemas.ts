/**
 * SQLite Core Tools - Convenience Schemas
 *
 * Zod schemas and preprocessors for convenience operations:
 * Upsert, BatchInsert, Count, Exists, Truncate.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ConfigurationError,
  ConflictError,
  ErrorCategory,
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { normalizeBindValue } from "./bind-values.js";

// =============================================================================
// Table Existence Validation (P154 Pattern)
// =============================================================================

/**
 * Find the schema of a table whose name literally contains a dot (e.g. "dot.test").
 */
async function findLiteralDottedTableSchema(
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
    if (schema) {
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

// =============================================================================
// Common Preprocessors
// =============================================================================

/**
 * Preprocess table parameters:
 * - Alias: tableName/name → table
 */
export function preprocessTableParams(input: unknown): unknown {
  const resolved = resolveAliases(input, {
    tableName: "table",
    table_name: "table",
    name: "table",
    tbl: "table",
    collection: "table",
    collectionName: "table",
    collection_name: "table",
    database: "schema",
    db: "schema",
    alias: "schema",
  });
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rawRecord = resolved as Record<string, unknown>;
    let record = rawRecord;
    const unpackedTbl =
      record["table"] instanceof Set ||
      Object.prototype.toString.call(record["table"]) === "[object Set]"
        ? Array.from(record["table"] as Iterable<unknown>)
        : record["table"];
    if (
      record["schema"] === undefined &&
      Array.isArray(unpackedTbl) &&
      unpackedTbl.length === 2 &&
      typeof unpackedTbl[0] === "string" &&
      typeof unpackedTbl[1] === "string"
    ) {
      if (record === rawRecord) record = { ...rawRecord };
      record["schema"] = unpackedTbl[0];
      record["table"] = unpackedTbl[1];
    }
    for (const k of ["schema", "table", "tableName"] as const) {
      const val =
        record[k] instanceof Set ||
        Object.prototype.toString.call(record[k]) === "[object Set]"
          ? Array.from(record[k] as Iterable<unknown>)
          : record[k];
      if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
        if (record === rawRecord) record = { ...rawRecord };
        record[k] = val[0];
      }
    }
    if (
      record["tableName"] !== undefined &&
      typeof record["tableName"] !== "string"
    ) {
      if (record === rawRecord) record = { ...rawRecord };
      delete record["tableName"];
    }
    if (
      typeof record["schema"] === "string" &&
      typeof record["table"] === "string" &&
      record["table"].trim() !== ""
    ) {
      const rawSchemaTrimmed = record["schema"].trim();
      const rawTableTrimmed = record["table"].trim();
      if (rawSchemaTrimmed === "") {
        return { ...record, table: `"".${rawTableTrimmed}` };
      }
      const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
      const rawTable = unquoteIdentifier(rawTableTrimmed);
      if (
        rawSchema.trim() === "" ||
        /^\.+$/.test(rawSchema.trim()) ||
        parseTableReference(rawSchemaTrimmed).schema !== undefined
      ) {
        return { ...record, table: `"".${rawTableTrimmed}` };
      }
      const parsed = parseTableReference(rawTableTrimmed);
      if (parsed.schema === undefined) {
        const isSimple =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
        return {
          ...record,
          table: isSimple
            ? `${rawSchema}.${rawTable}`
            : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`,
        };
      }
      if (
        parsed.schema === "" ||
        parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
      ) {
        return {
          ...record,
          table: `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`,
        };
      }
    }
    return record;
  }
  return resolved;
}

// =============================================================================
// Upsert OCC Version Helpers
// =============================================================================

export interface UpsertVersionColumnInspection {
  isVersioned: boolean;
  safeVersionCol: string;
  missingDefault: boolean;
  error?: ErrorResponse & { rowsAffected: number };
}

export async function inspectUpsertVersionColumn(
  adapter: SqliteAdapter,
  inputTable: string,
  table: string,
  schema: string,
  isDoNothing: boolean,
  expectedVersion: number | undefined,
): Promise<UpsertVersionColumnInspection> {
  let safeVersionCol = `"_version"`;
  let missingDefault = false;
  let isVersioned = false;
  try {
    const pragmaCheck = await adapter.executeReadQuery(
      `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
      [table, schema],
    );
    const pragmaRows = pragmaCheck.rows ?? [];
    const versionColObj = pragmaRows.find(
      (col: Record<string, unknown>) =>
        String(col["name"]).toLowerCase() === "_version",
    );
    isVersioned = versionColObj !== undefined;
    if (versionColObj) {
      safeVersionCol = quoteSingleIdentifier(String(versionColObj["name"]));
      missingDefault =
        versionColObj["dflt_value"] === null ||
        versionColObj["dflt_value"] === undefined;
    }
    if (!isDoNothing || expectedVersion !== undefined) {
      if (versionColObj) {
        const hiddenFlag = Number(versionColObj["hidden"]);
        if (hiddenFlag === 2 || hiddenFlag === 3) {
          return {
            isVersioned,
            safeVersionCol,
            missingDefault,
            error: {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${inputTable}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
                ),
              ),
              rowsAffected: 0,
            },
          };
        }
        if (Number(versionColObj["pk"]) > 0) {
          return {
            isVersioned,
            safeVersionCol,
            missingDefault,
            error: {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${inputTable}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
                ),
              ),
              rowsAffected: 0,
            },
          };
        }
        const colType =
          typeof versionColObj["type"] === "string"
            ? versionColObj["type"].toUpperCase()
            : "";
        if (
          colType !== "" &&
          !colType.includes("INT") &&
          colType !== "NUMERIC"
        ) {
          return {
            isVersioned,
            safeVersionCol,
            missingDefault,
            error: {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${inputTable}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`,
                ),
              ),
              rowsAffected: 0,
            },
          };
        }
      }
      if (isVersioned && expectedVersion === undefined && !isDoNothing) {
        return {
          isVersioned,
          safeVersionCol,
          missingDefault,
          error: {
            ...formatHandlerError(
              new ConflictError(
                `expectedVersion is required when updating versioned table '${inputTable}'`,
                "CONFLICT_ERROR",
                {
                  conflictType: "missing_expected_version",
                  suggestion:
                    "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                },
              ),
            ),
            rowsAffected: 0,
          },
        };
      }
      if (!isVersioned && expectedVersion !== undefined) {
        return {
          isVersioned,
          safeVersionCol,
          missingDefault,
          error: {
            ...formatHandlerError(
              new ConfigurationError(
                `Table '${inputTable}' does not appear to have versioning enabled (missing _version column).`,
              ),
            ),
            rowsAffected: 0,
          },
        };
      }
    }
  } catch {
    // Ignore pragma errors
  }
  return { isVersioned, safeVersionCol, missingDefault };
}

export async function checkUpsertVersionCorruption(
  adapter: SqliteAdapter,
  inputTable: string,
  safeTable: string,
  safeVersionCol: string,
  conflictColsLower: Set<string>,
  columnsLowerMap: Map<string, string>,
  safeColumnByLower: Map<string, string>,
  data: Record<string, unknown>,
  returnedRow?: Record<string, unknown>,
): Promise<ConfigurationError | null> {
  if (returnedRow) {
    const vKey = Object.keys(returnedRow).find(
      (k) => k.toLowerCase() === "_version",
    );
    const rawVer = vKey !== undefined ? returnedRow[vKey] : undefined;
    if (rawVer === null) {
      return new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (value is NULL).`,
      );
    }
    if (
      rawVer !== undefined &&
      (typeof rawVer !== "number" || !Number.isSafeInteger(rawVer))
    ) {
      return new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (expected integer number).`,
      );
    }
    return null;
  }

  const whereClauses: string[] = [];
  const whereParams: unknown[] = [];
  for (const lower of conflictColsLower) {
    const origKey = columnsLowerMap.get(lower);
    const safeCol = safeColumnByLower.get(lower);
    if (origKey !== undefined && safeCol !== undefined) {
      const boundVal = normalizeBindValue(data[origKey]);
      if (boundVal === null) {
        whereClauses.push(`${safeCol} IS NULL`);
      } else {
        whereClauses.push(`${safeCol} = ?`);
        whereParams.push(boundVal);
      }
    }
  }
  if (whereClauses.length === 0) return null;

  try {
    const checkRes = await adapter.executeReadQuery(
      `SELECT ${safeVersionCol} FROM ${safeTable} WHERE ${whereClauses.join(" AND ")} LIMIT 1`,
      whereParams,
    );
    const row = checkRes.rows?.[0];
    if (!row) return null;
    const vKey = Object.keys(row).find((k) => k.toLowerCase() === "_version");
    const rawVer = vKey !== undefined ? row[vKey] : undefined;
    if (rawVer === null) {
      return new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (value is NULL).`,
      );
    }
    if (
      rawVer !== undefined &&
      (typeof rawVer !== "number" || !Number.isSafeInteger(rawVer))
    ) {
      return new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (expected integer number).`,
      );
    }
  } catch {
    // Ignore read errors
  }
  return null;
}
