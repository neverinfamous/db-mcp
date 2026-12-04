import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { coerceOptionalExpectedVersion } from "../core/upsert-and-batch-coercion.js";
import {
  optionalDirectJsonConditions,
  optionalDirectJsonExpectedVersion,
  optionalDirectJsonString,
  sharedDirectJsonTableAndColumnRegistrationFields,
} from "./core.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonArrayNullToUndefined,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  shieldSymbolArrayOrSelf,
  shieldSymbolInput,
} from "./admin-collection-direct-preprocess.js";
import {
  preprocessJsonArrayAppendDirectInput,
  preprocessJsonRemoveDirectInput,
  preprocessJsonSetDirectInput,
} from "./set-remove-direct-preprocess.js";
import {
  coerceRemovePathsValidation,
  preprocessJsonRemoveInput,
  preprocessJsonSetInput,
} from "./set-remove-preprocess.js";
import { preprocessJsonArrayAppendInput } from "./array-append-preprocess.js";
import { withoutSymbolSentinel } from "./admin-collection-coercers.js";

export const JsonExtractOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    values: z.array(z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const mutationOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonSetOutputSchema = mutationOutputSchema;

export const JsonRemoveOutputSchema = mutationOutputSchema;

export const JsonTypeOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    types: z.array(z.string().nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonArrayLengthOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    lengths: z.array(z.number().nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonKeysOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    keys: z.array(z.union([z.string(), z.number()]).nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const directExpectedVersionSchema = z
  .preprocess(
    shieldSymbolInput,
    z
      .number()
      .int({ message: "Must be an integer" })
      .min(1, { message: "expectedVersion must be at least 1" })
      .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
        message:
          "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
      }),
  )
  .optional();

const optionalSetRemoveExpectedVersion = z.preprocess(
  withoutSymbolSentinel(coerceOptionalExpectedVersion),
  directExpectedVersionSchema,
);

const SetItemRegistrationSchema = z
  .object({
    path: z.preprocess(shieldSymbolInput, z.string()).describe("JSON path to set (e.g., '$.key')"),
    value: z.unknown().describe("JSON value to set at this path"),
  })
  .strict();

const SetItemValidationSchema = z
  .object({
    path: z.preprocess(shieldSymbolInput, z.string().min(1, "Path is required in sets item")),
    value: z.unknown(),
  })
  .strict()
  .refine((item) => item.value !== undefined, {
    message: "Value is required in sets item",
    path: ["value"],
  });

const optionalDirectSetRegSets = z.preprocess(
  directJsonArrayNullToUndefined,
  z.array(SetItemRegistrationSchema).optional(),
);

const optionalDirectRemoveRegPaths = z.preprocess(
  directJsonArrayNullToUndefined,
  z.union([z.array(z.string()), z.string()]).optional(),
);

type MutationPathKey =
  | "path" | "jsonPath" | "json_path" | "targetPath" | "target_path"
  | "objectPath" | "object_path" | "arrayPath" | "array_path";

const buildMutationPathRegistrationFields = <T extends z.ZodType>(
  pathField: T,
): Record<MutationPathKey, T> => ({
  path: pathField.describe("JSON path (e.g., '$.key')"),
  jsonPath: pathField.describe("Alias for path"),
  json_path: pathField.describe("Alias for path"),
  targetPath: pathField.describe("Alias for path"),
  target_path: pathField.describe("Alias for path"),
  objectPath: pathField.describe("Alias for path"),
  object_path: pathField.describe("Alias for path"),
  arrayPath: pathField.describe("Alias for path"),
  array_path: pathField.describe("Alias for path"),
});

interface MutationWhereVersionRegFields<
  TCond extends z.ZodType,
  TWhere extends z.ZodType,
  TVer extends z.ZodType,
> {
  conditions: TCond; condition: z.ZodOptional<z.ZodUnknown>; filter: z.ZodOptional<z.ZodUnknown>;
  whereClause: TWhere; where_clause: TWhere; where: z.ZodOptional<z.ZodUnknown>;
  expectedVersion: TVer; expected_version: TVer; version: TVer;
}

const buildMutationWhereVersionRegistrationFields = <
  TCond extends z.ZodType,
  TWhere extends z.ZodType,
  TVer extends z.ZodType,
>(
  condField: TCond,
  whereField: TWhere,
  verField: TVer,
): MutationWhereVersionRegFields<TCond, TWhere, TVer> => ({
  conditions: condField.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: whereField.describe("Deprecated: Use conditions instead"),
  where_clause: whereField.describe("Alias for whereClause"),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
  expectedVersion: verField.describe("Expected version for optimistic concurrency control"),
  expected_version: verField.describe("Alias for expectedVersion"),
  version: verField.describe("Alias for expectedVersion"),
});

const sharedDirectMutationPathRegistrationFields =
  buildMutationPathRegistrationFields(optionalDirectJsonString);

const sharedDirectMutationWhereAndVersionRegistrationFields =
  buildMutationWhereVersionRegistrationFields(
    optionalDirectJsonConditions,
    optionalDirectJsonString,
    optionalDirectJsonExpectedVersion,
  );

const sharedMutationBaseFields = {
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
    .preprocess(
      shieldSymbolInput,
      z.string().refine((s) => s.trim().length > 0, {
        message: "Schema name cannot be empty",
      }),
    )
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
  whereClause: z
    .preprocess(
      shieldSymbolInput,
      z.string().refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      }),
    )
    .optional()
    .describe("Deprecated: Use conditions instead"),
};

const sharedMutationDirectPostPreprocessFields = {
  ...sharedMutationBaseFields,
  conditions: z
    .preprocess(
      coerceDirectJsonConditionsReg,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  expectedVersion: directExpectedVersionSchema.describe(
    "Expected version for optimistic concurrency control",
  ),
};

const sharedMutationPostPreprocessFields = {
  ...sharedMutationBaseFields,
  conditions: z
    .preprocess(
      withoutSymbolSentinel(normalizeConditions),
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  expectedVersion: optionalSetRemoveExpectedVersion.describe(
    "Expected version for optimistic concurrency control",
  ),
};

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_set`.
 * Exposes all documented table/column/path/value/sets/filter/version aliases
 * without top-level `z.preprocess`, `.refine()`, or field-level `.default()`.
 */
export const JsonSetSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    ...sharedDirectMutationPathRegistrationFields,
    path: optionalDirectJsonString.describe("JSON path (use 'sets' for multiple)"),
    value: z.unknown().optional().describe("Value to set"),
    newValue: z.unknown().optional().describe("Alias for value"),
    new_value: z.unknown().optional().describe("Alias for value"),
    data: z.unknown().optional().describe("Alias for value"),
    sets: optionalDirectSetRegSets.describe("Multiple path/value pairs to set"),
    set: optionalDirectSetRegSets.describe("Alias for sets"),
    updates: optionalDirectSetRegSets.describe("Alias for sets"),
    entries: optionalDirectSetRegSets.describe("Alias for sets"),
    ...sharedDirectMutationWhereAndVersionRegistrationFields,
  })
  .strict();

const sharedJsonSetPostFields = {
  path: z.preprocess(shieldSymbolInput, z.string()).optional().describe("JSON path (use 'sets' for multiple)"),
  value: z.unknown().optional().describe("Value to set"),
  sets: z
    .preprocess(
      shieldSymbolArrayOrSelf,
      z.array(SetItemValidationSchema).min(1, "sets array cannot be empty when provided").max(200, "sets array cannot exceed 200 entries").optional(),
    )
    .describe("Multiple path/value pairs to set"),
};

const hasValidJsonSetTarget = (data: {
  path?: string | undefined;
  value?: unknown;
  sets?: readonly unknown[] | undefined;
}): boolean => {
  if (data.path !== undefined && data.value === undefined) return false;
  if (data.value !== undefined && data.path === undefined) return false;
  return (
    (data.path !== undefined && data.value !== undefined) ||
    (data.sets !== undefined && data.sets.length > 0)
  );
};

const jsonSetTargetError = {
  message:
    "Must provide either path/value or a non-empty sets array, and both path and value are required when either is given",
  path: ["sets"],
};

/** Direct MCP post-preprocess validation schema for `sqlite_json_set`. */
export const JsonSetDirectPostPreprocessSchema = z
  .object({ ...sharedMutationDirectPostPreprocessFields, ...sharedJsonSetPostFields })
  .strict()
  .refine(hasValidJsonSetTarget, jsonSetTargetError);

/** Code Mode post-preprocess handler validation schema for `sqlite_json_set`. */
export const JsonSetPostPreprocessSchema = z
  .object({ ...sharedMutationPostPreprocessFields, ...sharedJsonSetPostFields })
  .strict()
  .refine(hasValidJsonSetTarget, jsonSetTargetError);

/** Direct MCP Dual-Schema validation entrypoint for `sqlite_json_set` handler. */
export const JsonSetValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonSetDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonSetDirectPostPreprocessSchema,
);

/** Code Mode validation entrypoint for `sqlite_json_set` handler. */
export const JsonSetCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessJsonSetInput(val, true),
  INVALID_JSON_CORE_INPUT,
  JsonSetPostPreprocessSchema,
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_remove`.
 * Exposes all documented table/column/path/paths/filter/version aliases
 * without top-level `z.preprocess`, `.refine()`, or field-level `.default()`.
 */
export const JsonRemoveSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    ...sharedDirectMutationPathRegistrationFields,
    path: optionalDirectJsonString.describe(
      "JSON path to remove (use 'paths' for multiple)",
    ),
    paths: optionalDirectRemoveRegPaths.describe("Multiple JSON paths to remove"),
    jsonPaths: optionalDirectRemoveRegPaths.describe("Alias for paths"),
    json_paths: optionalDirectRemoveRegPaths.describe("Alias for paths"),
    keys: optionalDirectRemoveRegPaths.describe("Alias for paths"),
    ...sharedDirectMutationWhereAndVersionRegistrationFields,
  })
  .strict();

const removePathsBase = z
  .array(z.string())
  .min(1, "paths array cannot be empty when provided")
  .max(200, "paths array cannot exceed 200 entries")
  .optional();

const removePathPostField = z
  .preprocess(shieldSymbolInput, z.string())
  .optional()
  .describe("JSON path to remove (use 'paths' for multiple)");

const hasValidJsonRemoveTarget = (data: {
  path?: string | undefined;
  paths?: readonly string[] | undefined;
}): boolean =>
  data.path !== undefined ||
  (data.paths !== undefined && data.paths.length > 0);

const jsonRemoveTargetError = {
  message: "Must provide either path or a non-empty paths array",
  path: ["paths"],
};

/** Direct MCP post-preprocess validation schema for `sqlite_json_remove`. */
export const JsonRemoveDirectPostPreprocessSchema = z
  .object({
    ...sharedMutationDirectPostPreprocessFields,
    path: removePathPostField,
    paths: z
      .preprocess(shieldSymbolArrayOrSelf, removePathsBase)
      .describe("Multiple JSON paths to remove"),
  })
  .strict()
  .refine(hasValidJsonRemoveTarget, jsonRemoveTargetError);

/** Code Mode post-preprocess handler validation schema for `sqlite_json_remove`. */
export const JsonRemovePostPreprocessSchema = z
  .object({
    ...sharedMutationPostPreprocessFields,
    path: removePathPostField,
    paths: z
      .preprocess(withoutSymbolSentinel(coerceRemovePathsValidation), removePathsBase)
      .describe("Multiple JSON paths to remove"),
  })
  .strict()
  .refine(hasValidJsonRemoveTarget, jsonRemoveTargetError);

/** Direct MCP Dual-Schema validation entrypoint for `sqlite_json_remove` handler. */
export const JsonRemoveValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonRemoveDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonRemoveDirectPostPreprocessSchema,
);

/** Code Mode validation entrypoint for `sqlite_json_remove` handler. */
export const JsonRemoveCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessJsonRemoveInput(val, true),
  INVALID_JSON_CORE_INPUT,
  JsonRemovePostPreprocessSchema,
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_array_append`.
 * Exposes all documented table/column/path/value/filter/version aliases
 * without top-level `z.preprocess`, `.refine()`, or field-level `.default()`.
 */
export const JsonArrayAppendSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    ...sharedDirectMutationPathRegistrationFields,
    path: optionalDirectJsonString.describe("Path to array (defaults to $)"),
    paths: optionalDirectJsonString.describe("Alias for path"),
    value: z.unknown().optional().describe("Value to append"),
    newValue: z.unknown().optional().describe("Alias for value"),
    new_value: z.unknown().optional().describe("Alias for value"),
    data: z.unknown().optional().describe("Alias for value"),
    item: z.unknown().optional().describe("Alias for value"),
    element: z.unknown().optional().describe("Alias for value"),
    ...sharedDirectMutationWhereAndVersionRegistrationFields,
  })
  .strict();

const sharedJsonArrayAppendPostFields = {
  path: z.preprocess(shieldSymbolInput, z.string()).optional().describe("Path to array (defaults to $)"),
  value: z.unknown().optional().describe("Value to append"),
};

const hasJsonArrayAppendValue = (data: { value?: unknown }): boolean =>
  data.value !== undefined;

const jsonArrayAppendValueError = {
  message: "Missing required parameter: value",
  path: ["value"],
};

/** Direct MCP post-preprocess validation schema for `sqlite_json_array_append`. */
export const JsonArrayAppendDirectPostPreprocessSchema = z
  .object({
    ...sharedMutationDirectPostPreprocessFields,
    ...sharedJsonArrayAppendPostFields,
  })
  .strict()
  .refine(hasJsonArrayAppendValue, jsonArrayAppendValueError);

/** Code Mode post-preprocess handler validation schema for `sqlite_json_array_append`. */
export const JsonArrayAppendPostPreprocessSchema = z
  .object({
    ...sharedMutationPostPreprocessFields,
    ...sharedJsonArrayAppendPostFields,
  })
  .strict()
  .refine(hasJsonArrayAppendValue, jsonArrayAppendValueError);

/** Direct MCP Dual-Schema validation entrypoint for `sqlite_json_array_append` handler. */
export const JsonArrayAppendValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonArrayAppendDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonArrayAppendDirectPostPreprocessSchema,
);

/** Code Mode validation entrypoint for `sqlite_json_array_append` handler. */
export const JsonArrayAppendCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonArrayAppendInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonArrayAppendPostPreprocessSchema,
  );

export type JsonSetInput = z.infer<typeof JsonSetValidationSchema>;

export type JsonRemoveInput = z.infer<typeof JsonRemoveValidationSchema>;

export type JsonArrayAppendInput = z.infer<
  typeof JsonArrayAppendValidationSchema
>;
