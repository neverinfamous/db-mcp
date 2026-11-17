/**
 * Json AnalyzeSchema & CreateJsonCollection Dual-Schemas
 *
 * Registration schemas (`AnalyzeJsonSchemaSchema`, `CreateJsonCollectionSchema`)
 * remain pure top-level `.strict()` `ZodObject` definitions without `.default()`
 * injectors or top-level `.refine()`/`.preprocess()` wrappers so MCP `tools/list`
 * exposes complete JSON Schema types/descriptions with `additionalProperties: false`.
 * Handler validation schemas (`*ValidationSchema`) normalize aliases, unwrap
 * clean containers, reject dirty containers/non-plain inputs, and enforce bounds
 * and column-collision invariants.
 */

import { z } from "zod";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import {
  ANALYZE_SCHEMA_ALIAS_GROUPS,
  CREATE_COLLECTION_ALIAS_GROUPS,
  INVALID_JSON_CORE_INPUT,
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  coerceCreateCollectionIndexes,
  preprocessAnalyzeJsonSchemaInput,
  preprocessCreateJsonCollectionInput,
} from "./admin-collection-preprocess.js";
import { coerceOptionalJsonRegistrationString } from "./core-preprocess.js";

export {
  ANALYZE_SCHEMA_ALIAS_GROUPS,
  CREATE_COLLECTION_ALIAS_GROUPS,
  INVALID_JSON_CORE_INPUT,
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  coerceCreateCollectionIndexes,
  preprocessAnalyzeJsonSchemaInput,
  preprocessCreateJsonCollectionInput,
};

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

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

const OptionalAnalyzeSampleSizeReg = (): z.ZodType =>
  z.preprocess(coerceAnalyzeSampleSize, z.number().int().optional());

const OptionalCollectionStringReg = (): z.ZodType =>
  z.preprocess(coerceOptionalJsonRegistrationString, z.string().optional());

const OptionalCollectionBooleanReg = (): z.ZodType =>
  z.preprocess(coerceCreateCollectionBoolean, z.boolean().optional());

const CollectionIndexItemRegSchema = z
  .object({
    path: z.string().describe("JSON path to index (e.g., $.name)"),
    name: OptionalCollectionStringReg().describe(
      "Index name (auto-generated if omitted)",
    ),
  })
  .strict();

const OptionalCollectionIndexesReg = (): z.ZodType =>
  z.preprocess(
    coerceCreateCollectionIndexes,
    z.array(CollectionIndexItemRegSchema).optional(),
  );

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_json_analyze_schema`.
 * Pure top-level `.strict()` `ZodObject` with optional fields and no `.default()`
 * injectors so `tools/list` exposes full JSON Schema and aliases pass through.
 */
export const AnalyzeJsonSchemaSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    sampleSize: OptionalAnalyzeSampleSizeReg().describe(
      "Number of rows to sample (default: 100, min: 1, max: 10000)",
    ),
    ...buildAliasFields(
      OptionalAnalyzeSampleSizeReg,
      ANALYZE_SCHEMA_ALIAS_GROUPS[3].aliases,
      "Alias for sampleSize",
    ),
  })
  .strict();

export const AnalyzeJsonSchemaPostPreprocessSchema = z
  .object({
    table: z
      .string({
        error: (issue) =>
          issue.input === undefined ? "Table name is required" : undefined,
      })
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    column: z
      .string({
        error: (issue) =>
          issue.input === undefined ? "Column name is required" : undefined,
      })
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column to analyze"),
    sampleSize: z
      .preprocess(
        coerceAnalyzeSampleSize,
        z.number().int().min(1).max(10000).optional().default(100),
      )
      .describe("Number of rows to sample"),
  })
  .strict();

export const AnalyzeJsonSchemaValidationSchema = z.preprocess(
  (val) => preprocessAnalyzeJsonSchemaInput(val, false),
  AnalyzeJsonSchemaPostPreprocessSchema,
);

export type AnalyzeJsonSchemaInput = z.infer<
  typeof AnalyzeJsonSchemaValidationSchema
>;

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_create_json_collection`.
 * Pure top-level `.strict()` `ZodObject` with optional fields, no `.default()`
 * injectors, and no top-level `.refine()` wrappers so domain validation runs
 * inside the handler and emits structured `{ success: false, ... }` payloads.
 */
export const CreateJsonCollectionSchema = z
  .object({
    tableName: OptionalCollectionStringReg().describe(
      "Collection table name (required unless provided via an alias)",
    ),
    ...buildAliasFields(
      OptionalCollectionStringReg,
      CREATE_COLLECTION_ALIAS_GROUPS[0].aliases,
      "Alias for tableName",
    ),
    schema: OptionalCollectionStringReg().describe(
      "Database schema name (default: 'main', e.g., 'temp' or attached database)",
    ),
    ...buildAliasFields(
      OptionalCollectionStringReg,
      CREATE_COLLECTION_ALIAS_GROUPS[1].aliases,
      "Alias for schema",
    ),
    idColumn: OptionalCollectionStringReg().describe(
      "ID column name (default: 'id')",
    ),
    ...buildAliasFields(
      OptionalCollectionStringReg,
      CREATE_COLLECTION_ALIAS_GROUPS[2].aliases,
      "Alias for idColumn",
    ),
    dataColumn: OptionalCollectionStringReg().describe(
      "JSON data column name (default: 'data')",
    ),
    ...buildAliasFields(
      OptionalCollectionStringReg,
      CREATE_COLLECTION_ALIAS_GROUPS[3].aliases,
      "Alias for dataColumn",
    ),
    timestamps: OptionalCollectionBooleanReg().describe(
      "Add created_at/updated_at columns (default: true)",
    ),
    ...buildAliasFields(
      OptionalCollectionBooleanReg,
      CREATE_COLLECTION_ALIAS_GROUPS[4].aliases,
      "Alias for timestamps",
    ),
    indexes: OptionalCollectionIndexesReg().describe(
      "JSON path indexes to create",
    ),
    ...buildAliasFields(
      OptionalCollectionIndexesReg,
      CREATE_COLLECTION_ALIAS_GROUPS[5].aliases,
      "Alias for indexes",
    ),
  })
  .strict();

const CollectionIndexItemValidationSchema = z
  .object({
    path: z
      .string()
      .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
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

export const CreateJsonCollectionPostPreprocessSchema = z
  .object({
    tableName: z
      .string({
        error: (issue) =>
          issue.input === undefined ? "Table name is required" : undefined,
      })
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Collection table name"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Optional schema qualifier preserved for resolution"),
    idColumn: z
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
      .describe("ID column name"),
    dataColumn: z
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
      .describe("JSON data column name"),
    timestamps: z
      .preprocess(
        coerceCreateCollectionBoolean,
        z.boolean().optional().default(true),
      )
      .describe("Add created_at/updated_at columns"),
    indexes: z
      .preprocess(
        coerceCreateCollectionIndexes,
        z.array(CollectionIndexItemValidationSchema).optional(),
      )
      .describe("JSON path indexes to create"),
  })
  .strict()
  .refine(
    (data) =>
      unquoteIdentifier(data.idColumn).trim().toLowerCase() !==
      unquoteIdentifier(data.dataColumn).trim().toLowerCase(),
    {
      message: "idColumn and dataColumn cannot have the same name",
      path: ["dataColumn"],
    },
  )
  .refine(
    (data) => {
      if (!data.timestamps) return true;
      const reserved = ["created_at", "updated_at"];
      const normId = unquoteIdentifier(data.idColumn).trim().toLowerCase();
      const normData = unquoteIdentifier(data.dataColumn).trim().toLowerCase();
      return !reserved.includes(normId) && !reserved.includes(normData);
    },
    {
      message:
        "idColumn and dataColumn cannot be named 'created_at' or 'updated_at' when timestamps are enabled",
      path: ["idColumn"],
    },
  );

export const CreateJsonCollectionValidationSchema = z.preprocess(
  (val) => preprocessCreateJsonCollectionInput(val, false),
  CreateJsonCollectionPostPreprocessSchema,
);

export type CreateJsonCollectionInput = z.infer<
  typeof CreateJsonCollectionValidationSchema
>;
