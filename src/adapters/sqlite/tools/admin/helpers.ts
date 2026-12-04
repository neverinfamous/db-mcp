/**
 * Admin Tool Helpers
 *
 * Shared utilities and validation helpers for SQLite admin tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  InvalidIdentifierError,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { rowString } from "../../../../utils/row-accessors.js";

export {
  ALLOWED_WRITE_PRAGMAS,
  SENSITIVE_PRAGMAS,
  ALLOWED_EMPTY_PRAGMAS,
  getPragmaValue,
  validateAndFormatPragmaValue,
} from "./pragma-validation.js";
export { enrichAdminResourceError } from "./error-enrichment.js";
export { resolveAdminTarget, type AdminTargetResolution } from "./target-helpers.js";

const isQuotedIdent = (s: string): boolean =>
  (s.startsWith('"') && s.endsWith('"')) ||
  (s.startsWith("'") && s.endsWith("'")) ||
  (s.startsWith("`") && s.endsWith("`")) ||
  (s.startsWith("[") && s.endsWith("]"));

/**
 * Retrieve attached database names via PRAGMA database_list on the writer connection,
 * always ensuring "temp" and "main" are included.
 */
export async function getAttachedDatabaseNames(
  adapter: SqliteAdapter,
): Promise<string[]> {
  let dbNames: string[] = ["main", "temp"];
  try {
    const dbsResult = await adapter.executeQuery("PRAGMA database_list");
    const names = (dbsResult.rows ?? [])
      .map((r: Record<string, unknown>) => rowString(r, "name"))
      .filter(Boolean);
    if (names.length > 0) {
      if (!names.some((n) => n.toLowerCase() === "temp")) names.push("temp");
      dbNames = names;
    }
  } catch {
    // fallback to ["main", "temp"]
  }
  return dbNames;
}

/**
 * Check if a table, index, or view literally exists in the specified database schema.
 */
export async function checkAdminObjectExistsInDb(
  adapter: SqliteAdapter,
  dbName: string,
  objectName: string,
): Promise<boolean> {
  try {
    const masterTable =
      dbName.toLowerCase() === "temp"
        ? "sqlite_temp_master"
        : dbName.toLowerCase() === "main"
          ? "sqlite_master"
          : `${quoteSingleIdentifier(dbName)}.sqlite_master`;
    const check = await adapter.executeQuery(
      `SELECT 1 FROM ${masterTable} WHERE type IN ('table', 'index', 'view') AND name = ? COLLATE NOCASE`,
      [objectName],
    );
    return (check.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Build the schema search order ("temp", "main", then attached databases).
 */
export function buildAdminSchemaSearchOrder(dbNames: string[]): string[] {
  const searchOrder: string[] = [];
  if (dbNames.some((n) => n.toLowerCase() === "temp")) searchOrder.push("temp");
  if (dbNames.some((n) => n.toLowerCase() === "main")) searchOrder.push("main");
  for (const name of dbNames) {
    if (name.toLowerCase() !== "temp" && name.toLowerCase() !== "main") {
      searchOrder.push(name);
    }
  }
  return searchOrder;
}

function quoteSchemaPartOrThrow(value: string, originalInput: string): void {
  try {
    quoteSingleIdentifier(value);
  } catch (e: unknown) {
    const reason =
      e instanceof InvalidIdentifierError
        ? e.reason
        : e instanceof Error
          ? e.message
          : String(e);
    throw new ValidationError(
      `Invalid schema identifier "${originalInput}": ${reason}`,
      "INVALID_IDENTIFIER",
      {
        suggestion:
          "Specify a valid schema name (e.g., 'main', 'temp', or an attached database alias).",
      },
    );
  }
}

/**
 * Validate and normalize an admin schema/database identifier, rejecting empty,
 * whitespace-only, null-byte, or unquoted dot-bounded names.
 */
export function validateAdminSchemaIdentifier(schemaInput: string): string {
  const trimmed = schemaInput.trim();
  quoteSchemaPartOrThrow(trimmed, schemaInput);

  if (!isQuotedIdent(trimmed) && trimmed.includes(".")) {
    throw new ValidationError(
      `Invalid schema identifier "${schemaInput}": Schema name cannot contain an unquoted dot.`,
      "INVALID_IDENTIFIER",
      {
        suggestion:
          "Specify a valid schema name (e.g., 'main', 'temp', or an attached database alias).",
      },
    );
  }

  const clean = unquoteIdentifier(trimmed).trim();
  quoteSchemaPartOrThrow(clean, schemaInput);
  return clean;
}
