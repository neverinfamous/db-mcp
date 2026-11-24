/**
 * db-mcp - Window Normalization Shared Helpers
 *
 * Shared predicates and dotted table.column splitting utilities used across
 * window function positional normalizers (rank, lagLead, rowNumber,
 * runningTotal, movingAvg, ntile).
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetLikeValue } from "../../primitives.js";

export function isWindowWhereString(v: unknown): boolean {
  return (
    typeof v === "string" &&
    !/[;]|--|\/\*/.test(v) &&
    (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v))
  );
}

export function isWindowNumericArg(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
  }
  return false;
}

export function extractWindowStringList(v: unknown): string[] {
  const items = isSetLikeValue(v) ? Array.from(v) : Array.isArray(v) ? v : [];
  return items.filter((item): item is string => typeof item === "string");
}

export function isWindowStringArray(v: unknown): boolean {
  if (Array.isArray(v)) {
    return v.length > 0 && v.every((item) => typeof item === "string");
  }
  if (isSetLikeValue(v)) {
    const arr = Array.from(v);
    return arr.length > 0 && arr.every((item) => typeof item === "string");
  }
  return false;
}

export function isWindowDirectionOnly(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (/^(?:"(?:asc|desc)"|`(?:asc|desc)`|\[(?:asc|desc)\])$/i.test(trimmed)) {
    return false;
  }
  const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
  return /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
    clean,
  );
}

export function isWindowDirectionWithNulls(v: unknown): boolean {
  return isWindowDirectionOnly(v);
}

export function canAppendWindowOrderDirection(
  orderArg: unknown,
  dirArg: unknown,
): boolean {
  if (!isWindowDirectionOnly(dirArg)) return false;
  if (!hasWindowOrderModifier(orderArg)) return true;
  if (typeof orderArg !== "string" || typeof dirArg !== "string") return false;
  const cleanDir = dirArg
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim();
  const maskedOrder = orderArg
    .trim()
    .replace(
      /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
      "col",
    );
  if (maskedOrder.includes(",")) return false;
  if (
    /\S+\s+(?:asc|desc)\s*$/i.test(maskedOrder) &&
    /^nulls\s+(?:first|last)$/i.test(cleanDir)
  ) {
    return true;
  }
  if (
    /\S+\s+nulls\s+(?:first|last)\s*$/i.test(maskedOrder) &&
    /^(?:asc|desc)$/i.test(cleanDir)
  ) {
    return true;
  }
  return false;
}

export function hasWindowOrderModifier(v: unknown): boolean {
  if (typeof v !== "string") return false;
  if (isWindowDirectionWithNulls(v)) return false;
  const masked = v
    .trim()
    .replace(
      /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
      "col",
    );
  return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
}

export function isWindowSingleColArg(v: unknown): boolean {
  return (
    typeof v === "string" &&
    v.trim() !== "" &&
    !isWindowDirectionOnly(v) &&
    !hasWindowOrderModifier(v) &&
    !isWindowNumericArg(v) &&
    !isWindowWhereString(v) &&
    !v.includes(",") &&
    !v.trim().startsWith("[")
  );
}

export function hasWindowOrderByProp(v: unknown): boolean {
  return (
    isRecord(v) &&
    ("orderBy" in v ||
      "order_by" in v ||
      "order" in v ||
      "sort" in v ||
      "sortBy" in v ||
      "sort_by" in v ||
      "orderColumn" in v ||
      "order_column" in v ||
      "sortColumn" in v ||
      "sort_column" in v ||
      "valueColumn" in v ||
      "value_column" in v ||
      "targetColumn" in v ||
      "target_column" in v ||
      "column" in v ||
      "col" in v ||
      "columnName" in v ||
      "column_name" in v ||
      "field" in v)
  );
}

export function hasWindowPartitionByProp(v: unknown): boolean {
  return (
    isRecord(v) &&
    ("partitionBy" in v ||
      "partition_by" in v ||
      "partition" in v ||
      "partitionColumn" in v ||
      "partition_column" in v ||
      "groupBy" in v ||
      "group_by" in v ||
      "groupColumn" in v ||
      "group_column" in v)
  );
}

export function hasWindowNtileBucketsProp(v: unknown): boolean {
  return (
    isRecord(v) &&
    ("buckets" in v ||
      "numBuckets" in v ||
      "num_buckets" in v ||
      "tiles" in v ||
      "bucketCount" in v ||
      "bucket_count" in v ||
      "ntiles" in v ||
      "quantiles" in v ||
      "groups" in v ||
      "n" in v)
  );
}

export function splitUnquotedDottedWindowTarget(
  raw: string,
  allowOuterUnwrap = false,
): { table: string; column: string } | null {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) {
    if (
      allowOuterUnwrap &&
      trimmed.length >= 2 &&
      ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      return splitUnquotedDottedWindowTarget(trimmed.slice(1, -1), false);
    }
    return null;
  }
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
}
