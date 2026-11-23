import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  analyzeDirectSchemaField,
  analyzeDirectTableField,
} from "./backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  OptionalAdminString,
} from "./backup-analyze-preprocess.js";
import { preprocessPragmaDatabaseListInput } from "./integrity-optimize-preprocess.js";
import {
  OptionalAdminPragmaOptimizeMask,
  OptionalAdminPragmaValue,
  pragmaDirectNameField,
  pragmaOptimizeDirectMaskField,
  pragmaSettingsDirectValueField,
  preprocessPragmaOptimizeDirectInput,
  preprocessPragmaSettingsDirectInput,
  preprocessPragmaTableInfoDirectInput,
} from "./pragma-direct-preprocess.js";
import {
  OptionalPragmaOptimizeMask,
  OptionalPragmaValue,
  PRAGMA_OPTIMIZE_CONFLICT_GROUPS,
  PRAGMA_SETTINGS_CONFLICT_GROUPS,
  PRAGMA_TABLE_INFO_CONFLICT_GROUPS,
  pragmaNameScalarField,
  pragmaSchemaScalarField,
  pragmaTableScalarField,
  preprocessPragmaOptimizeInput,
  preprocessPragmaSettingsInput,
  preprocessPragmaTableInfoInput,
  rejectConflictingPragmaAliases,
} from "./pragma-preprocess.js";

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

export const PragmaOptimizeSchema = z
  .object({
    mask: OptionalAdminPragmaOptimizeMask.describe(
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

export const PragmaOptimizeDirectPostPreprocessSchema = z
  .object({
    mask: pragmaOptimizeDirectMaskField
      .optional()
      .describe("Optional optimization mask (default: 0xfffe)"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, PRAGMA_OPTIMIZE_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_pragma_optimize`. */
export const PragmaOptimizeValidationSchema = buildValidatedPreprocessSchema(
  preprocessPragmaOptimizeDirectInput,
  INVALID_ADMIN_INPUT,
  PragmaOptimizeDirectPostPreprocessSchema,
);

export const PragmaOptimizePostPreprocessSchema = z
  .object({
    mask: OptionalPragmaOptimizeMask,
    schema: pragmaSchemaScalarField.optional(),
    database: pragmaSchemaScalarField.optional(),
    db: pragmaSchemaScalarField.optional(),
    alias: pragmaSchemaScalarField.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, PRAGMA_OPTIMIZE_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_pragma_optimize`. */
export const PragmaOptimizeCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessPragmaOptimizeInput,
    INVALID_ADMIN_INPUT,
    PragmaOptimizePostPreprocessSchema,
  );

export const PragmaSettingsSchema = z
  .object({
    pragma: OptionalAdminString.describe(
      "PRAGMA name (e.g., 'cache_size', 'journal_mode')",
    ),
    name: OptionalAdminString.describe("Alias for pragma"),
    setting: OptionalAdminString.describe("Alias for pragma"),
    value: OptionalAdminPragmaValue.describe("Value to set (omit to only read)"),
    newValue: OptionalAdminPragmaValue.describe("Alias for value"),
    new_value: OptionalAdminPragmaValue.describe("Alias for value"),
    val: OptionalAdminPragmaValue.describe("Alias for value"),
    schema: OptionalAdminString.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const PragmaSettingsDirectPostPreprocessSchema = z
  .object({
    pragma: pragmaDirectNameField.describe(
      "PRAGMA name (e.g., 'cache_size', 'journal_mode')",
    ),
    name: pragmaDirectNameField.optional().describe("Alias for pragma"),
    setting: pragmaDirectNameField.optional().describe("Alias for pragma"),
    value: pragmaSettingsDirectValueField
      .optional()
      .describe("Value to set (omit to only read)"),
    newValue: pragmaSettingsDirectValueField
      .optional()
      .describe("Alias for value"),
    new_value: pragmaSettingsDirectValueField
      .optional()
      .describe("Alias for value"),
    val: pragmaSettingsDirectValueField
      .optional()
      .describe("Alias for value"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, PRAGMA_SETTINGS_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_pragma_settings`. */
export const PragmaSettingsValidationSchema = buildValidatedPreprocessSchema(
  preprocessPragmaSettingsDirectInput,
  INVALID_ADMIN_INPUT,
  PragmaSettingsDirectPostPreprocessSchema,
);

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
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, PRAGMA_SETTINGS_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_pragma_settings`. */
export const PragmaSettingsCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessPragmaSettingsInput,
    INVALID_ADMIN_INPUT,
    PragmaSettingsPostPreprocessSchema,
  );

export const PragmaTableInfoSchema = z
  .object({
    table: OptionalAdminString.describe(
      "Table name to get column information for",
    ),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const PragmaTableInfoDirectPostPreprocessSchema = z
  .object({
    table: analyzeDirectTableField.describe(
      "Table name to get column information for",
    ),
    tableName: analyzeDirectTableField.optional().describe("Alias for table"),
    tbl: analyzeDirectTableField.optional().describe("Alias for table"),
    target: analyzeDirectTableField.optional().describe("Alias for table"),
    name: analyzeDirectTableField.optional().describe("Alias for table"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(
      data,
      ctx,
      PRAGMA_TABLE_INFO_CONFLICT_GROUPS,
    );
  });

/** Direct MCP handler validation schema for `sqlite_pragma_table_info`. */
export const PragmaTableInfoValidationSchema = buildValidatedPreprocessSchema(
  preprocessPragmaTableInfoDirectInput,
  INVALID_ADMIN_INPUT,
  PragmaTableInfoDirectPostPreprocessSchema,
);

export const PragmaTableInfoPostPreprocessSchema = z
  .object({
    table: pragmaTableScalarField.describe(
      "Table name to get column information for",
    ),
    tableName: pragmaTableScalarField.optional().describe("Alias for table"),
    table_name: pragmaTableScalarField.optional().describe("Alias for table"),
    tbl: pragmaTableScalarField.optional().describe("Alias for table"),
    target: pragmaTableScalarField.optional().describe("Alias for table"),
    name: pragmaTableScalarField.optional().describe("Alias for table"),
    schema: pragmaSchemaScalarField
      .optional()
      .describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: pragmaSchemaScalarField.optional().describe("Alias for schema"),
    db: pragmaSchemaScalarField.optional().describe("Alias for schema"),
    alias: pragmaSchemaScalarField.optional().describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(
      data,
      ctx,
      PRAGMA_TABLE_INFO_CONFLICT_GROUPS,
    );
  });

/** Code Mode handler validation schema for `sqlite_pragma_table_info`. */
export const PragmaTableInfoCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessPragmaTableInfoInput,
    INVALID_ADMIN_INPUT,
    PragmaTableInfoPostPreprocessSchema,
  );

export const PragmaDatabaseListSchema = z.object({}).strict();

export const PragmaDatabaseListValidationSchema = buildValidatedPreprocessSchema(
  preprocessPragmaDatabaseListInput,
  INVALID_ADMIN_INPUT,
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

export type PragmaTableInfoInput = z.infer<
  typeof PragmaTableInfoValidationSchema
>;

export type PragmaDatabaseListInput = z.infer<
  typeof PragmaDatabaseListValidationSchema
>;

