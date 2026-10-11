import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

/**
 * View entry for list_views
 */
const ViewEntrySchema = z.object({
  name: z.string(),
  sql: z.string().nullable(),
});

/**
 * sqlite_list_views output
 */
export const ListViewsOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    views: z.array(ViewEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  return val;
};

export const CreateViewSchema = z.object({
  viewName: z.string().describe("Name of the view"),
  selectQuery: z.string().describe("SELECT query for view definition"),
  replace: z.preprocess(coerceBoolean, z.boolean().optional().default(false)).describe("Whether to replace the view if it already exists"),
  ifNotExists: z.preprocess(coerceBoolean, z.boolean().optional().default(false)).describe("Whether to use IF NOT EXISTS when creating the view"),
  temporary: z.preprocess(coerceBoolean, z.boolean().optional().default(false)).describe("Whether to create a temporary view"),
});

export const ListViewsSchema = z.object({
  pattern: z
    .string()
    .optional()
    .describe("Optional LIKE pattern to filter views"),
  excludeSystemViews: z.preprocess(
    coerceBoolean,
    z.boolean()
      .optional()
      .default(true)
      .describe(
        "Exclude SpatiaLite and SQLite system views (default: true). Set to false to include all views.",
      ),
  ),
  limit: z.preprocess(
    (val) => {
      if (typeof val === "string" && val.trim() !== "") {
        const num = Number(val);
        if (!isNaN(num)) return num;
      }
      return val;
    },
    z.number().int().min(1).max(1000).optional().default(100).describe("Maximum number of views to return")
  ),
  offset: z.preprocess(
    (val) => {
      if (typeof val === "string" && val.trim() !== "") {
        const num = Number(val);
        if (!isNaN(num)) return num;
      }
      return val;
    },
    z.number().int().min(0).optional().default(0).describe("Offset for pagination")
  ),
});

export const DropViewSchema = z.object({
  viewName: z.string().describe("Name of the view to drop"),
  ifExists: z.preprocess(coerceBoolean, z.boolean().optional().default(false)).describe("Whether to use IF EXISTS to silently ignore missing views"),
});

export type CreateViewInput = z.infer<typeof CreateViewSchema>;
export type ListViewsInput = z.infer<typeof ListViewsSchema>;
export type DropViewInput = z.infer<typeof DropViewSchema>;
