/**
 * JSON Validate-Path & Merge Dual Schemas (MCP Registration + Handler Validation)
 *
 * Implements pure top-level `.strict()` `ZodObject` registration schemas
 * (`JsonValidatePathSchema`, `JsonMergeSchema`) without top-level preprocessors,
 * `.transform()`, `.default()`, or `"type": "null"` JSON Schema properties,
 * paired with `*ValidationSchema` pipelines for handler enforcement.
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import {
  coerceOptionalJsonExpectedVersion,
  coerceOptionalJsonRegistrationConditions,
  coerceOptionalJsonRegistrationString,
} from "./core-preprocess.js";
import {
  coerceJsonMergeDataRegistration,
  coerceOptionalJsonMergeBoolean,
  preprocessJsonMergeInput,
  preprocessJsonValidatePathInput,
} from "./validate-merge-preprocess.js";

const OptionalValidatePathString = z.preprocess(
  coerceOptionalJsonRegistrationString,
  z.string().optional(),
);

const OptionalJsonMergeDataRegistration = z.preprocess(
  coerceJsonMergeDataRegistration,
  z.union([z.record(z.string(), z.unknown()), z.string()]).optional(),
);

const OptionalJsonMergeConditionsRegistration = z.preprocess(
  coerceOptionalJsonRegistrationConditions,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

const OptionalJsonMergeWhereRegistration = z.preprocess(
  coerceOptionalJsonRegistrationString,
  z.string().optional(),
);

const OptionalJsonMergeDeepRegistration = z.preprocess(
  coerceOptionalJsonMergeBoolean,
  z.boolean().optional(),
);

const OptionalJsonMergeExpectedVersionRegistration = z.preprocess(
  coerceOptionalJsonExpectedVersion,
  z
    .number()
    .int({ message: "Must be an integer" })
    .min(1, { message: "expectedVersion must be at least 1" })
    .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
      message:
        "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
    })
    .optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_validate_path`.
 * Pure top-level `.strict()` `ZodObject` with optional fields, full alias
 * coverage, and no `.default()` or `.transform()` at registration level.
 */
export const JsonValidatePathSchema = z
  .object({
    path: OptionalValidatePathString.describe(
      "JSON path to validate (must start with $)",
    ),
    jsonPath: OptionalValidatePathString.describe("Alias for path"),
    json_path: OptionalValidatePathString.describe("Alias for path"),
    paths: OptionalValidatePathString.describe("Alias for path"),
    selectPath: OptionalValidatePathString.describe("Alias for path"),
    select_path: OptionalValidatePathString.describe("Alias for path"),
    targetPath: OptionalValidatePathString.describe("Alias for path"),
    target_path: OptionalValidatePathString.describe("Alias for path"),
    objectPath: OptionalValidatePathString.describe("Alias for path"),
    object_path: OptionalValidatePathString.describe("Alias for path"),
    arrayPath: OptionalValidatePathString.describe("Alias for path"),
    array_path: OptionalValidatePathString.describe("Alias for path"),
    expr: OptionalValidatePathString.describe("Alias for path"),
    expression: OptionalValidatePathString.describe("Alias for path"),
  })
  .strict();

/** Post-preprocess handler validation schema for `sqlite_json_validate_path`. */
export const JsonValidatePathPostPreprocessSchema = z
  .object({
    path: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "JSON path is required (provide `path` or a supported path alias)"
            : "JSON path must be a string",
      })
      .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
      .describe("JSON path to validate"),
  })
  .strict();

/** Full handler validation pipeline for `sqlite_json_validate_path`. */
export const JsonValidatePathValidationSchema = z.preprocess(
  preprocessJsonValidatePathInput,
  JsonValidatePathPostPreprocessSchema,
);

export type JsonValidatePathInput = z.infer<
  typeof JsonValidatePathPostPreprocessSchema
>;

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_merge`.
 * Pure top-level `.strict()` `ZodObject` with optional fields, complete alias
 * exposure, and no `.default()` injectors or `null` union types.
 */
export const JsonMergeSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    mergeData: OptionalJsonMergeDataRegistration.describe(
      "JSON object to merge into the target column",
    ),
    merge_data: OptionalJsonMergeDataRegistration.describe(
      "Alias for mergeData",
    ),
    data: OptionalJsonMergeDataRegistration.describe("Alias for mergeData"),
    patch: OptionalJsonMergeDataRegistration.describe("Alias for mergeData"),
    value: OptionalJsonMergeDataRegistration.describe("Alias for mergeData"),
    values: OptionalJsonMergeDataRegistration.describe("Alias for mergeData"),
    object: OptionalJsonMergeDataRegistration.describe("Alias for mergeData"),
    json: OptionalJsonMergeDataRegistration.describe("Alias for mergeData"),
    doc: OptionalJsonMergeDataRegistration.describe("Alias for mergeData"),
    document: OptionalJsonMergeDataRegistration.describe("Alias for mergeData"),
    conditions: OptionalJsonMergeConditionsRegistration.describe(
      "Optional WHERE conditions",
    ),
    condition: z.unknown().optional().describe("Alias for conditions"),
    filter: z.unknown().optional().describe("Alias for conditions"),
    whereClause: OptionalJsonMergeWhereRegistration.describe(
      "Deprecated: Use conditions instead",
    ),
    where_clause: OptionalJsonMergeWhereRegistration.describe(
      "Alias for whereClause",
    ),
    where: z
      .unknown()
      .optional()
      .describe("Alias for whereClause or conditions"),
    deep: OptionalJsonMergeDeepRegistration.describe(
      "If true, use RFC 7396 deep merge (json_patch) instead of shallow merge (json_set); defaults to false",
    ),
    deepMerge: OptionalJsonMergeDeepRegistration.describe("Alias for deep"),
    deep_merge: OptionalJsonMergeDeepRegistration.describe("Alias for deep"),
    recursive: OptionalJsonMergeDeepRegistration.describe("Alias for deep"),
    expectedVersion: OptionalJsonMergeExpectedVersionRegistration.describe(
      "Expected version for optimistic concurrency control",
    ),
    expected_version: OptionalJsonMergeExpectedVersionRegistration.describe(
      "Alias for expectedVersion",
    ),
    version: OptionalJsonMergeExpectedVersionRegistration.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict();

/** Post-preprocess handler validation schema for `sqlite_json_merge`. */
export const JsonMergePostPreprocessSchema = z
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
      .describe("JSON column name"),
    mergeData: z
      .record(z.string(), z.unknown(), {
        error: (issue) =>
          issue.input === undefined
            ? "mergeData is required"
            : "mergeData must be a JSON object",
      })
      .describe("JSON object to merge"),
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
    deep: z
      .preprocess(
        coerceOptionalJsonMergeBoolean,
        z.boolean().optional().default(false),
      )
      .describe("Deep merge"),
    expectedVersion: z
      .preprocess(
        coerceOptionalJsonExpectedVersion,
        z
          .number()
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

/** Full handler validation pipeline for `sqlite_json_merge`. */
export const JsonMergeValidationSchema = z.preprocess(
  (val) => preprocessJsonMergeInput(val, false),
  JsonMergePostPreprocessSchema,
);

export type JsonMergeInput = z.infer<typeof JsonMergePostPreprocessSchema>;
