/* eslint-disable */
// @ts-nocheck
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const ColumnChangeSchema = z.object({
  type: z.enum([
    "column_added",
    "column_removed",
    "column_type_changed",
    "column_nullable_changed",
    "column_pk_changed",
    "column_default_changed",
  ]),
  column: z.string().optional(),
  baseline: z.string().optional(),
  target: z.string().optional(),
});

const SqlBodyChangeSchema = z.object({
  name: z.string(),
  table: z.string().optional(),
  baselineSql: z.string(),
  targetSql: z.string(),
});

const NamedWithTableSchema = z.object({
  name: z.string(),
  table: z.string(),
});

export const MigrationRisksOutputSchema = z
  .object({
    success: z.boolean(),
    risks: z
      .array(
        z.object({
          statement: z.string(),
          statementIndex: z.number(),
          riskLevel: z.enum(["low", "medium", "high", "critical"]),
          category: z.string(),
          description: z.string(),
          mitigation: z.string().optional(),
        }),
      )
      .optional(),
    summary: z
      .object({
        totalStatements: z.number(),
        totalRisks: z.number(),
        highestRisk: z.string(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StorageAnalysisOutputSchema = z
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
          pctOfTotal: z.number(),
          pageCount: z.number(),
          rowCount: z.number(),
          avgRowBytes: z.number(),
        }),
      )
      .optional(),
    recommendations: z
      .array(
        z.object({
          type: z.string(),
          severity: z.enum(["info", "warning", "error"]),
          message: z.string(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const IndexAuditOutputSchema = z
  .object({
    success: z.boolean(),
    totalIndexes: z.number().optional(),
    findings: z
      .array(
        z.object({
          type: z.enum([
            "redundant",
            "missing_fk_index",
            "unindexed_large_table",
            "missing_composite_index",
          ]),
          severity: z.enum(["info", "warning", "error"]),
          table: z.string(),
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
        total: z.number(),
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
          scanType: z
            .enum([
              "full_scan",
              "index_scan",
              "covering_index",
              "search",
              "subquery",
              "compound",
              "other",
            ])
            .optional(),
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

export const StorageAnalysisSchema = z
  .object({
    includeTableDetails: z
      .boolean()
      .optional()
      .describe("Include per-table size breakdown (default: true)"),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables from per-table breakdown (default: true)",
      ),
    limit: z
      .preprocess(coerceNumber, z.number().optional())
      .describe("Maximum number of tables to include (default: 50)"),
  })
  .default({});

export type StorageAnalysisInput = z.infer<typeof StorageAnalysisSchema>;

export const QueryPlanSchema = z
  .object({
    sql: z
      .string()
      .optional()
      .default("")
      .describe("SQL query to analyze (SELECT only)"),
    query: z.string().optional().describe("Legacy alias for sql"),
  })
  .default({ sql: "" });

export type QueryPlanInput = z.infer<typeof QueryPlanSchema>;

export const IndexAuditSchema = z
  .object({
    table: z
      .string()
      .optional()
      .describe("Optional table name to audit (default: all tables)"),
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
      .default(false)
      .describe(
        "Analyze queriesToAnalyze to recommend composite/partial indexes",
      ),
    queriesToAnalyze: z
      .array(z.string())
      .optional()
      .describe(
        "Queries to analyze using EXPLAIN QUERY PLAN (used if recommendComposite is true)",
      ),
  })
  .default({ recommendComposite: false });

export type IndexAuditInput = z.infer<typeof IndexAuditSchema>;

export const MigrationRisksSchema = z
  .object({
    statements: z
      .array(z.string())
      .optional()
      .default([])
      .describe("Array of DDL statements to analyze for risks"),
  })
  .default({ statements: [] });

export type MigrationRisksInput = z.infer<typeof MigrationRisksSchema>;

