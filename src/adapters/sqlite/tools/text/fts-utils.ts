import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
  ExtensionNotAvailableError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  validateIdentifierReference,
  validateTableExists,
} from "../column-validation.js";
import { resolveBareColumnName } from "./helpers.js";

/**
 * Check if FTS5 is available (native backend only)
 */
export function isFts5Available(adapter: SqliteAdapter): boolean {
  return adapter.isNativeBackend();
}

/**
 * Check if an error is due to FTS5 module being unavailable
 */
export function isFts5UnavailableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.toLowerCase().includes("no such module: fts5")
  );
}

/**
 * Creates an ExtensionNotAvailableError for FTS5 unavailability in WASM mode.
 */
export function createFts5UnavailableError(): ExtensionNotAvailableError {
  return new ExtensionNotAvailableError("FTS5", {
    wasmLimitation: true,
    suggestion: "FTS5 requires native SQLite backend (--sqlite-native). WASM mode (sql.js) does not include this module."
  });
}

/**
 * Throws an ExtensionNotAvailableError for FTS5 unavailability in WASM mode.
 */
export function throwFts5UnavailableError(): never {
  throw createFts5UnavailableError();
}

/**
 * Resolve FTS table target with optional explicit schema parameter and
 * optional swapped 2-arg positional (schema, table) disambiguation.
 */
export async function resolveFtsTableTarget(
  adapter: SqliteAdapter,
  rawTable: string,
  rawSchema?: string,
  allowSwappedPositional = false,
): Promise<{ schema: string; table: string; displayTable: string }> {
  if (rawSchema?.trim() === "") {
    validateIdentifierReference(rawSchema);
  }
  if (rawSchema === undefined || rawSchema.trim() === "") {
    try {
      const resolved = await validateTableExists(adapter, rawTable);
      return { ...resolved, displayTable: rawTable };
    } catch (err: unknown) {
      const trimmedRaw = rawTable.trim();
      const parsedRaw = parseTableReference(trimmedRaw);
      const rawUnquoted = unquoteIdentifier(trimmedRaw);
      if (
        err instanceof ResourceNotFoundError &&
        (parsedRaw.schema === undefined || parsedRaw.schema === "")
      ) {
        const innerParsed = parseTableReference(rawUnquoted);
        if (
          innerParsed.schema !== undefined &&
          innerParsed.schema !== "" &&
          innerParsed.table.trim() !== ""
        ) {
          const innerDbList = await adapter.executeReadQuery(
            "PRAGMA database_list",
          );
          const innerSchemas = new Set<string>(["main", "temp"]);
          for (const r of innerDbList.rows ?? []) {
            if (typeof r["name"] === "string" && r["name"] !== "") {
              innerSchemas.add(r["name"]);
            }
          }
          let matchedInnerSchema: string | undefined;
          for (const s of innerSchemas) {
            if (s.toLowerCase() === innerParsed.schema.toLowerCase()) {
              matchedInnerSchema = s;
              break;
            }
          }
          if (matchedInnerSchema !== undefined) {
            const schemaQualifiedRef = `${quoteSingleIdentifier(matchedInnerSchema)}.${quoteSingleIdentifier(innerParsed.table)}`;
            const resolved = await validateTableExists(
              adapter,
              schemaQualifiedRef,
            );
            if (
              resolved.schema.toLowerCase() === matchedInnerSchema.toLowerCase()
            ) {
              return { ...resolved, displayTable: rawTable };
            }
          }
        }
      }
      throw err;
    }
  }

  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  const knownSchemas = new Set<string>(["main", "temp"]);
  for (const r of dbList.rows ?? []) {
    if (typeof r["name"] === "string" && r["name"] !== "") {
      knownSchemas.add(r["name"]);
    }
  }
  const findMatchingSchema = (candidate: string): string | undefined => {
    for (const s of knownSchemas) {
      if (s.toLowerCase() === candidate.toLowerCase()) {
        return s;
      }
    }
    return undefined;
  };

  let effectiveTable = rawTable;
  let effectiveSchema = rawSchema;
  if (allowSwappedPositional) {
    const cleanTable = unquoteIdentifier(rawTable.trim());
    const cleanSchema = unquoteIdentifier(rawSchema.trim());
    if (
      findMatchingSchema(cleanTable) !== undefined &&
      findMatchingSchema(cleanSchema) === undefined
    ) {
      effectiveSchema = rawTable;
      effectiveTable = rawSchema;
    }
  }

  validateIdentifierReference(effectiveSchema);
  validateIdentifierReference(effectiveTable);

  const cleanTargetSchema = unquoteIdentifier(effectiveSchema.trim());
  const matchedSchema = findMatchingSchema(cleanTargetSchema);
  if (!matchedSchema) {
    throw new ValidationError(
      `Database schema '${cleanTargetSchema}' does not exist`,
      "INVALID_SCHEMA",
      {
        suggestion:
          "Run PRAGMA database_list to see attached database schemas.",
      },
    );
  }

  const parsed = parseTableReference(effectiveTable);
  const fullUnquoted = unquoteIdentifier(effectiveTable.trim());

  // Check if effectiveTable is a literal table name in matchedSchema first
  const literalCheck = await adapter.executeReadQuery(
    "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
    [matchedSchema, fullUnquoted],
  );
  if (literalCheck.rows && literalCheck.rows.length > 0) {
    const row = literalCheck.rows[0];
    return {
      schema: typeof row?.["schema"] === "string" ? row["schema"] : matchedSchema,
      table: typeof row?.["name"] === "string" ? row["name"] : fullUnquoted,
      displayTable: effectiveTable,
    };
  }

  // If effectiveTable has a schema prefix (e.g. main.tbl or temp.tbl), verify it matches matchedSchema
  const effectiveParsed =
    parsed.schema === undefined || parsed.schema === ""
      ? parseTableReference(fullUnquoted)
      : parsed;
  if (
    effectiveParsed.schema !== undefined &&
    effectiveParsed.schema !== "" &&
    effectiveParsed.table.trim() !== ""
  ) {
    if (effectiveParsed.schema.toLowerCase() !== matchedSchema.toLowerCase()) {
      throw new ResourceNotFoundError(
        `Table '${effectiveTable}' does not exist in schema '${matchedSchema}'`,
        "TABLE_NOT_FOUND",
        {
          suggestion:
            "Ensure the schema parameter matches the table's schema qualifier.",
          resourceType: "table",
          resourceName: effectiveTable,
        },
      );
    }
    const qualifiedCheck = await adapter.executeReadQuery(
      "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
      [matchedSchema, effectiveParsed.table],
    );
    if (qualifiedCheck.rows && qualifiedCheck.rows.length > 0) {
      const row = qualifiedCheck.rows[0];
      return {
        schema: typeof row?.["schema"] === "string" ? row["schema"] : matchedSchema,
        table: typeof row?.["name"] === "string" ? row["name"] : effectiveParsed.table,
        displayTable: effectiveTable,
      };
    }
  }

  // Handle system schema tables (sqlite_master / sqlite_schema) so verifyFts5Table reports VALIDATION_ERROR
  const isSystemSchemaTable = [
    "sqlite_master",
    "sqlite_schema",
    "sqlite_temp_master",
    "sqlite_temp_schema",
  ].includes(fullUnquoted.toLowerCase());
  if (isSystemSchemaTable) {
    return {
      schema: matchedSchema,
      table: fullUnquoted,
      displayTable: effectiveTable,
    };
  }

  throw new ResourceNotFoundError(
    `Table '${effectiveTable}' does not exist`,
    "TABLE_NOT_FOUND",
    {
      suggestion:
        "Table not found. Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: effectiveTable,
    },
  );
}

/**
 * Verify a table is actually an FTS5 virtual table
 * @throws ValidationError if it is not an FTS5 table
 */
export async function verifyFts5Table(
  adapter: SqliteAdapter,
  tableName: string,
  resolved?: { schema: string; table: string },
): Promise<string> {
  let schema: string | null = null;
  let tableBaseName: string;

  if (resolved) {
    schema = resolved.schema !== "" ? resolved.schema : null;
    tableBaseName = resolved.table;
  } else {
    const parsed = parseTableReference(tableName);
    if (parsed.schema) {
      const dbList = await adapter.executeReadQuery("PRAGMA database_list");
      const isRealSchema = (dbList.rows ?? []).some(
        (r) => String(r["name"]).toLowerCase() === parsed.schema?.toLowerCase(),
      );
      if (isRealSchema) {
        schema = parsed.schema;
        tableBaseName = parsed.table;
      } else {
        tableBaseName = unquoteIdentifier(tableName);
      }
    } else {
      tableBaseName =
        parsed.schema === undefined || parsed.schema === ""
          ? unquoteIdentifier(tableName)
          : parsed.table;
    }
  }

  const masterTable = schema ? `"${schema.replace(/"/g, '""')}".sqlite_schema` : "sqlite_schema";
  const sql = `SELECT type, sql FROM ${masterTable} WHERE LOWER(name)=LOWER(?)`;
  const result = await adapter.executeReadQuery(sql, [tableBaseName]);
  const rows = result.rows ?? [];
  const row = rows.find((r) => String(r["type"]).toLowerCase() === "table") ?? rows[0];
  if (!row) {
    const isSystemSchemaTable = [
      "sqlite_master",
      "sqlite_schema",
      "sqlite_temp_master",
      "sqlite_temp_schema",
    ].includes(tableBaseName.toLowerCase());
    if (resolved !== undefined || isSystemSchemaTable) {
      throw new ValidationError(`Table '${tableName}' is not an FTS5 virtual table`, "VALIDATION_ERROR", {
        suggestion: "This tool can only be used with FTS5 virtual tables."
      });
    }
    throw new ResourceNotFoundError(`Table '${tableName}' does not exist`, "TABLE_NOT_FOUND", {
      suggestion: "Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: tableName
    });
  }
  const rawSql = row["sql"];
  const rawCreateSql = typeof rawSql === "string" ? rawSql : "";
  const tableSql = rawCreateSql.toLowerCase();
  if (
    String(row["type"]).toLowerCase() !== "table" ||
    !/create\s+virtual\s+table\s+(?:[\s\S]+?\s+)?using\s+fts5\b/.test(tableSql)
  ) {
    throw new ValidationError(`Table '${tableName}' is not an FTS5 virtual table`, "VALIDATION_ERROR", {
      suggestion: "This tool can only be used with FTS5 virtual tables."
    });
  }
  return rawCreateSql;
}

/**
 * Resolve and validate a column reference against an FTS5 table's column list.
 * Supports quoted identifiers, case-insensitive matching, literal dotted column names,
 * and `table.column` / `schema.table.column` qualified references.
 */
export function isFtsAllColumnsWildcard(
  col: string,
  tableCols: string[],
  tableName: string,
  tableSchema?: string,
): boolean {
  const trimmed = col.trim();
  const unquoted = unquoteIdentifier(trimmed);
  if (tableCols.includes("*")) {
    return false;
  }
  if (trimmed === "*" || unquoted === "*") {
    return true;
  }
  if (!trimmed.endsWith(".*")) {
    return false;
  }
  try {
    validateIdentifierReference(trimmed.slice(0, -2) + ".__dummy__");
    const existingSet = new Set(["*"]);
    const bare = resolveBareColumnName(
      trimmed,
      unquoteIdentifier(tableName.trim()),
      existingSet,
      tableSchema !== undefined && tableSchema !== "" ? tableSchema : "main",
    );
    return bare === "*";
  } catch {
    return false;
  }
}

export function resolveFtsColumn(
  col: string,
  tableCols: string[],
  tableName: string,
  tableSchema?: string,
): { bareCol: string; colIdx: number } {
  if (col.includes("\x00")) {
    validateIdentifierReference(col);
  }
  const unquoted = unquoteIdentifier(col.trim());
  if (unquoted.length > 0) {
    let idx = tableCols.indexOf(unquoted);
    if (idx === -1) {
      idx = tableCols.findIndex(
        (c) => c.toLowerCase() === unquoted.toLowerCase(),
      );
    }
    if (idx !== -1) {
      return { bareCol: tableCols[idx] ?? unquoted, colIdx: idx };
    }
  }
  validateIdentifierReference(col);
  const existingSet = new Set(tableCols.map((c) => c.toLowerCase()));
  const bare = resolveBareColumnName(
    col,
    unquoteIdentifier(tableName.trim()),
    existingSet,
    tableSchema !== undefined && tableSchema !== "" ? tableSchema : "main",
  );
  let idx = tableCols.indexOf(bare);
  if (idx === -1) {
    idx = tableCols.findIndex((c) => c.toLowerCase() === bare.toLowerCase());
  }
  if (idx === -1) {
    throw new ResourceNotFoundError(
      `Column '${col}' not found in FTS table '${tableName}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion: "Ensure the column exists in the FTS table schema.",
        resourceType: "column",
        resourceName: col,
      },
    );
  }
  return { bareCol: tableCols[idx] ?? bare, colIdx: idx };
}

/**
 * Translates SQLite FTS5 query errors (syntax, detail=none/column restrictions,
 * invalid column filters, or missing external content tables/columns) into structured DbMcpErrors.
 */
export async function handleFtsQueryError(
  err: unknown,
  adapter: SqliteAdapter,
  tableName: string,
  createSql?: string,
): Promise<unknown> {
  if (err instanceof Error) {
    if (err.message.includes("fts5: syntax error")) {
      return new ValidationError(
        `Invalid FTS5 search query syntax: ${err.message}`,
        "FTS_SYNTAX_ERROR",
      );
    }
    if (
      err.message.includes("fts5: column queries are not supported") ||
      err.message.includes("fts5: phrase queries are not supported") ||
      err.message.includes("fts5: NEAR queries are not supported") ||
      err.message.includes("table does not support scanning")
    ) {
      return new ValidationError(
        `Unsupported FTS5 query for table '${tableName}' configuration: ${err.message}`,
        "FTS_UNSUPPORTED_QUERY",
      );
    }
    // Check if an external content table is missing a column referenced by FTS5 (SQLite aliases the content table as 'T')
    const extColMatch = /(?:no such column:\s*T\.([^\r\n]+?)(?:$|\r?\n|\s+-\s+)|Column 'T\.([^']+)'(?:\s+not found)?)/i.exec(
      err.message,
    );
    const rawMissingCol = (extColMatch?.[1] ?? extColMatch?.[2] ?? "").trim();
    if (rawMissingCol !== "") {
      const missingCol = unquoteIdentifier(rawMissingCol);
      let sqlText = createSql ?? "";
      if (!sqlText) {
        const createSqlRes = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_master WHERE type='table' AND LOWER(name)=LOWER(?)`,
          [unquoteIdentifier(tableName.trim())],
        );
        const rawSql = createSqlRes.rows?.[0]?.["sql"];
        sqlText = typeof rawSql === "string" ? rawSql : "";
      }
      const contentMatch =
        /\bcontent\s*=\s*('(?:[^']|'')*'|"(?:[^"]|"")*"|\[[^\]]*\]|`[^`]*`|[a-zA-Z0-9_$.]+)(?=\s*(?:,|\)))/i.exec(
          sqlText,
        );
      const sourceTable = contentMatch?.[1]
        ? unquoteIdentifier(contentMatch[1])
        : "";
      const sourceDesc = sourceTable
        ? `external content table '${sourceTable}' for FTS table '${tableName}'`
        : `external content table for FTS table '${tableName}'`;
      return new ResourceNotFoundError(
        `Column '${missingCol}' not found in ${sourceDesc}`,
        "COLUMN_NOT_FOUND",
        {
          resourceType: "column",
          resourceName: missingCol,
          suggestion: sourceTable
            ? `Ensure column '${missingCol}' exists in source content table '${sourceTable}', or recreate the FTS index '${tableName}'.`
            : `Ensure column '${missingCol}' exists in the source content table, or recreate the FTS index '${tableName}'.`,
        },
      );
    }
    if (
      err.message.includes("no such column") ||
      err.message.includes("unknown special query")
    ) {
      return new ValidationError(
        `Invalid column filter or query syntax in FTS5 search: ${err.message}`,
        "FTS_INVALID_FILTER",
      );
    }
    if (
      err.message.includes("SQL logic error") ||
      /no such table|Table '.*' not found/i.test(err.message)
    ) {
      let sqlText = createSql ?? "";
      if (!sqlText) {
        const createSqlRes = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_master WHERE type='table' AND LOWER(name)=LOWER(?)`,
          [unquoteIdentifier(tableName.trim())],
        );
        const rawSql = createSqlRes.rows?.[0]?.["sql"];
        sqlText = typeof rawSql === "string" ? rawSql : "";
      }
      const contentMatch = /\bcontent\s*=\s*('(?:[^']|'')*'|"(?:[^"]|"")*"|\[[^\]]*\]|`[^`]*`|[a-zA-Z0-9_$.]+)(?=\s*(?:,|\)))/i.exec(
        sqlText,
      );
      if (contentMatch?.[1]) {
        const sourceTable = unquoteIdentifier(contentMatch[1]);
        if (sourceTable !== "") {
          if (err.message.includes("SQL logic error")) {
            try {
              const srcColsRes = await adapter.executeReadQuery(
                `PRAGMA table_info(${quoteSingleIdentifier(sourceTable)})`,
                [],
              );
              const srcCols = (srcColsRes.rows ?? []).map((r) =>
                String(r["name"]).toLowerCase(),
              );
              if (srcCols.length > 0) {
                const srcColSet = new Set(srcCols);
                const ftsBaseName = unquoteIdentifier(tableName.trim());
                const ftsColsRes = await adapter.executeReadQuery(
                  `PRAGMA table_info(${quoteSingleIdentifier(ftsBaseName)})`,
                  [],
                );
                const ftsCols = (ftsColsRes.rows ?? []).map((r) =>
                  String(r["name"]),
                );
                const missingCol = ftsCols.find(
                  (c) => !srcColSet.has(c.toLowerCase()),
                );
                if (missingCol !== undefined) {
                  return new ResourceNotFoundError(
                    `Column '${missingCol}' not found in external content table '${sourceTable}' for FTS table '${tableName}'`,
                    "COLUMN_NOT_FOUND",
                    {
                      resourceType: "column",
                      resourceName: missingCol,
                      suggestion: `Ensure column '${missingCol}' exists in source content table '${sourceTable}', or recreate the FTS index '${tableName}'.`,
                    },
                  );
                }
              }
            } catch {
              // Fall through to TABLE_NOT_FOUND
            }
          }
          return new ResourceNotFoundError(
            `Source content table '${sourceTable}' not found for external content FTS table '${tableName}'`,
            "TABLE_NOT_FOUND",
            {
              resourceType: "table",
              resourceName: sourceTable,
              suggestion: `Recreate the missing content table '${sourceTable}' or drop the FTS index '${tableName}'.`,
            },
          );
        }
      }
    }
  }
  return err;
}
