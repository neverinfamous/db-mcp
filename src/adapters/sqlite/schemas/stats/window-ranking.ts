/**
 * Window Ranking Schemas (RowNumber, Rank) and Helpers
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  appendOrderDirection,
  applySchemaQualification,
  coerceNumber,
  normalizeWindowClauseList,
  splitLastUnquotedDot,
  unwrapSingleStringTarget,
} from "./helpers.js";
import { parseSelectColumnsString } from "./sample.js";

export const RANK_TYPE_MAP: Record<string, string> = {
  rank: "rank",
  dense_rank: "dense_rank",
  "dense-rank": "dense_rank",
  denserank: "dense_rank",
  dense: "dense_rank",
  percent_rank: "percent_rank",
  "percent-rank": "percent_rank",
  percentrank: "percent_rank",
  percent: "percent_rank",
  pct_rank: "percent_rank",
  pctrank: "percent_rank",
  "pct-rank": "percent_rank",
  pct: "percent_rank",
  cume_dist: "cume_dist",
  "cume-dist": "cume_dist",
  cumedist: "cume_dist",
  cume: "cume_dist",
  cumulative: "cume_dist",
  cumulative_dist: "cume_dist",
  "cumulative-dist": "cume_dist",
  cumulativedist: "cume_dist",
  cumulative_distribution: "cume_dist",
  "cumulative-distribution": "cume_dist",
  cumulativedistribution: "cume_dist",
};

export const coerceRankType = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    return RANK_TYPE_MAP[normalized] ?? val;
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

export const resolveWindowRowNumberAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  if (obj["sort"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sort"];
  if (obj["sortBy"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortBy"];
  if (obj["orderColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["orderColumn"];
  if (obj["sortColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortColumn"];
  if (obj["column"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["column"];
  if (obj["col"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["col"];
  if (obj["columnName"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["columnName"];
  if (obj["field"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["field"];
  if (obj["partition"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partition"];
  if (obj["partitionColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partitionColumn"];
  if (obj["groupBy"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupByColumn"];
  if (obj["groupColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupColumn"];
  if (obj["columns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columns"];
  if (obj["select"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["select"];
  if (obj["returnColumns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["returnColumns"];
  if (obj["cols"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["cols"];
  if (obj["fields"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["fields"];
  if (obj["columnNames"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columnNames"];
  if (obj["selectColumn"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["selectColumn"];
  if (obj["n"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["n"];
  if (obj["top"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["top"];
  if (obj["max"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["max"];
  if (obj["count"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["count"];
  if (obj["maxResults"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxResults"];
  if (obj["maxRows"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxRows"];
  if (obj["pageOffset"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["pageOffset"];
  if (obj["skip"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["skip"];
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
  const unpackedTbl =
    obj["table"] instanceof Set ||
    Object.prototype.toString.call(obj["table"]) === "[object Set]"
      ? Array.from(obj["table"] as Iterable<unknown>)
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
  for (const k of ["table", "column", "schema", "database", "db", "alias"]) {
    if (obj[k] !== undefined) obj[k] = unwrapSingleStringTarget(obj[k]);
  }
  obj["orderBy"] = normalizeWindowClauseList(obj["orderBy"]);
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  obj["partitionBy"] = normalizeWindowClauseList(obj["partitionBy"]);
  if (
    obj["selectColumns"] instanceof Set ||
    Object.prototype.toString.call(obj["selectColumns"]) === "[object Set]"
  ) {
    obj["selectColumns"] = Array.from(obj["selectColumns"] as Iterable<unknown>);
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
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = resolveWindowRowNumberAliases(raw) as Record<string, unknown>;
  if (obj["valueColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["targetColumn"];
  if (obj["rankColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["rankColumn"];
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  applySchemaQualification(obj);
  if (obj["type"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["type"];
  if (obj["method"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["method"];
  if (obj["function"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["function"];
  if (obj["rankFunction"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["rankFunction"];
  if (obj["func"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["func"];
  if (obj["mode"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["mode"];
  if (obj["rank"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["rank"];
  if (obj["rankType"] === null) delete obj["rankType"];
  return obj;
};

export const WindowRankSchema = z.preprocess(
  resolveWindowRankAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines rank)"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z.array(z.string().trim().min(1)).min(1).optional().describe("Columns to include in result"),
    rankType: z.preprocess(
      coerceRankType,
      z.enum(["rank", "dense_rank", "percent_rank", "cume_dist"]).optional().default("rank").describe("Rank function type"),
    ),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
    offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
  }),
);

export const WindowRowNumberSchema = z.preprocess(
  resolveWindowRowNumberAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines row number)"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z.array(z.string().trim().min(1)).min(1).optional().describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
    offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
  }),
);

export type WindowRankInput = z.infer<typeof WindowRankSchema>;
export type WindowRowNumberInput = z.infer<typeof WindowRowNumberSchema>;
