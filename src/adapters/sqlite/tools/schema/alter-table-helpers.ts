/**
 * ALTER TABLE Helpers
 *
 * Shared validation, column inspection, schema resolution, and default value
 * formatting helpers for sqlite_alter_table.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  isSpatialiteSystemTable,
  resolveExplicitSchema,
  stripRedundantColumnQualifier,
  validateTargetIdentifier,
} from "./system-filters.js";
import { validateQuery } from "../../../query-validation.js";
import { isArrayBuffer } from "../../../../utils/type-guards.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";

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
  if (
    !existingSet.has(unquoted.toLowerCase()) &&
    !isEntirelyQuotedIdentifier(rawCol.trim())
  ) {
    const stripped = stripRedundantColumnQualifier(
      rawCol,
      existingSet,
      actualTableName,
      targetSchema,
    );
    if (stripped !== undefined && stripped.trim() !== "") {
      return normalizeSingleIdentifier(stripped, "column name");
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
    const normalized = value.toUpperCase().trim();
    const isSpecialKeyword =
      /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NULL)$/.test(normalized);
    const isSqlExpression =
      normalized === "DATETIME('NOW')" || normalized === "(DATETIME('NOW'))";

    if (isSpecialKeyword) {
      return value;
    } else if (isSqlExpression) {
      return normalized.startsWith("(") ? value : `(${value})`;
    } else if (normalized.startsWith("(") && normalized.endsWith(")")) {
      try {
        validateQuery(`SELECT 1 WHERE ${value}`, true);
        await adapter.executeReadQuery(`EXPLAIN SELECT 1 WHERE ${value}`);
        return value;
      } catch {
        return `'${value.replace(/'/g, "''")}'`;
      }
    } else {
      return `'${value.replace(/'/g, "''")}'`;
    }
  } else if (ArrayBuffer.isView(value)) {
    const view = value;
    const hex = Buffer.from(view.buffer, view.byteOffset, view.byteLength)
      .toString("hex")
      .toUpperCase();
    return `X'${hex}'`;
  } else if (isArrayBuffer(value)) {
    const hex = Buffer.from(value).toString("hex").toUpperCase();
    return `X'${hex}'`;
  } else if (
    value instanceof Date ||
    Object.prototype.toString.call(value) === "[object Date]"
  ) {
    const time = (value as Date).getTime();
    if (isNaN(time)) {
      throw new ValidationError("Invalid Date provided for defaultValue");
    }
    return `'${new Date(time).toISOString()}'`;
  }
  return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
}

export interface ResolvedAlterTarget {
  actualTableName: string;
  resolvedSchema: string | undefined;
  schemaPrefix: string;
  quotedTable: string;
  searchOrder: string[];
}

export async function resolveAlterTableTarget(
  adapter: SqliteAdapter,
  rawTableInput: string,
  rawSchemaInput: string | undefined,
  operation: string,
): Promise<ResolvedAlterTarget> {
  let resolvedInputSchema: string | undefined;
  if (rawSchemaInput !== undefined) {
    try {
      resolvedInputSchema = await resolveExplicitSchema(adapter, rawSchemaInput);
    } catch (error: unknown) {
      if (error instanceof ResourceNotFoundError) {
        try {
          const swappedSchema = await resolveExplicitSchema(
            adapter,
            rawTableInput,
          );
          const swappedTableCandidate = rawSchemaInput;
          const checkRes = await adapter.executeReadQuery(
            `SELECT 1 FROM ${quoteSingleIdentifier(swappedSchema)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
            [unquoteIdentifier(swappedTableCandidate)],
          );
          if ((checkRes.rows?.length ?? 0) > 0) {
            resolvedInputSchema = swappedSchema;
            rawTableInput = swappedTableCandidate;
            rawSchemaInput = swappedSchema;
          } else {
            throw error;
          }
        } catch {
          throw error;
        }
      } else {
        throw error;
      }
    }
  }

  try {
    validateTargetIdentifier(rawTableInput, "Table");
  } catch (error: unknown) {
    const truncatedTable =
      rawTableInput.length > 50
        ? rawTableInput.substring(0, 50) + "..."
        : rawTableInput;
    throw new ValidationError(
      `Invalid table name '${truncatedTable}': ${error instanceof Error ? error.message : "invalid identifier"}`,
    );
  }

  const entirelyQuoted = isEntirelyQuotedIdentifier(rawTableInput.trim());
  const parsed = parseTableReference(rawTableInput);
  const rawUnquotedTable = unquoteIdentifier(rawTableInput);
  const parsedSchema =
    !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
      ? parsed.schema
      : undefined;
  const explicitSchema = resolvedInputSchema ?? parsedSchema;
  const baseTableName =
    entirelyQuoted || parsed.schema === "" ? rawUnquotedTable : parsed.table;
  let actualTableName = baseTableName;

  if (
    isSpatialiteSystemTable(baseTableName) ||
    baseTableName.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(
      `Cannot alter system table '${rawTableInput}'`,
      "SYSTEM_TABLE_PROTECTED",
    );
  }

  let resourceType = "table";
  let tableSql = "";
  let resolvedSchema: string | undefined;
  let schemaPrefix = "";
  let found = false;

  const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
  const dbs = (dbListRes.rows ?? []).map((r) => rowString(r, "name"));
  const searchOrder = dbs.includes("temp")
    ? ["temp", ...dbs.filter((d) => d !== "temp")]
    : ["temp", ...dbs];

  if (
    resolvedInputSchema !== undefined &&
    parsedSchema !== undefined &&
    parsedSchema.toLowerCase() !== resolvedInputSchema.toLowerCase()
  ) {
    const literalRes = await adapter.executeReadQuery(
      `SELECT name, type, sql FROM ${quoteSingleIdentifier(resolvedInputSchema)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
      [rawUnquotedTable],
    );
    if (literalRes.rows && literalRes.rows.length > 0 && literalRes.rows[0]) {
      const row = literalRes.rows[0];
      resolvedSchema = resolvedInputSchema;
      schemaPrefix = `${quoteSingleIdentifier(resolvedInputSchema)}.`;
      actualTableName = rowString(row, "name");
      resourceType = rowString(row, "type");
      tableSql = rowString(row, "sql");
      found = true;
    } else if (
      searchOrder.some((d) => d.toLowerCase() === parsedSchema.toLowerCase())
    ) {
      throw new ValidationError(
        `Conflicting schema definitions: '${rawSchemaInput}' vs '${parsedSchema}'`,
      );
    }
  }

  const matchedDb =
    explicitSchema !== undefined
      ? searchOrder.find(
          (d) => d.toLowerCase() === explicitSchema.toLowerCase(),
        )
      : undefined;

  if (!found && explicitSchema !== undefined && matchedDb !== undefined) {
    const candidatesInMatched =
      resolvedInputSchema !== undefined &&
      parsedSchema !== undefined &&
      parsedSchema.toLowerCase() !== resolvedInputSchema.toLowerCase()
        ? [rawUnquotedTable]
        : rawUnquotedTable !== baseTableName
          ? [baseTableName, rawUnquotedTable]
          : [baseTableName];
    for (const candidate of candidatesInMatched) {
      const res = await adapter.executeReadQuery(
        `SELECT name, type, sql FROM ${quoteSingleIdentifier(matchedDb)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
        [candidate],
      );
      if (res.rows && res.rows.length > 0 && res.rows[0]) {
        const row = res.rows[0];
        resolvedSchema = matchedDb;
        schemaPrefix = `${quoteSingleIdentifier(matchedDb)}.`;
        actualTableName = rowString(row, "name");
        resourceType = rowString(row, "type");
        tableSql = rowString(row, "sql");
        found = true;
        break;
      }
    }
  }

  if (!found && resolvedInputSchema === undefined) {
    const candidateNames =
      explicitSchema !== undefined ? [rawUnquotedTable] : [baseTableName];
    for (const candidate of candidateNames) {
      for (const db of searchOrder) {
        try {
          const res = await adapter.executeReadQuery(
            `SELECT name, type, sql FROM ${quoteSingleIdentifier(db)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
            [candidate],
          );
          if (res.rows && res.rows.length > 0 && res.rows[0]) {
            const row = res.rows[0];
            resolvedSchema = db;
            schemaPrefix = `${quoteSingleIdentifier(db)}.`;
            actualTableName = rowString(row, "name");
            resourceType = rowString(row, "type");
            tableSql = rowString(row, "sql");
            found = true;
            break;
          }
        } catch {
          // Ignore if temp or attached db sqlite_master cannot be queried
        }
      }
      if (found) break;
    }
  }

  if (!found && entirelyQuoted) {
    const parsedUnquoted = parseTableReference(rawUnquotedTable);
    if (
      parsedUnquoted.schema !== undefined &&
      parsedUnquoted.schema !== "" &&
      parsedUnquoted.table.trim() !== ""
    ) {
      const matchedQuotedDb = searchOrder.find(
        (d) => d.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
      );
      if (matchedQuotedDb !== undefined) {
        if (
          resolvedInputSchema !== undefined &&
          matchedQuotedDb.toLowerCase() !== resolvedInputSchema.toLowerCase()
        ) {
          throw new ValidationError(
            `Conflicting schema definitions: '${rawSchemaInput}' vs '${parsedUnquoted.schema}'`,
          );
        }
        const res = await adapter.executeReadQuery(
          `SELECT name, type, sql FROM ${quoteSingleIdentifier(matchedQuotedDb)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
          [parsedUnquoted.table],
        );
        if (res.rows && res.rows.length > 0 && res.rows[0]) {
          const row = res.rows[0];
          resolvedSchema = matchedQuotedDb;
          schemaPrefix = `${quoteSingleIdentifier(matchedQuotedDb)}.`;
          actualTableName = rowString(row, "name");
          resourceType = rowString(row, "type");
          tableSql = rowString(row, "sql");
          found = true;
        }
      }
    }
  }

  if (!found) {
    if (parsedSchema !== undefined && matchedDb === undefined) {
      throw databaseNotFoundError(
        parsedSchema,
        dottedNameSuggestion(parsedSchema, baseTableName),
      );
    }
    throw new ResourceNotFoundError(
      `Table or view '${rawTableInput}' does not exist`,
      "TABLE_NOT_FOUND",
      {
        suggestion:
          "Table or view not found. Run sqlite_list_tables or sqlite_list_views to see available resources.",
        resourceType: "table",
        resourceName: rawTableInput,
      },
    );
  }

  if (
    isSpatialiteSystemTable(actualTableName) ||
    actualTableName.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(
      `Cannot alter system table '${rawTableInput}'`,
      "SYSTEM_TABLE_PROTECTED",
    );
  }

  if (resourceType === "view") {
    throw new ValidationError(
      "ALTER TABLE operations are not supported on views in SQLite. Drop and recreate the view instead.",
      "SQLITE_LIMITATION",
    );
  }

  let isVirtual = /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(tableSql);
  let isShadow = false;
  try {
    const tlRes = await adapter.executeReadQuery(
      "SELECT type FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
      [actualTableName, resolvedSchema ?? "main"],
    );
    const tlType = rowString(tlRes.rows?.[0], "type").toLowerCase();
    if (tlType === "virtual") isVirtual = true;
    if (tlType === "shadow") isShadow = true;
  } catch {
    // Fallback if pragma_table_list is unavailable
  }

  if (isShadow) {
    throw new ValidationError(
      `Cannot alter virtual table shadow table '${rawTableInput}' in SQLite.`,
      "SQLITE_LIMITATION",
    );
  }
  if (isVirtual && operation !== "rename_table") {
    throw new ValidationError(
      `ALTER TABLE ${operation} is not supported on virtual table '${rawTableInput}' in SQLite.`,
      "SQLITE_LIMITATION",
    );
  }

  const quotedTable =
    resolvedSchema !== undefined
      ? `"${resolvedSchema.replace(/"/g, '""')}"."${actualTableName.replace(/"/g, '""')}"`
      : quoteSingleIdentifier(actualTableName);

  return {
    actualTableName,
    resolvedSchema,
    schemaPrefix,
    quotedTable,
    searchOrder,
  };
}
