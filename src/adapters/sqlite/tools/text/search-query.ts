/**
 * Search Schema Hint Helper for Fuzzy & Phonetic Matching
 */

import { parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";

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
