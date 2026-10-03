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
