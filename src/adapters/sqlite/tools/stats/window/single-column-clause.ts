/**
 * Single-column fallback resolvers for window ORDER BY / PARTITION BY clauses,
 * handling raw identifiers with embedded quotes or spaces before multi-column splitting.
 */

import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { splitTrailingOrderByModifier } from "../../../../../utils/sql-comments.js";

/**
 * Pick a unique internal window alias that does not collide with projected table columns.
 */
export function pickSafeWindowAlias(
  baseAlias: string,
  projectedColumns?: string[],
): string {
  const usedLower = new Set(
    (projectedColumns ?? []).map((c) => c.toLowerCase()),
  );
  let candidate = baseAlias;
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${baseAlias}${suffix++}`;
  }
  return candidate;
}

/**
 * Resolve a single raw/embedded-quote ORDER BY column (plus optional trailing direction modifier).
 */
export async function tryResolveSingleOrderByColumn(
  orderBy: string,
  validateCol: (col: string) => Promise<string>,
): Promise<string | null> {
  const trimmed = orderBy.trim();
  if (trimmed === "" || /[;()+*/|]/.test(trimmed)) return null;
  try {
    return quoteSingleIdentifier(await validateCol(trimmed));
  } catch {
    const splitMod = splitTrailingOrderByModifier(trimmed);
    const colPart = splitMod.base.trim();
    if (splitMod.modifier === "" || colPart === "") return null;
    try {
      const resolvedCol = await validateCol(colPart);
      const mods = splitMod.modifier.trim().replace(/\s+/g, " ").toUpperCase();
      return `${quoteSingleIdentifier(resolvedCol)} ${mods}`;
    } catch {
      return null;
    }
  }
}

/**
 * Resolve a single raw/embedded-quote PARTITION BY column.
 */
export async function tryResolveSinglePartitionByColumn(
  partitionBy: string,
  validateCol: (col: string) => Promise<string>,
): Promise<string | null> {
  const trimmed = partitionBy.trim();
  if (trimmed === "" || /[;()+*/|]/.test(trimmed)) return null;
  try {
    return quoteSingleIdentifier(await validateCol(trimmed));
  } catch {
    return null;
  }
}
