import { z } from "zod";
import { ErrorFieldsMixin } from "./error-mixin.js";
import { isRecord } from "../../../utils/type-guards.js";

/**
 * sqlite_fts_create output
 */

const coerceEnumValues =
  (allowed: readonly string[]) =>
  (val: unknown): unknown =>
    typeof val === "string"
      ? allowed.includes(val.toLowerCase()) ? val.toLowerCase() : val
      : val;

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return val;
};

export const FtsCreateOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    tableName: z.string().optional(),
    triggersCreated: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Result item with rank/bm25 for FTS search
 */
const FtsResultSchema = z
  .object({
    rank: z.number().nullable().optional(),
    bm25: z.number().nullable().optional(),
  })
  .loose();

/**
 * sqlite_fts_search output
 */
export const FtsSearchOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(FtsResultSchema).optional(),
    nextCursor: z.string().optional(),
    facets: z.record(z.string(), z.number()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_fts_rebuild output
 */
export const FtsRebuildOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    tableName: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_fts_headline output
 */
export const FtsHeadlineOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z
      .array(
        z
          .object({
            headline: z.string().nullable().optional(),
            snippet: z.string().nullable().optional(),
            rank: z.number().nullable().optional(),
          })
          .loose(),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Input Schemas
// =============================================================================



const resolveFtsCreateAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const table = val["tableName"] ?? val["ftsTable"];
    const source = val["sourceTable"] ?? val["contentTable"];
    const tokenizer = val["tokenizer"] ?? val["tokenize"];
    const res: Record<string, unknown> = { ...val };
    if (table !== undefined && val["tableName"] === undefined) {
      res["tableName"] = table;
    }
    if (source !== undefined && val["sourceTable"] === undefined) {
      res["sourceTable"] = source;
    }
    if (tokenizer !== undefined && val["tokenizer"] === undefined) {
      res["tokenizer"] = tokenizer;
    }
    return res;
  }
  return val;
};

export const FtsCreateSchema = z.preprocess(
  resolveFtsCreateAliases,
  z.object({
    tableName: z.string().optional().describe("Name of the FTS table to create. Must provide either tableName or ftsTable."),
    ftsTable: z
      .string()
      .optional()
      .describe("Name of the FTS table to create (alias). Must provide either tableName or ftsTable."),
    sourceTable: z.string().optional().describe("Source table to index (optional for standalone FTS tables)"),
    columns: z.array(z.string()).min(1, "Must provide at least one column").describe("Columns to include in the index"),
    contentTable: z
      .string()
      .optional()
      .describe("Content table for external content FTS (alias for sourceTable)"),
    tokenizer: z.preprocess(
      coerceEnumValues(["unicode61", "ascii", "porter", "trigram"]),
      z.enum(["unicode61", "ascii", "porter", "trigram"]).optional().default("unicode61")
    ),
    tokenize: z.string().optional().describe("Alias for tokenizer"),
    prefix: z.preprocess(
      (val) => {
        if (typeof val === "number") return String(val);
        if (Array.isArray(val)) return val.join(" ");
        if (typeof val === "string") return val.replace(/,/g, " ").trim();
        return val;
      },
      z.string().optional().describe("Prefix indexing parameter (e.g. '2 3' or [2, 3])")
    ),
    detail: z.preprocess(
      coerceEnumValues(["full", "column", "none"]),
      z.enum(["full", "column", "none"]).optional().default("full").describe("FTS5 detail level: 'full', 'column', or 'none'")
    ),
    columnsize: z.preprocess(
      coerceNumber,
      z.union([z.literal(0), z.literal(1)]).optional().default(1).describe("Whether to record column sizes: 0 or 1")
    ),
    createTriggers: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Create triggers")
    ),
  }).refine(data => data.tableName || data.ftsTable, {
    message: "Must provide either tableName or ftsTable",
    path: []
  })
);
export type FtsCreateInput = z.infer<typeof FtsCreateSchema>;

const resolveTableAlias = (val: unknown): unknown => {
  if (isRecord(val)) {
    const table = val["table"] ?? val["tableName"] ?? val["ftsTable"];
    if (table !== undefined && val["table"] === undefined) {
      return { ...val, table };
    }
  }
  return val;
};

export const FtsSearchSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z.string().describe("FTS table name"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    query: z.string().min(1, "Query cannot be empty").max(1000, "Query is too long").describe("Full-text search query"),
    columns: z
      .array(z.string())
      .optional()
      .describe("Specific columns to search"),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
    highlight: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include highlighted snippets")
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Include full row data in results")
    ),
    cursor: z.string().optional().describe("Opaque cursor for pagination"),
    includeFacets: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Return match counts per column (distribution by matched column)",
        )
    ),
  }),
);
export type FtsSearchInput = z.infer<typeof FtsSearchSchema>;

export const FtsRebuildSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z.string().describe("FTS table name to rebuild"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
  }),
);
export type FtsRebuildInput = z.infer<typeof FtsRebuildSchema>;

export const FtsMatchInfoSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z.string().describe("FTS table name"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    query: z.string().min(1, "Query cannot be empty").max(1000, "Query is too long").describe("Full-text search query"),
    format: z.preprocess(
      coerceEnumValues(["bm25", "rank"]),
      z.enum(["bm25", "rank"]).optional().default("bm25")
    ),
    bm25Weights: z.array(z.number()).optional().describe("Optional weights for bm25 ranking algorithm, one per column in the FTS table"),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Include full row data in results")
    ),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
  }),
);
export type FtsMatchInfoInput = z.infer<typeof FtsMatchInfoSchema>;

export { FtsHeadlineSchema, type FtsHeadlineInput } from "./text/search.js";
