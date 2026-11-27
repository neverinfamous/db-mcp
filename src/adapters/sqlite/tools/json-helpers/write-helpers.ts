/**
 * JSON Write Shared Helpers
 *
 * Shared metadata checks, OCC version filtering, and JSONB capability helpers
 * for json-helpers write tools (update, merge).
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  ConflictError,
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  quoteIdentifier,
  quoteSingleIdentifier,
} from "../../../../utils/identifiers.js";
import { validateColumnExists } from "../column-validation.js";
import { assertMutableTableTarget } from "../table-validation.js";

export interface JsonWriteTargetMetadata {
  isStrictBlobColumn: boolean;
  isStrictTextColumn: boolean;
}

/**
 * Validate that a target table/column is writable for JSON mutations
 * (not virtual/shadow, not generated, not STRICT numeric).
 */
export async function checkJsonWriteTargetMetadata(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  resolvedMainCol: string,
  operationVerb: "merge" | "update",
): Promise<JsonWriteTargetMetadata> {
  await assertMutableTableTarget(adapter, schema, table, table, operationVerb);
  let isStrictBlobColumn = false;
  let isStrictTextColumn = false;
  const tableTypeInfo = await adapter.executeReadQuery(
    "SELECT type, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
    [table, schema],
  );
  const resolvedTableRow = tableTypeInfo.rows?.[0];
  const tableType = resolvedTableRow?.["type"];
  if (tableType === "virtual" || tableType === "shadow") {
    throw new ValidationError(
      `Cannot ${operationVerb} JSON in a ${tableType} table`,
      "VALIDATION_ERROR",
    );
  }
  const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
  const colXInfo = await adapter.executeReadQuery(
    "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
    [table, schema, resolvedMainCol],
  );
  const colInfoRow = colXInfo.rows?.[0];
  const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
  if (colHidden === 2 || colHidden === 3) {
    throw new ValidationError(
      `Cannot ${operationVerb} ${operationVerb === "merge" ? "into " : ""}generated column '${resolvedMainCol}'`,
      "GENERATED_COLUMN_MODIFICATION",
    );
  }
  const colDeclaredType =
    isStrict && typeof colInfoRow?.["type"] === "string"
      ? colInfoRow["type"].trim().toUpperCase()
      : "";
  if (isStrict && colDeclaredType !== "") {
    if (
      colDeclaredType === "INT" ||
      colDeclaredType === "INTEGER" ||
      colDeclaredType === "REAL"
    ) {
      const prep = operationVerb === "merge" ? "into" : "in";
      throw new ValidationError(
        `Cannot ${operationVerb} JSON ${prep} '${resolvedMainCol}' (${colDeclaredType}) in STRICT table '${table}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
        "DATATYPE_MISMATCH",
      );
    }
    isStrictBlobColumn = colDeclaredType === "BLOB";
    isStrictTextColumn = colDeclaredType === "TEXT";
  }
  return { isStrictBlobColumn, isStrictTextColumn };
}

/**
 * Validate OCC _version column requirements and append version filter when expectedVersion is provided.
 */
export async function resolveExpectedVersionWhere(
  adapter: SqliteAdapter,
  tableName: string,
  expectedVersion: number | undefined,
  whereSql: string,
  whereParams: unknown[],
  isCodeMode?: boolean,
  resolvedTarget?: { schema: string; table: string },
): Promise<{ whereSql: string; conflictError: ErrorResponse | null }> {
  const columnCheckTarget = resolvedTarget
    ? `${quoteSingleIdentifier(resolvedTarget.schema)}.${quoteSingleIdentifier(resolvedTarget.table)}`
    : tableName;

  if (expectedVersion === undefined) {
    try {
      await validateColumnExists(adapter, columnCheckTarget, "_version", isCodeMode);
      return {
        whereSql,
        conflictError: formatHandlerError(
          new ConflictError(
            `expectedVersion is required when updating versioned table '${tableName}'`,
            "CONFLICT_ERROR",
            {
              conflictType: "missing_expected_version",
              suggestion:
                "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
            },
          ),
        ),
      };
    } catch (err: unknown) {
      if (err instanceof ResourceNotFoundError && err.code === "COLUMN_NOT_FOUND") {
        return { whereSql, conflictError: null };
      }
      throw err;
    }
  }

  try {
    await validateColumnExists(adapter, columnCheckTarget, "_version", isCodeMode);
  } catch (err: unknown) {
    if (err instanceof ResourceNotFoundError && err.code === "COLUMN_NOT_FOUND") {
      throw new ValidationError(
        `expectedVersion was provided, but table '${tableName}' is not versioned (missing _version column)`,
        "VALIDATION_ERROR",
        {
          suggestion:
            "Remove expectedVersion from your request, or add a _version column to the table.",
        },
      );
    }
    throw err;
  }
  const safeTable = resolvedTarget
    ? `${quoteSingleIdentifier(resolvedTarget.schema)}.${quoteSingleIdentifier(resolvedTarget.table)}`
    : quoteIdentifier(tableName);
  const baseWhereParams = [...whereParams];
  const notExistsWhere = whereSql
    ? `(${whereSql}) AND (_version IS NULL OR typeof(_version) != 'integer' OR _version != ?)`
    : `(_version IS NULL OR typeof(_version) != 'integer' OR _version != ?)`;
  const nextWhereSql = whereSql
    ? `(${whereSql}) AND typeof(_version) = 'integer' AND _version = ? AND NOT EXISTS (SELECT 1 FROM ${safeTable} WHERE ${notExistsWhere})`
    : `typeof(_version) = 'integer' AND _version = ? AND NOT EXISTS (SELECT 1 FROM ${safeTable} WHERE ${notExistsWhere})`;
  whereParams.push(expectedVersion, ...baseWhereParams, expectedVersion);
  return { whereSql: nextWhereSql, conflictError: null };
}

/**
 * Check whether SQLite supports `json_valid(val, 9)` (JSONB + RFC-8259 flags, >= 3.45).
 */
export async function supportsJsonValidMode9(
  adapter: SqliteAdapter,
): Promise<boolean> {
  if (!isJsonbSupported()) return false;
  const health =
    typeof adapter.getHealth === "function"
      ? await adapter.getHealth()
      : { version: "3.46.0" };
  const version = health.version || "0.0.0";
  const match = /^(\d+)\.(\d+)/.exec(version);
  if (!match) return false;
  const major = parseInt(match[1] || "0", 10);
  const minor = parseInt(match[2] || "0", 10);
  return major > 3 || (major === 3 && minor >= 45);
}
