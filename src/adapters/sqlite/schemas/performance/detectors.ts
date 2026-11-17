import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceBoolean,
  coerceNumber,
  coerceScalarNumber,
  nullToUndefined,
} from "./queries-and-indexes.js";

// =============================================================================
// Performance Detector Inputs
// =============================================================================

const unquoteRiskStr = (v: unknown): string =>
  typeof v === "string"
    ? v
        .trim()
        .replace(/^([`"'])(.*)\1$/, "$2")
        .trim()
    : "";

const isRiskBoolStr = (v: unknown): boolean =>
  typeof v === "boolean" ||
  (typeof v === "string" &&
    ["true", "false", "yes", "no", "on", "off"].includes(
      unquoteRiskStr(v).toLowerCase(),
    ));

const isRiskNumArg = (v: unknown): boolean => {
  if (typeof v === "number" || typeof v === "bigint") return true;
  const u = unquoteRiskStr(v);
  return u !== "" && !isRiskBoolStr(v) && /^-?\d+$/.test(u);
};

export const unwrapRiskDetectorInput = (val: unknown): unknown => {
  if (val === null || val === undefined) return {};
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return unwrapRiskDetectorInput(
      Object.fromEntries(val as Iterable<[unknown, unknown]>),
    );
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return unwrapRiskDetectorInput(Array.from(val as Iterable<unknown>));
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) ||
          (typeof parsed === "object" && parsed !== null)
        ) {
          return unwrapRiskDetectorInput(parsed);
        }
      } catch {
        // Fall through
      }
    }
    return isRiskBoolStr(val) ? { includeZeroRisk: val } : { limit: val };
  }
  if (Array.isArray(val)) {
    const arr = val as unknown[];
    if (arr.length === 0) return {};
    if (arr.length === 1) {
      const first = arr[0];
      if (first === null || first === undefined) return {};
      if (typeof first === "object" || typeof first === "string") {
        return unwrapRiskDetectorInput(first);
      }
      return typeof first === "boolean"
        ? { includeZeroRisk: first }
        : { limit: first };
    }
    const mergedOpts: Record<string, unknown> = {};
    const posItems: unknown[] = [];
    for (let item of arr) {
      if (
        item instanceof Set ||
        Object.prototype.toString.call(item) === "[object Set]"
      ) {
        const sArr = Array.from(item as Iterable<unknown>);
        if (sArr.length === 1) item = sArr[0];
      } else if (Array.isArray(item) && item.length === 1) {
        item = item[0];
      }
      if (
        item instanceof Map ||
        Object.prototype.toString.call(item) === "[object Map]"
      ) {
        Object.assign(
          mergedOpts,
          Object.fromEntries(item as Iterable<[unknown, unknown]>),
        );
      } else if (
        typeof item === "object" &&
        item !== null &&
        !Array.isArray(item) &&
        !(item instanceof Date) &&
        Object.prototype.toString.call(item) !== "[object Date]" &&
        !(item instanceof RegExp) &&
        !ArrayBuffer.isView(item)
      ) {
        Object.assign(mergedOpts, item as Record<string, unknown>);
      } else {
        posItems.push(item);
      }
    }
    const boolKeys = ["includeZeroRisk", "excludeSystemTables"];
    const defaultRest = ["limit", "includeZeroRisk", "excludeSystemTables"];
    const dynamicMapping: string[] = [];
    const isZero = (v: unknown): boolean =>
      v === 0 || v === 0n || unquoteRiskStr(v) === "0";
    const isZeroOrOne = (v: unknown): boolean =>
      isZero(v) || v === 1 || v === 1n || unquoteRiskStr(v) === "1";
    const hasNonBoolNum = posItems.some(
      (a) => isRiskNumArg(a) && !isZeroOrOne(a),
    );
    const hasPositiveNum = posItems.some((a) => isRiskNumArg(a) && !isZero(a));
    for (let i = 0; i < posItems.length; i++) {
      const arg = posItems[i];
      const treatNumericAsBool =
        isZeroOrOne(arg) &&
        (dynamicMapping.includes("limit") ||
          hasNonBoolNum ||
          (isZero(arg) && hasPositiveNum));
      if (
        isRiskNumArg(arg) &&
        !treatNumericAsBool &&
        !dynamicMapping.includes("limit")
      ) {
        dynamicMapping.push("limit");
      } else if (isRiskBoolStr(arg) || treatNumericAsBool) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        dynamicMapping.push(
          nextBool ??
            defaultRest.find((k) => !dynamicMapping.includes(k)) ??
            "limit",
        );
      } else if (
        (arg === undefined || arg === null) &&
        !dynamicMapping.includes("limit") &&
        posItems.slice(i + 1).some(isRiskNumArg)
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        dynamicMapping.push(nextBool ?? "limit");
      } else {
        dynamicMapping.push(
          defaultRest.find((k) => !dynamicMapping.includes(k)) ?? "limit",
        );
      }
    }
    const out: Record<string, unknown> = { ...mergedOpts };
    for (let i = 0; i < posItems.length && i < dynamicMapping.length; i++) {
      const k = dynamicMapping[i];
      if (k !== undefined && posItems[i] !== undefined) {
        out[k] = posItems[i];
      }
    }
    return unwrapRiskDetectorInput(out);
  }
  if (
    val instanceof Date ||
    Object.prototype.toString.call(val) === "[object Date]" ||
    val instanceof RegExp ||
    Object.prototype.toString.call(val) === "[object RegExp]" ||
    ArrayBuffer.isView(val)
  ) {
    return Symbol.for("db-mcp.invalid-risk-input");
  }
  if (typeof val === "object") {
    const raw = val as Record<string, unknown>;
    if (Object.keys(raw).length === 1 && typeof raw["limit"] === "string") {
      const trimmedLimit = raw["limit"].trim();
      if (
        (trimmedLimit.startsWith("{") && trimmedLimit.endsWith("}")) ||
        (trimmedLimit.startsWith("[") && trimmedLimit.endsWith("]"))
      ) {
        try {
          const parsed: unknown = JSON.parse(trimmedLimit);
          if (
            Array.isArray(parsed) ||
            (typeof parsed === "object" && parsed !== null)
          ) {
            return unwrapRiskDetectorInput(parsed);
          }
        } catch {
          // Leave as string so Zod reports validation error
        }
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      if (out[camelKey] === undefined || k === camelKey) {
        out[camelKey] = v;
      }
    }
    const isEmptyVal = (v: unknown): boolean =>
      v === undefined ||
      v === null ||
      (typeof v === "string" && unquoteRiskStr(v) === "");
    if (isEmptyVal(out["limit"])) {
      const fallbackLimit = [
        out["maxTables"],
        out["maxResults"],
        out["maxRows"],
      ].find((v) => !isEmptyVal(v));
      if (fallbackLimit !== undefined) {
        out["limit"] = fallbackLimit;
      }
    }
    if (isEmptyVal(out["includeZeroRisk"])) {
      if (!isEmptyVal(out["includeZero"])) {
        out["includeZeroRisk"] = out["includeZero"];
      }
    }
    return out;
  }
  return val;
};

const riskLimitAliasField = z
  .preprocess(coerceNumber, z.number().int().min(1).max(500).optional())
  .describe("Alias for limit");

const riskBoolFields = {
  maxTables: riskLimitAliasField,
  maxResults: riskLimitAliasField,
  maxRows: riskLimitAliasField,
  excludeSystemTables: z
    .preprocess(coerceBoolean, z.boolean().optional())
    .describe("Exclude SpatiaLite system tables (default: true)"),
  excludeSystem: z
    .preprocess(coerceBoolean, z.boolean().optional())
    .describe("Alias for excludeSystemTables"),
  includeSystemTables: z
    .preprocess(coerceBoolean, z.boolean().optional())
    .describe("Inverted alias for excludeSystemTables"),
  includeSystem: z
    .preprocess(coerceBoolean, z.boolean().optional())
    .describe("Inverted alias for excludeSystemTables"),
  includeZeroRisk: z
    .preprocess(coerceBoolean, z.boolean().optional())
    .describe("Include tables with 0 risk score (default: false)"),
  includeZero: z
    .preprocess(coerceBoolean, z.boolean().optional())
    .describe("Alias for includeZeroRisk"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObject (.strict()) without
// field-level .default(...) so MCP tools/list exposes all properties and
// additionalProperties: false, and McpServer pre-parsing does not clobber aliases.
export const DetectSchemaRisksSchema = z
  .object({
    limit: z
      .preprocess(coerceNumber, z.number().int().min(1).max(500).optional())
      .describe("Maximum tables to analyze (default: 50)"),
    ...riskBoolFields,
  })
  .strict();

export const DetectSchemaRisksValidationSchema = z.preprocess(
  unwrapRiskDetectorInput,
  DetectSchemaRisksSchema.extend({
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(500).optional().default(50),
      )
      .describe("Maximum tables to analyze (default: 50)"),
    includeZeroRisk: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Include tables with 0 risk score (default: false)"),
  })
    .strict()
    .default(() => ({ limit: 50, includeZeroRisk: false })),
);
export type DetectSchemaRisksInput = z.infer<
  typeof DetectSchemaRisksValidationSchema
>;

// [INVARIANT] Keep table optional on registration schema so MCP pre-handler
// validation accepts tableName/tbl/name/dotted-column aliases; handler enforces
// resolved table presence via DetectAnomaliesValidationSchema.
export const DetectAnomaliesSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Table name to analyze"),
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
    threshold: z
      .preprocess(coerceScalarNumber, z.number().min(0.5).max(100).optional())
      .describe("Z-score threshold for flagging anomalies (default: 2.0)"),
    limit: z
      .preprocess(coerceScalarNumber, z.number().int().min(1).max(500).optional())
      .describe("Maximum anomalies to return per column (default: 50)"),
    conditions: z
      .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
      .describe("Optional WHERE conditions"),
    condition: z.unknown().optional().describe("Alias for conditions"),
    filter: z.unknown().optional().describe("Alias for conditions"),
    whereClause: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Deprecated: Use conditions instead"),
    where: z.unknown().optional().describe("Alias for whereClause"),
  })
  .strict();
export const DetectAnomaliesValidationSchema = DetectAnomaliesSchema.extend({
  table: z.string().describe("Table name to analyze"),
  threshold: z
    .preprocess(
      coerceScalarNumber,
      z.number().min(0.5).max(100).optional().default(2.0),
    )
    .describe("Z-score threshold for flagging anomalies (default: 2.0)"),
  limit: z
    .preprocess(
      coerceScalarNumber,
      z.number().int().min(1).max(500).optional().default(50),
    )
    .describe("Maximum anomalies to return per column (default: 50)"),
}).strict();
export type DetectAnomaliesInput = z.infer<typeof DetectAnomaliesValidationSchema>;

export const DetectBloatSchema = z
  .object({
    limit: z
      .preprocess(coerceNumber, z.number().int().min(1).max(500).optional())
      .describe("Maximum tables to analyze (default: 25)"),
    ...riskBoolFields,
  })
  .strict();

export const DetectBloatValidationSchema = z.preprocess(
  unwrapRiskDetectorInput,
  DetectBloatSchema.extend({
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(500).optional().default(25),
      )
      .describe("Maximum tables to analyze (default: 25)"),
    includeZeroRisk: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Include tables with 0 risk score (default: false)"),
  })
    .strict()
    .default(() => ({ limit: 25, includeZeroRisk: false })),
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
