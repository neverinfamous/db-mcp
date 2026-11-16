/**
 * Search Schema Hint & Fallback Helpers for Fuzzy & Phonetic Matching
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import { validateTableExists } from "./helpers-columns.js";
import { splitUnquotedDots } from "./helpers-preprocess-core.js";

/**
 * Strip matching explicit `schema` prefix from `table` so `resolveTextSchemaTarget`
 * receives the bare table hint needed for swapped Code Mode `(table, schema)` checks.
 */
export function getSchemaTableHint(
  table: string,
  schema: string | undefined,
): string {
  if (schema === undefined) return table;
  const parsed = parseTableReference(table);
  if (
    parsed.schema !== undefined &&
    unquoteIdentifier(parsed.schema).toLowerCase() ===
      unquoteIdentifier(schema.trim()).toLowerCase()
  ) {
    return parsed.table;
  }
  return table;
}

/**
 * Recover shifted `(table.column, search, algorithm)` calls where `search` holds
 * `'soundex'`/`'metaphone'` and `table` did not exist verbatim. Skipped when `schema`
 * was provided explicitly so missing schemas still raise `DATABASE_NOT_FOUND`.
 */
export async function tryResolvePhoneticAlgoFallback(
  adapter: SqliteAdapter,
  input: {
    schema?: string | undefined;
    table: string;
    column: string;
    search: string;
    algorithm?: string | undefined;
  },
): Promise<{ schema: string; table: string } | undefined> {
  if (
    input.schema !== undefined ||
    input.algorithm === undefined ||
    !/^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i.test(input.search.trim())
  ) {
    return undefined;
  }
  const rawParts = splitUnquotedDots(
    unquoteIdentifier(input.table.trim()),
  ).filter((p) => p !== "");
  const parts =
    rawParts.length === 2 &&
    rawParts[0] !== undefined &&
    rawParts[1] !== undefined &&
    ["main", "temp"].includes(unquoteIdentifier(rawParts[0]).toLowerCase())
      ? [
          rawParts[0],
          ...splitUnquotedDots(unquoteIdentifier(rawParts[1])).filter(
            (p) => p !== "",
          ),
        ]
      : rawParts;
  if (parts.length < 2) {
    return undefined;
  }
  const candidateTbl = parts.slice(0, -1).join(".");
  const candidateCol = parts[parts.length - 1] ?? "";
  if (candidateTbl === "" || candidateCol === "") {
    return undefined;
  }
  try {
    const tableCheck = await validateTableExists(adapter, candidateTbl);
    input.algorithm = input.search;
    input.search = input.column;
    input.table = candidateTbl;
    input.column = candidateCol;
    return tableCheck;
  } catch {
    return undefined;
  }
}
