import {
  validateColumnExists,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  formatTextColumnValueExpr,
  buildRegexSelectSql,
  buildRegexWhereClause,
  resolveTextValidateTableExists,
  resolveTextSchemaTarget,
} from "./helpers.js";
/**
 * Text Sentiment Analysis Tool
 *
 * Basic keyword-based sentiment analysis using word matching.
 * Ported from postgres-mcp pg_text_sentiment for cross-server parity.
 */

import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  extractDirectSentimentDottedContext,
  TextSentimentCodeModeValidationSchema,
  TextSentimentOutputSchema,
  TextSentimentSchema,
  TextSentimentValidationSchema,
} from "../../schemas/text.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";
import { getSchemaTableHint } from "./search-query.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";

const POSITIVE_WORDS = [
  "good",
  "great",
  "excellent",
  "amazing",
  "wonderful",
  "fantastic",
  "love",
  "happy",
  "positive",
  "best",
  "beautiful",
  "awesome",
  "perfect",
  "nice",
  "helpful",
  "thank",
  "thanks",
  "pleased",
  "satisfied",
  "recommend",
  "enjoy",
  "impressive",
  "brilliant",
] as const;

const NEGATIVE_WORDS = [
  "bad",
  "terrible",
  "awful",
  "horrible",
  "worst",
  "hate",
  "angry",
  "disappointed",
  "poor",
  "wrong",
  "problem",
  "issue",
  "fail",
  "failed",
  "broken",
  "useless",
  "waste",
  "frustrating",
  "annoyed",
  "unhappy",
  "negative",
  "complaint",
  "slow",
] as const;

/**
 * Create the text sentiment analysis tool.
 */
interface AnalyzeTextReturn {
  sentiment: string;
  score: number;
  confidence: string;
  positiveCount: number;
  negativeCount: number;
  matchedPositive?: string[];
  matchedNegative?: string[];
}

interface SentimentRowResult extends AnalyzeTextReturn {
  rowid?: number | string;
}

const POSITIVE_WORD_SET = new Set<string>(POSITIVE_WORDS);
const NEGATIVE_WORD_SET = new Set<string>(NEGATIVE_WORDS);
const UTF8_DECODER = new TextDecoder();

type SentimentParsed = ReturnType<typeof TextSentimentValidationSchema.parse>;

function analyzeSentimentText(
  original: string | null | undefined,
  returnWords: boolean,
): AnalyzeTextReturn {
  if (!original || original.trim() === "") {
    return {
      sentiment: "neutral",
      score: 0,
      confidence: "low",
      positiveCount: 0,
      negativeCount: 0,
      ...(returnWords ? { matchedPositive: [] } : {}),
      ...(returnWords ? { matchedNegative: [] } : {}),
    };
  }

  const textStr =
    original.length > 10000
      ? original.substring(0, 10000).toLowerCase()
      : original.toLowerCase();
  const words = textStr.split(
    /[\s,.;:!?()[\]{}"<>/\\|+=*&^%$#@~`\-_\u2013\u2014]+/,
  );
  const matchedPositive: string[] = [];
  const matchedNegative: string[] = [];

  for (const word of words) {
    const w = word.replace(/[^a-z]/g, "");
    if (!w) continue;

    if (POSITIVE_WORD_SET.has(w)) {
      matchedPositive.push(w);
    }
    if (NEGATIVE_WORD_SET.has(w)) {
      matchedNegative.push(w);
    }
  }

  const positiveScore = matchedPositive.length;
  const negativeScore = matchedNegative.length;
  const totalScore = positiveScore - negativeScore;

  let sentiment:
    | "very_positive"
    | "positive"
    | "neutral"
    | "negative"
    | "very_negative";
  if (totalScore > 2) sentiment = "very_positive";
  else if (totalScore > 0) sentiment = "positive";
  else if (totalScore < -2) sentiment = "very_negative";
  else if (totalScore < 0) sentiment = "negative";
  else sentiment = "neutral";

  return {
    sentiment,
    score: totalScore,
    confidence:
      positiveScore + negativeScore > 3
        ? "high"
        : positiveScore + negativeScore > 1
          ? "medium"
          : "low",
    positiveCount: positiveScore,
    negativeCount: negativeScore,
    ...(returnWords
      ? {
          matchedPositive: Array.from(new Set(matchedPositive)),
          matchedNegative: Array.from(new Set(matchedNegative)),
        }
      : {}),
  };
}

function decodeSentimentCellValue(rawOriginal: unknown): string {
  if (rawOriginal === null || rawOriginal === undefined) {
    return "";
  }
  if (typeof rawOriginal === "string") {
    return rawOriginal;
  }
  if (
    rawOriginal instanceof Uint8Array ||
    (typeof Buffer !== "undefined" && Buffer.isBuffer(rawOriginal))
  ) {
    const slice =
      rawOriginal.length > 30000 ? rawOriginal.subarray(0, 30000) : rawOriginal;
    return UTF8_DECODER.decode(slice);
  }
  if (typeof rawOriginal === "bigint") {
    return rawOriginal.toString();
  }
  if (typeof rawOriginal === "object") {
    try {
      return JSON.stringify(rawOriginal, (_: string, v: unknown) =>
        typeof v === "bigint" ? v.toString() : v,
      );
    } catch {
      return "";
    }
  }
  return typeof rawOriginal === "number" || typeof rawOriginal === "boolean"
    ? String(rawOriginal)
    : "";
}

async function buildSentimentSelectSql(
  adapter: SqliteAdapter,
  parsed: SentimentParsed,
  rawTable: string,
  tableCheck: { schema: string; table: string },
  resolvedCol: string,
): Promise<{
  sql: string;
  queryParams: unknown[];
  colName: string;
  sentValueAlias: string;
}> {
  const table = formatRegexTable(rawTable, tableCheck);
  const existingColumns = await getTableColumnSet(adapter, tableCheck);
  const colName = resolveBareColumnName(
    resolvedCol,
    tableCheck.table,
    existingColumns,
    tableCheck.schema,
  );
  const lowerColName = colName.toLowerCase();
  const isImplicitRowidCol =
    (lowerColName === "rowid" ||
      lowerColName === "_rowid_" ||
      lowerColName === "oid") &&
    !existingColumns.has(lowerColName);
  const column = isImplicitRowidCol
    ? lowerColName
    : quoteSingleIdentifier(colName);

  let sentValueAlias = "__mcp_sent_value__";
  while (existingColumns.has(sentValueAlias.toLowerCase())) {
    sentValueAlias = `_${sentValueAlias}_`;
  }
  const valExpr = formatTextColumnValueExpr(column, sentValueAlias);
  let sql = await buildRegexSelectSql(adapter, table, tableCheck, valExpr);
  const queryParams: unknown[] = [];

  if (parsed.conditions !== undefined || parsed.whereClause !== undefined) {
    const { whereSql, whereParams } = await buildRegexWhereClause(
      adapter,
      rawTable,
      table,
      tableCheck.table,
      parsed,
      existingColumns,
    );
    if (whereSql !== "") {
      sql += ` WHERE ${whereSql}`;
      queryParams.push(...whereParams);
    }
  }

  sql += ` LIMIT ${String(parsed.limit)}`;
  if (parsed.offset !== undefined && parsed.offset > 0) {
    sql += ` OFFSET ${String(parsed.offset)}`;
  }

  return { sql, queryParams, colName, sentValueAlias };
}

async function resolveSentimentTableQuery(
  adapter: SqliteAdapter,
  params: unknown,
  parsed: SentimentParsed,
  rawTableInit: string,
  rawColumnInit: string,
  isCodeMode: boolean,
): Promise<{
  sql: string;
  queryParams: unknown[];
  colName: string;
  sentValueAlias: string;
}> {
  let rawTable = rawTableInit;
  let tableCheck: { schema: string; table: string };
  let resolvedCol: string;

  if (isCodeMode) {
    const resolvedTarget = { table: rawTable, column: rawColumnInit };
    tableCheck = await resolveTextSchemaTarget(
      adapter,
      parsed.schema,
      () => resolveTextValidateTableExists(adapter, resolvedTarget),
      getSchemaTableHint(rawTable, parsed.schema),
    );
    rawTable = resolvedTarget.table;
    resolvedCol = await validateColumnExists(
      adapter,
      rawTable,
      resolvedTarget.column,
    );
  } else {
    const directTarget = await resolveDirectSingleColumnTarget(
      adapter,
      params,
      { schema: parsed.schema, table: rawTable, column: rawColumnInit },
      extractDirectSentimentDottedContext,
    );
    rawTable = directTarget.table;
    tableCheck = directTarget.tableCheck;
    resolvedCol = directTarget.resolvedCol;
  }

  return await buildSentimentSelectSql(
    adapter,
    parsed,
    rawTable,
    tableCheck,
    resolvedCol,
  );
}

async function executeTextSentiment(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const parsed = (
    isCodeMode
      ? TextSentimentCodeModeValidationSchema
      : TextSentimentValidationSchema
  ).parse(params);

  if (parsed.text !== undefined) {
    const res = analyzeSentimentText(parsed.text, parsed.returnWords);
    return { success: true, ...res };
  }

  const rawTable = parsed.table?.trim();
  const rawColumn = parsed.column?.trim();
  if (!rawTable || !rawColumn) {
    throw new ValidationError(
      "Must provide either 'text' or both 'table' and 'column'",
    );
  }

  const { sql, queryParams, colName, sentValueAlias } =
    await resolveSentimentTableQuery(
      adapter,
      params,
      parsed,
      rawTable,
      rawColumn,
      isCodeMode,
    );
  const result = await adapter.executeReadQuery(sql, queryParams);
  const rawRows = result.rows ?? [];
  const rows: SentimentRowResult[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (!row) continue;
    const rawOriginal =
      row[sentValueAlias] !== undefined ? row[sentValueAlias] : row[colName];
    const original = decodeSentimentCellValue(rawOriginal);
    const res = analyzeSentimentText(original, parsed.returnWords);
    const rowid = extractRowId(row, i);
    const obj: SentimentRowResult = {
      sentiment: res.sentiment,
      score: res.score,
      confidence: res.confidence,
      positiveCount: res.positiveCount,
      negativeCount: res.negativeCount,
      rowid,
    };
    if (res.matchedPositive !== undefined) {
      obj.matchedPositive = res.matchedPositive;
    }
    if (res.matchedNegative !== undefined) {
      obj.matchedNegative = res.matchedNegative;
    }
    rows.push(obj);
  }

  return {
    success: true,
    rowCount: rows.length,
    results: rows,
  };
}

/**
 * Create the text sentiment analysis tool.
 */
export function createTextSentimentTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_text_sentiment",
    description:
      "Perform basic sentiment analysis on text column using keyword matching.",
    group: "text",
    inputSchema: TextSentimentSchema,
    outputSchema: TextSentimentOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Sentiment"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        return await executeTextSentiment(
          adapter,
          params,
          context.isCodeMode === true,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
