/**
 * db-mcp - Window Normalization Shared Helpers
 *
 * Shared predicates and dotted table.column splitting utilities used across
 * window function positional normalizers (rank, lagLead, rowNumber,
 * runningTotal, movingAvg, ntile).
 */

import { isRecord } from "../../../../utils/type-guards.js";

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

export function isWindowStringArray(v: unknown): boolean {
  return (
    (Array.isArray(v) &&
      v.length > 0 &&
      v.every((item) => typeof item === "string")) ||
    ((v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]") &&
      (v as Set<unknown>).size > 0 &&
      Array.from(v as Set<unknown>).every((item) => typeof item === "string"))
  );
}

export function isWindowDirectionOnly(v: unknown): boolean {
  return typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
}

export function isWindowDirectionWithNulls(v: unknown): boolean {
  return (
    typeof v === "string" &&
    /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
      v.trim(),
    )
  );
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
