import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceBoolean,
  coerceNumber,
  nullToUndefined,
  shieldSymbolInput,
} from "./queries-and-indexes.js";
import {
  INVALID_ANOMALY_DIRECT_INPUT,
  coerceDirectAnomalyConditionsReg,
  preprocessDetectAnomaliesDirectInput,
} from "./anomaly-direct-preprocess.js";
import {
  INVALID_ANOMALY_CODE_MODE_INPUT,
  preprocessDetectAnomaliesCodeModeInput,
} from "./anomaly-codemode-preprocess.js";
import {
  INVALID_RISK_CODE_MODE_INPUT,
  INVALID_RISK_DIRECT_INPUT,
  preprocessDetectRiskDirectInput,
  unwrapRiskDetectorInput,
} from "./detectors-preprocess.js";

// =============================================================================
// Performance Detector Inputs
// =============================================================================

const regRiskLimitBase = z.preprocess(
  nullToUndefined,
  z.number().int().min(1).max(500).optional(),
);
const regRiskBoolBase = z.preprocess(nullToUndefined, z.boolean().optional());
const directPostLimitBase = z.preprocess(
  shieldSymbolInput,
  z.number().int().min(1).max(500).optional(),
);
const directPostBoolBase = z.preprocess(
  shieldSymbolInput,
  z.boolean().optional(),
);
const cmRiskLimitBase = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(500).optional(),
);
const cmRiskBoolBase = z.preprocess(coerceBoolean, z.boolean().optional());

const riskDirectAliasFields = {
  maxTables: regRiskLimitBase.describe("Alias for limit"),
  maxResults: regRiskLimitBase.describe("Alias for limit"),
  maxRows: regRiskLimitBase.describe("Alias for limit"),
  excludeSystemTables: regRiskBoolBase.describe(
    "Exclude SpatiaLite system tables (default: true)",
  ),
  excludeSystem: regRiskBoolBase.describe("Alias for excludeSystemTables"),
  includeSystemTables: regRiskBoolBase.describe(
    "Inverted alias for excludeSystemTables",
  ),
  includeSystem: regRiskBoolBase.describe(
    "Inverted alias for excludeSystemTables",
  ),
  includeZeroRisk: regRiskBoolBase.describe(
    "Include tables with 0 risk score (default: false)",
  ),
  includeZero: regRiskBoolBase.describe("Alias for includeZeroRisk"),
};

const riskDirectPostAliasFields = {
  maxTables: directPostLimitBase.describe("Alias for limit"),
  maxResults: directPostLimitBase.describe("Alias for limit"),
  maxRows: directPostLimitBase.describe("Alias for limit"),
  excludeSystemTables: directPostBoolBase.describe(
    "Exclude SpatiaLite system tables (default: true)",
  ),
  excludeSystem: directPostBoolBase.describe("Alias for excludeSystemTables"),
  includeSystemTables: directPostBoolBase.describe(
    "Inverted alias for excludeSystemTables",
  ),
  includeSystem: directPostBoolBase.describe(
    "Inverted alias for excludeSystemTables",
  ),
  includeZeroRisk: z
    .preprocess(shieldSymbolInput, z.boolean().optional().default(false))
    .describe("Include tables with 0 risk score (default: false)"),
  includeZero: directPostBoolBase.describe("Alias for includeZeroRisk"),
};

const riskCodeModeBoolFields = {
  maxTables: cmRiskLimitBase.describe("Alias for limit"),
  maxResults: cmRiskLimitBase.describe("Alias for limit"),
  maxRows: cmRiskLimitBase.describe("Alias for limit"),
  excludeSystemTables: cmRiskBoolBase.describe(
    "Exclude SpatiaLite system tables (default: true)",
  ),
  excludeSystem: cmRiskBoolBase.describe("Alias for excludeSystemTables"),
  includeSystemTables: cmRiskBoolBase.describe(
    "Inverted alias for excludeSystemTables",
  ),
  includeSystem: cmRiskBoolBase.describe(
    "Inverted alias for excludeSystemTables",
  ),
  includeZeroRisk: cmRiskBoolBase.describe(
    "Include tables with 0 risk score (default: false)",
  ),
  includeZero: cmRiskBoolBase.describe("Alias for includeZeroRisk"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObject (.strict()) without
// field-level .default(...) or Code Mode coercers so MCP tools/list exposes all
// properties and additionalProperties: false, and Direct MCP validates literal types.
export const DetectSchemaRisksSchema = z
  .object({
    limit: regRiskLimitBase.describe("Maximum tables to analyze (default: 50)"),
    ...riskDirectAliasFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_detect_schema_risks`. */
export const DetectSchemaRisksDirectPostPreprocessSchema = z
  .object({
    limit: z
      .preprocess(
        shieldSymbolInput,
        z.number().int().min(1).max(500).optional().default(50),
      )
      .describe("Maximum tables to analyze (default: 50)"),
    ...riskDirectPostAliasFields,
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_detect_schema_risks`. */
export const DetectSchemaRisksValidationSchema = buildValidatedPreprocessSchema(
  preprocessDetectRiskDirectInput,
  INVALID_RISK_DIRECT_INPUT,
  DetectSchemaRisksDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_detect_schema_risks`. */
export const DetectSchemaRisksCodeModePostPreprocessSchema = z
  .object({
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(500).optional().default(50),
      )
      .describe("Maximum tables to analyze (default: 50)"),
    ...riskCodeModeBoolFields,
    includeZeroRisk: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Include tables with 0 risk score (default: false)"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_detect_schema_risks`. */
export const DetectSchemaRisksCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    unwrapRiskDetectorInput,
    INVALID_RISK_CODE_MODE_INPUT,
    DetectSchemaRisksCodeModePostPreprocessSchema,
  );
export type DetectSchemaRisksInput = z.infer<
  typeof DetectSchemaRisksValidationSchema
>;

const anomalyRegStr = z.preprocess(nullToUndefined, z.string().optional());

const anomalyRegAliasFields = {
  tableName: anomalyRegStr.describe("Alias for table"),
  tbl: anomalyRegStr.describe("Alias for table"),
  name: anomalyRegStr.describe("Alias for table"),
  schema: anomalyRegStr.describe("Optional database schema (default: main)"),
  database: anomalyRegStr.describe("Alias for schema"),
  db: anomalyRegStr.describe("Alias for schema"),
  alias: anomalyRegStr.describe("Alias for schema"),
  column: anomalyRegStr.describe(
    "Single numeric column to analyze (alternative to columns)",
  ),
  columnName: anomalyRegStr.describe("Alias for column"),
  col: anomalyRegStr.describe("Alias for column"),
};

// [INVARIANT] Keep registration schema as pure top-level .strict() ZodObject
// without field-level .default(...) or Code Mode coercers so MCP tools/list
// exposes all properties and additionalProperties: false, and Direct MCP
// validates literal inputs strictly.
export const DetectAnomaliesSchema = z
  .object({
    table: anomalyRegStr.describe("Table name to analyze"),
    ...anomalyRegAliasFields,
    columns: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Numeric columns to analyze (default: all numeric columns)"),
    threshold: z
      .preprocess(nullToUndefined, z.number().min(0.5).max(100).optional())
      .describe("Z-score threshold for flagging anomalies (default: 2.0)"),
    limit: z
      .preprocess(
        nullToUndefined,
        z.number().int().min(1).max(500).optional(),
      )
      .describe("Maximum anomalies to return per column (default: 50)"),
    conditions: z
      .preprocess(
        coerceDirectAnomalyConditionsReg,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
    condition: z.unknown().optional().describe("Alias for conditions"),
    filter: z.unknown().optional().describe("Alias for conditions"),
    whereClause: anomalyRegStr.describe("Deprecated: Use conditions instead"),
    where: z.unknown().optional().describe("Alias for whereClause"),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_detect_query_anomalies`. */
export const DetectAnomaliesDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name to analyze"),
    tableName: z.string().optional().describe("Alias for table"),
    tbl: z.string().optional().describe("Alias for table"),
    name: z.string().optional().describe("Alias for table"),
    schema: z
      .string()
      .optional()
      .describe("Optional database schema (default: main)"),
    database: z.string().optional().describe("Alias for schema"),
    db: z.string().optional().describe("Alias for schema"),
    alias: z.string().optional().describe("Alias for schema"),
    column: z
      .string()
      .optional()
      .describe("Single numeric column to analyze (alternative to columns)"),
    columnName: z.string().optional().describe("Alias for column"),
    col: z.string().optional().describe("Alias for column"),
    columns: z
      .array(z.string())
      .optional()
      .describe("Numeric columns to analyze (default: all numeric columns)"),
    threshold: z
      .number()
      .min(0.5)
      .max(100)
      .optional()
      .default(2.0)
      .describe("Z-score threshold for flagging anomalies (default: 2.0)"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .default(50)
      .describe("Maximum anomalies to return per column (default: 50)"),
    conditions: z
      .array(WhereConditionSchema)
      .optional()
      .describe("Optional WHERE conditions"),
    condition: z.unknown().optional().describe("Alias for conditions"),
    filter: z.unknown().optional().describe("Alias for conditions"),
    whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
    where: z.unknown().optional().describe("Alias for whereClause"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_detect_query_anomalies`. */
export const DetectAnomaliesValidationSchema = buildValidatedPreprocessSchema(
  preprocessDetectAnomaliesDirectInput,
  INVALID_ANOMALY_DIRECT_INPUT,
  DetectAnomaliesDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_detect_query_anomalies`. */
export const DetectAnomaliesCodeModePostPreprocessSchema =
  DetectAnomaliesSchema.extend({
    table: z.string().describe("Table name to analyze"),
    threshold: z
      .preprocess(
        coerceNumber,
        z.number().min(0.5).max(100).optional().default(2.0),
      )
      .describe("Z-score threshold for flagging anomalies (default: 2.0)"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(500).optional().default(50),
      )
      .describe("Maximum anomalies to return per column (default: 50)"),
    conditions: z
      .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
      .describe("Optional WHERE conditions"),
  }).strict();

/** Code Mode handler-side validation schema for `sqlite_detect_query_anomalies`. */
export const DetectAnomaliesCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDetectAnomaliesCodeModeInput,
    INVALID_ANOMALY_CODE_MODE_INPUT,
    DetectAnomaliesCodeModePostPreprocessSchema,
  );
export type DetectAnomaliesInput = z.infer<typeof DetectAnomaliesValidationSchema>;

export const DetectBloatSchema = z
  .object({
    limit: regRiskLimitBase.describe("Maximum tables to analyze (default: 25)"),
    ...riskDirectAliasFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_detect_bloat_risk`. */
export const DetectBloatDirectPostPreprocessSchema = z
  .object({
    limit: z
      .preprocess(
        shieldSymbolInput,
        z.number().int().min(1).max(500).optional().default(25),
      )
      .describe("Maximum tables to analyze (default: 25)"),
    ...riskDirectPostAliasFields,
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_detect_bloat_risk`. */
export const DetectBloatValidationSchema = buildValidatedPreprocessSchema(
  preprocessDetectRiskDirectInput,
  INVALID_RISK_DIRECT_INPUT,
  DetectBloatDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_detect_bloat_risk`. */
export const DetectBloatCodeModePostPreprocessSchema = z
  .object({
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(500).optional().default(25),
      )
      .describe("Maximum tables to analyze (default: 25)"),
    ...riskCodeModeBoolFields,
    includeZeroRisk: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Include tables with 0 risk score (default: false)"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_detect_bloat_risk`. */
export const DetectBloatCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    unwrapRiskDetectorInput,
    INVALID_RISK_CODE_MODE_INPUT,
    DetectBloatCodeModePostPreprocessSchema,
  );
export type DetectBloatInput = z.infer<typeof DetectBloatValidationSchema>;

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
