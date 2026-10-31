import { z } from "zod";
import { ErrorFieldsMixin } from "./error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "./where.js";

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

const coerceBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  ) {
    return Array.from(val as unknown as ArrayLike<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) ||
          (typeof parsed === "object" && parsed !== null)
        ) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for parameters
      }
    }
  }
  return val;
};

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

// =============================================================================
// Performance Inputs
// =============================================================================

export const ExplainQuerySchema = z
  .object({
    query: z.string().describe("The SQL query to explain"),
    sql: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    statement: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    parameters: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters for the query"),
    params: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Alias for parameters"),
  })
  .strict();
export type ExplainQueryInput = z.infer<typeof ExplainQuerySchema>;

export const QueryCostSchema = z
  .object({
    query: z.string().describe("The SQL query to estimate cost for"),
    sql: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    statement: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    parameters: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters for the query"),
    params: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Alias for parameters"),
  })
  .strict();
export type QueryCostInput = z.infer<typeof QueryCostSchema>;

export const IndexHitRateSchema = z
  .object({
    table: z.preprocess(nullToUndefined, z.string().optional()).describe("Optional table to filter by"),
    tableName: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    tbl: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    name: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    schema: z.preprocess(nullToUndefined, z.string().optional()).describe("Optional database schema (default: main)"),
    database: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    db: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    alias: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    excludeSystemIndexes: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Exclude internal SQLite, FTS, and SpatiaLite system indexes"),
    excludeSystem: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemIndexes"),
    includeSystem: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemIndexes"),
  })
  .default(() => ({}));
export type IndexHitRateInput = z.infer<typeof IndexHitRateSchema>;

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
// Performance Outputs
// =============================================================================

export const PerformanceExplainQueryOutputSchema = z
  .object({
    success: z.boolean(),
    query: z.string().optional(),
    plan: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const PerformanceQueryCostOutputSchema = z
  .object({
    success: z.boolean(),
    query: z.string().optional(),
    estimatedRows: z.number().optional(),
    cost: z.number().optional(),
    plan: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const PerformanceIndexHitRateOutputSchema = z
  .object({
    success: z.boolean(),
    hitRates: z
      .array(
        z.object({
          table: z.string().nullable().optional(),
          index: z.string().nullable().optional(),
          stat: z.string().nullable().optional(),
        }),
      )
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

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
