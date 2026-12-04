import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  ANALYZE_CONFLICT_GROUPS,
  ANALYZE_DIRECT_CONFLICT_GROUPS,
} from "./backup-analyze-conflict-helpers.js";
import {
  analyzeDirectSchemaField,
  analyzeDirectTableField,
  preprocessAnalyzeDirectInput,
} from "./backup-analyze-direct-preprocess.js";
import {
  analyzeSchemaField,
  analyzeTableField,
  INVALID_ADMIN_INPUT,
  OptionalAdminString,
  preprocessAnalyzeInput,
} from "./backup-analyze-preprocess.js";
import {
  OPTIMIZE_DIRECT_CONFLICT_GROUPS,
  OptionalAdminBoolean,
  preprocessOptimizeDirectInput,
} from "./integrity-optimize-direct-preprocess.js";
import {
  OPTIMIZE_CONFLICT_GROUPS,
  OptionalOptimizeBoolean,
  preprocessOptimizeInput,
} from "./integrity-optimize-preprocess.js";
import {
  preprocessVacuumInput,
  VACUUM_CONFLICT_GROUPS,
  VacuumAnalyzeField,
  vacuumSchemaField,
} from "./vacuum-preprocess.js";
import { rejectConflictingPragmaAliases } from "./pragma-preprocess.js";
import { preprocessVacuumDirectInput } from "./vacuum-direct-preprocess.js";

export const AnalyzeSchema = z
  .object({
    table: OptionalAdminString.describe("Specific table or index to analyze (default: all)"),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    index: OptionalAdminString.describe("Alias for table"),
    indexName: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Specific schema to analyze within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const AnalyzeDirectPostPreprocessSchema = z
  .object({
    table: analyzeDirectTableField
      .optional()
      .describe("Specific table or index to analyze (default: all)"),
    tableName: analyzeDirectTableField.optional().describe("Alias for table"),
    tbl: analyzeDirectTableField.optional().describe("Alias for table"),
    target: analyzeDirectTableField.optional().describe("Alias for table"),
    index: analyzeDirectTableField.optional().describe("Alias for table"),
    indexName: analyzeDirectTableField.optional().describe("Alias for table"),
    name: analyzeDirectTableField.optional().describe("Alias for table"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to analyze within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, ANALYZE_DIRECT_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_analyze`. */
export const AnalyzeValidationSchema = buildValidatedPreprocessSchema(
  preprocessAnalyzeDirectInput,
  INVALID_ADMIN_INPUT,
  AnalyzeDirectPostPreprocessSchema,
);

export const AnalyzePostPreprocessSchema = z
  .object({
    table: analyzeTableField.optional().describe("Specific table or index to analyze (default: all)"),
    tableName: analyzeTableField.optional().describe("Alias for table"),
    table_name: analyzeTableField.optional().describe("Alias for table"),
    tbl: analyzeTableField.optional().describe("Alias for table"),
    target: analyzeTableField.optional().describe("Alias for table"),
    index: analyzeTableField.optional().describe("Alias for table"),
    indexName: analyzeTableField.optional().describe("Alias for table"),
    index_name: analyzeTableField.optional().describe("Alias for table"),
    name: analyzeTableField.optional().describe("Alias for table"),
    schema: analyzeSchemaField
      .optional()
      .describe("Specific schema to analyze within (e.g., 'main', 'temp', or an attached database name)."),
    database: analyzeSchemaField.optional().describe("Alias for schema"),
    db: analyzeSchemaField.optional().describe("Alias for schema"),
    alias: analyzeSchemaField.optional().describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, ANALYZE_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_analyze`. */
export const AnalyzeCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessAnalyzeInput,
  INVALID_ADMIN_INPUT,
  AnalyzePostPreprocessSchema,
);

export const OptimizeSchema = z
  .object({
    table: OptionalAdminString.describe("Specific table or index to optimize"),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    index: OptionalAdminString.describe("Alias for table"),
    indexName: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    reindex: OptionalAdminBoolean.describe(
      "Whether to reindex the database or table (default: false)",
    ),
    analyze: OptionalAdminBoolean.describe(
      "Whether to run ANALYZE (default: true)",
    ),
  })
  .strict();

export const OptimizeDirectPostPreprocessSchema = z
  .object({
    table: analyzeDirectTableField
      .optional()
      .describe("Specific table or index to optimize"),
    tableName: analyzeDirectTableField.optional().describe("Alias for table"),
    tbl: analyzeDirectTableField.optional().describe("Alias for table"),
    target: analyzeDirectTableField.optional().describe("Alias for table"),
    index: analyzeDirectTableField.optional().describe("Alias for table"),
    indexName: analyzeDirectTableField.optional().describe("Alias for table"),
    name: analyzeDirectTableField.optional().describe("Alias for table"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    reindex: z
      .boolean()
      .default(false)
      .describe("Whether to reindex the database or table (default: false)"),
    analyze: z
      .boolean()
      .default(true)
      .describe("Whether to run ANALYZE (default: true)"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, OPTIMIZE_DIRECT_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_optimize`. */
export const OptimizeValidationSchema = buildValidatedPreprocessSchema(
  preprocessOptimizeDirectInput,
  INVALID_ADMIN_INPUT,
  OptimizeDirectPostPreprocessSchema,
);

export const OptimizePostPreprocessSchema = z
  .object({
    table: analyzeTableField.optional().describe("Specific table or index to optimize"),
    tableName: analyzeTableField.optional().describe("Alias for table"),
    table_name: analyzeTableField.optional().describe("Alias for table"),
    tbl: analyzeTableField.optional().describe("Alias for table"),
    target: analyzeTableField.optional().describe("Alias for table"),
    index: analyzeTableField.optional().describe("Alias for table"),
    indexName: analyzeTableField.optional().describe("Alias for table"),
    index_name: analyzeTableField.optional().describe("Alias for table"),
    name: analyzeTableField.optional().describe("Alias for table"),
    schema: analyzeSchemaField
      .optional()
      .describe(
        "Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeSchemaField.optional().describe("Alias for schema"),
    db: analyzeSchemaField.optional().describe("Alias for schema"),
    alias: analyzeSchemaField.optional().describe("Alias for schema"),
    reindex: OptionalOptimizeBoolean.default(false).describe(
      "Whether to reindex the database or table (default: false)",
    ),
    analyze: OptionalOptimizeBoolean.default(true).describe(
      "Whether to run ANALYZE (default: true)",
    ),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, OPTIMIZE_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_optimize`. */
export const OptimizeCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessOptimizeInput,
  INVALID_ADMIN_INPUT,
  OptimizePostPreprocessSchema,
);

export const VacuumSchema = z
  .object({
    schema: OptionalAdminString.describe(
      "Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main.",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    analyze: OptionalAdminBoolean.describe("Run ANALYZE after VACUUM"),
  })
  .strict();

export const VacuumDirectPostPreprocessSchema = z
  .object({
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main.",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    analyze: z.boolean().default(true).describe("Run ANALYZE after VACUUM"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, VACUUM_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_vacuum`. */
export const VacuumValidationSchema = buildValidatedPreprocessSchema(
  preprocessVacuumDirectInput,
  INVALID_ADMIN_INPUT,
  VacuumDirectPostPreprocessSchema,
);

export const VacuumPostPreprocessSchema = z
  .object({
    schema: vacuumSchemaField
      .optional()
      .describe(
        "Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main.",
      ),
    database: vacuumSchemaField.optional().describe("Alias for schema"),
    alias: vacuumSchemaField.optional().describe("Alias for schema"),
    db: vacuumSchemaField.optional().describe("Alias for schema"),
    analyze: VacuumAnalyzeField.describe("Run ANALYZE after VACUUM"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, VACUUM_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_vacuum`. */
export const VacuumCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessVacuumInput,
  INVALID_ADMIN_INPUT,
  VacuumPostPreprocessSchema,
);

export const VacuumOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
  sizeChange: z.object({ before: z.number(), after: z.number(), saved: z.number() }).optional(),
}).extend(ErrorResponseFields.shape);

export const AnalyzeOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  tablesAnalyzed: z.number().optional(),
  durationMs: z.number().optional(),
}).extend(ErrorResponseFields.shape);

export const OptimizeOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  operations: z.array(z.string()).optional(),
  durationMs: z.number().optional(),
}).extend(ErrorResponseFields.shape);

export type AnalyzeInput = z.infer<typeof AnalyzeValidationSchema>;
export type OptimizeInput = z.infer<typeof OptimizeValidationSchema>;
export type VacuumInput = z.infer<typeof VacuumValidationSchema>;


