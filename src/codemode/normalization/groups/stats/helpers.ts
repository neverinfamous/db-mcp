/**
 * db-mcp - Shared Stats Positional Normalization Helpers
 */

import { splitTopLevelCommaPaths } from "../../../../adapters/sqlite/schemas/json/core.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isSetLikeValue } from "../../primitives.js";

export interface DottedPair {
  table: string;
  column: string;
}

export function cleanStatsIdent(v: unknown): string {
  return typeof v === "string"
    ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim()
    : "";
}

export function isMainOrTempSchema(v: unknown): boolean {
  const lower = cleanStatsIdent(v).toLowerCase();
  return lower === "main" || lower === "temp";
}

export function stripMatchingOuterPair(raw: string, requireNoInnerMatch = false): string {
  const t = raw.trim();
  if (t.length < 2) return t;
  const pairs: readonly [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["[", "]"],
  ];
  for (const [open, close] of pairs) {
    if (t.startsWith(open) && t.endsWith(close)) {
      const inner = t.slice(1, -1);
      if (requireNoInnerMatch && inner.includes(close)) return t;
      return inner.trim();
    }
  }
  return t;
}

export function splitUnquotedDotted(
  raw: string,
  allowOuterUnwrap = false,
): DottedPair | null {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if ((quoteChar === "[" && ch === "]") || (quoteChar !== "[" && ch === quoteChar)) {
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
    if (allowOuterUnwrap) {
      const unwrapped = stripMatchingOuterPair(trimmed, false);
      if (unwrapped !== trimmed) {
        return splitUnquotedDotted(unwrapped, false);
      }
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

export function combineSchemaTableIdent(
  schemaClean: string,
  tblRaw: string,
  allowDottedIdent = false,
): string {
  const identPat = allowDottedIdent
    ? /^[a-zA-Z_][a-zA-Z0-9_.]*$/
    : /^[a-zA-Z_][a-zA-Z0-9_]*$/;
  return identPat.test(tblRaw) || /^["'`[].*["'`\]]$/.test(tblRaw)
    ? `${schemaClean}.${tblRaw}`
    : `"${schemaClean}"."${tblRaw.replace(/"/g, '""')}"`;
}

export function isStringSetOrArray(val: unknown, requireNonEmpty = false): boolean {
  if (Array.isArray(val)) {
    return (!requireNonEmpty || val.length > 0) && val.every((item) => typeof item === "string");
  }
  if (isSetLikeValue(val)) {
    const arr = Array.from(val);
    return (!requireNonEmpty || arr.length > 0) && arr.every((item) => typeof item === "string");
  }
  return false;
}

export function isStringSetValue(val: unknown, requireNonEmpty = false): boolean {
  if (!isSetLikeValue(val)) return false;
  const arr = Array.from(val);
  return (!requireNonEmpty || arr.length > 0) && arr.every((item) => typeof item === "string");
}

export function isTwoColArrayOrSet(val: unknown): boolean {
  const arr = isSetLikeValue(val) ? Array.from(val) : val;
  return (
    Array.isArray(arr) &&
    arr.length === 2 &&
    typeof arr[0] === "string" &&
    typeof arr[1] === "string"
  );
}

export function isTwoColCommaString(val: unknown): boolean {
  if (typeof val !== "string") return false;
  const trimmed = val.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return (
        Array.isArray(parsed) &&
        parsed.length === 2 &&
        typeof parsed[0] === "string" &&
        typeof parsed[1] === "string"
      );
    } catch {
      return false;
    }
  }
  if (trimmed.includes(",")) {
    const parts = splitTopLevelCommaPaths(trimmed)
      .map((s) => s.trim())
      .filter((s) => s !== "");
    return parts.length === 2;
  }
  return false;
}

export function isNumericStatsScalar(v: unknown, strictFiniteNumber = false): boolean {
  if (typeof v === "number") return !strictFiniteNumber || Number.isFinite(v);
  if (typeof v === "bigint") return true;
  if (typeof v === "string") {
    const clean = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return clean !== "" && !/^0[xbo]/i.test(clean) && Number.isFinite(Number(clean));
  }
  return false;
}

export function hasSingleColumnOptionKey(v: unknown): boolean {
  return (
    isRecord(v) &&
    !("operator" in v || "op" in v || "value" in v || "val" in v || "values" in v) &&
    ("column" in v || "columnName" in v || "column_name" in v || "col" in v ||
      "field" in v || "valueColumn" in v || "value_column" in v ||
      "targetColumn" in v || "target_column" in v)
  );
}

export function markSpeculativeSchema(
  result: Record<string, unknown>,
  splitColRaw?: string,
): void {
  Object.defineProperty(result, "_speculativeSchemaCombine", {
    value: true,
    enumerable: false,
    configurable: true,
  });
  if (splitColRaw !== undefined) {
    Object.defineProperty(result, "_speculativeSplitCol", {
      value: splitColRaw,
      enumerable: false,
      configurable: true,
    });
  }
}

export function pushStatsFallback(
  mapping: string[],
  restKeys: readonly string[],
): void {
  const fallback = restKeys.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}
