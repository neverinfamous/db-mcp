import type { SqliteAdapter } from "../../sqlite-adapter.js";

/**
 * Build error response for FTS5 unavailability in WASM mode
 * Includes required schema fields to pass output validation
 */
export function buildFts5UnavailableError(tableName?: string): {
  success: false;
  message: string;
  tableName: string;
  error: string;
  hint: string;
} {
  return {
    success: false,
    message: "FTS5 module unavailable",
    tableName: tableName ?? "",
    error: "FTS5 module unavailable",
    hint: "FTS5 requires native SQLite backend (--sqlite-native). WASM mode (sql.js) does not include this module.",
  };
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
 * Check if FTS5 is available (native backend only)
 * FTS5 is not bundled with sql.js (WASM)
 */
export function isFts5Available(adapter: SqliteAdapter): boolean {
  return adapter.isNativeBackend();
}

/**
 * Build error response for FTS5 search unavailability in WASM mode
 * Includes required schema fields for FtsSearchOutputSchema
 */
export function buildFts5SearchUnavailableError(): {
  success: false;
  rowCount: number;
  results: never[];
  error: string;
  hint: string;
} {
  return {
    success: false,
    rowCount: 0,
    results: [],
    error: "FTS5 module unavailable",
    hint: "FTS5 requires native SQLite backend (--sqlite-native). WASM mode (sql.js) does not include this module.",
  };
}

/**
 * Verify a table is actually an FTS5 virtual table
 * @throws ValidationError if it is not an FTS5 table
 */
export async function verifyFts5Table(adapter: SqliteAdapter, tableName: string): Promise<void> {
  const tableBaseName = tableName.split('.').pop() || tableName;
  const sql = `SELECT sql FROM sqlite_master WHERE type='table' AND LOWER(name)=LOWER(?)`;
  const result = await adapter.executeReadQuery(sql, [tableBaseName]);
  const row = result.rows ? result.rows[0] : undefined;
  if (!row) {
    const { ResourceNotFoundError } = await import("../../../../utils/errors/index.js");
    throw new ResourceNotFoundError(`Table '${tableName}' does not exist`, "TABLE_NOT_FOUND", {
      suggestion: "Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: tableName
    });
  }
  const rawSql = row["sql"];
  const tableSql = (typeof rawSql === "string" ? rawSql : "").toLowerCase();
  if (!/create\s+virtual\s+table\s+(?:[\s\S]+?\s+)?using\s+fts5\b/.test(tableSql)) {
    const { ValidationError } = await import("../../../../utils/errors/index.js");
    throw new ValidationError(`Table '${tableName}' is not an FTS5 virtual table`, "VALIDATION_ERROR", {
      suggestion: "This tool can only be used with FTS5 virtual tables."
    });
  }
}
