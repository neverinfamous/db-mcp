import { WhereConditionSchema } from "../where.js";
import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};
export const JsonInsertOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
    lastInsertRowid: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonUpdateOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonSelectOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonQueryOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonInsertSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  data: z.unknown().describe("JSON data to insert as a new row"),
  otherColumns: z.record(z.string(), z.unknown()).optional().describe("Values for other columns in the table"),
});

export const JsonUpdateSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().describe("JSON path (e.g., $.key.subkey)"),
  value: z.unknown().describe("New value"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Optional SQL WHERE clause for complex conditions (e.g. using json_extract)"),
  expectedVersion: z.preprocess(
    (val: unknown): unknown => {
      if (typeof val === "string") {
        if (val.trim() === "") return undefined;
        const num = Number(val);
        return isNaN(num) ? val : num;
      }
      return val;
    },
    z.number().optional().describe("Expected version for optimistic concurrency control"),
  ),
});

export const JsonSelectSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  paths: z.array(z.string()).max(100).optional().describe("JSON paths to extract"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Optional SQL WHERE clause for complex conditions (e.g. using json_extract)"),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().default(0),
  ),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
});

export const JsonQuerySchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  filterPaths: z
    .union([
      z.string().transform((val, ctx) => {
        try {
          const parsed = JSON.parse(val) as unknown;
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            ctx.addIssue({ code: "custom", message: "filterPaths string must parse to a JSON object" });
            return z.NEVER;
          }
          return parsed as Record<string, unknown>;
        } catch {
          ctx.addIssue({ code: "custom", message: "Invalid JSON string for filterPaths" });
          return z.NEVER;
        }
      }),
      z.record(z.string(), z.unknown()),
    ])
    .optional()
    .describe("Path-value filters"),
  selectPaths: z.array(z.string()).max(100).optional().describe("Paths to select"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions to combine with filterPaths"),
  whereClause: z
    .string()
    .optional()
    .describe("Optional SQL WHERE clause for complex conditions (e.g. using json_extract)"),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().default(0),
  ),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
});

export type JsonInsertInput = z.infer<typeof JsonInsertSchema>;

export type JsonUpdateInput = z.infer<typeof JsonUpdateSchema>;

export type JsonSelectInput = z.infer<typeof JsonSelectSchema>;

export type JsonQueryInput = z.infer<typeof JsonQuerySchema>;

