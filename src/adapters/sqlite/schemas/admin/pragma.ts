import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import { OptionalAdminString } from "./backup-analyze-preprocess.js";
import { preprocessPragmaDatabaseListInput } from "./integrity-optimize-preprocess.js";
import {
  OptionalPragmaOptimizeMask,
  OptionalPragmaValue,
  pragmaNameScalarField,
  pragmaSchemaScalarField,
  preprocessPragmaOptimizeInput,
  preprocessPragmaSettingsInput,
} from "./pragma-preprocess.js";

const stripNullOptionalFields = (
  val: unknown,
  keys: readonly string[],
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  for (const k of keys) {
    if (copy[k] === null) {
      copy[k] = undefined;
    }
  }
  return copy;
};
const DatabaseListEntrySchema = z.object({
  seq: z.number(),
  name: z.string(),
  file: z.string(),
});

const PragmaTableInfoColumnSchema = z.object({
  cid: z.number(),
  name: z.string(),
  type: z.string(),
  notNull: z.boolean(),
  defaultValue: z.unknown().nullable(),
  pk: z.number(),
});

const pragmaTableField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

const pragmaSchemaField = z
  .string()
  .trim()
  .min(1, "Schema cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

export const PragmaOptimizeSchema = z
  .object({
    mask: OptionalPragmaOptimizeMask.describe(
      "Optional optimization mask (default: 0xfffe)",
    ),
    schema: OptionalAdminString.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const PragmaOptimizePostPreprocessSchema = z
  .object({
    mask: OptionalPragmaOptimizeMask,
    schema: pragmaSchemaScalarField.optional(),
    database: pragmaSchemaScalarField.optional(),
    db: pragmaSchemaScalarField.optional(),
    alias: pragmaSchemaScalarField.optional(),
  })
  .strict();

export const PragmaOptimizeValidationSchema = z.preprocess(
  preprocessPragmaOptimizeInput,
  PragmaOptimizePostPreprocessSchema,
);

export const PragmaSettingsSchema = z
  .object({
    pragma: OptionalAdminString.describe(
      "PRAGMA name (e.g., 'cache_size', 'journal_mode')",
    ),
    name: OptionalAdminString.describe("Alias for pragma"),
    setting: OptionalAdminString.describe("Alias for pragma"),
    value: OptionalPragmaValue.describe("Value to set (omit to only read)"),
    newValue: OptionalPragmaValue.describe("Alias for value"),
    new_value: OptionalPragmaValue.describe("Alias for value"),
    val: OptionalPragmaValue.describe("Alias for value"),
    schema: OptionalAdminString.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const PragmaSettingsPostPreprocessSchema = z
  .object({
    pragma: pragmaNameScalarField,
    name: pragmaNameScalarField.optional(),
    setting: pragmaNameScalarField.optional(),
    value: OptionalPragmaValue,
    newValue: OptionalPragmaValue,
    new_value: OptionalPragmaValue,
    val: OptionalPragmaValue,
    schema: pragmaSchemaScalarField.optional(),
    database: pragmaSchemaScalarField.optional(),
    db: pragmaSchemaScalarField.optional(),
    alias: pragmaSchemaScalarField.optional(),
  })
  .strict();

export const PragmaSettingsValidationSchema = z.preprocess(
  preprocessPragmaSettingsInput,
  PragmaSettingsPostPreprocessSchema,
);

export const PragmaTableInfoSchema = z.preprocess(
  (val) => {
    const preStripped = stripNullOptionalFields(val, [
      "tableName",
      "table_name",
      "tbl",
      "target",
      "name",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    if (isRecord(preStripped)) {
      if (preStripped["table_name"] === undefined) {
        Reflect.deleteProperty(preStripped, "table_name");
      }
      const tableKeys = [
        "table",
        "tableName",
        "table_name",
        "tbl",
        "target",
        "name",
      ];
      const hasValidTable = tableKeys.some(
        (k) =>
          typeof preStripped[k] === "string" && preStripped[k].trim() !== "",
      );
      if (hasValidTable) {
        for (const k of ["tableName", "table_name", "tbl", "target", "name"]) {
          if (
            typeof preStripped[k] === "string" &&
            preStripped[k].trim() === ""
          ) {
            Reflect.deleteProperty(preStripped, k);
          }
        }
      }
      const hasValidSchema = ["schema", "database", "db", "alias"].some(
        (k) =>
          typeof preStripped[k] === "string" && preStripped[k].trim() !== "",
      );
      if (hasValidSchema || (hasValidTable && preStripped["schema"] === undefined)) {
        for (const k of ["database", "db", "alias"]) {
          if (
            typeof preStripped[k] === "string" &&
            preStripped[k].trim() === ""
          ) {
            Reflect.deleteProperty(preStripped, k);
          }
        }
      }
    }
    return resolveAliasesMoved(preStripped, {
      tableName: "table",
      table_name: "table",
      tbl: "table",
      target: "table",
      name: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
    });
  },
  z
    .object({
      table: pragmaTableField.describe(
        "Table name to get column information for",
      ),
      tableName: pragmaTableField.optional().describe("Alias for table"),
      tbl: pragmaTableField.optional().describe("Alias for table"),
      target: pragmaTableField.optional().describe("Alias for table"),
      name: pragmaTableField.optional().describe("Alias for table"),
      schema: pragmaSchemaField
        .optional()
        .describe(
          "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
        ),
      database: pragmaSchemaField.optional().describe("Alias for schema"),
      db: pragmaSchemaField.optional().describe("Alias for schema"),
      alias: pragmaSchemaField.optional().describe("Alias for schema"),
    })
    .strict(),
);

export const PragmaDatabaseListSchema = z.object({}).strict();

export const PragmaDatabaseListValidationSchema = z.preprocess(
  preprocessPragmaDatabaseListInput,
  PragmaDatabaseListSchema,
);

export const PragmaDatabaseListOutputSchema = z
  .object({
    success: z.boolean(),
    databases: z.array(DatabaseListEntrySchema).optional(),
    configuredPath: z.string().optional(),
    note: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaOptimizeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    durationMs: z.number().optional(),
    queries: z.array(z.string()).optional().describe("Analysis queries returned when mask includes 0x01"),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaSettingsOutputSchema = z
  .object({
    success: z.boolean(),
    pragma: z.string().optional(),
    value: z.unknown().optional(),
    oldValue: z.unknown().optional(),
    newValue: z.unknown().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaTableInfoOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    columns: z.array(PragmaTableInfoColumnSchema).optional(),
  })
  .extend(ErrorResponseFields.shape);

export type PragmaOptimizeInput = z.infer<typeof PragmaOptimizeValidationSchema>;

export type PragmaSettingsInput = z.infer<typeof PragmaSettingsValidationSchema>;

export type PragmaTableInfoInput = z.infer<typeof PragmaTableInfoSchema>;

export type PragmaDatabaseListInput = z.infer<
  typeof PragmaDatabaseListValidationSchema
>;

