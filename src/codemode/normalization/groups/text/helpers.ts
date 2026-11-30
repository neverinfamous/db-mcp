/**
 * db-mcp - Shared Text Positional Normalization Helpers
 */

import {
  hasDirtyObjectContainer,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetLikeValue } from "../../primitives.js";

export function splitUnquotedDots(ref: string, handleDoubledQuotes = true): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let idx = 0; idx < ref.length; idx++) {
    const ch = ref[idx] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (handleDoubledQuotes && ref[idx + 1] === inQuote) {
          current += ref[idx + 1] ?? "";
          idx++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

export const cleanTextSchemaStr = (s: string): string =>
  s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase();

export const stripTextQuotes = (s: string): string =>
  s.trim().replace(/^["'`]+|["'`]+$/g, "").trim();

export function isTextSchemaIdentifier(s: string): boolean {
  const cleaned = cleanTextSchemaStr(s);
  return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
}

export function isTextColIdentifier(v: unknown, allowSingleUnderscore = true): v is string {
  if (typeof v !== "string") return false;
  return allowSingleUnderscore
    ? /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z_]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      )
    : /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
}

export function isTextNumericArg(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = stripTextQuotes(v);
    return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
  }
  return false;
}

export function isTextBooleanArg(v: unknown, allowYesNoOnOff = false): boolean {
  if (typeof v === "boolean") return true;
  if (typeof v !== "string") return false;
  if (!allowYesNoOnOff) return /^(true|false)$/i.test(v.trim());
  return ["true", "false", "yes", "no", "on", "off"].includes(
    stripTextQuotes(v).toLowerCase(),
  );
}

export function isTextSinglePartIdent(v: unknown, handleDoubledQuotes = true): v is string {
  return (
    typeof v === "string" &&
    splitUnquotedDots(v.trim(), handleDoubledQuotes).filter((p) => p !== "").length === 1
  );
}

export function getTextQualifiedColParts(s: string, handleDoubledQuotes = true): string[] {
  const trimmed = s.trim();
  const rawParts = splitUnquotedDots(trimmed, handleDoubledQuotes).filter((p) => p !== "");
  if (
    rawParts.length === 1 &&
    trimmed.includes(".") &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]")))
  ) {
    return splitUnquotedDots(trimmed.slice(1, -1).trim(), handleDoubledQuotes).filter(
      (p) => p !== "",
    );
  }
  return rawParts;
}

export function isTextQualifiedColRef(s: string, handleDoubledQuotes = true): boolean {
  const parts = getTextQualifiedColParts(s, handleDoubledQuotes);
  return (
    (parts.length === 2 &&
      parts[0] !== undefined &&
      !["main", "temp"].includes(cleanTextSchemaStr(parts[0]))) ||
    parts.length >= 3
  );
}

export function hasTextColumnOpt(
  v: unknown,
  checkBinaryOrDate = false,
  includeSnakePlural = true,
): boolean {
  if (!isRecord(v) || (checkBinaryOrDate && isBinaryOrDateValue(v))) return false;
  if (
    "column" in v || "columnName" in v || "column_name" in v ||
    "col" in v || "field" in v ||
    "columns" in v || "columnNames" in v || "cols" in v || "fields" in v
  ) {
    return true;
  }
  return includeSnakePlural && "column_names" in v;
}

export function combineTextIdent(schemaClean: string, rawTbl: string): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) || /^["'`[].*["'`\]]$/.test(rawTbl);
  return useDirect
    ? `${schemaClean}.${rawTbl}`
    : `"${schemaClean}"."${rawTbl.replace(/"/g, '""')}"`;
}

export function extractSetOrArrayItems(v: unknown): unknown[] | undefined {
  if (Array.isArray(v)) return Array.from(v, (item: unknown) => item);
  if (isSetLikeValue(v)) return Array.from(v);
  return undefined;
}

const FORBIDDEN_PROTOTYPE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function toTextCamelRecord(
  obj: Record<string, unknown>,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  if (hasDirtyObjectContainer(obj)) {
    return obj;
  }
  const result: Record<string, unknown> = { ...(extra ?? {}) };
  for (const [k, v] of Object.entries(obj)) {
    const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (
      !FORBIDDEN_PROTOTYPE_KEYS.has(camelKey) &&
      !Object.hasOwn(result, camelKey)
    ) {
      Object.defineProperty(result, camelKey, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return result;
}
