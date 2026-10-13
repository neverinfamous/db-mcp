import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};
export const TextValidateOutputSchema = z
  .object({
    success: z.boolean(),
    totalRows: z.number().optional(),
    validCount: z.number().optional(),
    invalidCount: z.number().optional(),
    invalidRows: z
      .array(
        z.object({
          value: z.string().nullable(),
          rowid: z.union([z.number(), z.string()]).optional(),
        }),
      )
      .optional(),
    truncated: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextValidateSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to validate"),
  pattern: z
    .string()
    .describe(
      "Validation pattern: 'email', 'phone', 'url', 'uuid', 'ipv4', or 'custom'",
    ),
  customPattern: z
    .string()
    .max(200)
    .optional()
    .describe("Custom regex (required if pattern=custom)"),
  customFlags: z
    .string()
    .max(10)
    .regex(/^[gimsuy]*$/, { message: "Invalid flags. Only g, i, m, s, u, y are allowed." })
    .optional()
    .describe("Regex flags for custom pattern (e.g., 'i')"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().positive().max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Offset for pagination"),
  ),
  maxInvalid: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .nonnegative()
      .optional()
      .default(20)
      .describe(
        "Maximum number of invalid rows to return (default 20). Reduces payload size.",
      ),
  ),
});

export type TextValidateInput = z.infer<typeof TextValidateSchema>;

