/**
 * ALTER TABLE Helpers
 *
 * Shared validation, column inspection, schema resolution, and default value
 * formatting helpers for sqlite_alter_table.
 */

import { types } from "node:util";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  isEntirelyQuotedIdentifier,
  stripRedundantColumnQualifier,
} from "./system-filters.js";
import { validateQuery } from "../../../query-validation.js";
import {
  createNullProtoRecord,
  isArrayBuffer,
} from "../../../../utils/type-guards.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";

export {
  resolveAlterTableTarget,
  type ResolvedAlterTarget,
} from "./alter-table-target-helpers.js";

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

/**
 * Unquote and validate a single identifier (column or target table name).
 */
export function normalizeSingleIdentifier(raw: string, label: string): string {
  const unquoted = unquoteIdentifier(raw);
  if (unquoted.trim() === "") {
    throw new ValidationError(
      `Invalid ${label} '${raw}': ${label} cannot be empty or whitespace`,
    );
  }
  try {
    quoteSingleIdentifier(unquoted);
  } catch (error: unknown) {
    const truncated = raw.length > 50 ? raw.substring(0, 50) + "..." : raw;
    throw new ValidationError(
      `Invalid ${label} '${truncated}': ${error instanceof Error ? error.message : "invalid identifier"}`,
    );
  }
  return unquoted;
}

/**
 * Resolve a column name input, stripping a redundant table or schema.table prefix
 * (e.g. "users.age" or "main.users.age") when the table does not contain a literal
 * dotted column with that full name.
 */
export function resolveAlterColumnInput(
  rawCol: string,
  actualTableName: string,
  existingColNames: string[],
  targetSchema?: string,
): string {
  const unquoted = unquoteIdentifier(rawCol);
  const existingSet = new Set(existingColNames.map((c) => c.toLowerCase()));
  if (!existingSet.has(unquoted.toLowerCase())) {
    if (!isEntirelyQuotedIdentifier(rawCol.trim())) {
      const stripped = stripRedundantColumnQualifier(
        rawCol,
        existingSet,
        actualTableName,
        targetSchema,
      );
      if (stripped !== undefined && stripped.trim() !== "") {
        return normalizeSingleIdentifier(stripped, "column name");
      }
    } else {
      const stripped = stripRedundantColumnQualifier(
        unquoted,
        existingSet,
        actualTableName,
        targetSchema,
      );
      if (
        stripped !== undefined &&
        stripped.trim() !== "" &&
        existingSet.has(stripped.toLowerCase())
      ) {
        return normalizeSingleIdentifier(stripped, "column name");
      }
    }
  }
  return normalizeSingleIdentifier(rawCol, "column name");
}

/**
 * Retrieve all user-visible columns (including VIRTUAL and STORED generated columns)
 * for a table via PRAGMA table_xinfo, falling back to PRAGMA table_info.
 */
export async function getTableColumnNames(
  adapter: SqliteAdapter,
  schemaPrefix: string,
  actualTableName: string,
): Promise<string[]> {
  try {
    const xinfo = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(actualTableName)})`,
    );
    if (xinfo.rows && xinfo.rows.length > 0) {
      return xinfo.rows
        .filter((r) => rowNumber(r, "hidden") !== 1)
        .map((r) => rowString(r, "name"))
        .filter((name) => name !== "");
    }
  } catch {
    // Fallback if table_xinfo is unavailable
  }
  const info = await adapter.executeReadQuery(
    `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(actualTableName)})`,
  );
  return (info.rows ?? [])
    .map((r) => rowString(r, "name"))
    .filter((name) => name !== "");
}

async function formatStringDefaultValue(
  value: string,
  adapter: SqliteAdapter,
): Promise<string> {
  if (value.includes("\x00")) {
    throw new ValidationError(
      "Invalid defaultValue: cannot contain null bytes",
    );
  }
  const trimmed = value.trim();
  const normalized = trimmed.toUpperCase();
  const isSpecialKeyword =
    /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NULL)$/.test(normalized);
  const isSqlExpression =
    normalized === "DATETIME('NOW')" || normalized === "(DATETIME('NOW'))";

  if (isSpecialKeyword) {
    return trimmed;
  }
  if (isSqlExpression) {
    return normalized.startsWith("(") ? trimmed : `(${trimmed})`;
  }
  if (normalized.startsWith("(") && normalized.endsWith(")")) {
    try {
      validateQuery(`SELECT 1 WHERE ${trimmed}`, true);
      await adapter.executeReadQuery(`EXPLAIN SELECT 1 WHERE ${trimmed}`);
      return trimmed;
    } catch {
      return `'${value.replace(/'/g, "''")}'`;
    }
  }
  return `'${value.replace(/'/g, "''")}'`;
}

function normalizeCollectionForJson(value: unknown): unknown {
  if (types.isSet(value)) {
    return Array.from(value);
  }
  if (types.isMap(value)) {
    const obj = createNullProtoRecord();
    for (const [k, v] of value) {
      if (typeof k !== "symbol") {
        obj[String(k)] = v;
      }
    }
    return obj;
  }
  return value;
}

function formatObjectOrJsonDefaultValue(value: unknown): string {
  if (ArrayBuffer.isView(value)) {
    const view = value;
    const hex = Buffer.from(view.buffer, view.byteOffset, view.byteLength)
      .toString("hex")
      .toUpperCase();
    return `X'${hex}'`;
  }
  if (isArrayBuffer(value)) {
    const hex = Buffer.from(value).toString("hex").toUpperCase();
    return `X'${hex}'`;
  }
  if (
    value instanceof Date ||
    Object.prototype.toString.call(value) === "[object Date]"
  ) {
    const time = Date.prototype.getTime.call(value);
    if (isNaN(time)) {
      throw new ValidationError("Invalid Date provided for defaultValue");
    }
    return `'${new Date(time).toISOString()}'`;
  }

  const normalizedVal = normalizeCollectionForJson(value);
  let jsonStr: unknown;
  try {
    jsonStr = JSON.stringify(normalizedVal);
  } catch {
    throw new ValidationError(
      "Invalid defaultValue: cannot serialize value to JSON",
    );
  }
  if (typeof jsonStr !== "string" || jsonStr.includes("\x00")) {
    throw new ValidationError(
      "Invalid defaultValue: cannot serialize value or contains null bytes",
    );
  }
  return `'${jsonStr.replace(/'/g, "''")}'`;
}

/**
 * Format a default value for SQL.
 * Handles strings, numbers, bigints, booleans, NULL, binary buffers, Dates, and SQL expressions.
 */
export async function formatDefaultValue(
  value: unknown,
  adapter: SqliteAdapter,
): Promise<string> {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ValidationError(
        "Invalid defaultValue: numeric default value must be a finite number",
      );
    }
    return String(value);
  }
  if (typeof value === "bigint") {
    if (value < MIN_SQLITE_INT64 || value > MAX_SQLITE_INT64) {
      throw new ValidationError(
        "Invalid defaultValue: BigInt default value exceeds 64-bit signed integer range",
      );
    }
    return String(value);
  }
  if (typeof value === "boolean") return String(value);
  if (typeof value === "string") {
    return formatStringDefaultValue(value, adapter);
  }
  return formatObjectOrJsonDefaultValue(value);
}
