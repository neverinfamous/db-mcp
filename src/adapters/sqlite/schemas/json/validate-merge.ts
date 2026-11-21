/**
 * JSON Validate-Path & Merge Dual Schemas (MCP Registration + Handler Validation)
 *
 * Implements pure top-level `.strict()` `ZodObject` registration schemas
 * (`JsonValidatePathSchema`, `JsonMergeSchema`) without top-level preprocessors,
 * `.transform()`, `.default()`, or `"type": "null"` JSON Schema properties,
 * paired with `*ValidationSchema` pipelines for handler enforcement.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  optionalDirectJsonConditions,
  optionalDirectJsonExpectedVersion,
  optionalDirectJsonString,
  sharedDirectJsonTableAndColumnRegistrationFields,
} from "./core.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
} from "./core-direct-guards.js";
import {
  INVALID_JSON_CORE_INPUT,
  coerceOptionalJsonExpectedVersion,
} from "./core-preprocess.js";
import { expectedVersionPostNumberSchema } from "./jsonb-storage.js";
import {
  coerceDirectRegMergeData,
  preprocessJsonMergeDirectInput,
  preprocessJsonValidatePathDirectInput,
} from "./validate-merge-direct-preprocess.js";
import {
  coerceOptionalJsonMergeBoolean,
  preprocessJsonMergeInput,
  preprocessJsonValidatePathInput,
} from "./validate-merge-preprocess.js";

const OptionalDirectJsonMergeDataReg = z.preprocess(
  coerceDirectRegMergeData,
  z.union([z.record(z.string(), z.unknown()), z.string()]).optional(),
);

const OptionalDirectJsonMergeDeepReg = z.preprocess(
  directJsonNullToUndefined,
  z.boolean().optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_validate_path`.
 * Pure top-level `.strict()` `ZodObject` with optional fields, full alias
 * coverage, and no `.default()`, `.transform()`, or Symbol emissions.
 */
export const JsonValidatePathSchema = z
  .object({
    path: optionalDirectJsonString.describe(
      "JSON path to validate (must start with $)",
    ),
    jsonPath: optionalDirectJsonString.describe("Alias for path"),
    json_path: optionalDirectJsonString.describe("Alias for path"),
    paths: optionalDirectJsonString.describe("Alias for path"),
    selectPath: optionalDirectJsonString.describe("Alias for path"),
    select_path: optionalDirectJsonString.describe("Alias for path"),
    targetPath: optionalDirectJsonString.describe("Alias for path"),
    target_path: optionalDirectJsonString.describe("Alias for path"),
    objectPath: optionalDirectJsonString.describe("Alias for path"),
    object_path: optionalDirectJsonString.describe("Alias for path"),
    arrayPath: optionalDirectJsonString.describe("Alias for path"),
    array_path: optionalDirectJsonString.describe("Alias for path"),
    expr: optionalDirectJsonString.describe("Alias for path"),
    expression: optionalDirectJsonString.describe("Alias for path"),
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

/** Direct MCP handler validation pipeline for `sqlite_json_validate_path`. */
export const JsonValidatePathValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonValidatePathDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonValidatePathPostPreprocessSchema,
);

/** Code Mode handler validation pipeline for `sqlite_json_validate_path`. */
export const JsonValidatePathCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonValidatePathInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonValidatePathPostPreprocessSchema,
  );

export type JsonValidatePathInput = z.infer<
  typeof JsonValidatePathPostPreprocessSchema
>;

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_merge`.
 * Pure top-level `.strict()` `ZodObject` with optional fields, complete alias
 * exposure, zero `.default()` injectors, zero `null` union types, and zero Symbol leaks.
 */
export const JsonMergeSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    mergeData: OptionalDirectJsonMergeDataReg.describe(
      "JSON object to merge into the target column",
    ),
    merge_data: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    data: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    patch: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    value: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    values: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    object: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    json: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    doc: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    document: OptionalDirectJsonMergeDataReg.describe("Alias for mergeData"),
    conditions: optionalDirectJsonConditions.describe(
      "Optional WHERE conditions",
    ),
    condition: z.unknown().optional().describe("Alias for conditions"),
    filter: z.unknown().optional().describe("Alias for conditions"),
    whereClause: optionalDirectJsonString.describe(
      "Deprecated: Use conditions instead",
    ),
    where_clause: optionalDirectJsonString.describe("Alias for whereClause"),
    where: z
      .unknown()
      .optional()
      .describe("Alias for whereClause or conditions"),
    deep: OptionalDirectJsonMergeDeepReg.describe(
      "If true, use RFC 7396 deep merge (json_patch) instead of shallow merge (json_set); defaults to false",
    ),
    deepMerge: OptionalDirectJsonMergeDeepReg.describe("Alias for deep"),
    deep_merge: OptionalDirectJsonMergeDeepReg.describe("Alias for deep"),
    recursive: OptionalDirectJsonMergeDeepReg.describe("Alias for deep"),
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

const sharedJsonMergePostBaseFields = {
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
    .describe("JSON column name"),
  mergeData: z
    .record(z.string(), z.unknown(), {
      error: (issue) =>
        issue.input === undefined
          ? "mergeData is required"
          : "mergeData must be a JSON object",
    })
    .describe("JSON object to merge"),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional()
    .describe("Deprecated: Use conditions instead"),
};

/** Direct MCP post-preprocess handler validation schema for `sqlite_json_merge`. */
export const JsonMergeDirectPostPreprocessSchema = z
  .object({
    ...sharedJsonMergePostBaseFields,
    conditions: z
      .preprocess(
        coerceDirectJsonConditionsReg,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    deep: z
      .preprocess(
        directJsonNullToUndefined,
        z
          .boolean({ error: () => "deep must be a boolean" })
          .optional()
          .default(false),
      )
      .describe("Deep merge"),
    expectedVersion: z
      .preprocess(directJsonNumberReg, expectedVersionPostNumberSchema)
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Code Mode post-preprocess handler validation schema for `sqlite_json_merge`. */
export const JsonMergePostPreprocessSchema = z
  .object({
    ...sharedJsonMergePostBaseFields,
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    deep: z
      .preprocess(
        coerceOptionalJsonMergeBoolean,
        z.boolean().optional().default(false),
      )
      .describe("Deep merge"),
    expectedVersion: z
      .preprocess(
        coerceOptionalJsonExpectedVersion,
        expectedVersionPostNumberSchema,
      )
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Direct MCP handler validation pipeline for `sqlite_json_merge`. */
export const JsonMergeValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonMergeDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonMergeDirectPostPreprocessSchema,
);

/** Code Mode handler validation pipeline for `sqlite_json_merge`. */
export const JsonMergeCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessJsonMergeInput(val, true),
  INVALID_JSON_CORE_INPUT,
  JsonMergePostPreprocessSchema,
);

export type JsonMergeInput = z.infer<
  typeof JsonMergeDirectPostPreprocessSchema
>;
