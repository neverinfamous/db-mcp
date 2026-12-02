/**
 * Direct MCP preprocessing helpers for `sqlite_stats_sample`.
 * Isolated from `src/codemode/`.
 */

import { z } from "zod";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  resolveDirectAliasesNoBlankOverride,
  statsDirectNullToUndefined,
  stripBlankGroup,
} from "./basic-count-direct-preprocess.js";
import {
  shieldArraySymbols,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";
import { DIRECT_ROW_NUMBER_TABLE_KEYS } from "./window-row-number-direct-preprocess.js";

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldDirectArrayOrScalarSymbols = (v: unknown): unknown =>
  shieldArraySymbols(statsDirectNullToUndefined(v));

export const SamplingMethodEnumSchema = z.enum([
  "random",
  "systematic",
  "stratified",
  "bernoulli",
  "reservoir",
]);

export const DirectSamplingMethodSchema = z.preprocess(
  shieldDirectNullOrSymbol,
  SamplingMethodEnumSchema.optional(),
);

export const DirectSampleFractionSchema = z.preprocess(
  shieldDirectNullOrSymbol,
  z.number().gt(0).lte(1).optional(),
);

export const DirectSamplePercentageSchema = z.preprocess(
  shieldDirectNullOrSymbol,
  z.number().gt(0).lte(100).optional(),
);

export const DirectSampleSeedSchema = z.preprocess(
  shieldDirectNullOrSymbol,
  z.number().optional(),
);

export const DirectSampleColumnOrSelectAliasSchema = z.preprocess(
  shieldDirectArrayOrScalarSymbols,
  z
    .union([
      z.string().trim().min(1),
      z.array(z.string().trim().min(1)).min(1),
    ])
    .optional(),
);

export const SAMPLE_DIRECT_STRATA_KEYS = [
  "strataColumn",
  "strata",
  "stratum",
  "stratifyBy",
  "groupBy",
  "groupByColumn",
  "groupColumn",
  "partitionBy",
  "partition",
  "partitionColumn",
  "strataCol",
] as const;

export const SAMPLE_DIRECT_AMBIGUOUS_COL_KEYS = [
  "column",
  "col",
  "columnName",
  "field",
  "targetColumn",
] as const;

export const SAMPLE_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  size: "sampleSize",
  n: "sampleSize",
  count: "sampleSize",
  limit: "sampleSize",
  sample: "sampleSize",
  maxRows: "sampleSize",
  maxResults: "sampleSize",
  samplingMethod: "method",
  sampleMethod: "method",
  type: "method",
  mode: "method",
  strategy: "method",
  algorithm: "method",
  strata: "strataColumn",
  stratum: "strataColumn",
  stratifyBy: "strataColumn",
  groupBy: "strataColumn",
  groupByColumn: "strataColumn",
  groupColumn: "strataColumn",
  partitionBy: "strataColumn",
  partition: "strataColumn",
  partitionColumn: "strataColumn",
  strataCol: "strataColumn",
  ratio: "fraction",
  rate: "fraction",
  probability: "fraction",
  prob: "fraction",
  proportion: "fraction",
  percent: "percentage",
  pct: "percentage",
  randomSeed: "seed",
  rngSeed: "seed",
  columns: "selectColumns",
  includeColumns: "selectColumns",
  select: "selectColumns",
  returnColumns: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  selectColumn: "selectColumns",
};

const SAMPLE_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "sampleSize",
  "size",
  "n",
  "count",
  "limit",
  "sample",
  "maxRows",
  "maxResults",
  "method",
  "samplingMethod",
  "sampleMethod",
  "type",
  "mode",
  "strategy",
  "algorithm",
  "fraction",
  "ratio",
  "rate",
  "probability",
  "prob",
  "proportion",
  "percentage",
  "percent",
  "pct",
  "strataColumn",
  "strata",
  "stratum",
  "stratifyBy",
  "groupBy",
  "groupByColumn",
  "groupColumn",
  "partitionBy",
  "partition",
  "partitionColumn",
  "strataCol",
  "column",
  "col",
  "columnName",
  "field",
  "targetColumn",
  "seed",
  "randomSeed",
  "rngSeed",
  "selectColumns",
  "columns",
  "includeColumns",
  "select",
  "returnColumns",
  "cols",
  "fields",
  "columnNames",
  "selectColumn",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
] as const;

function stripBlankSampleAliases(obj: Record<string, unknown>): void {
  stripBlankGroup(obj, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(obj, "schema", ["database", "db", "alias"]);
  stripBlankGroup(obj, "method", [
    "samplingMethod",
    "sampleMethod",
    "type",
    "mode",
    "strategy",
    "algorithm",
  ]);
  stripBlankGroup(obj, "strataColumn", [
    "strata",
    "stratum",
    "stratifyBy",
    "groupBy",
    "groupByColumn",
    "groupColumn",
    "partitionBy",
    "partition",
    "partitionColumn",
    "strataCol",
  ]);
}

/**
 * Reject blank or quoted-empty identifier values on non-canonical table,
 * strataColumn, and ambiguous column aliases when canonical values are set.
 */
export function rejectBlankDirectSampleAliases(
  data: unknown,
  ctx: z.RefinementCtx,
): void {
  if (!isRecord(data)) return;
  for (const key of [
    ...DIRECT_ROW_NUMBER_TABLE_KEYS.filter((k) => k !== "table"),
    ...SAMPLE_DIRECT_STRATA_KEYS.filter((k) => k !== "strataColumn"),
  ]) {
    const val = data[key];
    if (typeof val === "string" && isBlankIdentifierValue(val)) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: "Identifier cannot be blank",
      });
    }
  }
  for (const colKey of SAMPLE_DIRECT_AMBIGUOUS_COL_KEYS) {
    const val = data[colKey];
    if (
      (typeof val === "string" && isBlankIdentifierValue(val)) ||
      (Array.isArray(val) && val.some((item) => isBlankIdentifierValue(item)))
    ) {
      ctx.addIssue({
        code: "custom",
        path: [colKey],
        message: "Column name cannot be blank",
      });
    }
  }
}

/**
 * Strict Direct MCP preprocessor for `sqlite_stats_sample`.
 */
export function preprocessSampleDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of SAMPLE_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankSampleAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, SAMPLE_DIRECT_ALIAS_MAP);
  stripBlankSampleAliases(obj);
  normalizeWherePolymorphism(obj);

  for (const colKey of SAMPLE_DIRECT_AMBIGUOUS_COL_KEYS) {
    if (!(colKey in obj)) continue;
    const val = obj[colKey];
    if (val === undefined || val === null) {
      Reflect.deleteProperty(obj, colKey);
      continue;
    }
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (obj["method"] === "stratified") {
        const hasNonBlankStrata =
          typeof obj["strataColumn"] === "string" &&
          obj["strataColumn"].trim() !== "";
        if (trimmed === "" && hasNonBlankStrata) {
          Reflect.deleteProperty(obj, colKey);
          continue;
        }
        if (obj["strataColumn"] === undefined) {
          obj["strataColumn"] = trimmed === "" ? val : trimmed;
          Reflect.deleteProperty(obj, colKey);
        } else if (!isBlankIdentifierValue(val)) {
          Reflect.deleteProperty(obj, colKey);
        }
      } else {
        const hasNonBlankSelect =
          Array.isArray(obj["selectColumns"]) &&
          obj["selectColumns"].length > 0 &&
          obj["selectColumns"].every(
            (item) => typeof item === "string" && item.trim() !== "",
          );
        if (trimmed === "" && hasNonBlankSelect) {
          Reflect.deleteProperty(obj, colKey);
          continue;
        }
        if (obj["selectColumns"] === undefined) {
          obj["selectColumns"] = [trimmed === "" ? val : trimmed];
          Reflect.deleteProperty(obj, colKey);
        } else if (!isBlankIdentifierValue(val)) {
          Reflect.deleteProperty(obj, colKey);
        }
      }
    } else if (Array.isArray(val)) {
      if (obj["selectColumns"] === undefined) {
        obj["selectColumns"] = val;
        Reflect.deleteProperty(obj, colKey);
      } else if (!val.some((item) => isBlankIdentifierValue(item))) {
        Reflect.deleteProperty(obj, colKey);
      }
    }
  }

  return obj;
}
