/**
 * Dual-Schema Registration & Validation Contracts for
 * `sqlite_jsonb_convert` and `sqlite_json_storage_info`.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceAnalyzeSampleSize,
  withoutSymbolSentinel,
} from "./admin-collection-coercers.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNumberReg,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  optionalDirectJsonConditions,
  optionalDirectJsonExpectedVersion,
  optionalDirectJsonString,
  sharedDirectJsonTableAndColumnRegistrationFields,
} from "./core.js";
import {
  coerceJsonbConditionsReg,
  coerceJsonbExpectedVersion,
  coerceJsonbWhereReg,
  preprocessJsonStorageInfoDirectInput,
  preprocessJsonStorageInfoInput,
  preprocessJsonbConvertDirectInput,
  preprocessJsonbConvertInput,
} from "./jsonb-storage-preprocess.js";

export const OptionalJsonbConditionsReg = z.preprocess(
  withoutSymbolSentinel(coerceJsonbConditionsReg),
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

export const OptionalJsonbWhereReg = z.preprocess(
  withoutSymbolSentinel(coerceJsonbWhereReg),
  z.union([z.string(), z.array(WhereConditionSchema)]).optional(),
);

export const OptionalJsonbExpectedVersionReg = z.preprocess(
  withoutSymbolSentinel(coerceJsonbExpectedVersion),
  z.number().optional(),
);

export const OptionalStorageSampleSizeReg = z.preprocess(
  withoutSymbolSentinel(coerceAnalyzeSampleSize),
  z.number().optional(),
);

const coerceDirectJsonWhereReg = (val: unknown): unknown =>
  val === null || val === undefined
    ? undefined
    : typeof val === "string"
      ? val
      : coerceDirectJsonConditionsReg(val);

export const OptionalDirectJsonWhereReg = z.preprocess(
  coerceDirectJsonWhereReg,
  z.union([z.string(), z.array(WhereConditionSchema)]).optional(),
);

export const OptionalDirectStorageSampleSizeReg = z.preprocess(
  directJsonNumberReg,
  z.number().optional(),
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_jsonb_convert`.
 * Exposes all documented aliases and descriptions with zero top-level
 * preprocessors, zero `.default(...)` injectors, and zero `null` schema types.
 */
export const JsonbConvertSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    conditions: optionalDirectJsonConditions.describe(
      "Optional WHERE conditions",
    ),
    condition: optionalDirectJsonConditions.describe("Alias for conditions"),
    filter: optionalDirectJsonConditions.describe("Alias for conditions"),
    whereClause: optionalDirectJsonString.describe(
      "Deprecated: Use conditions instead",
    ),
    where: OptionalDirectJsonWhereReg.describe(
      "Alias for whereClause or conditions",
    ),
    where_clause: optionalDirectJsonString.describe("Alias for whereClause"),
    expectedVersion: optionalDirectJsonExpectedVersion.describe(
      "Expected version for optimistic concurrency control",
    ),
    expected_version: optionalDirectJsonExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
    version: optionalDirectJsonExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict();

export const sharedJsonbConvertPostBaseFields = {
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
  schema: z
    .string()
    .min(1, "Schema name cannot be empty")
    .refine((s) => s.trim().length > 0, {
      message: "Schema name cannot be empty",
    })
    .optional()
    .describe("Optional database schema"),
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
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional()
    .describe("Deprecated: Use conditions instead"),
};

export const expectedVersionPostNumberSchema = z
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
  .optional();

/** Direct MCP post-preprocess validation schema for `sqlite_jsonb_convert`. */
export const JsonbConvertDirectPostPreprocessSchema = z
  .object({
    ...sharedJsonbConvertPostBaseFields,
    conditions: z
      .preprocess(
        coerceDirectJsonConditionsReg,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    expectedVersion: z
      .preprocess(directJsonNumberReg, expectedVersionPostNumberSchema)
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Code Mode post-preprocess handler validation schema for `sqlite_jsonb_convert`. */
export const JsonbConvertPostPreprocessSchema = z
  .object({
    ...sharedJsonbConvertPostBaseFields,
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    expectedVersion: z
      .preprocess(coerceJsonbExpectedVersion, expectedVersionPostNumberSchema)
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Direct MCP handler validation pipeline for `sqlite_jsonb_convert`. */
export const JsonbConvertValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonbConvertDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonbConvertDirectPostPreprocessSchema,
);

/** Code Mode handler validation pipeline for `sqlite_jsonb_convert`. */
export const JsonbConvertCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonbConvertInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonbConvertPostPreprocessSchema,
  );

export type JsonbConvertInput = z.infer<
  typeof JsonbConvertDirectPostPreprocessSchema
>;

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_storage_info`.
 * Exposes all documented aliases and descriptions with zero top-level
 * preprocessors, zero `.default(...)` injectors, and zero `null` schema types.
 */
export const JsonStorageInfoSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    sampleSize: OptionalDirectStorageSampleSizeReg.describe(
      "Number of rows to sample (1-10000, default: 100)",
    ),
    sample: OptionalDirectStorageSampleSizeReg.describe("Alias for sampleSize"),
    sample_size: OptionalDirectStorageSampleSizeReg.describe(
      "Alias for sampleSize",
    ),
    limit: OptionalDirectStorageSampleSizeReg.describe("Alias for sampleSize"),
    maxRows: OptionalDirectStorageSampleSizeReg.describe(
      "Alias for sampleSize",
    ),
    max_rows: OptionalDirectStorageSampleSizeReg.describe(
      "Alias for sampleSize",
    ),
    maxResults: OptionalDirectStorageSampleSizeReg.describe(
      "Alias for sampleSize",
    ),
    max_results: OptionalDirectStorageSampleSizeReg.describe(
      "Alias for sampleSize",
    ),
    topK: OptionalDirectStorageSampleSizeReg.describe("Alias for sampleSize"),
    top_k: OptionalDirectStorageSampleSizeReg.describe("Alias for sampleSize"),
    conditions: optionalDirectJsonConditions.describe(
      "Optional WHERE conditions",
    ),
    condition: optionalDirectJsonConditions.describe("Alias for conditions"),
    filter: optionalDirectJsonConditions.describe("Alias for conditions"),
    whereClause: optionalDirectJsonString.describe(
      "Deprecated: Use conditions instead",
    ),
    where: OptionalDirectJsonWhereReg.describe(
      "Alias for whereClause or conditions",
    ),
    where_clause: optionalDirectJsonString.describe("Alias for whereClause"),
  })
  .strict();

const sharedJsonStorageInfoPostBaseFields = {
  table: sharedJsonbConvertPostBaseFields.table,
  schema: sharedJsonbConvertPostBaseFields.schema,
  column: sharedJsonbConvertPostBaseFields.column
    .describe("JSON column to analyze"),
  whereClause: sharedJsonbConvertPostBaseFields.whereClause,
};

export const sampleSizePostNumberSchema = z
  .number({ error: () => "sampleSize must be an integer" })
  .int("sampleSize must be an integer")
  .min(1, "sampleSize must be at least 1")
  .max(10000, "sampleSize must be at most 10000")
  .optional()
  .default(100);

/** Direct MCP post-preprocess validation schema for `sqlite_json_storage_info`. */
export const JsonStorageInfoDirectPostPreprocessSchema = z
  .object({
    ...sharedJsonStorageInfoPostBaseFields,
    sampleSize: z
      .preprocess(directJsonNumberReg, sampleSizePostNumberSchema)
      .describe("Number of rows to sample"),
    conditions: z
      .preprocess(
        coerceDirectJsonConditionsReg,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

/** Code Mode post-preprocess handler validation schema for `sqlite_json_storage_info`. */
export const JsonStorageInfoPostPreprocessSchema = z
  .object({
    ...sharedJsonStorageInfoPostBaseFields,
    sampleSize: z
      .preprocess(coerceAnalyzeSampleSize, sampleSizePostNumberSchema)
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
  })
  .strict();

/** Direct MCP handler validation pipeline for `sqlite_json_storage_info`. */
export const JsonStorageInfoValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonStorageInfoDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonStorageInfoDirectPostPreprocessSchema,
);

/** Code Mode handler validation pipeline for `sqlite_json_storage_info`. */
export const JsonStorageInfoCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonStorageInfoInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonStorageInfoPostPreprocessSchema,
  );

export type JsonStorageInfoInput = z.infer<
  typeof JsonStorageInfoDirectPostPreprocessSchema
>;
