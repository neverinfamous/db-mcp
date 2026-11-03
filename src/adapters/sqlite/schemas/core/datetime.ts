/**
 * Core Date and Time Math Schemas and Helpers
 */

import { z } from "zod";
import { OptionalWhereConditionsSchema } from "../where.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { coerceNumber } from "./queries.js";
import { applySchemaToTable, coerceSetToArray } from "./upsert-and-batch.js";
import { preprocessFilterParams } from "./convenience.js";

export const DATE_UNIT_ALIASES: Record<string, string> = {
  day: "days",
  days: "days",
  d: "days",
  month: "months",
  months: "months",
  year: "years",
  years: "years",
  y: "years",
  hour: "hours",
  hours: "hours",
  h: "hours",
  hr: "hours",
  hrs: "hours",
  minute: "minutes",
  minutes: "minutes",
  min: "minutes",
  mins: "minutes",
  second: "seconds",
  seconds: "seconds",
  sec: "seconds",
  secs: "seconds",
  s: "seconds",
};

export const coerceDateUnit = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    return DATE_UNIT_ALIASES[lower] ?? lower;
  }
  return val;
};

export const coerceSelectColumns = (val: unknown): unknown => {
  const unpacked = coerceSetToArray(val);
  if (typeof unpacked === "string") {
    const trimmed = unpacked.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // fall through
      }
    }
    if (trimmed.includes(",")) {
      const parts: string[] = [];
      let current = "";
      let quoteChar: string | null = null;
      let bracketDepth = 0;
      let hasUnquotedComma = false;

      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          current += ch;
          if (ch === quoteChar) {
            if (trimmed[i + 1] === quoteChar) {
              current += trimmed[i + 1] ?? "";
              i++;
            } else {
              quoteChar = null;
            }
          }
          continue;
        }
        if (ch === '"' || ch === "'" || ch === "`") {
          quoteChar = ch;
          current += ch;
        } else if (ch === "[") {
          bracketDepth++;
          current += ch;
        } else if (ch === "]" && bracketDepth > 0) {
          bracketDepth--;
          current += ch;
        } else if (ch === "," && bracketDepth === 0) {
          hasUnquotedComma = true;
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }

      if (hasUnquotedComma) {
        parts.push(current.trim());
        return parts;
      }
    }
    return [unpacked];
  }
  return unpacked;
};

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

const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}/;
const NUMERIC_LITERAL_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

export const inferTableFromQualifiedColumns = (
  target: Record<string, unknown>,
  colKeys: readonly string[],
): void => {
  if (target["table"] !== undefined && target["table"] !== null) {
    return;
  }
  for (const key of colKeys) {
    const rawCol = target[key];
    if (typeof rawCol !== "string") continue;
    const trimmed = rawCol.trim();
    if (
      trimmed === "" ||
      !trimmed.includes(".") ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      NUMERIC_LITERAL_REGEX.test(trimmed) ||
      ISO_DATE_PREFIX_REGEX.test(trimmed)
    ) {
      continue;
    }
    let dotParts = splitUnquotedDots(trimmed);
    if (
      dotParts.length === 1 &&
      ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      const inner = unquoteIdentifier(trimmed).trim();
      if (
        inner.includes(".") &&
        !NUMERIC_LITERAL_REGEX.test(inner) &&
        !ISO_DATE_PREFIX_REGEX.test(inner)
      ) {
        dotParts = splitUnquotedDots(inner);
      }
    }
    if (
      dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== ""
    ) {
      target["table"] = dotParts[0];
      applySchemaToTable(target);
      return;
    }
    if (
      dotParts.length === 3 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== "" &&
      dotParts[2] !== undefined &&
      dotParts[2] !== ""
    ) {
      target["table"] = `${dotParts[0]}.${dotParts[1]}`;
      applySchemaToTable(target);
      return;
    }
  }
};

export const DateAddSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      col: "column",
      columnName: "column",
      column_name: "column",
      field: "column",
      maxResults: "limit",
      max_results: "limit",
      maxRows: "limit",
      max_rows: "limit",
    });
    if (!isRecord(resolved)) return resolved;
    const copy = { ...resolved };
    if (copy["columns"] !== undefined) {
      copy["columns"] = coerceSelectColumns(copy["columns"]);
    }
    let consumedColumnsAsOperand = false;
    if (
      copy["column"] === undefined &&
      Array.isArray(copy["columns"]) &&
      copy["columns"].length === 1
    ) {
      copy["column"] = copy["columns"][0];
      consumedColumnsAsOperand = true;
    }
    inferTableFromQualifiedColumns(copy, ["column"]);
    if (copy["selectColumns"] === undefined) {
      if (!consumedColumnsAsOperand && copy["columns"] !== undefined) {
        copy["selectColumns"] = copy["columns"];
      } else if (copy["returnColumns"] !== undefined) {
        copy["selectColumns"] = copy["returnColumns"];
      } else if (copy["select"] !== undefined) {
        copy["selectColumns"] = copy["select"];
      } else if (copy["cols"] !== undefined) {
        copy["selectColumns"] = copy["cols"];
      } else if (copy["fields"] !== undefined) {
        copy["selectColumns"] = copy["fields"];
      } else if (copy["columnNames"] !== undefined) {
        copy["selectColumns"] = copy["columnNames"];
      }
    }
    return copy;
  },
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column containing date/time values"),
    columnName: z.string().optional().describe("Alias for column"),
    amount: z.preprocess(
      coerceNumber,
      z.number().describe("Amount of time to add (use negative to subtract)"),
    ),
    unit: z
      .preprocess(
        coerceDateUnit,
        z.enum(["days", "months", "years", "hours", "minutes", "seconds"]),
      )
      .describe("Time unit"),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(50),
      )
      .describe("Maximum number of rows to return (default: 50)"),
    selectColumns: z
      .preprocess(
        coerceSelectColumns,
        z
          .array(
            z
              .string()
              .min(1, "Select column name cannot be empty")
              .refine((c) => c.trim().length > 0, {
                message: "Select column name cannot be empty",
              }),
          )
          .optional(),
      )
      .describe(
        "Specific columns to return in addition to the computed result. By default, only the computed result is returned.",
      ),
  }),
);

export const DateDiffSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      col1: "column1",
      col2: "column2",
      columnName1: "column1",
      columnName2: "column2",
      startColumn: "column2",
      endColumn: "column1",
      maxResults: "limit",
      max_results: "limit",
      maxRows: "limit",
      max_rows: "limit",
    });
    if (!isRecord(resolved)) return resolved;
    const copy = { ...resolved };
    if (copy["columns"] !== undefined) {
      copy["columns"] = coerceSelectColumns(copy["columns"]);
    }
    let consumedColumnsAsOperands = false;
    if (
      copy["column1"] === undefined &&
      copy["column2"] === undefined &&
      Array.isArray(copy["columns"]) &&
      copy["columns"].length === 2
    ) {
      copy["column1"] = copy["columns"][0];
      copy["column2"] = copy["columns"][1];
      consumedColumnsAsOperands = true;
    }
    inferTableFromQualifiedColumns(copy, ["column1", "column2"]);
    if (copy["selectColumns"] === undefined) {
      if (!consumedColumnsAsOperands && copy["columns"] !== undefined) {
        copy["selectColumns"] = copy["columns"];
      } else if (copy["returnColumns"] !== undefined) {
        copy["selectColumns"] = copy["returnColumns"];
      } else if (copy["select"] !== undefined) {
        copy["selectColumns"] = copy["select"];
      } else if (copy["cols"] !== undefined) {
        copy["selectColumns"] = copy["cols"];
      } else if (copy["fields"] !== undefined) {
        copy["selectColumns"] = copy["fields"];
      } else if (copy["columnNames"] !== undefined) {
        copy["selectColumns"] = copy["columnNames"];
      }
    }
    return copy;
  },
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    column1: z
      .string()
      .min(1, "First date/time column is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("First date/time column"),
    column2: z
      .string()
      .min(1, "Second date/time column is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Second date/time column (column1 - column2)"),
    unit: z
      .preprocess(
        coerceDateUnit,
        z.enum(["days", "hours", "minutes", "seconds"]),
      )
      .describe("Unit for the difference result"),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(50),
      )
      .describe("Maximum number of rows to return (default: 50)"),
    selectColumns: z
      .preprocess(
        coerceSelectColumns,
        z
          .array(
            z
              .string()
              .min(1, "Select column name cannot be empty")
              .refine((c) => c.trim().length > 0, {
                message: "Select column name cannot be empty",
              }),
          )
          .optional(),
      )
      .describe(
        "Specific columns to return in addition to the computed result. By default, only the computed result is returned.",
      ),
  }),
);
