/**
 * JSON Diff Dual-Schema Definitions
 *
 * Exports:
 * - `JsonDiffSchema`: pure top-level `.strict()` `ZodObject` for MCP registration
 *   (all documented canonical + alias fields optional, non-empty descriptions,
 *   zero `.default(...)` nodes, zero `type: "null"` nodes).
 * - `JsonDiffPostPreprocessSchema`: strict canonical validation schema.
 * - `JsonDiffValidationSchema`: handler/test schema wiring
 *   `preprocessJsonDiffInput` -> `JsonDiffPostPreprocessSchema`.
 * - `JsonDiffOutputSchema`: structured tool output schema.
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceOptionalJsonRegistrationConditions,
  coerceOptionalJsonRegistrationString,
} from "./core-preprocess.js";
import { coerceNullableWhereString } from "./select-query-preprocess.js";
import {
  coerceDiffOptionalRegBoolean,
  coerceDiffOptionalRegNumber,
} from "./diff-aliases.js";
import {
  coerceDiffPathsReg,
  preprocessJsonDiffInput,
} from "./diff-preprocess.js";

const regStringField = z.preprocess(
  coerceOptionalJsonRegistrationString,
  z.string().optional(),
);

const regPathsField = z.preprocess(
  coerceDiffPathsReg,
  z.union([z.array(z.string()), z.string()]).optional(),
);

const regConditionsField = z.preprocess(
  coerceOptionalJsonRegistrationConditions,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

const regWhereField = z.preprocess(
  coerceNullableWhereString,
  z.string().optional(),
);

const regNumberField = z.preprocess(
  coerceDiffOptionalRegNumber,
  z.number().optional(),
);

const regBooleanField = z.preprocess(
  coerceDiffOptionalRegBoolean,
  z.boolean().optional(),
);

const JsonDiffEntrySchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  path1Value: z.unknown().optional(),
  path2Value: z.unknown().optional(),
  identical: z.boolean(),
});

/**
 * Pure `.strict()` ZodObject registration schema for `sqlite_json_diff`.
 * Exposes canonical fields and all documented aliases with non-empty descriptions,
 * zero `.default(...)` properties, and zero `type: "null"` schemas so `{}` and
 * domain-invalid edge values reach the handler cleanly.
 */
export const JsonDiffSchema = z
  .object({
    table: regStringField.describe("Table name"),
    tableName: regStringField.describe("Legacy alias for table"),
    table_name: regStringField.describe("Alias for table: Table name"),
    name: regStringField.describe("Alias for table: Table name"),
    tbl: regStringField.describe("Alias for table: Table name"),
    collection: regStringField.describe(
      "Alias for table: JSON collection table name",
    ),
    collectionName: regStringField.describe(
      "Alias for table: JSON collection table name",
    ),
    collection_name: regStringField.describe(
      "Alias for table: JSON collection table name",
    ),
    schema: regStringField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: regStringField.describe(
      "Alias for schema: Database/schema name",
    ),
    db: regStringField.describe("Alias for schema: Database/schema name"),
    alias: regStringField.describe(
      "Alias for schema: Attached database alias",
    ),
    column: regStringField.describe("JSON column name"),
    columnName: regStringField.describe("Legacy alias for column"),
    column_name: regStringField.describe("Alias for column: JSON column name"),
    col: regStringField.describe("Alias for column: JSON column name"),
    field: regStringField.describe("Alias for column: JSON column name"),
    jsonColumn: regStringField.describe("Alias for column: JSON column name"),
    json_column: regStringField.describe("Alias for column: JSON column name"),
    dataColumn: regStringField.describe("Alias for column: JSON column name"),
    data_column: regStringField.describe("Alias for column: JSON column name"),
    path1: regStringField.describe(
      "First JSON path to compare (e.g., $.before)",
    ),
    firstPath: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    first_path: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    leftPath: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    left_path: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    sourcePath: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    source_path: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    fromPath: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    from_path: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    pathA: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    path_a: regStringField.describe(
      "Alias for path1: First JSON path to compare",
    ),
    p1: regStringField.describe("Alias for path1: First JSON path to compare"),
    path2: regStringField.describe(
      "Second JSON path to compare (e.g., $.after)",
    ),
    secondPath: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    second_path: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    rightPath: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    right_path: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    targetPath: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    target_path: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    toPath: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    to_path: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    pathB: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    path_b: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    p2: regStringField.describe(
      "Alias for path2: Second JSON path to compare",
    ),
    paths: regPathsField.describe(
      "Pair of JSON paths to compare (alternative to path1 and path2, e.g., ['$.before', '$.after'])",
    ),
    path: regPathsField.describe(
      "Alias for paths: Pair of JSON paths to compare",
    ),
    jsonPath: regPathsField.describe(
      "Alias for paths: Pair of JSON paths to compare",
    ),
    json_path: regPathsField.describe(
      "Alias for paths: Pair of JSON paths to compare",
    ),
    jsonPaths: regPathsField.describe(
      "Alias for paths: Pair of JSON paths to compare",
    ),
    json_paths: regPathsField.describe(
      "Alias for paths: Pair of JSON paths to compare",
    ),
    comparePaths: regPathsField.describe(
      "Alias for paths: Pair of JSON paths to compare",
    ),
    compare_paths: regPathsField.describe(
      "Alias for paths: Pair of JSON paths to compare",
    ),
    conditions: regConditionsField.describe("Optional WHERE conditions"),
    condition: regConditionsField.describe(
      "Alias for conditions: Optional WHERE condition",
    ),
    filter: regConditionsField.describe(
      "Alias for conditions: Optional WHERE filter",
    ),
    whereClause: regWhereField.describe("Deprecated: Use conditions instead"),
    where: regWhereField.describe(
      "Alias for whereClause: Raw SQL WHERE clause",
    ),
    where_clause: regWhereField.describe(
      "Alias for whereClause: Raw SQL WHERE clause",
    ),
    limit: regNumberField.describe(
      "Maximum rows to compare (default: 50, max: 100)",
    ),
    maxRows: regNumberField.describe(
      "Alias for limit: Maximum rows to compare",
    ),
    max_rows: regNumberField.describe(
      "Alias for limit: Maximum rows to compare",
    ),
    maxResults: regNumberField.describe(
      "Alias for limit: Maximum rows to compare",
    ),
    max_results: regNumberField.describe(
      "Alias for limit: Maximum rows to compare",
    ),
    topK: regNumberField.describe("Alias for limit: Maximum rows to compare"),
    top_k: regNumberField.describe("Alias for limit: Maximum rows to compare"),
    offset: regNumberField.describe(
      "Number of matching rows to skip (default: 0)",
    ),
    skip: regNumberField.describe(
      "Alias for offset: Number of matching rows to skip",
    ),
    pageOffset: regNumberField.describe(
      "Alias for offset: Number of matching rows to skip",
    ),
    page_offset: regNumberField.describe(
      "Alias for offset: Number of matching rows to skip",
    ),
    onlyDifferences: regBooleanField.describe(
      "Only return rows where the values differ",
    ),
    only_differences: regBooleanField.describe(
      "Alias for onlyDifferences: Only return rows where values differ",
    ),
    diffOnly: regBooleanField.describe(
      "Alias for onlyDifferences: Only return rows where values differ",
    ),
    diff_only: regBooleanField.describe(
      "Alias for onlyDifferences: Only return rows where values differ",
    ),
    differencesOnly: regBooleanField.describe(
      "Alias for onlyDifferences: Only return rows where values differ",
    ),
    differences_only: regBooleanField.describe(
      "Alias for onlyDifferences: Only return rows where values differ",
    ),
  })
  .strict();

export const JsonDiffPostPreprocessSchema = z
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
      .min(1, "Schema name cannot be empty")
      .refine((s) => s.trim().length > 0, {
        message: "Schema name cannot be empty",
      })
      .optional()
      .describe("Optional schema/database name"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column name"),
    path1: z
      .string()
      .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
      .describe("First JSON path to compare (e.g., $.before)"),
    path2: z
      .string()
      .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
      .describe("Second JSON path to compare (e.g., $.after)"),
    paths: z
      .array(z.string())
      .length(2, "paths must contain exactly 2 JSON paths")
      .optional()
      .describe("Pair of JSON paths to compare"),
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
    limit: z
      .number()
      .int("limit must be an integer")
      .min(1, "limit must be at least 1")
      .optional()
      .default(50)
      .describe("Maximum rows to compare (default: 50, max: 100)"),
    offset: z
      .number()
      .int("offset must be an integer")
      .min(0, "offset must be at least 0")
      .max(Number.MAX_SAFE_INTEGER, "offset must be a safe integer")
      .optional()
      .default(0)
      .describe("Number of matching rows to skip (default: 0)"),
    onlyDifferences: z
      .boolean()
      .optional()
      .default(false)
      .describe("Only return rows where the values differ"),
  })
  .strict();

export const JsonDiffValidationSchema = z.preprocess(
  (val) => preprocessJsonDiffInput(val, false),
  JsonDiffPostPreprocessSchema,
);

export const JsonDiffOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    diffs: z.array(JsonDiffEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type JsonDiffInput = z.infer<typeof JsonDiffPostPreprocessSchema>;
