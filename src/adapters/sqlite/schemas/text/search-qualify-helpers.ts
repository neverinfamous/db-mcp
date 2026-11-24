/**
 * Schema Qualification & Dotted-Column Identifier Helpers for Text Search
 */

import { isSetLike } from "../schema-container-guards.js";

export const stripSurroundingQuotes = (s: string): string =>
  s.trim().replace(/^["'`]+|["'`]+$/g, "").trim();

export const splitUnquotedDots = (ref: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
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
};

export const qualifyWithSchema = (
  rawSchema: unknown,
  rawIdentifier: unknown,
): unknown => {
  if (
    typeof rawSchema === "string" &&
    typeof rawIdentifier === "string" &&
    rawIdentifier.trim() !== "" &&
    splitUnquotedDots(rawIdentifier.trim()).length === 1
  ) {
    const sTrim = stripSurroundingQuotes(rawSchema.trim()).trim();
    const tTrim = rawIdentifier.trim();
    if (sTrim === "") return `"".${tTrim}`;
    const isSimpleSchema = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sTrim);
    const isSimpleTable = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tTrim);
    const isQuotedTable =
      (tTrim.startsWith('"') && tTrim.endsWith('"')) ||
      (tTrim.startsWith("`") && tTrim.endsWith("`")) ||
      (tTrim.startsWith("'") && tTrim.endsWith("'")) ||
      (tTrim.startsWith("[") && tTrim.endsWith("]"));
    if (isSimpleSchema && (isSimpleTable || isQuotedTable)) {
      return `${sTrim}.${tTrim}`;
    }
    const qSchema = `"${sTrim.replace(/"/g, '""')}"`;
    const qTable = isQuotedTable ? tTrim : `"${tTrim.replace(/"/g, '""')}"`;
    return `${qSchema}.${qTable}`;
  }
  return rawIdentifier;
};

export const unwrapSingleColumnValue = (rawCol: unknown): unknown => {
  if (isSetLike(rawCol)) {
    const arr = Array.from(rawCol);
    if (arr.length === 1 && typeof arr[0] === "string") return arr[0];
  } else if (
    Array.isArray(rawCol) &&
    rawCol.length === 1 &&
    typeof rawCol[0] === "string"
  ) {
    return rawCol[0];
  } else if (typeof rawCol === "string") {
    const trimmed = rawCol.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.length === 1 &&
          typeof parsed[0] === "string"
        ) {
          return parsed[0];
        }
      } catch {
        // Preserve bracket-quoted identifier (e.g., "[col]")
      }
    }
  }
  return rawCol;
};

const splitIdentifierDots = (s: string): string[] => {
  const trimmed = s.trim();
  const parts = splitUnquotedDots(trimmed);
  if (parts.length === 1 && stripSurroundingQuotes(trimmed) !== trimmed) {
    return splitUnquotedDots(stripSurroundingQuotes(trimmed).trim());
  }
  return parts;
};

export const deriveTableFromQualifiedColumn = (
  rawTable: unknown,
  column: unknown,
): { table: unknown; column: unknown } => {
  if (
    (rawTable === undefined || rawTable === null) &&
    typeof column === "string" &&
    column.includes(".")
  ) {
    const dotParts = splitIdentifierDots(column);
    if (
      dotParts.length >= 2 &&
      dotParts.every((p) => p !== undefined && p !== "")
    ) {
      return {
        table: dotParts.slice(0, -1).join("."),
        column: dotParts[dotParts.length - 1],
      };
    }
  }
  if (
    (column === undefined || column === null) &&
    typeof rawTable === "string" &&
    rawTable.includes(".")
  ) {
    const dotParts = splitIdentifierDots(rawTable);
    if (
      dotParts.length === 2 &&
      dotParts[0] &&
      dotParts[1] &&
      !["main", "temp"].includes(
        stripSurroundingQuotes(dotParts[0]).toLowerCase(),
      )
    ) {
      return { table: dotParts[0], column: dotParts[1] };
    }
    if (
      dotParts.length >= 3 &&
      dotParts.every((p) => p !== undefined && p !== "")
    ) {
      return {
        table: dotParts.slice(0, -1).join("."),
        column: dotParts[dotParts.length - 1],
      };
    }
  }
  return { table: rawTable, column };
};
