import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ResourceNotFoundError, ValidationError } from "../../../../utils/errors/index.js";

import { ExtensionNotAvailableError } from "../../../../utils/errors/index.js";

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
    const { parseTableReference, unquoteIdentifier } = await import("../../../../utils/identifiers.js");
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
      tableBaseName = parsed.schema === "" ? unquoteIdentifier(tableName) : parsed.table;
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
