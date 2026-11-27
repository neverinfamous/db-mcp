/**
 * Window Ranking Schemas (RowNumber, Rank) and Helpers
 */

import { unquoteIdentifier } from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isSetLike } from "../schema-container-guards.js";
import {
  appendOrderDirection,
  applySchemaQualification,
  normalizeWindowClauseList,
  splitLastUnquotedDot,
  unwrapSingleStringTarget,
} from "./helpers.js";
import { parseSelectColumnsString } from "./sample.js";

export const RANK_TYPE_MAP: ReadonlyMap<string, string> = new Map([
  ["rank", "rank"],
  ["dense_rank", "dense_rank"],
  ["dense-rank", "dense_rank"],
  ["denserank", "dense_rank"],
  ["dense", "dense_rank"],
  ["percent_rank", "percent_rank"],
  ["percent-rank", "percent_rank"],
  ["percentrank", "percent_rank"],
  ["percent", "percent_rank"],
  ["pct_rank", "percent_rank"],
  ["pctrank", "percent_rank"],
  ["pct-rank", "percent_rank"],
  ["pct", "percent_rank"],
  ["cume_dist", "cume_dist"],
  ["cume-dist", "cume_dist"],
  ["cumedist", "cume_dist"],
  ["cume", "cume_dist"],
  ["cumulative", "cume_dist"],
  ["cumulative_dist", "cume_dist"],
  ["cumulative-dist", "cume_dist"],
  ["cumulativedist", "cume_dist"],
  ["cumulative_distribution", "cume_dist"],
  ["cumulative-distribution", "cume_dist"],
  ["cumulativedistribution", "cume_dist"],
]);

export const coerceRankType = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    return RANK_TYPE_MAP.get(normalized) ?? val;
  }
  return val;
};

export const deriveTableFromOrderBy = (obj: Record<string, unknown>): void => {
  const isMissingTable =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  const isSchemaOnlyTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()));
  if ((isMissingTable || isSchemaOnlyTable) && typeof obj["orderBy"] === "string") {
    const rawOrder = obj["orderBy"].trim();
    const maskedOrder = rawOrder.replace(
      /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
      (m) => "x".repeat(m.length),
    );
    const commaIdx = maskedOrder.indexOf(",");
    if (commaIdx === -1) {
      const splitOrder =
        splitLastUnquotedDot(rawOrder) ??
        splitLastUnquotedDot(unquoteIdentifier(rawOrder));
      if (
        splitOrder !== null &&
        (!isSchemaOnlyTable ||
          !/^(?:main|temp)$/i.test(unquoteIdentifier(splitOrder.table.trim())))
      ) {
        if (isSchemaOnlyTable && obj["schema"] === undefined) {
          obj["schema"] = obj["table"];
        }
        obj["table"] = splitOrder.table;
        obj["orderBy"] = splitOrder.column;
      }
    } else {
      const firstClause = rawOrder.slice(0, commaIdx).trim();
      const firstColOnly = firstClause.replace(
        /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
        "",
      );
      const splitFirst =
        splitLastUnquotedDot(firstColOnly) ??
        splitLastUnquotedDot(unquoteIdentifier(firstColOnly));
      if (
        splitFirst !== null &&
        (!isSchemaOnlyTable ||
          !/^(?:main|temp)$/i.test(unquoteIdentifier(splitFirst.table.trim())))
      ) {
        if (isSchemaOnlyTable && obj["schema"] === undefined) {
          obj["schema"] = obj["table"];
        }
        obj["table"] = splitFirst.table;
      }
    }
  }
};

export const deriveTableFromColumnOrOrderBy = (obj: Record<string, unknown>): void => {
  const isMissingTable =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  const isSchemaOnlyTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()));
  if ((isMissingTable || isSchemaOnlyTable) && typeof obj["column"] === "string") {
    const splitCol =
      splitLastUnquotedDot(obj["column"]) ??
      splitLastUnquotedDot(unquoteIdentifier(obj["column"]));
    if (
      splitCol !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(unquoteIdentifier(splitCol.table.trim())))
    ) {
      if (isSchemaOnlyTable && obj["schema"] === undefined) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitCol.table;
      obj["column"] = splitCol.column;
    }
  }
  deriveTableFromOrderBy(obj);
};

const ROW_NUMBER_FALLBACK_PAIRS: readonly [string, string][] = [
  ["tableName", "table"], ["name", "table"], ["tbl", "table"],
  ["order", "orderBy"], ["sort", "orderBy"], ["sortBy", "orderBy"], ["orderColumn", "orderBy"], ["sortColumn", "orderBy"], ["column", "orderBy"], ["col", "orderBy"], ["columnName", "orderBy"], ["field", "orderBy"],
  ["partition", "partitionBy"], ["partitionColumn", "partitionBy"], ["groupBy", "partitionBy"], ["groupByColumn", "partitionBy"], ["groupColumn", "partitionBy"],
  ["columns", "selectColumns"], ["select", "selectColumns"], ["returnColumns", "selectColumns"], ["cols", "selectColumns"], ["fields", "selectColumns"], ["columnNames", "selectColumns"], ["selectColumn", "selectColumns"],
  ["n", "limit"], ["top", "limit"], ["max", "limit"], ["count", "limit"], ["maxResults", "limit"], ["maxRows", "limit"],
  ["pageOffset", "offset"], ["skip", "offset"], ["condition", "conditions"], ["filter", "conditions"],
];

const RANK_TYPE_FALLBACK_PAIRS: readonly [string, string][] = [
  ["type", "rankType"], ["method", "rankType"], ["function", "rankType"],
  ["rankFunction", "rankType"], ["func", "rankType"], ["mode", "rankType"],
  ["rank", "rankType"],
];

const normalizeRowNumberWhereAndTableTuple = (
  obj: Record<string, unknown>,
): void => {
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
  const unpackedTbl = isSetLike(obj["table"])
    ? Array.from(obj["table"])
    : obj["table"];
  if (
    obj["schema"] === undefined &&
    obj["database"] === undefined &&
    obj["db"] === undefined &&
    obj["alias"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      obj["schema"] = t1;
      obj["table"] = t0;
    } else {
      obj["schema"] = t0;
      obj["table"] = t1;
    }
  }
};

export const resolveWindowRowNumberAliases = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const obj: Record<string, unknown> = { ...raw };
  for (const [aliasKey, canonicalKey] of ROW_NUMBER_FALLBACK_PAIRS) {
    if (obj[aliasKey] !== undefined && obj[canonicalKey] === undefined) {
      obj[canonicalKey] = obj[aliasKey];
    }
  }
  normalizeRowNumberWhereAndTableTuple(obj);
  for (const k of ["table", "column", "schema", "database", "db", "alias"]) {
    if (obj[k] !== undefined) obj[k] = unwrapSingleStringTarget(obj[k]);
  }
  obj["orderBy"] = normalizeWindowClauseList(obj["orderBy"]);
  const dir =
    obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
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

export const resolveWindowRankAliases = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const resolved = resolveWindowRowNumberAliases(raw);
  if (!isRecord(resolved)) return resolved;
  const obj = resolved;
  if (obj["valueColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["targetColumn"];
  if (obj["rankColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["rankColumn"];
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  applySchemaQualification(obj);
  for (const [aliasKey, canonicalKey] of RANK_TYPE_FALLBACK_PAIRS) {
    if (obj[aliasKey] !== undefined && obj[canonicalKey] === undefined) {
      obj[canonicalKey] = obj[aliasKey];
    }
  }
  if (obj["rankType"] === null) Reflect.deleteProperty(obj, "rankType");
  return obj;
};

export {
  WindowRankSchema,
  WindowRankDirectPostPreprocessSchema,
  WindowRankCodeModePostPreprocessSchema,
  WindowRankPostPreprocessSchema,
  WindowRankValidationSchema,
  WindowRankCodeModeValidationSchema,
  preprocessWindowRankDirectBase,
  preprocessWindowRankDirectParams,
  preprocessWindowRankInput,
  preprocessWindowRankPreSplit,
  coerceWindowRankType,
  type WindowRankInput,
} from "./window-rank.js";
export {
  WindowRowNumberSchema,
  WindowRowNumberDirectPostPreprocessSchema,
  WindowRowNumberCodeModePostPreprocessSchema,
  WindowRowNumberPostPreprocessSchema,
  WindowRowNumberValidationSchema,
  WindowRowNumberCodeModeValidationSchema,
  preprocessWindowRowNumberDirectBase,
  preprocessWindowRowNumberDirectParams,
  preprocessWindowRowNumberInput,
  preprocessWindowRowNumberCodeModeInput,
  preprocessWindowRowNumberPreSplit,
  preprocessWindowRowNumberCodeModePreSplit,
  splitRowNumberDottedRef,
  type WindowRowNumberInput,
} from "./window-row-number.js";
