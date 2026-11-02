import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../../../sqlite/schemas/where.js";
import { coerceNumber } from "./helpers.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

const RANK_TYPE_MAP: Record<string, string> = {
  rank: "rank",
  dense_rank: "dense_rank",
  denserank: "dense_rank",
  "dense-rank": "dense_rank",
  dense: "dense_rank",
  percent_rank: "percent_rank",
  percentrank: "percent_rank",
  "percent-rank": "percent_rank",
  percent: "percent_rank",
  pct_rank: "percent_rank",
  pctrank: "percent_rank",
  "pct-rank": "percent_rank",
  pct: "percent_rank",
  cume_dist: "cume_dist",
  cumedist: "cume_dist",
  "cume-dist": "cume_dist",
  cume: "cume_dist",
  cumulative: "cume_dist",
  cumulative_dist: "cume_dist",
  "cumulative-dist": "cume_dist",
  cumulativedist: "cume_dist",
  cumulative_distribution: "cume_dist",
  "cumulative-distribution": "cume_dist",
  cumulativedistribution: "cume_dist",
};

const coerceRankType = (val: unknown): unknown => {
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

const parseSelectColumnsString = (raw: string): unknown => {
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

const splitLastUnquotedDot = (
  raw: string,
): { table: string; column: string } | null => {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
};

const applySchemaQualification = (obj: Record<string, unknown>): void => {
  const schemaCandidate =
    obj["schema"] ?? obj["database"] ?? obj["db"] ?? obj["alias"];
  if (
    typeof schemaCandidate === "string" &&
    schemaCandidate.trim() !== "" &&
    typeof obj["table"] === "string" &&
    obj["table"].trim() !== ""
  ) {
    const parsedTbl = parseTableReference(obj["table"]);
    if (parsedTbl.schema === undefined || parsedTbl.schema === "") {
      const cleanSchema = unquoteIdentifier(schemaCandidate.trim());
      const schemaPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema)
        ? cleanSchema
        : quoteSingleIdentifier(cleanSchema);
      const rawTbl = obj["table"].trim();
      const tblPart = rawTbl.startsWith(".")
        ? quoteSingleIdentifier(unquoteIdentifier(rawTbl))
        : rawTbl;
      obj["table"] = `${schemaPart}.${tblPart}`;
    }
  }
};

const appendOrderDirection = (orderBy: unknown, dir: unknown): unknown => {
  if (
    typeof orderBy !== "string" ||
    typeof dir !== "string" ||
    !/^(asc|desc)$/i.test(dir.trim())
  ) {
    return orderBy;
  }
  const trimmedOrder = orderBy.trim();
  if (trimmedOrder === "") return orderBy;
  const maskedOrder = trimmedOrder.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    "col",
  );
  if (
    maskedOrder.includes(",") ||
    /\S+\s+(?:asc|desc)(?:\s+nulls\s+(?:first|last))?\s*$/i.test(maskedOrder)
  ) {
    return orderBy;
  }
  const upperDir = dir.trim().toUpperCase();
  return /\S+\s+nulls\s+(?:first|last)\s*$/i.test(maskedOrder)
    ? trimmedOrder.replace(/\s+(nulls\s+(?:first|last))\s*$/i, ` ${upperDir} $1`)
    : `${trimmedOrder} ${upperDir}`;
};

const deriveTableFromOrderBy = (obj: Record<string, unknown>): void => {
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

const deriveTableFromColumnOrOrderBy = (obj: Record<string, unknown>): void => {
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

const resolveRowNumberAliases = (raw: unknown): unknown => {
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
  if (
    obj["orderBy"] instanceof Set ||
    Object.prototype.toString.call(obj["orderBy"]) === "[object Set]"
  ) {
    obj["orderBy"] = Array.from(obj["orderBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["orderBy"]) && obj["orderBy"].every((v) => typeof v === "string")) {
    obj["orderBy"] = obj["orderBy"].join(", ");
  }
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  if (
    obj["partitionBy"] instanceof Set ||
    Object.prototype.toString.call(obj["partitionBy"]) === "[object Set]"
  ) {
    obj["partitionBy"] = Array.from(obj["partitionBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["partitionBy"]) && obj["partitionBy"].every((v) => typeof v === "string")) {
    obj["partitionBy"] = obj["partitionBy"].join(", ");
  }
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

const resolveRankAliases = (raw: unknown): unknown => {
  const base = resolveRowNumberAliases(raw);
  if (typeof base !== "object" || base === null) return base;
  const obj = { ...(base as Record<string, unknown>) };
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

const resolveLagLeadAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["valueColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["targetColumn"];
  if (obj["col"] !== undefined && obj["column"] === undefined) obj["column"] = obj["col"];
  if (obj["columnName"] !== undefined && obj["column"] === undefined) obj["column"] = obj["columnName"];
  if (obj["field"] !== undefined && obj["column"] === undefined) obj["column"] = obj["field"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  if (obj["sort"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sort"];
  if (obj["sortBy"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortBy"];
  if (obj["orderColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["orderColumn"];
  if (obj["sortColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortColumn"];
  if (obj["operation"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["operation"];
  if (obj["type"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["type"];
  if (obj["method"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["method"];
  if (obj["func"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["func"];
  if (obj["function"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["function"];
  if (obj["mode"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["mode"];
  if (
    obj["dir"] !== undefined &&
    !(typeof obj["dir"] === "string" && /^(asc|desc)$/i.test(obj["dir"].trim())) &&
    obj["direction"] === undefined
  ) {
    obj["direction"] = obj["dir"];
  }
  if (obj["lagOffset"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["lagOffset"];
  if (obj["leadOffset"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["leadOffset"];
  if (obj["step"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["step"];
  if (obj["shift"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["shift"];
  if (obj["default"] !== undefined && obj["defaultValue"] === undefined) obj["defaultValue"] = obj["default"];
  if (obj["fallback"] !== undefined && obj["defaultValue"] === undefined) obj["defaultValue"] = obj["fallback"];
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
  if (obj["skip"] !== undefined && obj["pageOffset"] === undefined) obj["pageOffset"] = obj["skip"];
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
    obj["orderBy"] instanceof Set ||
    Object.prototype.toString.call(obj["orderBy"]) === "[object Set]"
  ) {
    obj["orderBy"] = Array.from(obj["orderBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["orderBy"]) && obj["orderBy"].every((v) => typeof v === "string")) {
    obj["orderBy"] = obj["orderBy"].join(", ");
  }
  const orderDir =
    obj["orderDirection"] ??
    obj["sortOrder"] ??
    (typeof obj["dir"] === "string" && /^(asc|desc)$/i.test(obj["dir"].trim())
      ? obj["dir"]
      : undefined);
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], orderDir);
  if (
    obj["partitionBy"] instanceof Set ||
    Object.prototype.toString.call(obj["partitionBy"]) === "[object Set]"
  ) {
    obj["partitionBy"] = Array.from(obj["partitionBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["partitionBy"]) && obj["partitionBy"].every((v) => typeof v === "string")) {
    obj["partitionBy"] = obj["partitionBy"].join(", ");
  }
  if (
    obj["selectColumns"] instanceof Set ||
    Object.prototype.toString.call(obj["selectColumns"]) === "[object Set]"
  ) {
    obj["selectColumns"] = Array.from(obj["selectColumns"] as Iterable<unknown>);
  }
  if (typeof obj["selectColumns"] === "string") {
    obj["selectColumns"] = parseSelectColumnsString(obj["selectColumns"]);
  }
  for (const k of ["partitionBy", "selectColumns", "whereClause", "conditions", "limit", "offset", "pageOffset", "direction"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

// Schemas
export const RowNumberSchema = z.preprocess(
  resolveRowNumberAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
    ),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of rows to skip"),
    ),
  }),
);

export const RankSchema = z.preprocess(
  resolveRankAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines rank)"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe("Columns to include in result"),
    rankType: z.preprocess(
      coerceRankType,
      z
        .enum(["rank", "dense_rank", "percent_rank", "cume_dist"])
        .optional()
        .default("rank")
        .describe("Rank function type"),
    ),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
    ),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of rows to skip"),
    ),
  }),
);

export const LagLeadSchema = z.preprocess(
  resolveLagLeadAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    column: z.string().trim().min(1).describe("Column to get lag/lead value from"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
    direction: z.preprocess(
      (val) =>
        typeof val === "string"
          ? val
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
          : val,
      z.enum(["lag", "lead"]).optional().default("lag").describe("LAG (previous) or LEAD (next) row")
    ),
    offset: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .default(1)
        .describe("Number of rows to look back/ahead"),
    ),
    defaultValue: z.preprocess(
      (val) => {
        if (typeof val === "bigint") {
          if (
            val >= BigInt(Number.MIN_SAFE_INTEGER) &&
            val <= BigInt(Number.MAX_SAFE_INTEGER)
          ) {
            return Number(val);
          }
          if (
            val >= -9223372036854775808n &&
            val <= 9223372036854775807n
          ) {
            return val.toString();
          }
          return val;
        }
        if (typeof val === "number" && Object.is(val, -0)) {
          return 0;
        }
        return val;
      },
      z
        .union([z.string(), z.number(), z.boolean(), z.null()])
        .optional()
        .describe("Default value if no row exists"),
    ),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
    ),
    pageOffset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of rows to skip for pagination"),
    ),
  }),
);

const resolveRunningTotalAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["valueColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["targetColumn"];
  if (obj["col"] !== undefined && obj["column"] === undefined) obj["column"] = obj["col"];
  if (obj["columnName"] !== undefined && obj["column"] === undefined) obj["column"] = obj["columnName"];
  if (obj["field"] !== undefined && obj["column"] === undefined) obj["column"] = obj["field"];
  if (obj["sumColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["sumColumn"];
  if (obj["totalColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["totalColumn"];
  if (obj["avgColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["avgColumn"];
  if (obj["averageColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["averageColumn"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  if (obj["sort"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sort"];
  if (obj["sortBy"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortBy"];
  if (obj["orderColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["orderColumn"];
  if (obj["sortColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortColumn"];
  if (obj["partition"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partition"];
  if (obj["groupBy"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupByColumn"];
  if (obj["groupColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupColumn"];
  if (obj["partitionColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partitionColumn"];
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
  if (
    obj["orderBy"] instanceof Set ||
    Object.prototype.toString.call(obj["orderBy"]) === "[object Set]"
  ) {
    obj["orderBy"] = Array.from(obj["orderBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["orderBy"]) && obj["orderBy"].every((v) => typeof v === "string")) {
    obj["orderBy"] = obj["orderBy"].join(", ");
  }
  const dir =
    obj["direction"] ??
    obj["orderDirection"] ??
    obj["sortOrder"] ??
    (typeof obj["dir"] === "string" && /^(asc|desc)$/i.test(obj["dir"].trim())
      ? obj["dir"]
      : undefined);
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  if (
    obj["partitionBy"] instanceof Set ||
    Object.prototype.toString.call(obj["partitionBy"]) === "[object Set]"
  ) {
    obj["partitionBy"] = Array.from(obj["partitionBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["partitionBy"]) && obj["partitionBy"].every((v) => typeof v === "string")) {
    obj["partitionBy"] = obj["partitionBy"].join(", ");
  }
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

const resolveMovingAverageAliases = (raw: unknown): unknown => {
  const base = resolveRunningTotalAliases(raw);
  if (typeof base !== "object" || base === null) return base;
  const obj = { ...(base as Record<string, unknown>) };
  if (obj["window"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["window"];
  if (obj["size"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["size"];
  if (obj["period"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["period"];
  if (obj["periods"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["periods"];
  if (obj["span"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["span"];
  if (obj["k"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["k"];
  if (obj["length"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["length"];
  if (obj["precedingRows"] !== undefined && obj["preceding"] === undefined) obj["preceding"] = obj["precedingRows"];
  if (obj["before"] !== undefined && obj["preceding"] === undefined) obj["preceding"] = obj["before"];
  if (obj["lookback"] !== undefined && obj["preceding"] === undefined) obj["preceding"] = obj["lookback"];
  if (obj["followingRows"] !== undefined && obj["following"] === undefined) obj["following"] = obj["followingRows"];
  if (obj["after"] !== undefined && obj["following"] === undefined) obj["following"] = obj["after"];
  if (obj["lookahead"] !== undefined && obj["following"] === undefined) obj["following"] = obj["lookahead"];
  for (const k of ["windowSize", "preceding", "following"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  return obj;
};

export const RunningTotalSchema = z.preprocess(
  resolveRunningTotalAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    column: z.string().trim().min(1).describe("Column to sum"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
    partitionBy: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Reset running total for each partition"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
    ),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of rows to skip"),
    ),
  }),
);

export const MovingAverageSchema = z.preprocess(
  resolveMovingAverageAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    column: z.string().trim().min(1).describe("Column to average"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
    windowSize: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .optional()
        .default(7)
        .describe("Number of rows in the moving window (default: 7)"),
    ),
    preceding: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of preceding rows in the moving window"),
    ),
    following: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of following rows in the moving window"),
    ),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
    ),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of rows to skip"),
    ),
  }),
);

const resolveNtileAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const copy = { ...(raw as Record<string, unknown>) };
  if (copy["numBuckets"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["numBuckets"];
  if (copy["tiles"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["tiles"];
  if (copy["bucketCount"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["bucketCount"];
  if (copy["ntiles"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["ntiles"];
  if (copy["quantiles"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["quantiles"];
  if (copy["groups"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["groups"];
  if (copy["n"] !== undefined && copy["buckets"] === undefined) {
    copy["buckets"] = copy["n"];
    delete copy["n"];
  }
  const isNumericTableVal =
    typeof copy["table"] === "number" ||
    typeof copy["table"] === "bigint" ||
    (typeof copy["table"] === "string" &&
      /^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/.test(copy["table"]));
  if (isNumericTableVal) {
    if (copy["buckets"] === undefined) {
      copy["buckets"] = copy["table"];
      delete copy["table"];
    } else if (
      typeof copy["buckets"] === "string" &&
      !/^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/.test(copy["buckets"])
    ) {
      const tmp = copy["table"];
      copy["table"] = copy["buckets"];
      copy["buckets"] = tmp;
    }
  }
  const obj = resolveRowNumberAliases(copy) as Record<string, unknown>;
  if (obj["valueColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["targetColumn"];
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  applySchemaQualification(obj);
  if (obj["buckets"] === null) obj["buckets"] = undefined;
  return obj;
};

export const NtileSchema = z.preprocess(
  resolveNtileAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
    buckets: z.preprocess(
      coerceNumber,
      z.number().int().min(1).describe("Number of buckets (e.g., 4 for quartiles)"),
    ),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
    ),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of rows to skip"),
    ),
  }),
);
