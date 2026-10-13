import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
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
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  isRowidColumnNotFound,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  AdvancedSearchOutputSchema,
  AdvancedSearchSchema,
} from "../../schemas/text.js";
import { levenshtein, soundex } from "./formatting.js";
import { isJsonbSupported } from "../../json-utils.js";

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
        const queryParams: unknown[] = [];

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

        // Validate table and column, then safely quote identifiers
        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.column);
        const column = (colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase())
          ? quoteSingleIdentifier(colParsed.table)
          : quoteSingleIdentifier(unquoteIdentifier(input.column));

        if (input.searchTerm.trim().length === 0) {
          return {
            success: true,
            searchTerm: input.searchTerm,
            techniques: input.techniques,
            matchCount: 0,
            matches: [],
            ...(input.includeFacets
              ? { facets: Object.fromEntries(input.techniques.map((t) => [t, 0])) }
              : {}),
          };
        }

        // Fetch candidate rows
        let conditions = "";
        if (input.conditions || input.whereClause) {
          const whereResult = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereResult.sql !== "") {
            conditions = ` AND ${whereResult.sql}`;
            queryParams.push(...whereResult.params);
          }
        }
        const jsonValidCond = isJsonbSupported() ? `json_error_position(${column}) = 0` : `json_valid(${column}) = 1`;
        let query = `SELECT rowid as __mcp_rowid__, CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS value FROM ${table} WHERE ${column} IS NOT NULL${conditions} LIMIT 10000`;
        let result;
        try {
          result = await adapter.executeReadQuery(query, queryParams);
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
              query = `SELECT ${pkExpr} as __mcp_rowid__, CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS value FROM ${table} WHERE ${column} IS NOT NULL${conditions} LIMIT 10000`;
              result = await adapter.executeReadQuery(query, queryParams);
            } else {
              query = `SELECT row_number() OVER () as __mcp_rowid__, CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS value FROM ${table} WHERE ${column} IS NOT NULL${conditions} LIMIT 10000`;
              result = await adapter.executeReadQuery(query, queryParams);
            }
          } else {
            throw err;
          }
        }

        if (!result.rows || result.rows.length === 0) {
          return {
            success: true,
            searchTerm: input.searchTerm,
            techniques: input.techniques,
            matchCount: 0,
            matches: [],
            ...(input.includeFacets
              ? { facets: Object.fromEntries(input.techniques.map((t) => [t, 0])) }
              : {}),
          };
        }

        const searchLower = input.searchTerm.toLowerCase();
        const searchSoundexes = input.searchTerm
          .trim()
          .split(/\s+/)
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

        for (const row of result.rows) {
          const rawValue: unknown = row["value"];
          let text = "";
          if (typeof rawValue === "string") {
            text = rawValue;
          } else if (typeof rawValue === "number" || typeof rawValue === "boolean" || typeof rawValue === "bigint") {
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
                text = JSON.stringify(rawValue, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2);
              } catch {
                text = "";
              }
            }
          }
          if (text.length > 32768) text = text.substring(0, 32768);
          const textLower = text.toLowerCase();
          const matches: { type: string; score: number }[] = [];

          // Exact match (case-insensitive substring)
          if (input.techniques.includes("exact") && searchLower.length > 0) {
            if (textLower.includes(searchLower)) {
              matches.push({ type: "exact", score: 1.0 });
            }
          }

          // Fuzzy match (Levenshtein ratio)
          if (input.techniques.includes("fuzzy")) {
            let bestSim = 0;
            const searchTerms = input.searchTerm.trim().split(/\s+/).slice(0, 50);
            if (input.searchTerm.trim().length > 0) {
              // Limit words to prevent CPU exhaustion on very large text
              const words = text.split(/\s+/).slice(0, 200);
              const n = searchTerms.length;
              if (n === 1) {
                for (const word of words) {
                  const maxLen = Math.max(input.searchTerm.length, word.length);
                  const maxDist = Math.ceil(maxLen * (1 - input.fuzzyThreshold));
                  const distance = levenshtein(input.searchTerm, word, maxDist);
                  const similarity = maxLen === 0 ? 1 : 1 - distance / maxLen;
                  if (similarity > bestSim) bestSim = similarity;
                  if (bestSim === 1) break;
                }
              } else if (n > 1 && words.length >= n) {
                for (let i = 0; i <= words.length - n; i++) {
                  const phrase = words.slice(i, i + n).join(" ");
                  const maxLen = Math.max(input.searchTerm.length, phrase.length);
                  const maxDist = Math.ceil(maxLen * (1 - input.fuzzyThreshold));
                  const distance = levenshtein(input.searchTerm, phrase, maxDist);
                  const similarity = maxLen === 0 ? 1 : 1 - distance / maxLen;
                  if (similarity > bestSim) bestSim = similarity;
                  if (bestSim === 1) break;
                }
              }
            }
            const maxLen = Math.max(input.searchTerm.length, text.length);
            const maxDist = Math.ceil(maxLen * (1 - input.fuzzyThreshold));
            const distance = levenshtein(input.searchTerm, text, maxDist);
            const fullSim = maxLen === 0 ? 1 : 1 - distance / maxLen;
            if (fullSim > bestSim) bestSim = fullSim;

            if (bestSim >= input.fuzzyThreshold) {
              matches.push({ type: "fuzzy", score: bestSim });
            }
          }

          // Phonetic match (Soundex)
          if (input.techniques.includes("phonetic") && searchSoundexes.length > 0) {
            const words = text.split(/\s+/).slice(0, 500);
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
            const best = matches.reduce((a, b) => (a.score > b.score ? a : b));
            // Safely coerce rowid to number, defaulting to 0 if undefined/null, but keep strings for text PKs
            const rawRowid = row["__mcp_rowid__"];
            const rowid = typeof rawRowid === "number" ? rawRowid : typeof rawRowid === "string" ? rawRowid : typeof rawRowid === "bigint" ? String(rawRowid) : Number(rawRowid) || 0;
            allMatches.push({
              rowid,
              text: text.length > 100 ? text.slice(0, 100) + "..." : text,
              matchTypes: matches.map((m) => m.type),
              bestScore: Math.round(best.score * 1000) / 1000,
              bestType: best.type,
            });
          }
        }

        // Sort by score and limit
        allMatches.sort((a, b) => b.bestScore - a.bestScore);
        const limited = allMatches.slice(0, input.limit);

        const facets: Record<string, number> = {};
        if (input.includeFacets) {
          for (const technique of input.techniques) {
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
          searchTerm: input.searchTerm.length > 100 ? input.searchTerm.slice(0, 100) + "..." : input.searchTerm,
          techniques: input.techniques,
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
