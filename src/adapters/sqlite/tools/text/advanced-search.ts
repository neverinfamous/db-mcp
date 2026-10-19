import {
  buildRegexSelectSql,
  buildRegexWhereClause,
  extractRowId,
  formatRegexTable,
  getTableColumnSet,
  resolveBareColumnName,
  truncateSurrogateSafe,
  VALID_SEARCH_TECHNIQUES,
  validateColumnExists,
  validateTableExists,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  AdvancedSearchOutputSchema,
  AdvancedSearchSchema,
} from "../../schemas/text.js";
import { levenshtein, soundex } from "./formatting.js";
import { isJsonbSupported } from "../../json-utils.js";

function computeFuzzySimilarity(
  a: string,
  b: string,
  threshold: number,
): number {
  const maxFullLen = Math.max(a.length, b.length);
  if (maxFullLen === 0) return 1;
  const lenDiff = Math.abs(a.length - b.length);
  const lengthBoundSim = 1 - lenDiff / maxFullLen;
  if (lengthBoundSim < threshold) return 0;
  const aComp = a.length > 255 ? truncateSurrogateSafe(a, 255) : a;
  const bComp = b.length > 255 ? truncateSurrogateSafe(b, 255) : b;
  const compMaxLen = Math.max(aComp.length, bComp.length);
  const maxDist = Math.ceil(compMaxLen * (1 - threshold));
  const distance = levenshtein(aComp, bComp, maxDist);
  if (distance > maxDist) return 0;
  return Math.min(lengthBoundSim, 1 - distance / compMaxLen);
}

/**
 * Advanced search combining multiple text processing techniques
 */
export function createAdvancedSearchTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_advanced_search",
    description:
      "Advanced search combining exact, fuzzy (Levenshtein), and phonetic (Soundex) matching",
    group: "text",
    inputSchema: AdvancedSearchSchema,
    outputSchema: AdvancedSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Advanced Search"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = AdvancedSearchSchema.parse(params);

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        for (const technique of input.techniques) {
          if (
            !VALID_SEARCH_TECHNIQUES.includes(
              technique as (typeof VALID_SEARCH_TECHNIQUES)[number],
            )
          ) {
            throw new ValidationError(
              `Invalid technique '${technique}'. Must be one of: ${VALID_SEARCH_TECHNIQUES.join(", ")}`,
            );
          }
        }
        const techniques = Array.from(new Set(input.techniques));

        // Validate table and column, then safely quote identifiers
        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);

        const table = formatRegexTable(input.table, tableCheck);
        const validColumns = await getTableColumnSet(adapter, tableCheck);
        const bareCol = resolveBareColumnName(
          input.column,
          tableCheck.table,
          validColumns,
        );
        const column =
          !validColumns.has(bareCol.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(bareCol.toLowerCase())
            ? bareCol.toLowerCase()
            : quoteSingleIdentifier(bareCol);

        // Validate conditions/whereClause even when searchTerm is whitespace-only
        const { whereSql, whereParams } = await buildRegexWhereClause(
          adapter,
          input.table,
          table,
          tableCheck.table,
          input,
          validColumns,
        );

        const trimmedSearch = input.searchTerm.replaceAll("\x00", "").trim();
        if (trimmedSearch.length === 0) {
          return {
            success: true,
            searchTerm: input.searchTerm,
            techniques,
            matchCount: 0,
            matches: [],
            ...(input.includeFacets
              ? { facets: Object.fromEntries(techniques.map((t) => [t, 0])) }
              : {}),
          };
        }

        const queryParams: unknown[] = [...whereParams];
        const conditions = whereSql !== "" ? ` AND (${whereSql})` : "";
        const valExpr = isJsonbSupported()
          ? `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`
          : `CASE WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`;
        const baseSelect = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          `${valExpr} AS value`,
        );
        const query = `${baseSelect} WHERE ${column} IS NOT NULL${conditions} LIMIT 10000`;
        const result = await adapter.executeReadQuery(query, queryParams);

        if (!result.rows || result.rows.length === 0) {
          return {
            success: true,
            searchTerm: input.searchTerm,
            techniques,
            matchCount: 0,
            matches: [],
            ...(input.includeFacets
              ? { facets: Object.fromEntries(techniques.map((t) => [t, 0])) }
              : {}),
          };
        }

        const rawSearchLower = input.searchTerm.toLowerCase();
        const trimmedSearchLower = trimmedSearch.toLowerCase();
        const searchTerms = trimmedSearch.split(/\s+/).filter(Boolean).slice(0, 50);
        const cleanSearchTokens = trimmedSearch
          .split(/[\s\p{P}]+/u)
          .filter(Boolean)
          .slice(0, 50);
        const searchSoundexes = cleanSearchTokens
          .map((w) => soundex(w))
          .filter((s) => s !== "0000");

        interface Match {
          rowid: number | string;
          text: string;
          matchTypes: string[];
          bestScore: number;
          bestType: string;
        }

        const allMatches: Match[] = [];

        for (let rowIdx = 0; rowIdx < result.rows.length; rowIdx++) {
          const row = result.rows[rowIdx];
          if (!row) continue;
          const rawValue: unknown = row["value"];
          let text = "";
          if (typeof rawValue === "string") {
            text = rawValue;
          } else if (
            typeof rawValue === "number" ||
            typeof rawValue === "boolean" ||
            typeof rawValue === "bigint"
          ) {
            text = String(rawValue);
          } else if (rawValue !== null && rawValue !== undefined) {
            if (rawValue instanceof Uint8Array) {
              try {
                const sliced = rawValue.subarray(0, 32768);
                text = new TextDecoder().decode(sliced);
              } catch {
                text = "";
              }
            } else if (typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue)) {
              try {
                const sliced = rawValue.subarray(0, 32768);
                text = sliced.toString("utf8");
              } catch {
                text = "";
              }
            } else if (typeof rawValue === "object") {
              try {
                text = JSON.stringify(
                  rawValue,
                  (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v),
                  2,
                );
              } catch {
                text = "";
              }
            }
          }
          if (text.length > 32768) text = truncateSurrogateSafe(text, 32768);
          const textLower = text.toLowerCase();
          const matches: { type: string; score: number }[] = [];

          // Exact match (case-insensitive substring)
          if (techniques.includes("exact")) {
            if (
              textLower.includes(rawSearchLower) ||
              (trimmedSearchLower.length > 0 && textLower.includes(trimmedSearchLower))
            ) {
              matches.push({ type: "exact", score: 1.0 });
            }
          }

          // Fuzzy match (Levenshtein ratio)
          if (techniques.includes("fuzzy")) {
            let bestSim = 0;
            const words = text.split(/\s+/).filter(Boolean).slice(0, 200);
            const cleanTokens = text.split(/[\s\p{P}]+/u).filter(Boolean).slice(0, 200);
            const n = searchTerms.length;
            if (n === 1) {
              const singleTerm = searchTerms[0] ?? trimmedSearch;
              for (const word of words) {
                const similarity = computeFuzzySimilarity(
                  singleTerm,
                  word,
                  input.fuzzyThreshold,
                );
                if (similarity > bestSim) bestSim = similarity;
                if (bestSim === 1) break;
              }
              if (bestSim < 1) {
                const cleanSingle = cleanSearchTokens[0] ?? singleTerm;
                for (const token of cleanTokens) {
                  const similarity = computeFuzzySimilarity(
                    cleanSingle,
                    token,
                    input.fuzzyThreshold,
                  );
                  if (similarity > bestSim) bestSim = similarity;
                  if (bestSim === 1) break;
                }
              }
            } else if (n > 1) {
              if (words.length >= n) {
                for (let i = 0; i <= words.length - n; i++) {
                  const phrase = words.slice(i, i + n).join(" ");
                  const similarity = computeFuzzySimilarity(
                    trimmedSearch,
                    phrase,
                    input.fuzzyThreshold,
                  );
                  if (similarity > bestSim) bestSim = similarity;
                  if (bestSim === 1) break;
                }
              }
              const cn = cleanSearchTokens.length;
              if (bestSim < 1 && cn > 0 && cleanTokens.length >= cn) {
                const cleanSearchPhrase = cleanSearchTokens.join(" ");
                for (let i = 0; i <= cleanTokens.length - cn; i++) {
                  const phrase = cleanTokens.slice(i, i + cn).join(" ");
                  const similarity = computeFuzzySimilarity(
                    cleanSearchPhrase,
                    phrase,
                    input.fuzzyThreshold,
                  );
                  if (similarity > bestSim) bestSim = similarity;
                  if (bestSim === 1) break;
                }
              }
            }
            const fullSim = computeFuzzySimilarity(
              trimmedSearch,
              text,
              input.fuzzyThreshold,
            );
            if (fullSim > bestSim) bestSim = fullSim;

            if (bestSim >= input.fuzzyThreshold) {
              matches.push({ type: "fuzzy", score: bestSim });
            }
          }

          // Phonetic match (Soundex)
          if (techniques.includes("phonetic") && searchSoundexes.length > 0) {
            const words = text.split(/[\s\p{P}]+/u).filter(Boolean).slice(0, 500);
            let phoneticMatched = false;
            for (const word of words) {
              const wordSound = soundex(word);
              if (searchSoundexes.includes(wordSound)) {
                phoneticMatched = true;
                break;
              }
            }
            if (phoneticMatched) {
              matches.push({ type: "phonetic", score: 0.8 });
            }
          }

          if (matches.length > 0) {
            const best = matches.reduce((a, b) => (a.score >= b.score ? a : b));
            const rowid = extractRowId(row, rowIdx + 1);
            allMatches.push({
              rowid,
              text:
                text.length > 100
                  ? truncateSurrogateSafe(text, 100, "...")
                  : text,
              matchTypes: matches.map((m) => m.type),
              bestScore: Math.round(best.score * 1000) / 1000,
              bestType: best.type,
            });
          }
        }

        // Sort by score and apply offset/limit
        allMatches.sort((a, b) => b.bestScore - a.bestScore);
        const offset = input.offset ?? 0;
        const limited = allMatches.slice(offset, offset + input.limit);

        const facets: Record<string, number> = {};
        if (input.includeFacets) {
          for (const technique of techniques) {
            facets[technique] = 0;
          }
          for (const match of allMatches) {
            for (const t of match.matchTypes) {
              facets[t] = (facets[t] ?? 0) + 1;
            }
          }
        }

        return {
          success: true,
          searchTerm:
            input.searchTerm.length > 100
              ? truncateSurrogateSafe(input.searchTerm, 100, "...")
              : input.searchTerm,
          techniques,
          matchCount: allMatches.length,
          matches: limited,
          ...(input.includeFacets ? { facets } : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

