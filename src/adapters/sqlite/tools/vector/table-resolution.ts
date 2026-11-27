/**
 * Vector Table & Column Resolution Helpers
 *
 * Resolve table targets, column references, and WHERE condition columns
 * for SQLite vector tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
  InvalidIdentifierError,
} from "../../../../utils/index.js";
import {
  ConflictError,
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { databaseNotFoundError } from "../schema/system-filters.js";
import { assertMutableTableTarget } from "../table-validation.js";
import { resolveConvenienceTableTarget } from "../core/convenience-schemas.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";

async function resolveDottedVectorTable(
  adapter: SqliteAdapter,
  trimmedTable: string,
  parsedTable: string,
  isCodeMode: boolean,
): Promise<{ safeTable: string; schema?: string; table: string } | undefined> {
  try {
    const literalCheck = await adapter.executeReadQuery(
      `SELECT schema FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)`,
      [parsedTable],
    );
    const literalRows = literalCheck.rows ?? [];
    if (literalRows.length > 0) {
      const resolved = await resolveConvenienceTableTarget(
        adapter,
        trimmedTable,
        isCodeMode,
      );
      return {
        safeTable: resolved.safeTable,
        ...(resolved.schema !== undefined ? { schema: resolved.schema } : {}),
        table: resolved.table,
      };
    }

    const innerParsed = parseTableReference(parsedTable);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema !== "" &&
      innerParsed.table.trim() !== ""
    ) {
      const innerCheck = await adapter.executeReadQuery(
        `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
        [innerParsed.table, innerParsed.schema],
      );
      if ((innerCheck.rows?.length ?? 0) > 0) {
        quoteSingleIdentifier(innerParsed.schema);
        quoteSingleIdentifier(innerParsed.table);
        return {
          safeTable: `${quoteSingleIdentifier(innerParsed.schema)}.${quoteSingleIdentifier(innerParsed.table)}`,
          schema: innerParsed.schema,
          table: innerParsed.table,
        };
      }
    }
  } catch {
    // Fall through to default single-identifier quoting
  }
  return undefined;
}

/**
 * Reject direct vector mutations against system tables or virtual-table shadow tables.
 */
export async function assertMutableVectorTarget(
  adapter: SqliteAdapter,
  resolvedTable: { schema?: string; table: string },
  displayTable: string,
): Promise<void> {
  await assertMutableTableTarget(
    adapter,
    resolvedTable.schema ?? "main",
    resolvedTable.table,
    displayTable,
  );
}

/**
 * Reject non-OCC vector writes/deletes when the target table has a `_version` column.
 */
export async function assertNotVersionedVectorTarget(
  adapter: SqliteAdapter,
  resolvedTable: { schema?: string; table: string },
  displayTable: string,
  operationVerb: string,
): Promise<void> {
  const versionCheck = await adapter.executeReadQuery(
    `SELECT 1 FROM pragma_table_list m JOIN pragma_table_xinfo(m.name, m.schema) p WHERE m.type = 'table' AND LOWER(m.schema) = LOWER(?) AND LOWER(m.name) = LOWER(?) AND p.hidden != 1 AND LOWER(p.name) = '_version' LIMIT 1`,
    [resolvedTable.schema ?? "main", resolvedTable.table],
  );
  if ((versionCheck.rows?.length ?? 0) > 0) {
    throw new ConflictError(
      `Cannot ${operationVerb} rows in versioned table '${displayTable}' without OCC validation. Use sqlite_upsert, sqlite_conditional_update, or sqlite_write_query with expectedVersion instead.`,
      "CONFLICT_ERROR",
      {
        conflictType: "missing_expected_version",
        suggestion:
          "Use sqlite_upsert, sqlite_conditional_update, or sqlite_write_query with expectedVersion on versioned tables.",
      },
    );
  }
}

/**
 * Resolve a table reference for vector tools, supporting literal dotted table names
 * and schema-qualified tables while avoiding extra queries for simple table names.
 */
export async function resolveVectorTableTarget(
  adapter: SqliteAdapter,
  tableName: string,
  isCodeMode = false,
): Promise<{ safeTable: string; schema?: string; table: string }> {
  const trimmedTable = tableName.trim();
  const rawUnquoted = unquoteIdentifier(trimmedTable);
  if (rawUnquoted.trim() === "") {
    throw new InvalidIdentifierError(tableName, "Table name cannot be empty");
  }
  quoteSingleIdentifier(rawUnquoted);
  const parsed = parseTableReference(trimmedTable);
  if (parsed.table.trim() === "") {
    throw new InvalidIdentifierError(tableName, "Table name cannot be empty");
  }
  if (parsed.schema === "") {
    if (/^(""|''|``|\[\])\./.test(trimmedTable)) {
      throw new InvalidIdentifierError(tableName, "Schema name cannot be empty");
    }
    try {
      const resolved = await resolveConvenienceTableTarget(
        adapter,
        trimmedTable,
        isCodeMode,
      );
      return {
        safeTable: resolved.safeTable,
        ...(resolved.schema !== undefined ? { schema: resolved.schema } : {}),
        table: resolved.table,
      };
    } catch {
      return {
        safeTable: quoteSingleIdentifier(rawUnquoted),
        table: rawUnquoted,
      };
    }
  }
  if (parsed.schema !== undefined) {
    quoteSingleIdentifier(parsed.schema);
    quoteSingleIdentifier(parsed.table);
    try {
      const resolved = await resolveConvenienceTableTarget(
        adapter,
        trimmedTable,
        isCodeMode,
      );
      return {
        safeTable: resolved.safeTable,
        ...(resolved.schema !== undefined ? { schema: resolved.schema } : {}),
        table: resolved.table,
      };
    } catch {
      return {
        safeTable: `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`,
        schema: parsed.schema,
        table: parsed.table,
      };
    }
  }
  if (parsed.table.includes(".")) {
    const dotted = await resolveDottedVectorTable(
      adapter,
      trimmedTable,
      parsed.table,
      isCodeMode,
    );
    if (dotted !== undefined) return dotted;
  }
  return {
    safeTable: quoteSingleIdentifier(parsed.table),
    table: parsed.table,
  };
}

/**
 * Resolve a column reference against a resolved vector table, preserving literal
 * table-prefixed column names (e.g. "tbl.id" when the column itself is named "tbl.id")
 * without issuing extra queries for normal column names.
 */
export async function resolveVectorColumn(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  colRef: string,
): Promise<string> {
  const defaultQuoted = quoteTableColumn(
    colRef,
    resolvedTable.table,
    resolvedTable.schema,
  );
  const trimmedCol = colRef.trim();
  const rawFull = unquoteIdentifier(trimmedCol);
  const rawStripped = unquoteIdentifier(defaultQuoted);
  if (rawStripped.toLowerCase() === rawFull.toLowerCase()) {
    return defaultQuoted;
  }
  const colParsed = parseTableReference(trimmedCol);
  if (
    resolvedTable.schema === undefined &&
    colParsed.schema !== undefined &&
    colParsed.schema !== "" &&
    colParsed.schema.toLowerCase() !== resolvedTable.table.toLowerCase() &&
    !rawFull
      .toLowerCase()
      .startsWith(`${resolvedTable.table.toLowerCase()}.`)
  ) {
    try {
      const schemaCheck = await adapter.executeReadQuery(
        `PRAGMA ${quoteSingleIdentifier(colParsed.schema)}.table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
      );
      if (!schemaCheck.rows || schemaCheck.rows.length === 0) {
        return quoteSingleIdentifier(rawFull);
      }
    } catch {
      return quoteSingleIdentifier(rawFull);
    }
  }
  const schemaPrefix = resolvedTable.schema
    ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
    : "";
  try {
    const pragma = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
    );
    if (
      pragma.rows &&
      pragma.rows.length > 0 &&
      pragma.rows[0]?.["name"] !== undefined
    ) {
      const cols = pragma.rows.map((r) => String(r["name"]));
      const exactFull = cols.find(
        (c) => c.toLowerCase() === rawFull.toLowerCase(),
      );
      const exactStripped = cols.find(
        (c) => c.toLowerCase() === rawStripped.toLowerCase(),
      );
      const isSingleOuterQuoted =
        rawFull !== trimmedCol &&
        colParsed.schema === undefined;
      if (
        exactFull !== undefined &&
        (isSingleOuterQuoted ||
          (exactStripped === undefined &&
            !["rowid", "_rowid_", "oid"].includes(rawStripped.toLowerCase())))
      ) {
        return quoteSingleIdentifier(exactFull);
      }
    }
  } catch {
    // Fall back to defaultQuoted
  }
  return defaultQuoted;
}

/**
 * Normalize condition column identifiers for vector tools, preserving literal
 * table-prefixed column names (e.g. "tbl.cat" when the column itself is named "tbl.cat").
 */
export async function resolveVectorConditions<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  conditions: T[],
): Promise<T[]> {
  const uniqueCols: string[] = [];
  const seen = new Set<string>();
  for (const cond of conditions) {
    if (!cond.isExpression && !seen.has(cond.column)) {
      seen.add(cond.column);
      uniqueCols.push(cond.column);
    }
  }
  const resolvedPairs = await Promise.all(
    uniqueCols.map(async (col) => {
      const quoted = await resolveVectorColumn(adapter, resolvedTable, col);
      return [col, unquoteIdentifier(quoted)] as const;
    }),
  );
  const resolvedColumnMap = new Map<string, string>(resolvedPairs);
  return normalizeConvenienceConditions(
    conditions,
    resolvedTable.table,
    resolvedColumnMap,
  );
}

export function isPragmaTableInfoRows(
  rows: Record<string, unknown>[] | undefined,
): rows is Record<string, unknown>[] {
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.every(
      (r) =>
        typeof r["name"] === "string" &&
        ("cid" in r ||
          "type" in r ||
          "dflt_value" in r ||
          "pk" in r ||
          "notnull" in r ||
          "hidden" in r),
    )
  );
}

/**
 * Verify that specified columns exist on a resolved vector table so that backends
 * with SQLITE_DQS enabled (e.g. sql.js WASM) do not silently treat missing
 * double-quoted columns as string literals.
 */
export async function verifyVectorColumnsExist(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  columns: { rawCol: string; allowRowid?: boolean }[],
  existingPragmaRows?: Record<string, unknown>[],
): Promise<void> {
  if (columns.length === 0) return;
  let pragmaRows = existingPragmaRows;
  if (pragmaRows === undefined) {
    const schemaPrefix = resolvedTable.schema
      ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
      : "";
    const pragma = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
    );
    pragmaRows = pragma.rows;
  }
  if (isPragmaTableInfoRows(pragmaRows)) {
    const cols = pragmaRows.map((r) => String(r["name"]));
    await columns.reduce<Promise<void>>(async (prev, { rawCol, allowRowid }) => {
      await prev;
      if (cols.some((c) => c.toLowerCase() === rawCol.toLowerCase())) {
        return;
      }
      if (
        allowRowid === true &&
        ["rowid", "_rowid_", "oid"].includes(rawCol.toLowerCase())
      ) {
        try {
          await adapter.executeReadQuery(
            `SELECT rowid FROM ${resolvedTable.safeTable} LIMIT 0`,
          );
          return;
        } catch {
          // Table is WITHOUT ROWID and has no explicit rowid column
        }
      }
      throw new ResourceNotFoundError(
        `Column '${rawCol}' not found in table '${resolvedTable.table}'`,
        "COLUMN_NOT_FOUND",
        { resourceType: "column", resourceName: rawCol },
      );
    }, Promise.resolve());
  }
}

/**
 * Convert `TABLE_NOT_FOUND` to `DATABASE_NOT_FOUND` when the caller supplied an
 * explicit `schema`/`database`/`db`/`alias` not found in `PRAGMA database_list`.
 */
export async function resolveVectorDatabaseNotFound(
  adapter: SqliteAdapter,
  explicitSchema: string | undefined,
  error: unknown,
): Promise<ReturnType<typeof formatHandlerError>> {
  const formatted = formatHandlerError(error);
  if (explicitSchema !== undefined && formatted.code === "TABLE_NOT_FOUND") {
    let dbNames = ["main", "temp"];
    try {
      const dbsResult = await adapter.executeReadQuery("PRAGMA database_list");
      dbNames = (dbsResult.rows ?? [])
        .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
        .filter(Boolean);
    } catch {
      // Keep default main/temp
    }
    if (!dbNames.some((n) => n.toLowerCase() === explicitSchema.toLowerCase())) {
      return formatHandlerError(databaseNotFoundError(explicitSchema));
    }
  }
  return formatted;
}
