import {
  VALID_PHONETIC_ALGORITHMS,
  validateTableExists,
  validateColumnExists,
} from "./helpers.js";
/**
 * Text Search and Analysis Tools
 *
 * Fuzzy matching, phonetic search, and advanced combined search.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  isRowidColumnNotFound,
} from "../../../../utils/errors/index.js";
import {
  FuzzySearchOutputSchema,
  SoundexOutputSchema,
} from "../../schemas/text.js";
import { levenshtein, metaphone, soundex } from "./formatting.js";
import { isJsonbSupported } from "../../json-utils.js";

import {
  FuzzyMatchSchema,
  PhoneticMatchSchema,
} from "../../schemas/text.js";

export function createFuzzyMatchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fuzzy_match",
    description:
      "Find fuzzy matches using Levenshtein distance. By default, splits values into tokens and matches against each word (use tokenize:false to match entire value). Use maxDistance 1-3 for similar-length strings.",
    group: "text",
    inputSchema: FuzzyMatchSchema,
    outputSchema: FuzzySearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Fuzzy Match"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = FuzzyMatchSchema.parse(params);

        if (input.search.length === 0) {
          return {
            success: true,
            matchCount: 0,
            tokenized: input.tokenize,
            matches: [],
          };
        }

        // Validate and quote identifiers, then verify column exists
        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.column);
        const colName = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
          ? colParsed.table
          : unquoteIdentifier(input.column);
        const column = quoteSingleIdentifier(colName);

        const jsonValidCond = isJsonbSupported() ? `json_error_position(${column}) = 0` : `json_valid(${column}) = 1`;
        let query = `SELECT rowid as __mcp_rowid__, CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS __mcp_fuzzy_value__ FROM ${table} WHERE ${column} IS NOT NULL LIMIT 10000`;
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
            const pkCols = tableInfo.rows?.filter(r => Number(r["pk"]) > 0).sort((a, b) => Number(a["pk"]) - Number(b["pk"])) ?? [];
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1 
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")).join(", ")})`;
              query = `SELECT ${pkExpr} as __mcp_rowid__, CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS __mcp_fuzzy_value__ FROM ${table} WHERE ${column} IS NOT NULL LIMIT 10000`;
              result = await adapter.executeReadQuery(query, queryParams);
            } else {
              try {
                query = `SELECT row_number() OVER () as __mcp_rowid__, CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS __mcp_fuzzy_value__ FROM ${table} WHERE ${column} IS NOT NULL LIMIT 10000`;
                result = await adapter.executeReadQuery(query, queryParams);
              } catch {
                query = `SELECT CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS __mcp_fuzzy_value__ FROM ${table} WHERE ${column} IS NOT NULL LIMIT 10000`;
                result = await adapter.executeReadQuery(query, queryParams);
              }
            }
          } else {
            throw err;
          }
        }

        const matches: {
          rowid?: number | string;
          value: string;
          matchedToken?: string;
          tokenDistance?: number;
          distance: number;
        }[] = [];

        for (const row of result.rows ?? []) {
          const rawValue = row["__mcp_fuzzy_value__"] ?? row[colName];
          
          const rawRowid = row["__mcp_rowid__"];
          const rowid = typeof rawRowid === "number" ? rawRowid : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid)) : typeof rawRowid === "string" ? rawRowid : undefined;

          let value = "";
          if (typeof rawValue === "string") {
            value = rawValue;
          } else if (typeof rawValue === "number" || typeof rawValue === "boolean" || typeof rawValue === "bigint") {
            value = String(rawValue);
          } else if (rawValue !== null && rawValue !== undefined) {
            if ((typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue)) || rawValue instanceof Uint8Array) {
              try {
                const slice = rawValue.length > 300000 ? rawValue.subarray(0, 300000) : rawValue;
                value = new TextDecoder().decode(slice);
              } catch {
                value = "";
              }
            } else if (typeof rawValue === "object") {
              try {
                value = JSON.stringify(rawValue, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2);
              } catch {
                value = "";
              }
            }
          }
          if (value.length > 32768) value = value.substring(0, 32768);

          if (input.tokenize) {
            // Token-based matching: split into words and find best match
            // Limit tokens to prevent CPU exhaustion on very large text
            const searchTokens = input.search.split(/[\s\p{P}]+/u).filter((t) => t.length > 0).slice(0, 50);
            const valueTokens = value.split(/[\s\p{P}]+/u).filter((t) => t.length > 0).slice(0, 200);
            
            // First check full string distance in case it's a direct match
            let bestDistance = levenshtein(input.search, value, input.maxDistance);
            let bestToken = "";

            for (const sToken of searchTokens) {
              for (const vToken of valueTokens) {
                const dist = levenshtein(sToken, vToken, input.maxDistance);
                if (dist < bestDistance) {
                  bestDistance = dist;
                  bestToken = vToken;
                }
                if (bestDistance === 0) break;
              }
              if (bestDistance === 0) break;
            }

            if (bestDistance <= input.maxDistance) {
              const matchObj: {
                rowid?: number | string;
                value: string;
                matchedToken?: string;
                tokenDistance?: number;
                distance: number;
              } = {
                value: value.length > 255 ? value.substring(0, 252) + "..." : value,
                tokenDistance: bestDistance,
                distance: bestDistance,
              };
              if (bestToken) {
                matchObj.matchedToken = bestToken.length > 255 ? bestToken.substring(0, 252) + "..." : bestToken;
              }
              if (rowid !== undefined) {
                matchObj.rowid = rowid;
              }
              matches.push(matchObj);
            }
          } else {
            // Legacy behavior: match against entire column value
            const distance = levenshtein(input.search, value, input.maxDistance);
            if (distance <= input.maxDistance) {
              const matchObj: {
                rowid?: number | string;
                value: string;
                distance: number;
              } = { 
                value: value.length > 255 ? value.substring(0, 252) + "..." : value, 
                distance 
              };
              if (rowid !== undefined) {
                matchObj.rowid = rowid;
              }
              matches.push(matchObj);
            }
          }
        }

        // Sort by distance (ascending) and limit
        matches.sort((a, b) => a.distance - b.distance);
        const limited = matches.slice(0, input.limit);

        return {
          success: true,
          matchCount: matches.length,
          tokenized: input.tokenize,
          matches: limited,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Phonetic match using Soundex or Metaphone
 */
export function createPhoneticMatchTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_phonetic_match",
    description:
      "Find phonetically similar values using Soundex (SQLite native) or Metaphone algorithm.",
    group: "text",
    inputSchema: PhoneticMatchSchema,
    outputSchema: SoundexOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Phonetic Match"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = PhoneticMatchSchema.parse(params);
        const queryParams: unknown[] = [];

        const algorithm = (input.algorithm || "soundex").trim().toLowerCase();

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        if (
          !VALID_PHONETIC_ALGORITHMS.includes(
            algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid algorithm '${input.algorithm}'. Must be one of: ${VALID_PHONETIC_ALGORITHMS.join(", ")}`,
          );
        }

        // Validate and quote identifiers, then verify column exists
        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.column);
        const colName = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
          ? colParsed.table
          : unquoteIdentifier(input.column);
        const column = quoteSingleIdentifier(colName);

        const searchWords = input.search.split(/[\s\p{P}]+/u).filter(w => w.length > 0);
        const searchCodes = Array.from(new Set(searchWords.map(w => 
          algorithm === "metaphone" ? metaphone(w) : soundex(w)
        ))).filter(code => code !== "0000" && code !== "");

        // If the search string contains no letters, it produces a null phonetic code.
        // Return 0 matches instead of falsely matching all numbers/symbols in the database.
        if (searchCodes.length === 0) {
          return {
            success: true,
            searchCode: algorithm === "soundex" ? "0000" : "",
            matchCount: 0,
            matches: [],
          };
        }
        
        const primarySearchCode = searchCodes[0] ?? (algorithm === "soundex" ? "0000" : "");

        // Use JS-based word splitting for both native and WASM to match
        // against individual words (consistent with advanced_search behavior).
        // SQLite's native soundex() computes on the full string, which doesn't
        // support per-word matching.
        const jsonValidCond = isJsonbSupported() ? `json_error_position(${column}) = 0` : `json_valid(${column}) = 1`;
        const selectCols = input.includeRowData ? `*, CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS __mcp_phonetic_value__` : `CASE WHEN ${jsonValidCond} THEN json(${column}) ELSE ${column} END AS __mcp_phonetic_value__`;
        let query = `SELECT rowid as __mcp_rowid__, ${selectCols} FROM ${table} WHERE ${column} IS NOT NULL LIMIT 10000`;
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
            const pkCols = tableInfo.rows?.filter(r => Number(r["pk"]) > 0).sort((a, b) => Number(a["pk"]) - Number(b["pk"])) ?? [];
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1 
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")).join(", ")})`;
              query = `SELECT ${pkExpr} as __mcp_rowid__, ${selectCols} FROM ${table} WHERE ${column} IS NOT NULL LIMIT 10000`;
              result = await adapter.executeReadQuery(query, queryParams);
            } else {
              try {
                query = `SELECT row_number() OVER () as __mcp_rowid__, ${selectCols} FROM ${table} WHERE ${column} IS NOT NULL LIMIT 10000`;
                result = await adapter.executeReadQuery(query, queryParams);
              } catch {
                query = `SELECT ${selectCols} FROM ${table} WHERE ${column} IS NOT NULL LIMIT 10000`;
                result = await adapter.executeReadQuery(query, queryParams);
              }
            }
          } else {
            throw err;
          }
        }

        if (algorithm === "soundex") {
          const matches: {
            rowid?: number | string;
            value: string;
            phoneticCode: string;
            row?: Record<string, unknown>;
          }[] = [];

          for (const row of result.rows ?? []) {
            const rawValue = row["__mcp_phonetic_value__"];
            
            const rawRowid = row["__mcp_rowid__"];
            const rowid = typeof rawRowid === "number" ? rawRowid : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid)) : typeof rawRowid === "string" ? rawRowid : undefined;
            // clean up row so we don't leak __mcp_rowid__ if includeRowData is true
            const cleanRow: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(row)) {
              if (k !== "__mcp_rowid__" && k !== "__mcp_phonetic_value__") {
                cleanRow[k] = typeof v === "bigint" ? v.toString() : v;
              }
            }

            let value = "";
            if (typeof rawValue === "string") {
              value = rawValue;
            } else if (typeof rawValue === "number" || typeof rawValue === "boolean" || typeof rawValue === "bigint") {
              value = String(rawValue);
            } else if (rawValue !== null && rawValue !== undefined) {
              if ((typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue)) || rawValue instanceof Uint8Array) {
                try {
                  const slice = rawValue.length > 300000 ? rawValue.subarray(0, 300000) : rawValue;
                  value = new TextDecoder().decode(slice);
                } catch {
                  value = "";
                }
              } else if (typeof rawValue === "object") {
                try {
                  value = JSON.stringify(rawValue, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2);
                } catch {
                  value = "";
                }
              }
            }
            if (value.length > 32768) value = value.substring(0, 32768);
            const words = value.split(/[\s\p{P}]+/u).filter((w) => w.length > 0).slice(0, 500);

            for (const word of words) {
              const code = soundex(word);
              if (searchCodes.includes(code)) {
                const match: {
                  rowid?: number | string;
                  value: string;
                  phoneticCode: string;
                  row?: Record<string, unknown>;
                } = { 
                  value: value.length > 255 ? value.substring(0, 252) + "..." : value, 
                  phoneticCode: code 
                };
                if (rowid !== undefined) {
                  match.rowid = rowid;
                }
                if (input.includeRowData) {
                  match.row = cleanRow;
                }
                matches.push(match);
                break; // Only match once per row
              }
            }
          }

          return {
            success: true,
            searchCode: primarySearchCode,
            matchCount: matches.length,
            matches: matches.slice(0, input.limit),
          };
        } else {
          // Metaphone in JS — split by words like soundex path
          const matches: {
            rowid?: number | string;
            value: string;
            phoneticCode: string;
            row?: Record<string, unknown>;
          }[] = [];

          for (const row of result.rows ?? []) {
            const rawValue = row["__mcp_phonetic_value__"];
            
            const rawRowid = row["__mcp_rowid__"];
            const rowid = typeof rawRowid === "number" ? rawRowid : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid)) : typeof rawRowid === "string" ? rawRowid : undefined;
            // clean up row so we don't leak __mcp_rowid__ if includeRowData is true
            const cleanRow: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(row)) {
              if (k !== "__mcp_rowid__" && k !== "__mcp_phonetic_value__") {
                cleanRow[k] = typeof v === "bigint" ? v.toString() : v;
              }
            }

            let value = "";
            if (typeof rawValue === "string") {
              value = rawValue;
            } else if (typeof rawValue === "number" || typeof rawValue === "boolean" || typeof rawValue === "bigint") {
              value = String(rawValue);
            } else if (rawValue !== null && rawValue !== undefined) {
              if ((typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue)) || rawValue instanceof Uint8Array) {
                try {
                  const slice = rawValue.length > 300000 ? rawValue.subarray(0, 300000) : rawValue;
                  value = new TextDecoder().decode(slice);
                } catch {
                  value = "";
                }
              } else if (typeof rawValue === "object") {
                try {
                  value = JSON.stringify(rawValue, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2);
                } catch {
                  value = "";
                }
              }
            }
            if (value.length > 32768) value = value.substring(0, 32768);
            const words = value.split(/[\s\p{P}]+/u).filter((w) => w.length > 0).slice(0, 500);

            for (const word of words) {
              const code = metaphone(word);
              if (searchCodes.includes(code)) {
                const match: {
                  rowid?: number | string;
                  value: string;
                  phoneticCode: string;
                  row?: Record<string, unknown>;
                } = { 
                  value: value.length > 255 ? value.substring(0, 252) + "..." : value, 
                  phoneticCode: code 
                };
                if (rowid !== undefined) {
                  match.rowid = rowid;
                }
                if (input.includeRowData) {
                  match.row = cleanRow;
                }
                matches.push(match);
                break; // Only match once per row
              }
            }
          }

          return {
            success: true,
            searchCode: primarySearchCode,
            matchCount: matches.length,
            matches: matches.slice(0, input.limit),
          };
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export { createAdvancedSearchTool } from "./advanced-search.js";
export { createHybridSearchTool } from "./hybrid-search.js";
