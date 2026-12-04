import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { coerceBoolean } from "./risks-and-storage.js";
import {
  INVALID_PERFORMANCE_DIRECT_INPUT,
  directPerformanceNullToUndefined,
  preprocessIndexAuditDirectInput,
  preprocessQueryPlanDirectInput,
} from "./performance-direct-preprocess.js";
import {
  coerceCodeModeBindParams,
  coerceCodeModeLowerEnum,
  coerceCodeModeQueriesToAnalyze,
  coerceCodeModeSingleString,
  preprocessPerformanceCodeModeContainer,
} from "./performance-preprocess.js";

export {
  MigrationRisksCodeModeValidationSchema,
  MigrationRisksDirectPostPreprocessSchema,
  MigrationRisksOutputSchema,
  MigrationRisksPostPreprocessSchema,
  MigrationRisksSchema,
  MigrationRisksValidationSchema,
  type MigrationRisksInput,
  StorageAnalysisCodeModeValidationSchema,
  StorageAnalysisDirectPostPreprocessSchema,
  StorageAnalysisOutputSchema,
  StorageAnalysisPostPreprocessSchema,
  StorageAnalysisSchema,
  StorageAnalysisValidationSchema,
  type StorageAnalysisInput,
} from "./risks-and-storage.js";

export const IndexAuditOutputSchema = z
  .object({
    success: z.boolean(),
    totalIndexes: z.number().optional(),
    findings: z
      .array(
        z.object({
          type: z.enum(["redundant", "missing_fk_index", "unindexed_large_table", "missing_composite_index", "invalid_query"]),
          severity: z.enum(["info", "warning", "error"]),
          table: z.string().optional(),
          index: z.string().optional(),
          redundantOf: z.string().optional(),
          column: z.string().optional(),
          suggestion: z.string(),
        }),
      )
      .optional(),
    summary: z
      .object({
        redundant: z.number(),
        missingFk: z.number(),
        unindexedLarge: z.number(),
        missingComposite: z.number().optional(),
        invalidQuery: z.number().optional(),
        total: z.number(),
        totalIndexes: z.number().optional(),
        redundantIndexes: z.number().optional(),
        missingFkIndexes: z.number().optional(),
        unindexedLargeTables: z.number().optional(),
        healthScore: z.number().optional(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const QueryPlanOutputSchema = z
  .object({
    success: z.boolean(),
    sql: z.string().optional(),
    plan: z
      .array(
        z.object({
          id: z.number(),
          parent: z.number(),
          detail: z.string(),
          scanType: z.enum(["full_scan", "index_scan", "covering_index", "search", "subquery", "compound", "other"]).optional(),
          table: z.string().optional(),
        }),
      )
      .optional(),
    analysis: z
      .object({
        fullScans: z.array(z.string()),
        indexScans: z.array(z.string()),
        coveringIndexes: z.array(z.string()),
        estimatedEfficiency: z.enum(["good", "moderate", "poor"]),
      })
      .optional(),
    suggestions: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list
// and Direct MCP validates literal inputs deterministically.
export const QueryPlanSchema = z
  .object({
    sql: z
      .preprocess(directPerformanceNullToUndefined, z.string().optional())
      .describe(
        "SQL query to analyze (SELECT/WITH/UPDATE/DELETE/INSERT/REPLACE/VALUES)",
      ),
    query: z
      .preprocess(directPerformanceNullToUndefined, z.string().optional())
      .describe("Legacy alias for sql"),
    parameters: z
      .preprocess(
        directPerformanceNullToUndefined,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters to bind to the query"),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_query_plan`. */
export const QueryPlanDirectPostPreprocessSchema = z
  .object({
    sql: z
      .string()
      .optional()
      .describe(
        "SQL query to analyze (SELECT/WITH/UPDATE/DELETE/INSERT/REPLACE/VALUES)",
      ),
    query: z.string().optional().describe("Legacy alias for sql"),
    parameters: z
      .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .optional()
      .describe("Optional parameters to bind to the query"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_query_plan`. */
export const QueryPlanValidationSchema = buildValidatedPreprocessSchema(
  preprocessQueryPlanDirectInput,
  INVALID_PERFORMANCE_DIRECT_INPUT,
  QueryPlanDirectPostPreprocessSchema,
);

const codeModeBindParamsSchema = buildValidatedPreprocessSchema(
  coerceCodeModeBindParams,
  INVALID_PERFORMANCE_DIRECT_INPUT,
  z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
);

const codeModeSingleStringSchema = buildValidatedPreprocessSchema(
  coerceCodeModeSingleString,
  INVALID_PERFORMANCE_DIRECT_INPUT,
  z.string().optional(),
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_query_plan`. */
export const QueryPlanPostPreprocessSchema = z
  .object({
    sql: codeModeSingleStringSchema
      .optional()
      .describe(
        "SQL query to analyze (SELECT/WITH/UPDATE/DELETE/INSERT/REPLACE/VALUES)",
      ),
    query: codeModeSingleStringSchema
      .optional()
      .describe("Legacy alias for sql"),
    parameters: codeModeBindParamsSchema
      .optional()
      .describe("Optional parameters to bind to the query"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_query_plan`. */
export const QueryPlanCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessPerformanceCodeModeContainer,
  INVALID_PERFORMANCE_DIRECT_INPUT,
  QueryPlanPostPreprocessSchema,
);

export type QueryPlanInput = z.infer<typeof QueryPlanSchema>;

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list
// and Direct MCP validates literal inputs deterministically.
export const IndexAuditSchema = z
  .object({
    table: z
      .preprocess(directPerformanceNullToUndefined, z.string().optional())
      .describe("Optional table name to audit (default: all tables)"),
    schema: z
      .preprocess(directPerformanceNullToUndefined, z.string().optional())
      .describe("Optional database schema name (default: 'main')"),
    excludeSystemTables: z
      .preprocess(directPerformanceNullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables from audit findings (default: true)",
      ),
    minSeverity: z
      .preprocess(
        directPerformanceNullToUndefined,
        z.enum(["info", "warning", "error"]).optional(),
      )
      .describe(
        "Minimum severity to include in findings (default: all). Reduces payload for large databases.",
      ),
    recommendComposite: z
      .preprocess(directPerformanceNullToUndefined, z.boolean().optional())
      .describe(
        "Analyze queriesToAnalyze to recommend composite/partial indexes",
      ),
    queriesToAnalyze: z
      .preprocess(
        directPerformanceNullToUndefined,
        z
          .array(
            z.union([
              z.string(),
              z
                .object({
                  sql: z.string().describe("The SQL query string to analyze"),
                  parameters: z
                    .preprocess(
                      directPerformanceNullToUndefined,
                      z
                        .union([
                          z.array(z.unknown()),
                          z.record(z.string(), z.unknown()),
                        ])
                        .optional(),
                    )
                    .describe("Optional parameters to bind to the query"),
                })
                .strict(),
            ]),
          )
          .max(50, "Maximum 50 queries can be analyzed at once")
          .optional(),
      )
      .describe(
        "Queries to analyze using EXPLAIN QUERY PLAN (used if recommendComposite is true, max 50). Can be string or {sql, parameters}.",
      ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_index_audit`. */
export const IndexAuditDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .trim()
      .min(1, "Invalid input: cannot be empty string")
      .optional()
      .describe("Optional table name to audit (default: all tables)"),
    schema: z
      .string()
      .trim()
      .min(1, "Invalid input: cannot be empty string")
      .optional()
      .describe("Optional database schema name (default: 'main')"),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables from audit findings (default: true)",
      ),
    minSeverity: z
      .enum(["info", "warning", "error"])
      .optional()
      .describe(
        "Minimum severity to include in findings (default: all). Reduces payload for large databases.",
      ),
    recommendComposite: z
      .boolean()
      .optional()
      .describe(
        "Analyze queriesToAnalyze to recommend composite/partial indexes",
      ),
    queriesToAnalyze: z
      .array(
        z.union([
          z.string(),
          z
            .object({
              sql: z.string().describe("The SQL query string to analyze"),
              parameters: z
                .union([
                  z.array(z.unknown()),
                  z.record(z.string(), z.unknown()),
                ])
                .optional()
                .describe("Optional parameters to bind to the query"),
            })
            .strict(),
        ]),
      )
      .max(50, "Maximum 50 queries can be analyzed at once")
      .optional()
      .describe(
        "Queries to analyze using EXPLAIN QUERY PLAN (used if recommendComposite is true, max 50). Can be string or {sql, parameters}.",
      ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_index_audit`. */
export const IndexAuditValidationSchema = buildValidatedPreprocessSchema(
  preprocessIndexAuditDirectInput,
  INVALID_PERFORMANCE_DIRECT_INPUT,
  IndexAuditDirectPostPreprocessSchema,
);

const codeModeQueriesToAnalyzeSchema = buildValidatedPreprocessSchema(
  coerceCodeModeQueriesToAnalyze,
  INVALID_PERFORMANCE_DIRECT_INPUT,
  z
    .array(
      z.union([
        z.string(),
        z
          .object({
            sql: z.string().describe("The SQL query string to analyze"),
            parameters: codeModeBindParamsSchema
              .optional()
              .describe("Optional parameters to bind to the query"),
          })
          .strict(),
      ]),
    )
    .max(50, "Maximum 50 queries can be analyzed at once")
    .optional(),
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_index_audit`. */
export const IndexAuditPostPreprocessSchema = z
  .object({
    table: codeModeSingleStringSchema
      .optional()
      .describe("Optional table name to audit (default: all tables)"),
    schema: codeModeSingleStringSchema
      .optional()
      .describe("Optional database schema name (default: 'main')"),
    excludeSystemTables: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables from audit findings (default: true)",
      ),
    minSeverity: z
      .preprocess(
        coerceCodeModeLowerEnum,
        z.enum(["info", "warning", "error"]).optional(),
      )
      .describe(
        "Minimum severity to include in findings (default: all). Reduces payload for large databases.",
      ),
    recommendComposite: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe(
        "Analyze queriesToAnalyze to recommend composite/partial indexes",
      ),
    queriesToAnalyze: codeModeQueriesToAnalyzeSchema
      .optional()
      .describe(
        "Queries to analyze using EXPLAIN QUERY PLAN (used if recommendComposite is true, max 50). Can be string or {sql, parameters}.",
      ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_index_audit`. */
export const IndexAuditCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessPerformanceCodeModeContainer,
    INVALID_PERFORMANCE_DIRECT_INPUT,
    IndexAuditPostPreprocessSchema,
  );

export type IndexAuditInput = z.infer<typeof IndexAuditSchema>;


