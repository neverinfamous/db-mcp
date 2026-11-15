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
      try {
        validateTargetIdentifier(rawSchemaInput, "Table");
        const swappedSchema = await resolveExplicitSchema(
          adapter,
          rawTableInput,
        );
        const swappedTableCandidate = rawSchemaInput;
        const parsedSwapped = parseTableReference(swappedTableCandidate.trim());
        const swappedLookupName =
          isEntirelyQuotedIdentifier(swappedTableCandidate.trim()) ||
          parsedSwapped.schema === ""
            ? unquoteIdentifier(swappedTableCandidate.trim())
            : parsedSwapped.table;
        const checkRes = await adapter.executeReadQuery(
          `SELECT 1 FROM ${quoteSingleIdentifier(swappedSchema)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
          [swappedLookupName],
        );
        let shouldSwap = (checkRes.rows?.length ?? 0) > 0;
        if (!shouldSwap) {
          const unquotedTbl = unquoteIdentifier(rawTableInput.trim());
          const mainRes = await adapter.executeReadQuery(
            "SELECT 1 FROM main.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
            [unquotedTbl],
          );
          const tempRes = await adapter.executeReadQuery(
            "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
            [unquotedTbl],
          );
          shouldSwap =
            (mainRes.rows?.length ?? 0) === 0 &&
            (tempRes.rows?.length ?? 0) === 0;
        }
        if (shouldSwap) {
          return {
            resolvedInputSchema: swappedSchema,
            tableInput: swappedTableCandidate,
            schemaInput: swappedSchema,
          };
        }
        throw error;
      } catch (swappedErr: unknown) {
        if (swappedErr instanceof ResourceNotFoundError) {
          try {
            const unquotedSchemaAsTbl = unquoteIdentifier(rawSchemaInput.trim());
            const unquotedTbl = unquoteIdentifier(rawTableInput.trim());
            const sMain = await adapter.executeReadQuery(
              "SELECT 1 FROM main.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
              [unquotedSchemaAsTbl],
            );
            const sTemp = await adapter.executeReadQuery(
              "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
              [unquotedSchemaAsTbl],
            );
            const tMain = await adapter.executeReadQuery(
              "SELECT 1 FROM main.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
              [unquotedTbl],
            );
            const tTemp = await adapter.executeReadQuery(
              "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
              [unquotedTbl],
            );
            const schemaArgIsKnownTbl =
              (sMain.rows?.length ?? 0) > 0 || (sTemp.rows?.length ?? 0) > 0;
            const tableArgIsKnownTbl =
              (tMain.rows?.length ?? 0) > 0 || (tTemp.rows?.length ?? 0) > 0;
            if (schemaArgIsKnownTbl && !tableArgIsKnownTbl) {
              throw swappedErr;
            }
          } catch (innerErr: unknown) {
            if (innerErr === swappedErr) throw swappedErr;
          }
        }
        throw error;
      }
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
    const entries: UniqueIndexEntry[] = [];
    const indexResult = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}index_list(${quoteSingleIdentifier(tableName)})`,
    );
    for (const indexRow of indexResult.rows ?? []) {
      if (rowNumber(indexRow, "unique") !== SQLITE_PRAGMA_INDEX_UNIQUE) continue;
      const indexName = rowString(indexRow, "name");
      const infoResult = await adapter.executeReadQuery(
        `PRAGMA ${schemaPrefix}index_info(${quoteSingleIdentifier(indexName)})`,
      );
      const columns = (infoResult.rows ?? [])
        .sort((a, b) => rowNumber(a, "seqno") - rowNumber(b, "seqno"))
        .map((row) =>
          typeof row["name"] === "string" ? row["name"] : "<expression>",
        );
      entries.push({
        name: indexName,
        columns,
        origin: toOrigin(rowString(indexRow, "origin")),
        partial: rowNumber(indexRow, "partial") === 1,
      });
    }
    return entries;
  }
}

/**
 * Parse CHECK constraints from a CREATE TABLE DDL string.
 * Extracts inline and table-level CHECK(...) clauses.
 */
export function parseCheckConstraints(ddl: string): string[] {
  const checks: string[] = [];
  let i = 0;
  let inString = false;
  let stringChar = "";
  let inLineComment = false;
  let inBlockComment = false;

  while (i < ddl.length) {
    const char = ddl[i] ?? "";
    const nextChar = i + 1 < ddl.length ? (ddl[i + 1] ?? "") : "";

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
      }
      i++;
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && nextChar === "/") {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    if (inString) {
      if (char === stringChar) {
        if (stringChar !== "]" && nextChar === stringChar) {
          i += 2; // skip escaped quote
          continue;
        }
        inString = false;
      }
      i++;
      continue;
    }

    // Check for comment start
    if (char === "-" && nextChar === "-") {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (char === "/" && nextChar === "*") {
      inBlockComment = true;
      i += 2;
      continue;
    }

    // Check for string / identifier start
    if (char === "'" || char === '"' || char === "`" || char === "[") {
      inString = true;
      stringChar = char === "[" ? "]" : char;
      i++;
      continue;
    }

    // Outside comments and strings: look for \bCHECK\b
    const prevChar = i > 0 ? (ddl[i - 1] ?? "") : "";
    const isWordCharBefore = prevChar !== "" && /[a-zA-Z0-9_]/.test(prevChar);
    if (!isWordCharBefore && ddl.slice(i, i + 5).toUpperCase() === "CHECK") {
      const charAfter = i + 5 < ddl.length ? (ddl[i + 5] ?? "") : "";
      const isWordCharAfter = charAfter !== "" && /[a-zA-Z0-9_]/.test(charAfter);
      if (!isWordCharAfter) {
        // Found CHECK keyword. Find the opening parenthesis '('
        let j = i + 5;
        let cInLineComment = false;
        let cInBlockComment = false;
        while (j < ddl.length) {
          const char = ddl[j] ?? "";
          const nextChar = j + 1 < ddl.length ? (ddl[j + 1] ?? "") : "";
          if (cInLineComment) {
            if (char === "\n") cInLineComment = false;
          } else if (cInBlockComment) {
            if (char === "*" && nextChar === "/") {
              cInBlockComment = false;
              j++;
            }
          } else {
            if (char === "-" && nextChar === "-") {
              cInLineComment = true;
              j++;
            } else if (char === "/" && nextChar === "*") {
              cInBlockComment = true;
              j++;
            } else if (!/\s/.test(char)) {
              break;
            }
          }
          j++;
        }
        if (j < ddl.length && ddl[j] === "(") {
          let parenCount = 1;
          let k = j + 1;
          let pInString = false;
          let pStringChar = "";
          let pInLineComment = false;
          let pInBlockComment = false;

          while (k < ddl.length && parenCount > 0) {
            const pChar = ddl[k] ?? "";
            const pNextChar = k + 1 < ddl.length ? (ddl[k + 1] ?? "") : "";

            if (pInLineComment) {
              if (pChar === "\n") pInLineComment = false;
            } else if (pInBlockComment) {
              if (pChar === "*" && pNextChar === "/") {
                pInBlockComment = false;
                k++;
              }
            } else if (pInString) {
              if (pChar === pStringChar) {
                if (pStringChar !== "]" && pNextChar === pStringChar) {
                  k += 2;
                  continue;
                }
                pInString = false;
              }
              k++;
              continue;
            } else {
              if (pChar === "-" && pNextChar === "-") {
                pInLineComment = true;
                k++;
              } else if (pChar === "/" && pNextChar === "*") {
                pInBlockComment = true;
                k++;
              } else if (pChar === "'" || pChar === '"' || pChar === "`" || pChar === "[") {
                pInString = true;
                pStringChar = pChar === "[" ? "]" : pChar;
              } else if (pChar === "(") {
                parenCount++;
              } else if (pChar === ")") {
                parenCount--;
              }
            }
            k++;
          }

          if (parenCount === 0) {
            checks.push(ddl.slice(j + 1, k - 1).trim());
            i = k;
            continue;
          }
        }
      }
    }

    i++;
  }

  return checks;
}
