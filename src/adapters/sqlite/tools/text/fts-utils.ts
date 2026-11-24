import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
  ExtensionNotAvailableError,
} from "../../../../utils/errors/index.js";
import { validateIdentifierReference } from "../column-validation.js";
import {
  collectShadowTablesInSchema,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";
import {
  parseFtsTargetSchemaAndTable,
  resolveQualifiedFtsTable,
  resolveUnqualifiedFtsTable,
} from "./fts-target-helpers.js";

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
    return resolveUnqualifiedFtsTable(
      adapter,
      rawTable,
      allowSwappedPositional,
    );
  }
  return resolveQualifiedFtsTable(
    adapter,
    rawTable,
    rawSchema,
    allowSwappedPositional,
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
  const { schema, tableBaseName } = await parseFtsTargetSchemaAndTable(
    adapter,
    tableName,
    resolved,
  );

  const masterTable = schema
    ? `"${schema.replace(/"/g, '""')}".sqlite_schema`
    : "sqlite_schema";
  const sql = `SELECT type, sql FROM ${masterTable} WHERE LOWER(name)=LOWER(?)`;
  const result = await adapter.executeReadQuery(sql, [tableBaseName]);
  const rows = result.rows ?? [];
  const row =
    rows.find((r) => String(r["type"]).toLowerCase() === "table") ?? rows[0];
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
      throw new ValidationError(
        `Table '${tableName}' is not an FTS5 virtual table`,
        "VALIDATION_ERROR",
        {
          suggestion: "This tool can only be used with FTS5 virtual tables.",
        },
      );
    }
    throw new ResourceNotFoundError(
      `Table '${tableName}' does not exist`,
      "TABLE_NOT_FOUND",
      {
        suggestion: "Run sqlite_list_tables to see available tables.",
        resourceType: "table",
        resourceName: tableName,
      },
    );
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
    throw new ValidationError(
      `Table '${tableName}' is not an FTS5 virtual table`,
      "VALIDATION_ERROR",
      {
        suggestion: "This tool can only be used with FTS5 virtual tables.",
      },
    );
  }
  return rawCreateSql;
}
