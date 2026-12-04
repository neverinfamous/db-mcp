import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  INVALID_GRAPH_DIRECT_INPUT,
  preprocessGraphCodeModeContainer,
} from "./dependencies-preprocess.js";
import {
  coerceBoolean,
  normalizeSections,
  SchemaSnapshotShape,
} from "./snapshot.js";
import { normalizeDiffEndpoint } from "./diff-endpoint.js";
import {
  INVALID_CONSTRAINT_DIRECT_INPUT,
  INVALID_DIFF_DIRECT_INPUT,
  directIntrospectionAnalysisNullToUndefined,
  preprocessConstraintAnalysisDirectInput,
  preprocessSchemaDiffDirectInput,
  unwrapSingleTableInput,
} from "./constraints-diff-preprocess.js";

export { normalizeDiffEndpoint };

const CONSTRAINT_CHECKS = [
  "missing_pk",
  "missing_not_null",
  "unindexed_fk",
  "missing_fk",
] as const;

const DIFF_SECTIONS = ["tables", "views", "indexes", "triggers"] as const;

export const ColumnChangeSchema = z.object({
  type: z.enum([
    "column_added",
    "column_removed",
    "column_type_changed",
    "column_nullable_changed",
    "column_pk_changed",
    "column_default_changed",
    "column_count_changed",
  ]),
  column: z.string().optional(),
  baseline: z.string().optional(),
  target: z.string().optional(),
});

export const SqlBodyChangeSchema = z.object({
  name: z.string(),
  table: z.string().optional(),
  baselineSql: z.string(),
  targetSql: z.string(),
});

export const NamedWithTableSchema = z.object({
  name: z.string(),
  table: z.string(),
});

export const ConstraintAnalysisOutputSchema = z
  .object({
    success: z.boolean(),
    findings: z
      .array(
        z.object({
          type: z.string(),
          severity: z.enum(["info", "warning", "error"]),
          table: z.string(),
          description: z.string(),
          suggestion: z.string().optional(),
        }),
      )
      .optional(),
    summary: z
      .object({
        totalFindings: z.number(),
        byType: z.record(z.string(), z.number()),
        bySeverity: z.record(z.string(), z.number()),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list
// and Direct MCP validates literal inputs deterministically.
export const ConstraintAnalysisSchema = z
  .object({
    table: z
      .preprocess(
        directIntrospectionAnalysisNullToUndefined,
        z.string().optional(),
      )
      .describe("Analyze constraints for a specific table only"),
    checks: z
      .preprocess(
        directIntrospectionAnalysisNullToUndefined,
        z.array(z.enum(CONSTRAINT_CHECKS)).optional(),
      )
      .describe("Specific checks to run (default: all)"),
    excludeSystemTables: z
      .preprocess(
        directIntrospectionAnalysisNullToUndefined,
        z.boolean().optional(),
      )
      .describe(
        "Exclude SpatiaLite system tables from constraint analysis (default: true)",
      ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_constraint_analysis`. */
export const ConstraintAnalysisDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .trim()
      .min(1, "Table name cannot be empty")
      .optional()
      .describe("Analyze constraints for a specific table only"),
    checks: z
      .array(z.enum(CONSTRAINT_CHECKS))
      .optional()
      .describe("Specific checks to run (default: all)"),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables from constraint analysis (default: true)",
      ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_constraint_analysis`. */
export const ConstraintAnalysisValidationSchema = buildValidatedPreprocessSchema(
  preprocessConstraintAnalysisDirectInput,
  INVALID_CONSTRAINT_DIRECT_INPUT,
  ConstraintAnalysisDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_constraint_analysis`. */
export const ConstraintAnalysisPostPreprocessSchema = z
  .object({
    table: z
      .preprocess(
        unwrapSingleTableInput,
        z.string().trim().min(1, "Table name cannot be empty").optional(),
      )
      .describe("Analyze constraints for a specific table only"),
    checks: z
      .preprocess(
        normalizeSections,
        z.array(z.enum(CONSTRAINT_CHECKS)).optional(),
      )
      .optional()
      .describe("Specific checks to run (default: all)"),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables from constraint analysis (default: true)",
        ),
    ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_constraint_analysis`. */
export const ConstraintAnalysisCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGraphCodeModeContainer,
    INVALID_GRAPH_DIRECT_INPUT,
    ConstraintAnalysisPostPreprocessSchema,
  );

export type ConstraintAnalysisInput = z.infer<typeof ConstraintAnalysisSchema>;

export const SchemaDiffOutputSchema = z
  .object({
    success: z.boolean(),
    sections: z
      .object({
        tables: z
          .object({
            added: z.array(z.object({ name: z.string() })),
            removed: z.array(z.object({ name: z.string() })),
            modified: z.array(
              z.object({
                name: z.string(),
                changes: z.array(ColumnChangeSchema),
              }),
            ),
          })
          .optional(),
        views: z
          .object({
            added: z.array(z.object({ name: z.string() })),
            removed: z.array(z.object({ name: z.string() })),
            modified: z.array(SqlBodyChangeSchema),
          })
          .optional(),
        indexes: z
          .object({
            added: z.array(NamedWithTableSchema),
            removed: z.array(NamedWithTableSchema),
            modified: z.array(SqlBodyChangeSchema),
          })
          .optional(),
        triggers: z
          .object({
            added: z.array(NamedWithTableSchema),
            removed: z.array(NamedWithTableSchema),
            modified: z.array(SqlBodyChangeSchema),
          })
          .optional(),
      })
      .optional(),
    summary: z
      .object({
        totalChanges: z.number(),
        added: z.number(),
        removed: z.number(),
        modified: z.number(),
        severity: z.enum(["none", "low", "medium", "high"]),
      })
      .optional(),
    comparedAt: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const SchemaDiffDirectColumnSchema = z
  .object({
    name: z.string(),
    type: z.preprocess(
      directIntrospectionAnalysisNullToUndefined,
      z.string().optional(),
    ),
    nullable: z.preprocess(
      directIntrospectionAnalysisNullToUndefined,
      z.boolean().optional(),
    ),
    primaryKey: z.preprocess(
      directIntrospectionAnalysisNullToUndefined,
      z.boolean().optional(),
    ),
    defaultValue: z.unknown().optional(),
  })
  .strict();

export const SchemaDiffDirectSnapshotShape = z
  .object({
    tables: z.preprocess(
      directIntrospectionAnalysisNullToUndefined,
      z
        .array(
          z
            .object({
              name: z.string(),
              columnCount: z.preprocess(
                directIntrospectionAnalysisNullToUndefined,
                z.number().optional(),
              ),
              rowCount: z.preprocess(
                directIntrospectionAnalysisNullToUndefined,
                z.number().optional(),
              ),
              columns: z.preprocess(
                directIntrospectionAnalysisNullToUndefined,
                z.array(SchemaDiffDirectColumnSchema).optional(),
              ),
            })
            .strict(),
        )
        .optional(),
    ),
    views: z.preprocess(
      directIntrospectionAnalysisNullToUndefined,
      z
        .array(z.object({ name: z.string(), sql: z.string() }).strict())
        .optional(),
    ),
    indexes: z.preprocess(
      directIntrospectionAnalysisNullToUndefined,
      z
        .array(
          z
            .object({
              name: z.string(),
              table: z.string(),
              unique: z.preprocess(
                directIntrospectionAnalysisNullToUndefined,
                z.boolean().optional(),
              ),
              sql: z.string(),
            })
            .strict(),
        )
        .optional(),
    ),
    triggers: z.preprocess(
      directIntrospectionAnalysisNullToUndefined,
      z
        .array(
          z
            .object({
              name: z.string(),
              table: z.string(),
              sql: z.string(),
            })
            .strict(),
        )
        .optional(),
    ),
  })
  .strict();

export const SchemaDiffSchema = z
  .object({
    baseline: z
      .union([z.literal("current"), SchemaDiffDirectSnapshotShape])
      .optional()
      .describe(
        "Baseline schema — 'current' to snapshot live DB, or an inline snapshot object from a previous sqlite_schema_snapshot call",
      ),
    target: z
      .union([z.literal("current"), SchemaDiffDirectSnapshotShape])
      .optional()
      .describe(
        "Target schema to compare against baseline — 'current' to snapshot live DB, or an inline snapshot object",
      ),
    sections: z
      .preprocess(
        directIntrospectionAnalysisNullToUndefined,
        z.array(z.enum(DIFF_SECTIONS)).optional(),
      )
      .describe("Sections to compare (default: all)"),
    excludeSystemTables: z
      .preprocess(
        directIntrospectionAnalysisNullToUndefined,
        z.boolean().optional(),
      )
      .describe(
        "Exclude SpatiaLite system tables when capturing live schema (default: true)",
      ),
  })
  .strict();

const NonEmptyDirectSnapshotNameSchema = z
  .string()
  .refine((val) => val.trim().length > 0, "Name cannot be empty");

const SchemaDiffDirectSnapshotValidationShape = z
  .object({
    tables: z
      .array(
        z
          .object({
            name: NonEmptyDirectSnapshotNameSchema,
            columnCount: z.number().int().nonnegative().optional(),
            rowCount: z.number().int().nonnegative().optional(),
            columns: z
              .array(
                z
                  .object({
                    name: NonEmptyDirectSnapshotNameSchema,
                    type: z.string().optional().default("UNKNOWN"),
                    nullable: z.boolean().optional().default(true),
                    primaryKey: z.boolean().optional().default(false),
                    defaultValue: z.unknown().optional(),
                  })
                  .strict(),
              )
              .optional(),
          })
          .strict(),
      )
      .optional(),
    views: z
      .array(
        z
          .object({
            name: NonEmptyDirectSnapshotNameSchema,
            sql: z.string(),
          })
          .strict(),
      )
      .optional(),
    indexes: z
      .array(
        z
          .object({
            name: NonEmptyDirectSnapshotNameSchema,
            table: NonEmptyDirectSnapshotNameSchema,
            unique: z.boolean().optional().default(false),
            sql: z.string(),
          })
          .strict(),
      )
      .optional(),
    triggers: z
      .array(
        z
          .object({
            name: NonEmptyDirectSnapshotNameSchema,
            table: NonEmptyDirectSnapshotNameSchema,
            sql: z.string(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_schema_diff`. */
export const SchemaDiffDirectPostPreprocessSchema = z
  .object({
    baseline: z
      .union([z.literal("current"), SchemaDiffDirectSnapshotValidationShape])
      .describe(
        "Baseline schema — 'current' to snapshot live DB, or an inline snapshot object from a previous sqlite_schema_snapshot call",
      ),
    target: z
      .union([z.literal("current"), SchemaDiffDirectSnapshotValidationShape])
      .describe(
        "Target schema to compare against baseline — 'current' to snapshot live DB, or an inline snapshot object",
      ),
    sections: z
      .array(z.enum(DIFF_SECTIONS))
      .optional()
      .describe("Sections to compare (default: all)"),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables when capturing live schema (default: true)",
      ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_schema_diff`. */
export const SchemaDiffValidationSchema = buildValidatedPreprocessSchema(
  preprocessSchemaDiffDirectInput,
  INVALID_DIFF_DIRECT_INPUT,
  SchemaDiffDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_schema_diff`. */
export const SchemaDiffPostPreprocessSchema = z
  .object({
    baseline: z
      .preprocess(
        normalizeDiffEndpoint,
        z.union([z.literal("current"), SchemaSnapshotShape]),
      )
      .describe(
        "Baseline schema — 'current' to snapshot live DB, or an inline snapshot object from a previous sqlite_schema_snapshot call",
      ),
    target: z
      .preprocess(
        normalizeDiffEndpoint,
        z.union([z.literal("current"), SchemaSnapshotShape]),
      )
      .describe(
        "Target schema to compare against baseline — 'current' to snapshot live DB, or an inline snapshot object",
      ),
    sections: z
      .preprocess(
        normalizeSections,
        z.array(z.enum(DIFF_SECTIONS)).optional(),
      )
      .optional()
      .describe("Sections to compare (default: all)"),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables when capturing live schema (default: true)",
        ),
    ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_schema_diff`. */
export const SchemaDiffCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGraphCodeModeContainer,
    INVALID_GRAPH_DIRECT_INPUT,
    SchemaDiffPostPreprocessSchema,
  );

export type SchemaDiffInput = z.infer<typeof SchemaDiffSchema>;
