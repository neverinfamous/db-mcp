/**
 * Typed row accessors
 *
 * Database drivers return rows as `Record<string, unknown>`. These helpers
 * read a single column with a runtime type check instead of an unchecked
 * assertion (`row["name"] as string`), so a NULL or unexpected type yields a
 * well-defined fallback rather than a lying static type.
 */

export type RowLike = Readonly<Record<string, unknown>> | null | undefined;

/**
 * Read a string column. Returns `fallback` (default `""`) when the row is
 * missing or the value is not a string (e.g. SQL NULL).
 */
export function rowString(row: RowLike, key: string, fallback = ""): string {
  const value = row?.[key];
  return typeof value === "string" ? value : fallback;
}

/**
 * Read a nullable string column. Returns `null` when the row is missing or
 * the value is not a string.
 */
export function rowStringOrNull(row: RowLike, key: string): string | null {
  const value = row?.[key];
  return typeof value === "string" ? value : null;
}

/**
 * Read a numeric column. BigInt values (safe-integer mode) are converted with
 * `Number()`. Returns `fallback` (default `0`) for missing rows or
 * non-numeric values.
 */
export function rowNumber(row: RowLike, key: string, fallback = 0): number {
  const value = row?.[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return fallback;
}

/**
 * Read a nullable numeric column. BigInt values are converted with
 * `Number()`. Returns `null` for missing rows or non-numeric values.
 */
export function rowNumberOrNull(row: RowLike, key: string): number | null {
  const value = row?.[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return null;
}
