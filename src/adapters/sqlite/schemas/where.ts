import { z } from "zod";

export const WhereConditionSchema = z.object({
  column: z.string(),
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
  ]),
  value: z.unknown(),
  isExpression: z.boolean().optional().describe("If true, the column is treated as an expression (e.g., json_extract(...)) and is not quoted"),
});

export type WhereCondition = z.infer<typeof WhereConditionSchema>;
