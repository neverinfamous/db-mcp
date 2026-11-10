/**
 * Stats Sample Input & Output Schemas and Helpers
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  applySchemaQualification,
  coerceNumber,
  splitLastUnquotedDot,
  unwrapSingleStringTarget,
} from "./helpers.js";

const StatsRowRecordSchema = z.record(z.string(), z.unknown());

export const SAMPLING_METHOD_MAP: Record<string, string> = {
  random: "random",
  random_sampling: "random",
  systematic: "systematic",
  systematic_sampling: "systematic",
  stratified: "stratified",
  stratified_sampling: "stratified",
  bernoulli: "bernoulli",
  bernoulli_sampling: "bernoulli",
  reservoir: "reservoir",
  reservoir_sampling: "reservoir",
};

export const coerceSamplingMethod = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return SAMPLING_METHOD_MAP[normalized] ?? val;
  }
  return val;
};

export const parseSelectColumnsString = (raw: string): unknown => {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* fall through */
    }
  }
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (trimmed[i + 1] === quoteChar) {
          current += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      const item = current.trim();
      if (item !== "") parts.push(item);
      current = "";
    } else {
      current += ch;
    }
  }

  if (hasUnquotedComma) {
    const last = current.trim();
    if (last !== "") parts.push(last);
    return parts;
  }
  return [trimmed];
};

export const resolveSampleAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  if (raw instanceof Set || Object.prototype.toString.call(raw) === "[object Set]") return raw;
  const obj =
    raw instanceof Map || Object.prototype.toString.call(raw) === "[object Map]"
      ? (Object.fromEntries((raw as Map<unknown, unknown>).entries()) as Record<string, unknown>)
      : { ...(raw as Record<string, unknown>) };
  if (obj["size"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["size"];
  if (obj["n"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["n"];
  if (obj["count"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["count"];
  if (obj["limit"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["limit"];
  if (obj["sample"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["sample"];
  if (obj["maxRows"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["maxRows"];
  if (obj["maxResults"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["maxResults"];
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["samplingMethod"] !== undefined && obj["method"] === undefined) obj["method"] = obj["samplingMethod"];
  if (obj["sampleMethod"] !== undefined && obj["method"] === undefined) obj["method"] = obj["sampleMethod"];
  if (obj["type"] !== undefined && obj["method"] === undefined) obj["method"] = obj["type"];
  if (obj["mode"] !== undefined && obj["method"] === undefined) obj["method"] = obj["mode"];
  if (obj["strategy"] !== undefined && obj["method"] === undefined) obj["method"] = obj["strategy"];
  if (obj["algorithm"] !== undefined && obj["method"] === undefined) obj["method"] = obj["algorithm"];
  if (obj["strata"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["strata"];
  if (obj["stratum"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["stratum"];
  if (obj["stratifyBy"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["stratifyBy"];
  if (obj["groupBy"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["groupByColumn"];
  if (obj["groupColumn"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["groupColumn"];
  if (obj["partitionBy"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["partitionBy"];
  if (obj["partition"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["partition"];
  if (obj["partitionColumn"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["partitionColumn"];
  if (obj["strataCol"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["strataCol"];
  for (const colKey of ["column", "col", "columnName", "field", "targetColumn"] as const) {
    if (obj[colKey] !== undefined) {
      if (
        typeof obj[colKey] === "string" &&
        obj["strataColumn"] === undefined &&
        (coerceSamplingMethod(obj["method"]) === "stratified" ||
          (!obj[colKey].includes(",") && !obj[colKey].includes("*")))
      ) {
        obj["strataColumn"] = obj[colKey];
      } else if (obj["selectColumns"] === undefined) {
        obj["selectColumns"] = obj[colKey];
      }
    }
  }
  if (
    (typeof obj["table"] === "number" ||
      typeof obj["table"] === "bigint" ||
      (typeof obj["table"] === "string" &&
        /^\s*\d+(?:\.\d+)?\s*$/.test(obj["table"]))) &&
    typeof obj["sampleSize"] === "string" &&
    !/^\s*\d+(?:\.\d+)?\s*$/.test(obj["sampleSize"])
  ) {
    const tmp = obj["table"];
    obj["table"] = obj["sampleSize"];
    obj["sampleSize"] = tmp;
  }
  if (
    typeof obj["table"] === "string" &&
    typeof coerceSamplingMethod(obj["table"]) === "string" &&
    (coerceSamplingMethod(obj["table"]) as string) in SAMPLING_METHOD_MAP &&
    typeof obj["method"] === "string" &&
    !((coerceSamplingMethod(obj["method"]) as string) in SAMPLING_METHOD_MAP)
  ) {
    const tmp = obj["table"];
    obj["table"] = obj["method"];
    obj["method"] = tmp;
  }
  const isMissingSampleTable =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  const isSchemaOnlySampleTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()));
  if (
    (isMissingSampleTable || isSchemaOnlySampleTable) &&
    typeof obj["strataColumn"] === "string"
  ) {
    const splitStrata =
      splitLastUnquotedDot(obj["strataColumn"]) ??
      splitLastUnquotedDot(unquoteIdentifier(obj["strataColumn"]));
    if (
      splitStrata !== null &&
      (!isSchemaOnlySampleTable ||
        !/^(?:main|temp)$/i.test(unquoteIdentifier(splitStrata.table.trim())))
    ) {
      if (isSchemaOnlySampleTable && obj["schema"] === undefined) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitStrata.table;
      obj["strataColumn"] = splitStrata.column;
    }
  }
  if (obj["ratio"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["ratio"];
  if (obj["rate"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["rate"];
  if (obj["probability"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["probability"];
  if (obj["prob"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["prob"];
  if (obj["proportion"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["proportion"];
  if (obj["percent"] !== undefined && obj["percentage"] === undefined) obj["percentage"] = obj["percent"];
  if (obj["pct"] !== undefined && obj["percentage"] === undefined) obj["percentage"] = obj["pct"];
  if (obj["randomSeed"] !== undefined && obj["seed"] === undefined) obj["seed"] = obj["randomSeed"];
  if (obj["rngSeed"] !== undefined && obj["seed"] === undefined) obj["seed"] = obj["rngSeed"];
  if (obj["columns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columns"];
  if (obj["select"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["select"];
  if (obj["returnColumns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["returnColumns"];
  if (obj["cols"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["cols"];
  if (obj["fields"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["fields"];
  if (obj["columnNames"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columnNames"];
  if (obj["selectColumn"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["selectColumn"];
  if (obj["condition"] !== undefined && obj["conditions"] === undefined) obj["conditions"] = obj["condition"];
  if (obj["filter"] !== undefined && obj["conditions"] === undefined) obj["conditions"] = obj["filter"];
  if (obj["where"] !== undefined) {
    if (typeof obj["where"] === "string" && obj["whereClause"] === undefined) {
      obj["whereClause"] = obj["where"];
    } else if (obj["conditions"] === undefined) {
      obj["conditions"] = obj["where"];
    }
  }
  if (typeof obj["whereClause"] === "object" && obj["whereClause"] !== null) {
    if (obj["conditions"] === undefined) obj["conditions"] = obj["whereClause"];
    delete obj["whereClause"];
  }
  if (typeof obj["conditions"] === "string" && obj["whereClause"] === undefined) {
    try {
      const parsed = JSON.parse(obj["conditions"]) as unknown;
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        delete obj["conditions"];
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      delete obj["conditions"];
    }
  }
  if (
    obj["selectColumns"] instanceof Set ||
    Object.prototype.toString.call(obj["selectColumns"]) === "[object Set]"
  ) {
    obj["selectColumns"] = Array.from(obj["selectColumns"] as Iterable<unknown>);
  }
  if (typeof obj["selectColumns"] === "string") {
    obj["selectColumns"] = parseSelectColumnsString(obj["selectColumns"]);
  } else if (
    Array.isArray(obj["selectColumns"]) &&
    obj["selectColumns"].every((v) => typeof v === "string")
  ) {
    obj["selectColumns"] = obj["selectColumns"].flatMap((item) => {
      const parsed = parseSelectColumnsString(item);
      return Array.isArray(parsed) && parsed.length > 1
        ? (parsed as string[])
        : [item];
    });
  }
  for (const k of [
    "table",
    "strataColumn",
    "method",
    "schema",
    "database",
    "db",
    "alias",
  ]) {
    if (obj[k] !== undefined) obj[k] = unwrapSingleStringTarget(obj[k]);
  }
  for (const k of [
    "sampleSize",
    "method",
    "fraction",
    "percentage",
    "strataColumn",
    "seed",
    "selectColumns",
    "whereClause",
    "conditions",
  ]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  applySchemaQualification(obj);
  return obj;
};

export const StatsSampleSchema = z.preprocess(
  resolveSampleAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    sampleSize: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          "Number of rows to return (default: 20, max: 50).",
        ),
    ),
    method: z.preprocess(
      coerceSamplingMethod,
      z
        .enum(["random", "systematic", "stratified", "bernoulli", "reservoir"])
        .optional()
        .default("random")
        .describe("Sampling method: 'random', 'systematic', 'stratified', 'bernoulli', or 'reservoir' (default: 'random')"),
    ),
    fraction: z.preprocess(
      coerceNumber,
      z
        .number()
        .gt(0)
        .lte(1)
        .optional()
        .describe("Fraction of total rows to sample (0 < fraction <= 1)."),
    ),
    percentage: z.preprocess(
      coerceNumber,
      z
        .number()
        .gt(0)
        .lte(100)
        .optional()
        .describe("Percentage of total rows to sample (0 < percentage <= 100)."),
    ),
    strataColumn: z.string().trim().min(1).optional().describe("Column to group by for stratified sampling (required for method='stratified')."),
    seed: z.preprocess(
      coerceNumber,
      z.number().optional().describe("Random seed for deterministic repeatability."),
    ),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe("Columns to include in result (default: all columns)"),
  }),
);

export const StatsSampleOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    method: z.string().optional(),
    sampleSize: z.number().optional(),
    totalRows: z.number().optional(),
    fraction: z.number().optional(),
    percentage: z.number().optional(),
    strataColumn: z.string().optional(),
    seed: z.number().optional(),
    rows: z.array(StatsRowRecordSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type StatsSampleInput = z.infer<typeof StatsSampleSchema>;
