/**
 * List Constraints Helpers
 *
 * Pure collectors used by `sqlite_list_constraints`:
 * - CHECK constraint extraction from CREATE TABLE DDL
 * - Foreign key grouping (composite FKs share one `id`)
 * - Unique index collection with `origin` / `partial` metadata
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { SQLITE_PRAGMA_INDEX_UNIQUE } from "../../../../constants/sqlite-pragmas.js";
import { rowNumber, rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";
import {
  isEntirelyQuotedIdentifier,
  resolveExplicitSchema,
  validateTargetIdentifier,
} from "./system-filters.js";

async function checkTableOrViewExistsAnywhere(
  adapter: SqliteAdapter,
  name: string,
): Promise<boolean> {
  const mainRes = await adapter.executeReadQuery(
    "SELECT 1 FROM main.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
    [name],
  );
  if ((mainRes.rows?.length ?? 0) > 0) return true;
  const tempRes = await adapter.executeReadQuery(
    "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
    [name],
  );
  return (tempRes.rows?.length ?? 0) > 0;
}

async function tryRecoverSwappedSchemaAndTable(
  adapter: SqliteAdapter,
  rawSchemaInput: string,
  rawTableInput: string,
  originalError: unknown,
): Promise<{
  resolvedInputSchema: string;
  tableInput: string;
  schemaInput: string;
}> {
  try {
    validateTargetIdentifier(rawSchemaInput, "Table");
    const swappedSchema = await resolveExplicitSchema(adapter, rawTableInput);
    const parsedSwapped = parseTableReference(rawSchemaInput.trim());
    const swappedLookupName =
      isEntirelyQuotedIdentifier(rawSchemaInput.trim()) ||
      parsedSwapped.schema === ""
        ? unquoteIdentifier(rawSchemaInput.trim())
        : parsedSwapped.table;
    const checkRes = await adapter.executeReadQuery(
      `SELECT 1 FROM ${quoteSingleIdentifier(swappedSchema)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
      [swappedLookupName],
    );
    const shouldSwap =
      (checkRes.rows?.length ?? 0) > 0 ||
      !(await checkTableOrViewExistsAnywhere(
        adapter,
        unquoteIdentifier(rawTableInput.trim()),
      ));
    if (shouldSwap) {
      return {
        resolvedInputSchema: swappedSchema,
        tableInput: rawSchemaInput,
        schemaInput: swappedSchema,
      };
    }
    throw originalError;
  } catch (swappedErr: unknown) {
    if (swappedErr instanceof ResourceNotFoundError) {
      try {
        const schemaArgIsKnownTbl = await checkTableOrViewExistsAnywhere(
          adapter,
          unquoteIdentifier(rawSchemaInput.trim()),
        );
        const tableArgIsKnownTbl = await checkTableOrViewExistsAnywhere(
          adapter,
          unquoteIdentifier(rawTableInput.trim()),
        );
        if (schemaArgIsKnownTbl && !tableArgIsKnownTbl) {
          throw swappedErr;
        }
      } catch (innerErr: unknown) {
        if (innerErr === swappedErr) throw swappedErr;
      }
    }
    throw originalError;
  }
}

export async function resolveSwappedSchemaAndTable(
  adapter: SqliteAdapter,
  rawSchemaInput: string,
  rawTableInput: string,
): Promise<{
  resolvedInputSchema: string;
  tableInput: string;
  schemaInput: string;
}> {
  try {
    const resolvedInputSchema = await resolveExplicitSchema(
      adapter,
      rawSchemaInput,
    );
    return {
      resolvedInputSchema,
      tableInput: rawTableInput,
      schemaInput: rawSchemaInput,
    };
  } catch (error: unknown) {
    const isUnquotedDotSchemaErr =
      error instanceof ValidationError &&
      error.message.includes("Schema name cannot contain unquoted dots");
    if (error instanceof ResourceNotFoundError || isUnquotedDotSchemaErr) {
      return tryRecoverSwappedSchemaAndTable(
        adapter,
        rawSchemaInput,
        rawTableInput,
        error,
      );
    }
    throw error;
  }
}

/** Origin of an index as reported by `PRAGMA index_list`. */
export type IndexOrigin = "c" | "u" | "pk";

export interface UniqueIndexEntry {
  name: string;
  columns: string[];
  /** `u` = UNIQUE constraint, `pk` = PRIMARY KEY, `c` = CREATE UNIQUE INDEX */
  origin: IndexOrigin;
  /** True for partial indexes (`CREATE UNIQUE INDEX ... WHERE ...`) — uniqueness is NOT table-wide */
  partial: boolean;
}

export interface ForeignKeyEntry {
  id: number;
  table: string;
  columns: string[];
  /** Parent columns; `null` entries mean the implicit parent PRIMARY KEY */
  referencedColumns: (string | null)[];
  onUpdate: string;
  onDelete: string;
}

function toOrigin(value: string): IndexOrigin {
  return value === "u" || value === "pk" ? value : "c";
}

/**
 * Group `PRAGMA foreign_key_list` rows by FK `id` so composite foreign keys
 * appear as a single entry with ordered `columns` / `referencedColumns`.
 */
export function groupForeignKeys(
  rows: readonly Record<string, unknown>[],
): ForeignKeyEntry[] {
  const sorted = [...rows].sort(
    (a, b) =>
      rowNumber(a, "id") - rowNumber(b, "id") ||
      rowNumber(a, "seq") - rowNumber(b, "seq"),
  );
  const grouped = new Map<number, ForeignKeyEntry>();
  for (const row of sorted) {
    const id = rowNumber(row, "id");
    let entry = grouped.get(id);
    if (entry === undefined) {
      entry = {
        id,
        table: rowString(row, "table"),
        columns: [],
        referencedColumns: [],
        onUpdate: rowString(row, "on_update"),
        onDelete: rowString(row, "on_delete"),
      };
      grouped.set(id, entry);
    }
    entry.columns.push(rowString(row, "from"));
    entry.referencedColumns.push(rowStringOrNull(row, "to"));
  }
  return [...grouped.values()];
}

/**
 * Collect unique indexes (including auto-indexes backing UNIQUE / PRIMARY KEY
 * constraints) together with their `origin` and `partial` flags.
 */
export async function collectUniqueIndexes(
  adapter: SqliteAdapter,
  tableName: string,
  resolvedSchema: string | undefined,
  schemaPrefix: string,
): Promise<UniqueIndexEntry[]> {
  const tableLiteral = `'${tableName.replace(/'/g, "''")}'`;
  const schemaArg =
    resolvedSchema !== undefined
      ? `, '${resolvedSchema.replace(/'/g, "''")}'`
      : "";
  try {
    const result = await adapter.executeReadQuery(`
      SELECT l.name AS indexName, l.origin AS origin, l.partial AS partial, i.name AS colName
      FROM pragma_index_list(${tableLiteral}${schemaArg}) l
      JOIN pragma_index_info(l.name${schemaArg}) i
      WHERE l."unique" = 1
      ORDER BY l.name, i.seqno
    `);
    const grouped = new Map<string, UniqueIndexEntry>();
    for (const row of result.rows ?? []) {
      const indexName = rowString(row, "indexName");
      let entry = grouped.get(indexName);
      if (entry === undefined) {
        entry = {
          name: indexName,
          columns: [],
          origin: toOrigin(rowString(row, "origin")),
          partial: rowNumber(row, "partial") === 1,
        };
        grouped.set(indexName, entry);
      }
      entry.columns.push(
        typeof row["colName"] === "string" ? row["colName"] : "<expression>",
      );
    }
    return [...grouped.values()];
  } catch {
    // Fallback if table-valued pragma functions aren't supported
    const indexResult = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}index_list(${quoteSingleIdentifier(tableName)})`,
    );
    const uniqueRows = (indexResult.rows ?? []).filter(
      (indexRow) => rowNumber(indexRow, "unique") === SQLITE_PRAGMA_INDEX_UNIQUE,
    );
    return Promise.all(
      uniqueRows.map(async (indexRow) => {
        const indexName = rowString(indexRow, "name");
        const infoResult = await adapter.executeReadQuery(
          `PRAGMA ${schemaPrefix}index_info(${quoteSingleIdentifier(indexName)})`,
        );
        const columns = (infoResult.rows ?? [])
          .sort((a, b) => rowNumber(a, "seqno") - rowNumber(b, "seqno"))
          .map((row) =>
            typeof row["name"] === "string" ? row["name"] : "<expression>",
          );
        return {
          name: indexName,
          columns,
          origin: toOrigin(rowString(indexRow, "origin")),
          partial: rowNumber(indexRow, "partial") === 1,
        };
      }),
    );
  }
}

function skipCommentAndWhitespace(ddl: string, start: number): number {
  let j = start;
  while (j < ddl.length) {
    const ch = ddl[j] ?? "";
    const next = ddl[j + 1] ?? "";
    if (ch === "-" && next === "-") {
      j += 2;
      while (j < ddl.length && ddl[j] !== "\n") j++;
      j++;
      continue;
    }
    if (ch === "/" && next === "*") {
      j += 2;
      while (j < ddl.length && !(ddl[j] === "*" && ddl[j + 1] === "/")) j++;
      j = Math.min(ddl.length, j + 2);
      continue;
    }
    if (/\s/.test(ch)) {
      j++;
      continue;
    }
    break;
  }
  return j;
}

function skipQuotedLiteralInDdl(
  ddl: string,
  start: number,
  openChar: string,
): number {
  const closeChar = openChar === "[" ? "]" : openChar;
  let k = start + 1;
  while (k < ddl.length) {
    if (ddl[k] !== closeChar) {
      k++;
      continue;
    }
    if (closeChar !== "]" && ddl[k + 1] === closeChar) {
      k += 2;
      continue;
    }
    return k + 1;
  }
  return k;
}

function findCheckClosingParen(ddl: string, openParenIdx: number): number {
  let parenCount = 1;
  let k = openParenIdx + 1;
  while (k < ddl.length && parenCount > 0) {
    const ch = ddl[k] ?? "";
    const next = ddl[k + 1] ?? "";
    if (ch === "-" && next === "-") {
      k += 2;
      while (k < ddl.length && ddl[k] !== "\n") k++;
      continue;
    }
    if (ch === "/" && next === "*") {
      k += 2;
      while (k < ddl.length && !(ddl[k] === "*" && ddl[k + 1] === "/")) k++;
      k += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      k = skipQuotedLiteralInDdl(ddl, k, ch);
      continue;
    }
    if (ch === "(") parenCount++;
    else if (ch === ")") parenCount--;
    k++;
  }
  return parenCount === 0 ? k : -1;
}

function isCheckKeywordAt(ddl: string, i: number): boolean {
  const prevChar = i > 0 ? (ddl[i - 1] ?? "") : "";
  if (prevChar !== "" && /[a-zA-Z0-9_]/.test(prevChar)) return false;
  if (ddl.slice(i, i + 5).toUpperCase() !== "CHECK") return false;
  const charAfter = i + 5 < ddl.length ? (ddl[i + 5] ?? "") : "";
  return charAfter === "" || !/[a-zA-Z0-9_]/.test(charAfter);
}

/**
 * Parse CHECK constraints from a CREATE TABLE DDL string.
 * Extracts inline and table-level CHECK(...) clauses.
 */
export function parseCheckConstraints(ddl: string): string[] {
  const checks: string[] = [];
  let i = 0;

  while (i < ddl.length) {
    const char = ddl[i] ?? "";
    const nextChar = i + 1 < ddl.length ? (ddl[i + 1] ?? "") : "";

    if (char === "-" && nextChar === "-") {
      i += 2;
      while (i < ddl.length && ddl[i] !== "\n") i++;
      continue;
    }
    if (char === "/" && nextChar === "*") {
      i += 2;
      while (i < ddl.length && !(ddl[i] === "*" && ddl[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (char === "'" || char === '"' || char === "`" || char === "[") {
      i = skipQuotedLiteralInDdl(ddl, i, char);
      continue;
    }

    if (isCheckKeywordAt(ddl, i)) {
      const openParenIdx = skipCommentAndWhitespace(ddl, i + 5);
      if (openParenIdx < ddl.length && ddl[openParenIdx] === "(") {
        const endIdx = findCheckClosingParen(ddl, openParenIdx);
        if (endIdx !== -1) {
          checks.push(ddl.slice(openParenIdx + 1, endIdx - 1).trim());
          i = endIdx;
          continue;
        }
      }
    }

    i++;
  }

  return checks;
}
