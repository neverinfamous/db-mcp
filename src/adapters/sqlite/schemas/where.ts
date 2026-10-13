import { z } from "zod";

export const WhereConditionSchema = z.object({
  column: z.string().describe("Column name or expression to apply the condition against"),
  operator: z.enum([
    "=",
    "!=",
    ">",
    ">=",
    "<",
    "<=",
    "LIKE",
    "IN",
    "NOT IN",
    "IS",
    "IS NOT",
    "NOT LIKE",
  ]).describe("SQL operator to use for the condition"),
  value: z.unknown().describe("Value to compare against. Use arrays for IN/NOT IN operators"),
  isExpression: z.boolean().optional().describe("If true, the column is treated as an expression (e.g., json_extract(...)) and is not quoted"),
});

export type WhereCondition = z.infer<typeof WhereConditionSchema>;

/**
 * Normalizes conditions input to support:
 * 1. Array of WhereCondition objects (standard format)
 * 2. Object map of column -> value (e.g. { id: 1, type: "book" })
 * 3. Single WhereCondition object
 * 4. JSON-encoded string representing any of the above
 */
export const normalizeConditions = (val: unknown): unknown => {
  let parsed: unknown = val;
  if (typeof val === "string") {
    try {
      parsed = JSON.parse(val) as unknown;
    } catch {
      return val;
    }
  }
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    if ("column" in parsed && "operator" in parsed) {
      return [parsed];
    }
    const record = parsed as Record<string, unknown>;
    return Object.entries(record).map(([column, value]) => ({
      column,
      operator: "=",
      value,
    }));
  }
  return parsed;
};

