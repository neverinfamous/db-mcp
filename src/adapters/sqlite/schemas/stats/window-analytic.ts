/**
 * Window Analytic Schemas (LagLead, Ntile, RunningTotal, MovingAvg) and Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  isMapLike,
  isSetLike,
  mapLikeToRecord,
} from "../schema-container-guards.js";
import {
  appendOrderDirection,
  applySchemaQualification,
  normalizeWindowClauseList,
  unwrapTableAndSchemaTargets,
} from "./helpers.js";
import { parseSelectColumnsString } from "./sample.js";
import {
  deriveTableFromColumnOrOrderBy,
  deriveTableFromOrderBy,
  resolveWindowRowNumberAliases,
} from "./window-ranking.js";

const ORDER_DIRECTION_RE =
  /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i;

const isAnalyticOrderDir = (v: unknown): boolean =>
  typeof v === "string" &&
  ORDER_DIRECTION_RE.test(
    v.trim().replace(/^["'`]|["'`]$/g, "").trim(),
  );

const applyAliasFallbackPairs = (
  obj: Record<string, unknown>,
  pairs: readonly [string, string][],
): void => {
  for (const [aliasKey, canonicalKey] of pairs) {
    if (obj[aliasKey] !== undefined && obj[canonicalKey] === undefined) {
      obj[canonicalKey] = obj[aliasKey];
    }
  }
};

const normalizeAnalyticWhereFields = (obj: Record<string, unknown>): void => {
  if (obj["where"] !== undefined) {
    if (typeof obj["where"] === "string" && obj["whereClause"] === undefined) {
      obj["whereClause"] = obj["where"];
    } else if (obj["conditions"] === undefined) {
      obj["conditions"] = obj["where"];
    }
  }
  if (typeof obj["whereClause"] === "object" && obj["whereClause"] !== null) {
    if (obj["conditions"] === undefined) obj["conditions"] = obj["whereClause"];
    Reflect.deleteProperty(obj, "whereClause");
  }
  if (typeof obj["conditions"] === "string" && obj["whereClause"] === undefined) {
    try {
      const parsed: unknown = JSON.parse(obj["conditions"]);
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        Reflect.deleteProperty(obj, "conditions");
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      Reflect.deleteProperty(obj, "conditions");
    }
  }
};

const LAG_LEAD_ALIAS_PAIRS: readonly [string, string][] = [
  ["tableName", "table"], ["name", "table"], ["tbl", "table"],
  ["col", "column"], ["columnName", "column"], ["targetColumn", "column"], ["valueColumn", "column"], ["field", "column"],
  ["order", "orderBy"], ["sort", "orderBy"], ["sortBy", "orderBy"], ["orderColumn", "orderBy"], ["sortColumn", "orderBy"],
  ["operation", "direction"], ["type", "direction"], ["method", "direction"], ["function", "direction"], ["func", "direction"], ["mode", "direction"],
  ["lagOffset", "offset"], ["leadOffset", "offset"], ["step", "offset"], ["shift", "offset"],
  ["default", "defaultValue"], ["fallback", "defaultValue"],
  ["partition", "partitionBy"], ["partitionColumn", "partitionBy"], ["groupBy", "partitionBy"], ["groupByColumn", "partitionBy"], ["groupColumn", "partitionBy"],
  ["columns", "selectColumns"], ["select", "selectColumns"], ["returnColumns", "selectColumns"], ["cols", "selectColumns"], ["fields", "selectColumns"], ["columnNames", "selectColumns"], ["selectColumn", "selectColumns"],
  ["n", "limit"], ["top", "limit"], ["max", "limit"], ["count", "limit"], ["maxResults", "limit"], ["maxRows", "limit"],
  ["skip", "pageOffset"], ["condition", "conditions"], ["filter", "conditions"],
];

export const resolveWindowLagLeadAliases = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const obj: Record<string, unknown> = { ...raw };
  for (const [aliasKey, canonicalKey] of LAG_LEAD_ALIAS_PAIRS.slice(0, 13)) {
    if (obj[aliasKey] !== undefined && obj[canonicalKey] === undefined) {
      obj[canonicalKey] = obj[aliasKey];
    }
  }
  if (isAnalyticOrderDir(obj["direction"])) {
    obj["orderDirection"] ??= obj["direction"];
    Reflect.deleteProperty(obj, "direction");
  }
  applyAliasFallbackPairs(obj, LAG_LEAD_ALIAS_PAIRS.slice(13));
  if (
    obj["dir"] !== undefined &&
    !isAnalyticOrderDir(obj["dir"]) &&
    obj["direction"] === undefined
  ) {
    obj["direction"] = obj["dir"];
  }
  normalizeAnalyticWhereFields(obj);
  unwrapTableAndSchemaTargets(obj);
  obj["orderBy"] = normalizeWindowClauseList(obj["orderBy"]);
  const orderDir =
    obj["orderDirection"] ??
    obj["sortOrder"] ??
    (isAnalyticOrderDir(obj["dir"]) ? obj["dir"] : undefined);
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], orderDir);
  obj["partitionBy"] = normalizeWindowClauseList(obj["partitionBy"]);
  if (isSetLike(obj["selectColumns"])) {
    obj["selectColumns"] = Array.from(obj["selectColumns"]);
  }
  if (typeof obj["selectColumns"] === "string") {
    obj["selectColumns"] = parseSelectColumnsString(obj["selectColumns"]);
  }
  for (const k of ["direction", "offset", "partitionBy", "selectColumns", "whereClause", "conditions", "limit", "pageOffset"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

export {
  WindowLagLeadSchema,
  WindowLagLeadDirectPostPreprocessSchema,
  WindowLagLeadCodeModePostPreprocessSchema,
  WindowLagLeadPostPreprocessSchema,
  WindowLagLeadValidationSchema,
  WindowLagLeadCodeModeValidationSchema,
  preprocessWindowLagLeadDirectBase,
  preprocessWindowLagLeadDirectParams,
  preprocessWindowLagLeadInput,
  preprocessWindowLagLeadPreSplit,
  wasLagLeadSelectColumnsSingleString,
  type WindowLagLeadInput,
} from "./window-lag-lead.js";

export const resolveNtileAliases = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const copy: Record<string, unknown> = { ...raw };
  applyAliasFallbackPairs(copy, [
    ["numBuckets", "buckets"], ["tiles", "buckets"], ["bucketCount", "buckets"],
    ["ntiles", "buckets"], ["quantiles", "buckets"], ["groups", "buckets"],
  ]);
  if (copy["n"] !== undefined && copy["buckets"] === undefined) {
    copy["buckets"] = copy["n"];
    Reflect.deleteProperty(copy, "n");
  }
  const isNumericTableVal =
    typeof copy["table"] === "number" ||
    typeof copy["table"] === "bigint" ||
    (typeof copy["table"] === "string" &&
      /^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/.test(copy["table"]));
  if (isNumericTableVal) {
    if (copy["buckets"] === undefined) {
      copy["buckets"] = copy["table"];
      Reflect.deleteProperty(copy, "table");
    } else if (
      typeof copy["buckets"] === "string" &&
      !/^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/.test(copy["buckets"])
    ) {
      const tmp = copy["table"];
      copy["table"] = copy["buckets"];
      copy["buckets"] = tmp;
    }
  }
  const resolved = resolveWindowRowNumberAliases(copy);
  if (!isRecord(resolved)) return resolved;
  const obj = resolved;
  if (obj["valueColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["targetColumn"];
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  applySchemaQualification(obj);
  if (obj["buckets"] === null) obj["buckets"] = undefined;
  return obj;
};

export {
  WindowNtileSchema,
  WindowNtileDirectPostPreprocessSchema,
  WindowNtileCodeModePostPreprocessSchema,
  WindowNtilePostPreprocessSchema,
  WindowNtileValidationSchema,
  WindowNtileCodeModeValidationSchema,
  preprocessWindowNtileDirectBase,
  preprocessWindowNtileDirectParams,
  preprocessWindowNtileInput,
  preprocessWindowNtilePreSplit,
  rejectBlankDirectNtileAliases,
  splitNtileDottedRef,
  type WindowNtileInput,
} from "./window-ntile.js";

const RUNNING_TOTAL_ALIAS_PAIRS: readonly [string, string][] = [
  ["tableName", "table"], ["name", "table"], ["tbl", "table"],
  ["valueColumn", "column"], ["targetColumn", "column"], ["col", "column"], ["columnName", "column"], ["field", "column"], ["sumColumn", "column"], ["totalColumn", "column"], ["avgColumn", "column"], ["averageColumn", "column"],
  ["order", "orderBy"], ["sort", "orderBy"], ["sortBy", "orderBy"], ["orderColumn", "orderBy"], ["sortColumn", "orderBy"],
  ["partition", "partitionBy"], ["groupBy", "partitionBy"], ["groupByColumn", "partitionBy"], ["groupColumn", "partitionBy"], ["partitionColumn", "partitionBy"],
  ["columns", "selectColumns"], ["select", "selectColumns"], ["returnColumns", "selectColumns"], ["cols", "selectColumns"], ["fields", "selectColumns"], ["columnNames", "selectColumns"], ["selectColumn", "selectColumns"],
  ["n", "limit"], ["top", "limit"], ["max", "limit"], ["count", "limit"], ["maxResults", "limit"], ["maxRows", "limit"],
  ["pageOffset", "offset"], ["skip", "offset"], ["condition", "conditions"], ["filter", "conditions"],
];

export const resolveWindowRunningTotalAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || isSetLike(raw)) {
    return raw;
  }
  let obj: Record<string, unknown>;
  if (isMapLike(raw)) {
    obj = mapLikeToRecord(raw);
  } else if (isRecord(raw)) {
    obj = { ...raw };
  } else {
    return raw;
  }
  applyAliasFallbackPairs(obj, RUNNING_TOTAL_ALIAS_PAIRS);
  normalizeAnalyticWhereFields(obj);
  unwrapTableAndSchemaTargets(obj);
  obj["orderBy"] = normalizeWindowClauseList(obj["orderBy"]);
  const dir =
    obj["direction"] ??
    obj["orderDirection"] ??
    obj["sortOrder"] ??
    (isAnalyticOrderDir(obj["dir"]) ? obj["dir"] : undefined);
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  obj["partitionBy"] = normalizeWindowClauseList(obj["partitionBy"]);
  if (isSetLike(obj["selectColumns"])) {
    obj["selectColumns"] = Array.from(obj["selectColumns"]);
  }
  if (typeof obj["selectColumns"] === "string") {
    obj["selectColumns"] = parseSelectColumnsString(obj["selectColumns"]);
  }
  for (const k of ["partitionBy", "selectColumns", "whereClause", "conditions", "limit", "offset"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

export const resolveWindowMovingAvgAliases = (raw: unknown): unknown => {
  const base = resolveWindowRunningTotalAliases(raw);
  if (!isRecord(base)) return base;
  const obj: Record<string, unknown> = { ...base };
  applyAliasFallbackPairs(obj, [
    ["window", "windowSize"], ["size", "windowSize"], ["period", "windowSize"],
    ["periods", "windowSize"], ["span", "windowSize"], ["k", "windowSize"], ["length", "windowSize"],
    ["precedingRows", "preceding"], ["before", "preceding"], ["lookback", "preceding"],
    ["followingRows", "following"], ["after", "following"], ["lookahead", "following"],
  ]);
  for (const k of ["windowSize", "preceding", "following"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  return obj;
};

export {
  WindowRunningTotalSchema,
  WindowRunningTotalDirectPostPreprocessSchema,
  WindowRunningTotalCodeModePostPreprocessSchema,
  WindowRunningTotalPostPreprocessSchema,
  WindowRunningTotalValidationSchema,
  WindowRunningTotalCodeModeValidationSchema,
  preprocessWindowRunningTotalDirectBase,
  preprocessWindowRunningTotalDirectParams,
  preprocessWindowRunningTotalInput,
  preprocessWindowRunningTotalPreSplit,
  wasCumulativeSelectColumnsSingleString,
  type WindowRunningTotalInput,
} from "./window-running-total.js";

export {
  WindowMovingAvgSchema,
  WindowMovingAvgDirectPostPreprocessSchema,
  WindowMovingAvgCodeModePostPreprocessSchema,
  WindowMovingAvgPostPreprocessSchema,
  WindowMovingAvgValidationSchema,
  WindowMovingAvgCodeModeValidationSchema,
  preprocessWindowMovingAvgDirectBase,
  preprocessWindowMovingAvgDirectParams,
  preprocessWindowMovingAvgInput,
  preprocessWindowMovingAvgPreSplit,
  type WindowMovingAvgInput,
} from "./window-moving-avg.js";
