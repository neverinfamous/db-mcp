import { buildWhereClause } from "../../../../utils/where-clause.js";
import { validateTableExists, validateColumnExists } from "./helpers.js";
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
  isRowidColumnNotFound,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import { TextSentimentOutputSchema } from "../../schemas/text.js";
import { TextSentimentSchema } from "../../schemas/text.js";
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const parsed = TextSentimentSchema.parse(params ?? {});

        interface AnalyzeTextReturn {
          sentiment: string;
          score: number;
          confidence: string;
          positiveCount: number;
          negativeCount: number;
          matchedPositive?: string[] | undefined;
          matchedNegative?: string[] | undefined;
        }

        // Define analysis function
        const analyzeText = (
          original: string | null | undefined,
        ): AnalyzeTextReturn => {
          if (!original || original.trim() === "") {
            return {
              sentiment: "neutral",
              score: 0,
              confidence: "low",
              positiveCount: 0,
              negativeCount: 0,
              matchedPositive: parsed.returnWords ? [] : undefined,
              matchedNegative: parsed.returnWords ? [] : undefined,
            };
          }

          const textStr = original.length > 10000 ? original.substring(0, 10000).toLowerCase() : original.toLowerCase();
          const words = textStr.split(/\s+/);
          const matchedPositive: string[] = [];
          const matchedNegative: string[] = [];
          
          for (const word of words) {
            const w = word.replace(/[^a-z]/g, "");
            if (!w) continue;
            
            if ((POSITIVE_WORDS as readonly string[]).includes(w)) {
              matchedPositive.push(w);
            }
            if ((NEGATIVE_WORDS as readonly string[]).includes(w)) {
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
            matchedPositive: parsed.returnWords ? Array.from(new Set(matchedPositive)) : undefined,
            matchedNegative: parsed.returnWords ? Array.from(new Set(matchedNegative)) : undefined,
          };
        };

        if (parsed.text !== undefined) {
          // Standalone text mode
          const res = analyzeText(parsed.text);
          return {
            success: true,
            ...res,
          };
        }

        if (!parsed.table || !parsed.column) {
          throw new ValidationError(
            "Must provide either 'text' or both 'table' and 'column'",
          );
        }

        // Table mode
        const tableCheck = await validateTableExists(adapter, parsed.table);
        await validateColumnExists(adapter, parsed.table, parsed.column);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(parsed.column);
        const column = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
          ? quoteSingleIdentifier(colParsed.table)
          : quoteSingleIdentifier(unquoteIdentifier(parsed.column));

        const valExpr = `CASE WHEN json_valid(${column}, 9) THEN json(${column}) ELSE CAST(${column} AS TEXT) END`;
        const baseQuery = `SUBSTR(${valExpr}, 1, 10000) as value FROM ${table}`;
        let conditionsSql = "";
        const queryParams: unknown[] = [];
        
        if (parsed.conditions !== undefined || parsed.whereClause !== undefined) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            parsed.conditions,
            parsed.whereClause,
          );
          if (whereSql !== "") {
            conditionsSql = ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        
        let sql = `SELECT rowid as __mcp_rowid__, ${baseQuery}${conditionsSql} LIMIT ${parsed.limit}`;
        let result;
        
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (err: unknown) {
          const isColError = isRowidColumnNotFound(err);
          if (isColError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              sql = `SELECT ${pkExpr} as __mcp_rowid__, ${baseQuery}${conditionsSql} LIMIT ${parsed.limit}`;
              result = await adapter.executeReadQuery(sql, queryParams);
            } else {
              sql = `SELECT row_number() OVER () as __mcp_rowid__, ${baseQuery}${conditionsSql} LIMIT ${parsed.limit}`;
              result = await adapter.executeReadQuery(sql, queryParams);
            }
          } else {
            throw err;
          }
        }

        const rawRows = result.rows ?? [];
        const n = rawRows.length;
        const rows: { rowid?: number | string; sentiment: string; score: number; confidence: string; positiveCount: number; negativeCount: number; matchedPositive?: string[]; matchedNegative?: string[] }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rawRows[i];
          if (row) {
            const rawOriginal = row["value"];
            const original =
              typeof rawOriginal === "string"
                ? rawOriginal
                : rawOriginal === null || rawOriginal === undefined
                  ? ""
                  : typeof rawOriginal === "object" && (rawOriginal instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(rawOriginal)))
                    ? ""
                    : typeof rawOriginal === "bigint"
                      ? rawOriginal.toString()
                      : JSON.stringify(rawOriginal);

            const res = analyzeText(original);
            const rawRowid = row["__mcp_rowid__"];
            const rowid =
              typeof rawRowid === "number"
                ? rawRowid
                : typeof rawRowid === "string"
                  ? rawRowid
                  : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid))
                    : undefined;
            
            const obj: { rowid?: number | string; sentiment: string; score: number; confidence: string; positiveCount: number; negativeCount: number; matchedPositive?: string[]; matchedNegative?: string[] } = {
              sentiment: res.sentiment,
              score: res.score,
              confidence: res.confidence,
              positiveCount: res.positiveCount,
              negativeCount: res.negativeCount,
            };
            if (rowid !== undefined) {
              obj.rowid = rowid;
            }
            if (res.matchedPositive !== undefined) {
              obj.matchedPositive = res.matchedPositive;
            }
            if (res.matchedNegative !== undefined) {
              obj.matchedNegative = res.matchedNegative;
            }
            rows.push(obj);
          }
        }

        return {
          success: true,
          rowCount: rows.length,
          results: rows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
