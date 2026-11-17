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
import { validateAdminSchemaIdentifier } from "../admin/helpers.js";
import {
  collectShadowTablesInSchema,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";

export {
  isFtsAllColumnsWildcard,
  resolveFtsColumn,
  handleFtsQueryError,
} from "./fts-column-utils.js";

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
      const resolved = await validateTableExists(
        adapter,
        rawTable,
        allowSwappedPositional,
      );
      return { ...resolved, displayTable: rawTable };
    } catch (err: unknown) {
      const trimmedRaw = rawTable.trim();
      const parsedRaw = parseTableReference(trimmedRaw);
      const rawUnquoted = unquoteIdentifier(trimmedRaw);
      if (
        allowSwappedPositional &&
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
      if (err instanceof ResourceNotFoundError && err.code === "TABLE_NOT_FOUND") {
        const spatialParsed = parseTableReference(rawTable.trim());
        const spatialCandidate = unquoteIdentifier(
          spatialParsed.table !== "" ? spatialParsed.table : rawTable.trim(),
        );
        if (isSpatialiteSystemTable(spatialCandidate)) {
          throw new ValidationError(
            `Table name '${spatialCandidate}' is a protected SpatiaLite system table.`,
            "SHADOW_TABLE_PROTECTED",
          );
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
  validateAdminSchemaIdentifier(effectiveSchema);
  validateIdentifierReference(effectiveTable);

  const cleanTargetSchema = unquoteIdentifier(effectiveSchema.trim());
  const matchedSchema = findMatchingSchema(cleanTargetSchema);
  if (!matchedSchema) {
    throw new ResourceNotFoundError(
      `Database schema '${cleanTargetSchema}' does not exist`,
      "DATABASE_NOT_FOUND",
      {
        suggestion:
          "Run PRAGMA database_list to see attached database schemas.",
        resourceType: "database",
        resourceName: cleanTargetSchema,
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
  if (isSpatialiteSystemTable(fullUnquoted)) {
    throw new ValidationError(
      `Table name '${fullUnquoted}' is a protected SpatiaLite system table.`,
      "SHADOW_TABLE_PROTECTED",
    );
  }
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
async function assertNotProtectedFtsTarget(
  adapter: SqliteAdapter,
  schemaName: string,
  tableBaseName: string,
  displayName: string,
): Promise<void> {
  if (isSpatialiteSystemTable(tableBaseName)) {
    throw new ValidationError(
      `Table name '${tableBaseName}' is a protected SpatiaLite system table.`,
      "SHADOW_TABLE_PROTECTED",
    );
  }
  const shadowTables = await collectShadowTablesInSchema(adapter, schemaName);
  if (shadowTables.has(tableBaseName.toLowerCase())) {
    throw new ValidationError(
      `Cannot perform FTS operations on shadow table '${displayName}'`,
      "SHADOW_TABLE_PROTECTED",
      {
        suggestion:
          "Operate on the parent FTS5 virtual table instead of its internal shadow table.",
      },
    );
  }
}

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
    await assertNotProtectedFtsTarget(
      adapter,
      schema ?? "main",
      tableBaseName,
      tableName,
    );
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
  const isFts5Table =
    String(row["type"]).toLowerCase() === "table" &&
    /create\s+virtual\s+table\s+(?:[\s\S]+?\s+)?using\s+fts5\b/.test(tableSql);
  if (!isFts5Table) {
    await assertNotProtectedFtsTarget(
      adapter,
      schema ?? "main",
      tableBaseName,
      tableName,
    );
  }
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
