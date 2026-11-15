import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import {
  coerceOptionalJsonExpectedVersion,
  coerceOptionalJsonOtherColumns,
  coerceOptionalJsonRegistrationConditions,
  coerceOptionalJsonRegistrationString,
  preprocessJsonInsertInput,
  preprocessJsonUpdateInput,
} from "./core-preprocess.js";

export { preprocessJsonInsertInput, preprocessJsonUpdateInput };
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

const optionalJsonRegOtherColumns = z.preprocess(
  coerceOptionalJsonOtherColumns,
  z.record(z.string(), z.unknown()).optional(),
);

const optionalJsonRegExpectedVersion = z.preprocess(
  coerceOptionalJsonExpectedVersion,
  z.number().optional(),
);

const optionalJsonRegConditions = z.preprocess(
  coerceOptionalJsonRegistrationConditions,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

const sharedJsonTableAndColumnRegistrationFields = {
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

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_insert`.
 */
export const JsonInsertSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    data: z.unknown().optional().describe("JSON data to insert as a new row"),
    value: z.unknown().optional().describe("Alias for data"),
    json: z.unknown().optional().describe("Alias for data"),
    document: z.unknown().optional().describe("Alias for data"),
    doc: z.unknown().optional().describe("Alias for data"),
    otherColumns: optionalJsonRegOtherColumns.describe(
      "Values for other columns in the table",
    ),
    other_columns: optionalJsonRegOtherColumns.describe(
      "Alias for otherColumns",
    ),
    additionalColumns: optionalJsonRegOtherColumns.describe(
      "Alias for otherColumns",
    ),
    additional_columns: optionalJsonRegOtherColumns.describe(
      "Alias for otherColumns",
    ),
    extraColumns: optionalJsonRegOtherColumns.describe(
      "Alias for otherColumns",
    ),
    extra_columns: optionalJsonRegOtherColumns.describe(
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

/** Handler-side validation schema for `sqlite_json_insert` with alias/container preprocessing. */
export const JsonInsertValidationSchema = z.preprocess(
  preprocessJsonInsertInput,
  JsonInsertPostPreprocessSchema,
);

const coerceDecimalInteger = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    val = val.trim().replace(/^["'`]|["'`]$/g, "").trim();
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (!/^-?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return isNaN(num) ? val : num;
  }
  return val;
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_update`.
 */
export const JsonUpdateSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    path: optionalJsonRegString.describe("JSON path (e.g., $.key.subkey)"),
    jsonPath: optionalJsonRegString.describe("Alias for path"),
    json_path: optionalJsonRegString.describe("Alias for path"),
    paths: optionalJsonRegString.describe("Alias for path"),
    targetPath: optionalJsonRegString.describe("Alias for path"),
    target_path: optionalJsonRegString.describe("Alias for path"),
    objectPath: optionalJsonRegString.describe("Alias for path"),
    object_path: optionalJsonRegString.describe("Alias for path"),
    arrayPath: optionalJsonRegString.describe("Alias for path"),
    array_path: optionalJsonRegString.describe("Alias for path"),
    value: z.unknown().optional().describe("New value"),
    newValue: z.unknown().optional().describe("Alias for value"),
    new_value: z.unknown().optional().describe("Alias for value"),
    data: z.unknown().optional().describe("Alias for value"),
    conditions: optionalJsonRegConditions.describe("Optional WHERE conditions"),
    condition: z.unknown().optional().describe("Alias for conditions"),
    filter: z.unknown().optional().describe("Alias for conditions"),
    whereClause: optionalJsonRegString.describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
    where_clause: optionalJsonRegString.describe("Alias for whereClause"),
    where: z.unknown().optional().describe("Alias for whereClause or conditions"),
    expectedVersion: optionalJsonRegExpectedVersion.describe(
      "Expected version for optimistic concurrency control",
    ),
    expected_version: optionalJsonRegExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
    version: optionalJsonRegExpectedVersion.describe(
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

/** Handler-side validation schema for `sqlite_json_update` with alias/container preprocessing. */
export const JsonUpdateValidationSchema = z.preprocess(
  preprocessJsonUpdateInput,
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

const coercePathsArray = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  }
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((item: unknown) =>
            typeof item === "string" && item.trim().startsWith("$")
              ? item.trim()
              : item,
          );
        }
      } catch {
        // Fall through to single path string
      }
    }
    if (trimmed.includes(",")) {
      const parts = splitTopLevelCommaPaths(trimmed);
      if (parts.length > 1 && parts.every((p) => p.startsWith("$"))) {
        return parts;
      }
    }
    return [trimmed.startsWith("$") ? trimmed : val];
  }
  if (Array.isArray(val)) {
    return val.map((item: unknown) =>
      typeof item === "string" && item.trim().startsWith("$")
        ? item.trim()
        : item,
    );
  }
  return val;
};

export const JsonSelectSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  paths: z
    .preprocess(coercePathsArray, z.array(z.string()).max(100).optional())
    .describe("JSON paths to extract"),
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
    .describe("Optional SQL WHERE clause for complex conditions (e.g. using json_extract)")
    .nullable()
    .transform((v) => v ?? undefined),
  offset: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(0).optional().default(0),
  ),
  limit: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
});

export const JsonQuerySchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  filterPaths: z
    .preprocess((val) => {
      if (typeof val === "string") {
        try {
          if (val.trim() === "") return undefined;
          return JSON.parse(val) as unknown;
        } catch {
          return val;
        }
      }
      return val;
    }, z.preprocess((v): unknown => (v instanceof Map || Object.prototype.toString.call(v) === "[object Map]" ? Object.fromEntries(v as Iterable<[string, unknown]>) : v !== null && typeof v === "object" && (v instanceof Set || Object.prototype.toString.call(v) === "[object Set]") ? Array.from(v as Iterable<unknown>) : v), z.record(z.string(), z.unknown(), { message: "filterPaths must be a JSON object" }).nullable().transform((v) => v ?? undefined).optional()))
    .optional()
    .describe("Path-value filters"),
  selectPaths: z
    .preprocess(coercePathsArray, z.array(z.string()).max(100).optional())
    .describe("Paths to select"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions to combine with filterPaths"),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional()
    .describe("Optional SQL WHERE clause for complex conditions (e.g. using json_extract)")
    .nullable()
    .transform((v) => v ?? undefined),
  offset: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(0).optional().default(0),
  ),
  limit: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
});

export type JsonInsertInput = z.infer<typeof JsonInsertPostPreprocessSchema>;

export type JsonUpdateInput = z.infer<typeof JsonUpdatePostPreprocessSchema>;

export type JsonSelectInput = z.infer<typeof JsonSelectSchema>;

export type JsonQueryInput = z.infer<typeof JsonQuerySchema>;

