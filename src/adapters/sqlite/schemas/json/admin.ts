import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { coerceAnalyzeSampleSize } from "./admin-collection-coercers.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNumberReg,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  optionalDirectJsonConditions,
  optionalDirectJsonString,
  sharedDirectJsonTableAndColumnRegistrationFields,
} from "./core.js";
import {
  OptionalDirectJsonWhereReg,
  OptionalDirectStorageSampleSizeReg,
  sampleSizePostNumberSchema,
  sharedJsonbConvertPostBaseFields,
} from "./jsonb-storage.js";
import {
  JSON_SECURITY_SCAN_ALIAS_GROUPS,
  prepareJsonSecurityScanForShift,
  preprocessJsonSecurityScanDirectInput,
  preprocessJsonSecurityScanInput,
} from "./normalize-security-preprocess.js";
import { preprocessValidateJsonDirectInput } from "./validate-extract-direct-preprocess.js";
import {
  VALIDATE_JSON_ALIAS_GROUPS,
  preprocessValidateJsonInput,
} from "./validate-extract-preprocess.js";

// AnalyzeJsonSchemaSchema and CreateJsonCollectionSchema are defined in ./admin-collection.js
export {
  ANALYZE_SCHEMA_ALIAS_GROUPS,
  AnalyzeJsonSchemaCodeModeValidationSchema,
  AnalyzeJsonSchemaDirectPostPreprocessSchema,
  AnalyzeJsonSchemaPostPreprocessSchema,
  AnalyzeJsonSchemaSchema,
  AnalyzeJsonSchemaValidationSchema,
  CREATE_COLLECTION_ALIAS_GROUPS,
  CreateJsonCollectionCodeModeValidationSchema,
  CreateJsonCollectionDirectPostPreprocessSchema,
  CreateJsonCollectionPostPreprocessSchema,
  CreateJsonCollectionSchema,
  CreateJsonCollectionValidationSchema,
  INVALID_JSON_CORE_INPUT,
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  coerceCreateCollectionIndexes,
  preprocessAnalyzeJsonSchemaDirectInput,
  preprocessAnalyzeJsonSchemaInput,
  preprocessCreateJsonCollectionDirectInput,
  preprocessCreateJsonCollectionInput,
  type AnalyzeJsonSchemaInput,
  type CreateJsonCollectionInput,
} from "./admin-collection.js";

export interface JsonPropertySchemaType {
  type: string;
  nullable: boolean;
  count: number;
  itemType?: string | undefined;
  properties?: Record<string, JsonPropertySchemaType> | undefined;
}

const JsonPropertySchemaSchema: z.ZodType<JsonPropertySchemaType> = z.lazy(() => z.object({
  type: z.string(),
  nullable: z.boolean(),
  count: z.number(),
  itemType: z.string().optional(),
  properties: z.record(z.string(), JsonPropertySchemaSchema).optional(),
}));
export const JsonValidatePathOutputSchema = z
  .object({
    success: z.boolean(),
    valid: z.boolean().optional(),
    normalized: z.string().optional(),
    path: z.string().optional(),
    issues: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const AnalyzeJsonSchemaOutputSchema = z
  .object({
    success: z.boolean(),
    schema: z
      .object({
        type: z.string(),
        itemType: z.string().optional(),
        properties: z.record(z.string(), JsonPropertySchemaSchema),
        sampleSize: z.number(),
        nullCount: z.number(),
        errorCount: z.number(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const CreateJsonCollectionOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.array(z.string()).optional(),
    indexCount: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonValidOutputSchema = z
  .object({
    success: z.boolean(),
    valid: z.boolean().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonStorageInfoOutputSchema = z
  .object({
    success: z.boolean(),
    jsonbSupported: z.boolean().optional(),
    sampleSize: z.number().optional(),
    formats: z
      .object({
        text: z.number(),
        jsonb: z.number(),
        null: z.number(),
        unknown: z.number(),
        invalid: z.number(),
      })
      .optional(),
    recommendation: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonSecurityScanOutputSchema = z
  .object({
    success: z.boolean(),
    scannedRows: z.number().optional().describe("Number of rows scanned"),
    issues: z
      .array(
        z.object({
          type: z
            .string()
            .describe(
              "Issue type: sensitive_key | sql_injection_pattern | xss_pattern | cmd_injection_pattern",
            ),
          key: z.string().optional().describe("Affected JSON key"),
          count: z.number().optional().describe("Occurrence count"),
        }),
      )
      .optional()
      .describe("Security issues found"),
    riskLevel: z
      .enum(["low", "medium", "high"])
      .optional()
      .describe("Overall risk level"),
  })
  .extend(ErrorFieldsMixin.shape);

// JsonValidatePathSchema, validation schemas, and JsonValidatePathInput are defined in ./validate-merge.js
export {
  preprocessJsonValidatePathDirectInput,
  preprocessJsonValidatePathInput,
} from "./validate-merge-preprocess.js";
export {
  JsonValidatePathSchema,
  JsonValidatePathPostPreprocessSchema,
  JsonValidatePathValidationSchema,
  JsonValidatePathCodeModeValidationSchema,
  type JsonValidatePathInput,
} from "./validate-merge.js";

export {
  VALIDATE_JSON_ALIAS_GROUPS,
  preprocessValidateJsonDirectInput,
  preprocessValidateJsonInput,
};

const validateJsonAliasFields = {
  data: z.unknown().optional().describe("Alias for json: JSON input to validate"),
  value: z.unknown().optional().describe("Alias for json: JSON value to validate"),
  text: z.unknown().optional().describe("Alias for json: JSON text string to validate"),
  str: z.unknown().optional().describe("Alias for json: JSON string to validate"),
  input: z.unknown().optional().describe("Alias for json: JSON input to validate"),
  doc: z.unknown().optional().describe("Alias for json: JSON document to validate"),
  document: z.unknown().optional().describe("Alias for json: JSON document to validate"),
};

/**
 * Pure `.strict()` ZodObject registration schema for `sqlite_json_valid`.
 * Accepts optional canonical `json` and its aliases so `{}` reaches the
 * handler for structured domain validation while rejecting unknown keys.
 */
export const ValidateJsonSchema = z
  .object({
    json: z
      .unknown()
      .optional()
      .describe("JSON string, object, or buffer to validate"),
    ...validateJsonAliasFields,
  })
  .strict();

export const ValidateJsonPostPreprocessSchema = z
  .object({
    json: z.unknown().refine((val) => val !== undefined, {
      message: "Missing required parameter: json",
    }),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_json_valid`. */
export const ValidateJsonValidationSchema = buildValidatedPreprocessSchema(
  preprocessValidateJsonDirectInput,
  INVALID_JSON_CORE_INPUT,
  ValidateJsonPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_valid`. */
export const ValidateJsonCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessValidateJsonInput(val, true),
    INVALID_JSON_CORE_INPUT,
    ValidateJsonPostPreprocessSchema,
  );

export {
  JSON_SECURITY_SCAN_ALIAS_GROUPS,
  prepareJsonSecurityScanForShift,
  preprocessJsonSecurityScanDirectInput,
  preprocessJsonSecurityScanInput,
};

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_security_scan`.
 * Exposes all documented aliases and descriptions with zero top-level
 * preprocessors, zero `.default(...)` injectors, and zero `null` schema types.
 */
export const JsonSecurityScanSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    sampleSize: OptionalDirectStorageSampleSizeReg.describe(
      "Number of rows to sample (default: 100, min: 1, max: 10000)",
    ),
    sample: OptionalDirectStorageSampleSizeReg.describe("Alias for sampleSize"),
    sample_size: OptionalDirectStorageSampleSizeReg.describe(
      "Alias for sampleSize",
    ),
    limit: OptionalDirectStorageSampleSizeReg.describe("Alias for sampleSize"),
    maxRows: OptionalDirectStorageSampleSizeReg.describe("Alias for sampleSize"),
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
      "Optional WHERE conditions (condition objects or equality map)",
    ),
    condition: optionalDirectJsonConditions.describe("Alias for conditions"),
    filter: optionalDirectJsonConditions.describe("Alias for conditions"),
    whereClause: optionalDirectJsonString.describe(
      "Optional SQL WHERE clause (deprecated; prefer conditions)",
    ),
    where: OptionalDirectJsonWhereReg.describe(
      "Alias for whereClause or conditions",
    ),
    where_clause: optionalDirectJsonString.describe("Alias for whereClause"),
  })
  .strict();

const sharedJsonSecurityScanPostBaseFields = {
  ...sharedJsonbConvertPostBaseFields,
  column: sharedJsonbConvertPostBaseFields.column.describe(
    "JSON column to scan for security issues",
  ),
};

/** Direct MCP post-preprocess validation schema for `sqlite_json_security_scan`. */
export const JsonSecurityScanDirectPostPreprocessSchema = z
  .object({
    ...sharedJsonSecurityScanPostBaseFields,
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

/** Code Mode post-preprocess validation schema for `sqlite_json_security_scan`. */
export const JsonSecurityScanPostPreprocessSchema = z
  .object({
    ...sharedJsonSecurityScanPostBaseFields,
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

/** Direct MCP handler-side validation schema for `sqlite_json_security_scan`. */
export const JsonSecurityScanValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonSecurityScanDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonSecurityScanDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_security_scan`. */
export const JsonSecurityScanCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonSecurityScanInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonSecurityScanPostPreprocessSchema,
  );

// JsonValidatePathInput is re-exported above from ./validate-merge.js

export type ValidateJsonInput = z.infer<typeof ValidateJsonValidationSchema>;

export type JsonSecurityScanInput = z.infer<
  typeof JsonSecurityScanDirectPostPreprocessSchema
>;

export {
  JSON_STORAGE_INFO_ALIAS_GROUPS,
  JSON_STORAGE_SAMPLE_SIZE_ALIASES,
  prepareJsonStorageInfoForShift,
  preprocessJsonStorageInfoDirectInput,
  preprocessJsonStorageInfoInput,
} from "./jsonb-storage-preprocess.js";
export {
  JsonStorageInfoCodeModeValidationSchema,
  JsonStorageInfoDirectPostPreprocessSchema,
  JsonStorageInfoPostPreprocessSchema,
  JsonStorageInfoSchema,
  JsonStorageInfoValidationSchema,
  type JsonStorageInfoInput,
} from "./jsonb-storage.js";
