import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  INVALID_JSON_CORE_INPUT,
  coerceOptionalJsonRegistrationString,
  preprocessJsonInsertInput,
  preprocessJsonUpdateInput,
} from "./core-preprocess.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
  preprocessJsonInsertDirectInput,
  preprocessJsonUpdateDirectInput,
} from "./core-direct-preprocess.js";

export {
  INVALID_JSON_CORE_INPUT,
  preprocessJsonInsertDirectInput,
  preprocessJsonInsertInput,
  preprocessJsonUpdateDirectInput,
  preprocessJsonUpdateInput,
};
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";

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

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess or field-level .default(...) so tools/list
// preserves full JSON Schema metadata and additionalProperties: false.

const optionalJsonRegString = z.preprocess(
  coerceOptionalJsonRegistrationString,
  z.string().optional(),
);

export const sharedJsonTableAndColumnRegistrationFields = {
  table: optionalJsonRegString.describe("Table name"),
  tableName: optionalJsonRegString.describe("Legacy alias for table"),
  table_name: optionalJsonRegString.describe("Alias for table"),
  name: optionalJsonRegString.describe("Alias for table"),
  tbl: optionalJsonRegString.describe("Alias for table"),
  collection: optionalJsonRegString.describe("Alias for table"),
  collectionName: optionalJsonRegString.describe("Alias for table"),
  collection_name: optionalJsonRegString.describe("Alias for table"),
  schema: optionalJsonRegString.describe(
    "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
  ),
  database: optionalJsonRegString.describe("Alias for schema"),
  db: optionalJsonRegString.describe("Alias for schema"),
  alias: optionalJsonRegString.describe("Alias for schema"),
  column: optionalJsonRegString.describe("JSON column name"),
  columnName: optionalJsonRegString.describe("Legacy alias for column"),
  column_name: optionalJsonRegString.describe("Alias for column"),
  col: optionalJsonRegString.describe("Alias for column"),
  field: optionalJsonRegString.describe("Alias for column"),
  jsonColumn: optionalJsonRegString.describe("Alias for column"),
  json_column: optionalJsonRegString.describe("Alias for column"),
  dataColumn: optionalJsonRegString.describe("Alias for column"),
  data_column: optionalJsonRegString.describe("Alias for column"),
};

const optionalDirectJsonString = z.preprocess(
  directJsonNullToUndefined,
  z.string().optional(),
);

const optionalDirectOtherColumns = z.preprocess(
  directJsonNullToUndefined,
  z
    .record(z.string(), z.unknown())
    .refine((r) => isPlainZeroArgObject(r), {
      message: "otherColumns must be a plain object",
    })
    .optional(),
);

const optionalDirectJsonExpectedVersion = z.preprocess(
  directJsonNumberReg,
  z.number().optional(),
);

const optionalDirectJsonConditions = z.preprocess(
  coerceDirectJsonConditionsReg,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

export const sharedDirectJsonTableAndColumnRegistrationFields = {
  table: optionalDirectJsonString.describe("Table name"),
  tableName: optionalDirectJsonString.describe("Legacy alias for table"),
  table_name: optionalDirectJsonString.describe("Alias for table"),
  name: optionalDirectJsonString.describe("Alias for table"),
  tbl: optionalDirectJsonString.describe("Alias for table"),
  collection: optionalDirectJsonString.describe("Alias for table"),
  collectionName: optionalDirectJsonString.describe("Alias for table"),
  collection_name: optionalDirectJsonString.describe("Alias for table"),
  schema: optionalDirectJsonString.describe(
    "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
  ),
  database: optionalDirectJsonString.describe("Alias for schema"),
  db: optionalDirectJsonString.describe("Alias for schema"),
  alias: optionalDirectJsonString.describe("Alias for schema"),
  column: optionalDirectJsonString.describe("JSON column name"),
  columnName: optionalDirectJsonString.describe("Legacy alias for column"),
  column_name: optionalDirectJsonString.describe("Alias for column"),
  col: optionalDirectJsonString.describe("Alias for column"),
  field: optionalDirectJsonString.describe("Alias for column"),
  jsonColumn: optionalDirectJsonString.describe("Alias for column"),
  json_column: optionalDirectJsonString.describe("Alias for column"),
  dataColumn: optionalDirectJsonString.describe("Alias for column"),
  data_column: optionalDirectJsonString.describe("Alias for column"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_insert`.
 */
export const JsonInsertSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    data: z.unknown().optional().describe("JSON data to insert as a new row"),
    value: z.unknown().optional().describe("Alias for data"),
    json: z.unknown().optional().describe("Alias for data"),
    document: z.unknown().optional().describe("Alias for data"),
    doc: z.unknown().optional().describe("Alias for data"),
    otherColumns: optionalDirectOtherColumns.describe(
      "Values for other columns in the table",
    ),
    other_columns: optionalDirectOtherColumns.describe(
      "Alias for otherColumns",
    ),
    additionalColumns: optionalDirectOtherColumns.describe(
      "Alias for otherColumns",
    ),
    additional_columns: optionalDirectOtherColumns.describe(
      "Alias for otherColumns",
    ),
    extraColumns: optionalDirectOtherColumns.describe(
      "Alias for otherColumns",
    ),
    extra_columns: optionalDirectOtherColumns.describe(
      "Alias for otherColumns",
    ),
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_json_insert`. */
export const JsonInsertPostPreprocessSchema = z
  .object({
    table: z
      .string()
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
      .describe(
        "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
      ),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column name"),
    data: z
      .unknown()
      .refine((v) => v !== undefined, {
        message: "Missing required parameter: data",
      })
      .describe("JSON data to insert as a new row"),
    otherColumns: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Values for other columns in the table"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_json_insert`. */
export const JsonInsertValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonInsertDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonInsertPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_insert`. */
export const JsonInsertCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonInsertInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonInsertPostPreprocessSchema,
  );

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_update`.
 */
export const JsonUpdateSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    path: optionalDirectJsonString.describe("JSON path (e.g., $.key.subkey)"),
    jsonPath: optionalDirectJsonString.describe("Alias for path"),
    json_path: optionalDirectJsonString.describe("Alias for path"),
    paths: optionalDirectJsonString.describe("Alias for path"),
    targetPath: optionalDirectJsonString.describe("Alias for path"),
    target_path: optionalDirectJsonString.describe("Alias for path"),
    objectPath: optionalDirectJsonString.describe("Alias for path"),
    object_path: optionalDirectJsonString.describe("Alias for path"),
    arrayPath: optionalDirectJsonString.describe("Alias for path"),
    array_path: optionalDirectJsonString.describe("Alias for path"),
    value: z.unknown().optional().describe("New value"),
    newValue: z.unknown().optional().describe("Alias for value"),
    new_value: z.unknown().optional().describe("Alias for value"),
    data: z.unknown().optional().describe("Alias for value"),
    conditions: optionalDirectJsonConditions.describe(
      "Optional WHERE conditions",
    ),
    condition: z.unknown().optional().describe("Alias for conditions"),
    filter: z.unknown().optional().describe("Alias for conditions"),
    whereClause: optionalDirectJsonString.describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
    where_clause: optionalDirectJsonString.describe("Alias for whereClause"),
    where: z.unknown().optional().describe("Alias for whereClause or conditions"),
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

/** Canonical post-preprocessing schema for `sqlite_json_update`. */
export const JsonUpdatePostPreprocessSchema = z
  .object({
    table: z
      .string()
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
      .describe(
        "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
      ),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column name"),
    path: z
      .string()
      .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
      .describe("JSON path (e.g., $.key.subkey)"),
    value: z
      .unknown()
      .refine((v) => v !== undefined, {
        message: "Value is required",
      })
      .describe("New value"),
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
      .describe(
        "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
      ),
    expectedVersion: z
      .number()
      .int({ message: "Must be an integer" })
      .min(1, { message: "expectedVersion must be at least 1" })
      .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
        message:
          "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
      })
      .optional()
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_json_update`. */
export const JsonUpdateValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonUpdateDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonUpdatePostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_update`. */
export const JsonUpdateCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonUpdateInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonUpdatePostPreprocessSchema,
  );

export function splitTopLevelCommaPaths(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuote !== null) {
      if (ch === "\\" && i + 1 < input.length) {
        current += ch + (input[i + 1] ?? "");
        i++;
        continue;
      }
      if (ch === inQuote) {
        inQuote = null;
      }
      current += ch ?? "";
    } else {
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        current += ch;
      } else if (ch === ",") {
        parts.push(current.trim());
        current = "";
      } else {
        current += ch ?? "";
      }
    }
  }
  parts.push(current.trim());
  return parts;
}

export type JsonInsertInput = z.infer<typeof JsonInsertPostPreprocessSchema>;

export type JsonUpdateInput = z.infer<typeof JsonUpdatePostPreprocessSchema>;

