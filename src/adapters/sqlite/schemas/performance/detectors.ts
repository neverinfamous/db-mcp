import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceBoolean,
  coerceNumber,
  nullToUndefined,
} from "./queries-and-indexes.js";

// =============================================================================
// Performance Detector Inputs
// =============================================================================

export const DetectSchemaRisksSchema = z
  .object({
    limit: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .default(50)
        .describe("Maximum tables to analyze (default: 50)"),
    ),
    maxTables: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Alias for limit"),
    ),
    maxResults: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Alias for limit"),
    ),
    maxRows: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Alias for limit"),
    ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Exclude SpatiaLite system tables (default: true)"),
    ),
    excludeSystem: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Alias for excludeSystemTables"),
    ),
    includeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Inverted alias for excludeSystemTables"),
    ),
    includeSystem: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Inverted alias for excludeSystemTables"),
    ),
    includeZeroRisk: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include tables with 0 risk score (default: false)"),
    ),
    includeZero: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Alias for includeZeroRisk"),
    ),
  })
  .default(() => ({ limit: 50, includeZeroRisk: false }));
export type DetectSchemaRisksInput = z.infer<typeof DetectSchemaRisksSchema>;

export const DetectAnomaliesSchema = z.object({
  table: z.string().describe("Table name to analyze"),
  tableName: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
  tbl: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
  name: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
  schema: z.preprocess(nullToUndefined, z.string().optional()).describe("Optional database schema (default: main)"),
  database: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
  db: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
  alias: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
  column: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Single numeric column to analyze (alternative to columns)"),
  columnName: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for column"),
  col: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for column"),
  columns: z
    .preprocess(nullToUndefined, z.array(z.string()).optional())
    .describe("Numeric columns to analyze (default: all numeric columns)"),
  threshold: z.preprocess(
    coerceNumber,
    z
      .number()
      .min(0.5)
      .max(100)
      .optional()
      .default(2.0)
      .describe("Z-score threshold for flagging anomalies (default: 2.0)"),
  ),
  limit: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .default(50)
      .describe("Maximum anomalies to return per column (default: 50)"),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  where: z.unknown().optional().describe("Alias for whereClause"),
});
export type DetectAnomaliesInput = z.infer<typeof DetectAnomaliesSchema>;

export const DetectBloatSchema = z
  .object({
    limit: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .default(25)
        .describe("Maximum tables to analyze (default: 25)"),
    ),
    maxTables: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Alias for limit"),
    ),
    maxResults: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Alias for limit"),
    ),
    maxRows: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Alias for limit"),
    ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Exclude SpatiaLite system tables (default: true)"),
    ),
    excludeSystem: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Alias for excludeSystemTables"),
    ),
    includeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Inverted alias for excludeSystemTables"),
    ),
    includeSystem: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Inverted alias for excludeSystemTables"),
    ),
    includeZeroRisk: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include tables with 0 risk score (default: false)"),
    ),
    includeZero: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Alias for includeZeroRisk"),
    ),
  })
  .default(() => ({ limit: 25, includeZeroRisk: false }));
export type DetectBloatInput = z.infer<typeof DetectBloatSchema>;

// =============================================================================
// Performance Detector Outputs
// =============================================================================

export const PerformanceDetectAnomaliesOutputSchema = z
  .object({
    success: z.boolean(),
    anomalies: z
      .array(
        z.object({
          column: z.string(),
          mean: z.number(),
          stddev: z.number(),
          anomalyCount: z.number(),
          totalRows: z.number(),
          topDeviations: z.array(
            z.object({
              rowid: z.union([z.number(), z.string(), z.null()]).optional(),
              value: z.number(),
              zScore: z.number(),
            }),
          ),
        }),
      )
      .optional(),
    riskLevel: z.enum(["low", "moderate", "high", "critical"]).optional(),
    totalColumnsAnalyzed: z.number().optional(),
    totalAnomalies: z.number().optional(),
    summary: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const PerformanceDetectBloatOutputSchema = z
  .object({
    success: z.boolean(),
    database: z
      .object({
        totalSizeBytes: z.number(),
        pageSize: z.number(),
        totalPages: z.number(),
        freePages: z.number(),
        fragmentationPct: z.number(),
        journalMode: z.string(),
        autoVacuum: z.string(),
      })
      .optional(),
    tables: z
      .array(
        z.object({
          name: z.string(),
          sizeBytes: z.number(),
          pageCount: z.number(),
          rowCount: z.number(),
          pctOfTotal: z.number(),
          riskScore: z.number(),
          riskLevel: z.enum(["low", "moderate", "high", "critical"]),
          factors: z.object({
            fragmentation: z.number(),
            tableSizeImpact: z.number(),
            autoVacuumStatus: z.number(),
            journalMode: z.number(),
          }),
          recommendations: z.array(z.string()),
        }),
      )
      .optional(),
    highRiskCount: z.number().optional(),
    totalAnalyzed: z.number().optional(),
    summary: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const PerformanceDetectSchemaRisksOutputSchema = z
  .object({
    success: z.boolean(),
    tables: z
      .array(
        z.object({
          name: z.string(),
          rowCount: z.number(),
          columnCount: z.number(),
          indexCount: z.number(),
          hasPrimaryKey: z.boolean(),
          foreignKeyCount: z.number(),
          unindexedForeignKeys: z.array(z.string()),
          riskScore: z.number(),
          riskLevel: z.enum(["low", "moderate", "high", "critical"]),
          factors: z.object({
            missingFkIndexes: z.number(),
            wideTable: z.number(),
            noPrimaryKey: z.number(),
            largeUnindexed: z.number(),
          }),
          recommendations: z.array(z.string()),
        }),
      )
      .optional(),
    highRiskCount: z.number().optional(),
    totalAnalyzed: z.number().optional(),
    summary: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);
