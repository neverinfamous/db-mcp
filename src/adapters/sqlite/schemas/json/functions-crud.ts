import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { coerceOptionalExpectedVersion } from "../core/upsert-and-batch-coercion.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import {
  coerceOptionalJsonRegistrationConditions,
  coerceOptionalJsonRegistrationString,
} from "./core-preprocess.js";
import { coerceNullableWhereString } from "./select-query-preprocess.js";
import {
  coerceRemovePathsRegistration,
  coerceRemovePathsValidation,
  coerceSetsValidation,
  preprocessJsonRemoveInput,
  preprocessJsonSetInput,
} from "./set-remove-preprocess.js";
import { preprocessJsonArrayAppendInput } from "./array-append-preprocess.js";

export const JsonExtractOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    values: z.array(z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonSetOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonRemoveOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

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

const optionalSetRemoveRegString = z.preprocess(
  coerceOptionalJsonRegistrationString,
  z.string().optional(),
);

const optionalSetRemoveRegConditions = z.preprocess(
  coerceOptionalJsonRegistrationConditions,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

const optionalSetRemoveRegWhere = z.preprocess(
  coerceNullableWhereString,
  z.string().optional(),
);

const optionalSetRemoveRegExpectedVersion = z.preprocess(
  coerceOptionalExpectedVersion,
  z.number().optional(),
);

const optionalSetRemoveExpectedVersion = z.preprocess(
  coerceOptionalExpectedVersion,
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

const SetItemRegistrationSchema = z
  .object({
    path: z.string().describe("JSON path to set (e.g., '$.key')"),
    value: z.unknown().describe("JSON value to set at this path"),
  })
  .strict();

const SetItemValidationSchema = z
  .object({
    path: z.string().min(1, "Path is required in sets item"),
    value: z.unknown(),
  })
  .strict()
  .refine((item) => item.value !== undefined, {
    message: "Value is required in sets item",
    path: ["value"],
  });

const optionalSetRegSets = z.preprocess(
  coerceSetsValidation,
  z.array(SetItemRegistrationSchema).optional(),
);

const optionalRemoveRegPaths = z.preprocess(
  coerceRemovePathsRegistration,
  z.union([z.array(z.string()), z.string()]).optional(),
);

const sharedMutationPathRegistrationFields = {
  path: optionalSetRemoveRegString.describe("JSON path (e.g., '$.key')"),
  jsonPath: optionalSetRemoveRegString.describe("Alias for path"),
  json_path: optionalSetRemoveRegString.describe("Alias for path"),
  targetPath: optionalSetRemoveRegString.describe("Alias for path"),
  target_path: optionalSetRemoveRegString.describe("Alias for path"),
  objectPath: optionalSetRemoveRegString.describe("Alias for path"),
  object_path: optionalSetRemoveRegString.describe("Alias for path"),
  arrayPath: optionalSetRemoveRegString.describe("Alias for path"),
  array_path: optionalSetRemoveRegString.describe("Alias for path"),
};

const sharedMutationWhereAndVersionRegistrationFields = {
  conditions: optionalSetRemoveRegConditions.describe(
    "Optional WHERE conditions",
  ),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: optionalSetRemoveRegWhere.describe(
    "Deprecated: Use conditions instead",
  ),
  where_clause: optionalSetRemoveRegWhere.describe("Alias for whereClause"),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
  expectedVersion: optionalSetRemoveRegExpectedVersion.describe(
    "Expected version for optimistic concurrency control",
  ),
  expected_version: optionalSetRemoveRegExpectedVersion.describe(
    "Alias for expectedVersion",
  ),
  version: optionalSetRemoveRegExpectedVersion.describe(
    "Alias for expectedVersion",
  ),
};

const sharedMutationPostPreprocessFields = {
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
    ...sharedJsonTableAndColumnRegistrationFields,
    ...sharedMutationPathRegistrationFields,
    path: optionalSetRemoveRegString.describe("JSON path (use 'sets' for multiple)"),
    value: z.unknown().optional().describe("Value to set"),
    newValue: z.unknown().optional().describe("Alias for value"),
    new_value: z.unknown().optional().describe("Alias for value"),
    data: z.unknown().optional().describe("Alias for value"),
    sets: optionalSetRegSets.describe("Multiple path/value pairs to set"),
    set: optionalSetRegSets.describe("Alias for sets"),
    updates: optionalSetRegSets.describe("Alias for sets"),
    entries: optionalSetRegSets.describe("Alias for sets"),
    ...sharedMutationWhereAndVersionRegistrationFields,
  })
  .strict();

/** Post-preprocess handler validation schema for `sqlite_json_set`. */
export const JsonSetPostPreprocessSchema = z
  .object({
    ...sharedMutationPostPreprocessFields,
    path: z
      .string()
      .optional()
      .describe("JSON path (use 'sets' for multiple)"),
    value: z.unknown().optional().describe("Value to set"),
    sets: z
      .array(SetItemValidationSchema)
      .min(1, "sets array cannot be empty when provided")
      .max(200, "sets array cannot exceed 200 entries")
      .optional()
      .describe("Multiple path/value pairs to set"),
  })
  .strict()
  .refine(
    (data) => {
      if (data.path !== undefined && data.value === undefined) return false;
      if (data.value !== undefined && data.path === undefined) return false;
      return (
        (data.path !== undefined && data.value !== undefined) ||
        (data.sets !== undefined && data.sets.length > 0)
      );
    },
    {
      message:
        "Must provide either path/value or a non-empty sets array, and both path and value are required when either is given",
      path: ["sets"],
    },
  );

/** Full Dual-Schema validation entrypoint for `sqlite_json_set` handler. */
export const JsonSetValidationSchema = z.preprocess(
  (val) => preprocessJsonSetInput(val, false),
  JsonSetPostPreprocessSchema,
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_remove`.
 * Exposes all documented table/column/path/paths/filter/version aliases
 * without top-level `z.preprocess`, `.refine()`, or field-level `.default()`.
 */
export const JsonRemoveSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    ...sharedMutationPathRegistrationFields,
    path: optionalSetRemoveRegString.describe(
      "JSON path to remove (use 'paths' for multiple)",
    ),
    paths: optionalRemoveRegPaths.describe("Multiple JSON paths to remove"),
    jsonPaths: optionalRemoveRegPaths.describe("Alias for paths"),
    json_paths: optionalRemoveRegPaths.describe("Alias for paths"),
    keys: optionalRemoveRegPaths.describe("Alias for paths"),
    ...sharedMutationWhereAndVersionRegistrationFields,
  })
  .strict();

/** Post-preprocess handler validation schema for `sqlite_json_remove`. */
export const JsonRemovePostPreprocessSchema = z
  .object({
    ...sharedMutationPostPreprocessFields,
    path: z
      .string()
      .optional()
      .describe("JSON path to remove (use 'paths' for multiple)"),
    paths: z
      .preprocess(
        coerceRemovePathsValidation,
        z
          .array(z.string())
          .min(1, "paths array cannot be empty when provided")
          .max(200, "paths array cannot exceed 200 entries")
          .optional(),
      )
      .describe("Multiple JSON paths to remove"),
  })
  .strict()
  .refine(
    (data) =>
      data.path !== undefined ||
      (data.paths !== undefined && data.paths.length > 0),
    {
      message: "Must provide either path or a non-empty paths array",
      path: ["paths"],
    },
  );

/** Full Dual-Schema validation entrypoint for `sqlite_json_remove` handler. */
export const JsonRemoveValidationSchema = z.preprocess(
  (val) => preprocessJsonRemoveInput(val, false),
  JsonRemovePostPreprocessSchema,
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_array_append`.
 * Exposes all documented table/column/path/value/filter/version aliases
 * without top-level `z.preprocess`, `.refine()`, or field-level `.default()`.
 */
export const JsonArrayAppendSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    ...sharedMutationPathRegistrationFields,
    path: optionalSetRemoveRegString.describe("Path to array (defaults to $)"),
    paths: optionalSetRemoveRegString.describe("Alias for path"),
    value: z.unknown().optional().describe("Value to append"),
    newValue: z.unknown().optional().describe("Alias for value"),
    new_value: z.unknown().optional().describe("Alias for value"),
    data: z.unknown().optional().describe("Alias for value"),
    item: z.unknown().optional().describe("Alias for value"),
    element: z.unknown().optional().describe("Alias for value"),
    ...sharedMutationWhereAndVersionRegistrationFields,
  })
  .strict();

/** Post-preprocess handler validation schema for `sqlite_json_array_append`. */
export const JsonArrayAppendPostPreprocessSchema = z
  .object({
    ...sharedMutationPostPreprocessFields,
    path: z
      .string()
      .optional()
      .describe("Path to array (defaults to $)"),
    value: z.unknown().optional().describe("Value to append"),
  })
  .strict()
  .refine((data) => data.value !== undefined, {
    message: "Missing required parameter: value",
    path: ["value"],
  });

/** Full Dual-Schema validation entrypoint for `sqlite_json_array_append` handler. */
export const JsonArrayAppendValidationSchema = z.preprocess(
  (val) => preprocessJsonArrayAppendInput(val, false),
  JsonArrayAppendPostPreprocessSchema,
);

export type JsonSetInput = z.infer<typeof JsonSetValidationSchema>;

export type JsonRemoveInput = z.infer<typeof JsonRemoveValidationSchema>;

export type JsonArrayAppendInput = z.infer<
  typeof JsonArrayAppendValidationSchema
>;
