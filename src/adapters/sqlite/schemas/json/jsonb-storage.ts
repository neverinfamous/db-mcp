/**
 * Dual-Schema Registration & Validation Contracts for
 * `sqlite_jsonb_convert` and `sqlite_json_storage_info`.
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { coerceAnalyzeSampleSize } from "./admin-collection-coercers.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import {
  coerceJsonbConditionsReg,
  coerceJsonbExpectedVersion,
  coerceJsonbWhereReg,
  preprocessJsonStorageInfoInput,
  preprocessJsonbConvertInput,
} from "./jsonb-storage-preprocess.js";

export const OptionalJsonbConditionsReg = z.preprocess(
  coerceJsonbConditionsReg,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

export const OptionalJsonbWhereReg = z.preprocess(
  coerceJsonbWhereReg,
  z.union([z.string(), z.array(WhereConditionSchema)]).optional(),
);

export const OptionalJsonbExpectedVersionReg = z.preprocess(
  coerceJsonbExpectedVersion,
  z.number().optional(),
);

export const OptionalStorageSampleSizeReg = z.preprocess(
  coerceAnalyzeSampleSize,
  z.number().optional(),
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_jsonb_convert`.
 * Exposes all documented aliases and descriptions with zero top-level
 * preprocessors, zero `.default(...)` injectors, and zero `null` schema types.
 */
export const JsonbConvertSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    conditions: OptionalJsonbConditionsReg.describe("Optional WHERE conditions"),
    condition: OptionalJsonbConditionsReg.describe("Alias for conditions"),
    filter: OptionalJsonbConditionsReg.describe("Alias for conditions"),
    whereClause: OptionalJsonbWhereReg.describe(
      "Deprecated: Use conditions instead",
    ),
    where: OptionalJsonbWhereReg.describe("Alias for whereClause"),
    where_clause: OptionalJsonbWhereReg.describe("Alias for whereClause"),
    expectedVersion: OptionalJsonbExpectedVersionReg.describe(
      "Expected version for optimistic concurrency control",
    ),
    expected_version: OptionalJsonbExpectedVersionReg.describe(
      "Alias for expectedVersion",
    ),
    version: OptionalJsonbExpectedVersionReg.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict();

/** Post-preprocess handler validation schema for `sqlite_jsonb_convert`. */
export const JsonbConvertPostPreprocessSchema = z
  .object({
    table: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Table name is required"
            : "Table name must be a string",
      })
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: z.string().optional().describe("Optional database schema"),
    column: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Column name is required"
            : "Column name must be a string",
      })
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column to convert"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
    expectedVersion: z
      .preprocess(
        coerceJsonbExpectedVersion,
        z
          .number({
            error: () => "expectedVersion must be an integer",
          })
          .int({ message: "Must be an integer" })
          .min(1, { message: "expectedVersion must be at least 1" })
          .refine(
            (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
            {
              message:
                "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
            },
          )
          .optional(),
      )
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Full handler validation pipeline for `sqlite_jsonb_convert`. */
export const JsonbConvertValidationSchema = z.preprocess(
  (val) => preprocessJsonbConvertInput(val, false),
  JsonbConvertPostPreprocessSchema,
);

export type JsonbConvertInput = z.infer<typeof JsonbConvertPostPreprocessSchema>;

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_storage_info`.
 * Exposes all documented aliases and descriptions with zero top-level
 * preprocessors, zero `.default(...)` injectors, and zero `null` schema types.
 */
export const JsonStorageInfoSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    sampleSize: OptionalStorageSampleSizeReg.describe(
      "Number of rows to sample (1-10000, default: 100)",
    ),
    sample: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    sample_size: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    limit: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    maxRows: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    max_rows: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    maxResults: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    max_results: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    topK: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    top_k: OptionalStorageSampleSizeReg.describe("Alias for sampleSize"),
    conditions: OptionalJsonbConditionsReg.describe("Optional WHERE conditions"),
    condition: OptionalJsonbConditionsReg.describe("Alias for conditions"),
    filter: OptionalJsonbConditionsReg.describe("Alias for conditions"),
    whereClause: OptionalJsonbWhereReg.describe(
      "Deprecated: Use conditions instead",
    ),
    where: OptionalJsonbWhereReg.describe("Alias for whereClause"),
    where_clause: OptionalJsonbWhereReg.describe("Alias for whereClause"),
  })
  .strict();

/** Post-preprocess handler validation schema for `sqlite_json_storage_info`. */
export const JsonStorageInfoPostPreprocessSchema = z
  .object({
    table: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Table name is required"
            : "Table name must be a string",
      })
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: z.string().optional().describe("Optional database schema"),
    column: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Column name is required"
            : "Column name must be a string",
      })
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column to analyze"),
    sampleSize: z
      .preprocess(
        coerceAnalyzeSampleSize,
        z
          .number({ error: () => "sampleSize must be an integer" })
          .int("sampleSize must be an integer")
          .min(1, "sampleSize must be at least 1")
          .max(10000, "sampleSize must be at most 10000")
          .optional()
          .default(100),
      )
      .describe("Number of rows to sample"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  })
  .strict();

/** Full handler validation pipeline for `sqlite_json_storage_info`. */
export const JsonStorageInfoValidationSchema = z.preprocess(
  (val) => preprocessJsonStorageInfoInput(val, false),
  JsonStorageInfoPostPreprocessSchema,
);

export type JsonStorageInfoInput = z.infer<
  typeof JsonStorageInfoPostPreprocessSchema
>;
