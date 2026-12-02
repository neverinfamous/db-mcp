/**
 * Json AnalyzeSchema & CreateJsonCollection Dual-Schemas
 *
 * Registration schemas (`AnalyzeJsonSchemaSchema`, `CreateJsonCollectionSchema`)
 * remain pure top-level `.strict()` `ZodObject` definitions without `.default()`
 * injectors, top-level `.refine()`/`.preprocess()` wrappers, or Symbol emissions
 * so MCP `tools/list` exposes complete JSON Schema types/descriptions with
 * `additionalProperties: false`. Direct MCP validation schemas enforce literal
 * inputs, canonical key precedence, and container/prototype/cycle checks, while
 * Code Mode validation schemas preserve flexible coercions cleanly.
 */

import { z } from "zod";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  ANALYZE_SCHEMA_ALIAS_GROUPS,
  CREATE_COLLECTION_ALIAS_GROUPS,
} from "./admin-collection-aliases.js";
import {
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  coerceCreateCollectionIndexes,
} from "./admin-collection-coercers.js";
import {
  coerceDirectRegCollectionIndexes,
  preprocessAnalyzeJsonSchemaDirectInput,
  preprocessCreateJsonCollectionDirectInput,
  shieldSymbolArrayOrSelf,
  shieldSymbolInput,
} from "./admin-collection-direct-preprocess.js";
import {
  INVALID_JSON_CORE_INPUT,
  preprocessAnalyzeJsonSchemaInput,
  preprocessCreateJsonCollectionInput,
} from "./admin-collection-preprocess.js";
import {
  directJsonNullToUndefined,
  directJsonNumberReg,
} from "./core-direct-guards.js";
import {
  optionalDirectJsonString,
  sharedDirectJsonTableAndColumnRegistrationFields,
} from "./core.js";

export {
  ANALYZE_SCHEMA_ALIAS_GROUPS,
  CREATE_COLLECTION_ALIAS_GROUPS,
  INVALID_JSON_CORE_INPUT,
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  coerceCreateCollectionIndexes,
  preprocessAnalyzeJsonSchemaDirectInput,
  preprocessAnalyzeJsonSchemaInput,
  preprocessCreateJsonCollectionDirectInput,
  preprocessCreateJsonCollectionInput,
};

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : typeof val === "symbol" ? NaN : val;

const buildAliasFields = <T extends z.ZodType>(
  factory: () => T,
  aliases: readonly string[],
  description: string,
): Record<string, T> => {
  const fields: Record<string, T> = {};
  for (const alias of aliases) {
    Object.defineProperty(fields, alias, {
      value: factory().describe(description),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return fields;
};

const OptionalDirectAnalyzeSampleSizeReg = (): z.ZodType =>
  z.preprocess(directJsonNumberReg, z.number().int().optional());

const OptionalDirectCollectionBooleanReg = (): z.ZodType =>
  z.preprocess(directJsonNullToUndefined, z.boolean().optional());

const CollectionIndexItemDirectRegSchema = z
  .object({
    path: z
      .preprocess(shieldSymbolInput, z.string())
      .describe("JSON path to index (e.g., $.name)"),
    name: optionalDirectJsonString.describe(
      "Index name (auto-generated if omitted)",
    ),
  })
  .strict();

const OptionalDirectCollectionIndexesReg = (): z.ZodType =>
  z.preprocess(
    coerceDirectRegCollectionIndexes,
    z.array(CollectionIndexItemDirectRegSchema).optional(),
  );

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_analyze_schema`.
 * Pure top-level `.strict()` `ZodObject` with optional Direct fields and no
 * `.default()` injectors or Symbol emissions so `tools/list` exposes full JSON
 * Schema and aliases pass through cleanly.
 */
export const AnalyzeJsonSchemaSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    sampleSize: OptionalDirectAnalyzeSampleSizeReg().describe(
      "Number of rows to sample (default: 100, min: 1, max: 10000)",
    ),
    ...buildAliasFields(
      OptionalDirectAnalyzeSampleSizeReg,
      ANALYZE_SCHEMA_ALIAS_GROUPS[3].aliases,
      "Alias for sampleSize",
    ),
  })
  .strict();

const analyzeTableField = z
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
  .describe("Table name");

const analyzeSchemaField = z
  .preprocess(
    shieldSymbolInput,
    z.string().refine((s) => s.trim().length > 0, {
      message: "Schema name cannot be empty",
    }),
  )
  .optional()
  .describe("Optional database schema");

const analyzeColumnField = z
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
  .describe("JSON column to analyze");

/** Direct MCP post-preprocess validation schema for `sqlite_json_analyze_schema`. */
export const AnalyzeJsonSchemaDirectPostPreprocessSchema = z
  .object({
    table: analyzeTableField,
    schema: analyzeSchemaField,
    column: analyzeColumnField,
    sampleSize: z
      .preprocess(
        directJsonNumberReg,
        z
          .number({ error: () => "sampleSize must be an integer" })
          .int("sampleSize must be an integer")
          .min(1, "sampleSize must be at least 1")
          .max(10000, "sampleSize must be at most 10000")
          .optional()
          .default(100),
      )
      .describe("Number of rows to sample"),
  })
  .strict();

/** Code Mode post-preprocess validation schema for `sqlite_json_analyze_schema`. */
export const AnalyzeJsonSchemaPostPreprocessSchema = z
  .object({
    table: analyzeTableField,
    schema: analyzeSchemaField,
    column: analyzeColumnField,
    sampleSize: buildValidatedPreprocessSchema(
      coerceAnalyzeSampleSize,
      INVALID_JSON_CORE_INPUT,
      z
        .number({ error: () => "sampleSize must be an integer" })
        .int("sampleSize must be an integer")
        .min(1, "sampleSize must be at least 1")
        .max(10000, "sampleSize must be at most 10000")
        .optional(),
      "sampleSize must be an integer",
    )
      .optional()
      .transform((v) => v ?? 100)
      .describe("Number of rows to sample"),
  })
  .strict();

/** Direct MCP handler validation pipeline for `sqlite_json_analyze_schema`. */
export const AnalyzeJsonSchemaValidationSchema = buildValidatedPreprocessSchema(
  preprocessAnalyzeJsonSchemaDirectInput,
  INVALID_JSON_CORE_INPUT,
  AnalyzeJsonSchemaDirectPostPreprocessSchema,
);

/** Code Mode handler validation pipeline for `sqlite_json_analyze_schema`. */
export const AnalyzeJsonSchemaCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessAnalyzeJsonSchemaInput(val, true),
    INVALID_JSON_CORE_INPUT,
    AnalyzeJsonSchemaPostPreprocessSchema,
  );

export type AnalyzeJsonSchemaInput = z.infer<
  typeof AnalyzeJsonSchemaDirectPostPreprocessSchema
>;

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_create_json_collection`.
 * Pure top-level `.strict()` `ZodObject` with optional Direct fields, no
 * `.default()` injectors, no top-level `.refine()` wrappers, and no Symbol
 * emissions so domain validation runs inside the handler cleanly.
 */
export const CreateJsonCollectionSchema = z
  .object({
    tableName: optionalDirectJsonString.describe(
      "Collection table name (required unless provided via an alias)",
    ),
    ...buildAliasFields(
      () => optionalDirectJsonString,
      CREATE_COLLECTION_ALIAS_GROUPS[0].aliases,
      "Alias for tableName",
    ),
    schema: optionalDirectJsonString.describe(
      "Database schema name (default: 'main', e.g., 'temp' or attached database)",
    ),
    ...buildAliasFields(
      () => optionalDirectJsonString,
      CREATE_COLLECTION_ALIAS_GROUPS[1].aliases,
      "Alias for schema",
    ),
    idColumn: optionalDirectJsonString.describe(
      "ID column name (default: 'id')",
    ),
    ...buildAliasFields(
      () => optionalDirectJsonString,
      CREATE_COLLECTION_ALIAS_GROUPS[2].aliases,
      "Alias for idColumn",
    ),
    dataColumn: optionalDirectJsonString.describe(
      "JSON data column name (default: 'data')",
    ),
    ...buildAliasFields(
      () => optionalDirectJsonString,
      CREATE_COLLECTION_ALIAS_GROUPS[3].aliases,
      "Alias for dataColumn",
    ),
    timestamps: OptionalDirectCollectionBooleanReg().describe(
      "Add created_at/updated_at columns (default: true)",
    ),
    ...buildAliasFields(
      OptionalDirectCollectionBooleanReg,
      CREATE_COLLECTION_ALIAS_GROUPS[4].aliases,
      "Alias for timestamps",
    ),
    indexes: OptionalDirectCollectionIndexesReg().describe(
      "JSON path indexes to create",
    ),
    ...buildAliasFields(
      OptionalDirectCollectionIndexesReg,
      CREATE_COLLECTION_ALIAS_GROUPS[5].aliases,
      "Alias for indexes",
    ),
  })
  .strict();

const CollectionIndexItemValidationSchema = z
  .object({
    path: z
      .preprocess(
        shieldSymbolInput,
        z
          .string()
          .transform((v) => (v.trim().startsWith("$") ? v.trim() : v)),
      )
      .describe("JSON path to index (e.g., $.name)"),
    name: z
      .preprocess(
        nullToUndefined,
        z
          .string()
          .min(1, "Index name cannot be empty")
          .refine((n) => n.trim().length > 0, {
            message: "Index name cannot be empty",
          })
          .optional()
          .transform((n) => n?.trim()),
      )
      .describe("Index name (auto-generated if omitted)"),
  })
  .strict();

const collectionTableNameField = z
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
  .describe("Collection table name");

const collectionSchemaField = z
  .preprocess(
    nullToUndefined,
    z
      .string()
      .refine((s) => s.trim().length > 0, {
        message: "Schema name cannot be empty",
      })
      .optional(),
  )
  .describe("Optional schema qualifier preserved for resolution");

const collectionIdColumnField = z
  .preprocess(
    nullToUndefined,
    z
      .string()
      .min(1, "idColumn cannot be empty")
      .refine((c) => c.trim().length > 0, {
        message: "idColumn cannot be empty",
      })
      .optional()
      .default("id"),
  )
  .describe("ID column name");

const collectionDataColumnField = z
  .preprocess(
    nullToUndefined,
    z
      .string()
      .min(1, "dataColumn cannot be empty")
      .refine((c) => c.trim().length > 0, {
        message: "dataColumn cannot be empty",
      })
      .optional()
      .default("data"),
  )
  .describe("JSON data column name");

interface CollectionColumnRefinementInput {
  readonly idColumn: string;
  readonly dataColumn: string;
  readonly timestamps: boolean;
}

const areDistinctCollectionColumns = (
  data: CollectionColumnRefinementInput,
): boolean =>
  unquoteIdentifier(data.idColumn).trim().toLowerCase() !==
  unquoteIdentifier(data.dataColumn).trim().toLowerCase();

const hasNoTimestampColumnCollision = (
  data: CollectionColumnRefinementInput,
): boolean => {
  if (!data.timestamps) return true;
  const reserved = ["created_at", "updated_at"];
  const normId = unquoteIdentifier(data.idColumn).trim().toLowerCase();
  const normData = unquoteIdentifier(data.dataColumn).trim().toLowerCase();
  return !reserved.includes(normId) && !reserved.includes(normData);
};

const COLLECTION_DISTINCT_COL_ERROR = {
  message: "idColumn and dataColumn cannot have the same name",
  path: ["dataColumn"],
};

const COLLECTION_TIMESTAMP_COL_ERROR = {
  message:
    "idColumn and dataColumn cannot be named 'created_at' or 'updated_at' when timestamps are enabled",
  path: ["idColumn"],
};

/** Direct MCP post-preprocess validation schema for `sqlite_create_json_collection`. */
export const CreateJsonCollectionDirectPostPreprocessSchema = z
  .object({
    tableName: collectionTableNameField,
    schema: collectionSchemaField,
    idColumn: collectionIdColumnField,
    dataColumn: collectionDataColumnField,
    timestamps: z
      .boolean({ error: () => "timestamps must be a boolean" })
      .optional()
      .default(true)
      .describe("Add created_at/updated_at columns"),
    indexes: z
      .preprocess(
        shieldSymbolArrayOrSelf,
        z.array(CollectionIndexItemValidationSchema),
      )
      .optional()
      .describe("JSON path indexes to create"),
  })
  .strict()
  .refine(areDistinctCollectionColumns, COLLECTION_DISTINCT_COL_ERROR)
  .refine(hasNoTimestampColumnCollision, COLLECTION_TIMESTAMP_COL_ERROR);

/** Code Mode post-preprocess validation schema for `sqlite_create_json_collection`. */
export const CreateJsonCollectionPostPreprocessSchema = z
  .object({
    tableName: collectionTableNameField,
    schema: collectionSchemaField,
    idColumn: collectionIdColumnField,
    dataColumn: collectionDataColumnField,
    timestamps: buildValidatedPreprocessSchema(
      coerceCreateCollectionBoolean,
      INVALID_JSON_CORE_INPUT,
      z.boolean({ error: () => "timestamps must be a boolean" }).optional(),
      "timestamps must be a boolean",
    )
      .optional()
      .transform((v) => v ?? true)
      .describe("Add created_at/updated_at columns"),
    indexes: buildValidatedPreprocessSchema(
      coerceCreateCollectionIndexes,
      INVALID_JSON_CORE_INPUT,
      z.array(CollectionIndexItemValidationSchema).optional(),
      "Invalid indexes: expected JSON path index array or shorthand",
    )
      .optional()
      .describe("JSON path indexes to create"),
  })
  .strict()
  .refine(areDistinctCollectionColumns, COLLECTION_DISTINCT_COL_ERROR)
  .refine(hasNoTimestampColumnCollision, COLLECTION_TIMESTAMP_COL_ERROR);

/** Direct MCP handler validation pipeline for `sqlite_create_json_collection`. */
export const CreateJsonCollectionValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCreateJsonCollectionDirectInput,
    INVALID_JSON_CORE_INPUT,
    CreateJsonCollectionDirectPostPreprocessSchema,
  );

/** Code Mode handler validation pipeline for `sqlite_create_json_collection`. */
export const CreateJsonCollectionCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessCreateJsonCollectionInput(val, true),
    INVALID_JSON_CORE_INPUT,
    CreateJsonCollectionPostPreprocessSchema,
  );

export type CreateJsonCollectionInput = z.infer<
  typeof CreateJsonCollectionDirectPostPreprocessSchema
>;
