import {
  VALID_PHONETIC_ALGORITHMS,
  validateColumnExists,
  preprocessFuzzyParams,
  preprocessPhoneticParams,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
  sanitizeCleanRow,
  truncateSurrogateSafe,
  extractShiftedSearchFallback,
  parseSearchInputWithFallback,
  resolveSearchTableExists,
  resolvePhoneticAlgorithm,
  resolveTextSchemaTarget,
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
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  FuzzySearchOutputSchema,
  SoundexOutputSchema,
  FuzzyMatchSchema,
  FuzzyMatchValidationSchema,
  PhoneticMatchSchema,
  PhoneticMatchValidationSchema,
} from "../../schemas/text.js";
import { levenshtein, metaphone, soundex } from "./formatting.js";
import { isJsonbSupported } from "../../json-utils.js";
import { getSchemaTableHint } from "./search-query.js";

function resolveSearchTarget(
  adapter: SqliteAdapter,
  input: Parameters<typeof resolveSearchTableExists>[1] & { schema?: string | undefined },
  shiftedFallback?: Parameters<typeof resolveSearchTableExists>[2],
  deferredError?: Error,
): Promise<{ schema: string; table: string }> {
  return resolveTextSchemaTarget(adapter, input.schema, () => resolveSearchTableExists(adapter, input, shiftedFallback, deferredError), getSchemaTableHint(input.table, input.schema));
}

function normalizeSearchCellValue(rawValue: unknown): string {
  let value = "";
  if (typeof rawValue === "string") {
    value = rawValue;
  } else if (
    typeof rawValue === "number" ||
    typeof rawValue === "boolean" ||
    typeof rawValue === "bigint"
  ) {
    value = String(rawValue);
  } else if (rawValue !== null && rawValue !== undefined) {
    if (
      (typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue)) ||
      rawValue instanceof Uint8Array
    ) {
      try {
        const slice =
          rawValue.length > 300000 ? rawValue.subarray(0, 300000) : rawValue;
        value = new TextDecoder().decode(slice);
      } catch {
        value = "";
      }
    } else if (typeof rawValue === "object") {
      try {
        value = JSON.stringify(
          rawValue,
          (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v),
          2,
        );
      } catch {
        value = "";
      }
    }
  }
  return value.length > 32768 ? truncateSurrogateSafe(value, 32768) : value;
}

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
        const shiftedFallback = extractShiftedSearchFallback(params, "fuzzy");
        const { input, deferredError } = parseSearchInputWithFallback(
          FuzzyMatchValidationSchema,
          preprocessFuzzyParams(params),
          shiftedFallback,
        );

        // Validate table, column, and WHERE conditions before checking empty search
        const tableCheck = await resolveSearchTarget(adapter, input, shiftedFallback, deferredError);
        const resolvedCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );

        const table = formatRegexTable(input.table, tableCheck);
        const existingColumns = await getTableColumnSet(adapter, tableCheck);
        const colName = resolveBareColumnName(
          resolvedCol,
          tableCheck.table,
          existingColumns, tableCheck.schema,
        );
        const column =
          !existingColumns.has(colName.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
            ? colName.toLowerCase()
            : quoteSingleIdentifier(colName);

        const { whereSql: extraWhereSql, whereParams } =
          await buildRegexWhereClause(
            adapter,
            input.table,
            table,
            tableCheck.table,
            input,
            existingColumns,
          );

        const searchTokens = input.tokenize
          ? input.search
              .split(/[\s\p{P}]+/u)
              .filter((t) => t.length > 0)
              .slice(0, 50)
          : [];

        if (
          input.search.length === 0 ||
          (input.tokenize && searchTokens.length === 0)
        ) {
          return {
            success: true,
            matchCount: 0,
            tokenized: input.tokenize,
            matches: [],
          };
        }

        const colExpr = isJsonbSupported()
          ? `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`
          : `CASE WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`;
        const fuzzyValAlias = existingColumns.has("__mcp_fuzzy_value__")
          ? "__mcp_internal_fuzzy_val_99__"
          : "__mcp_fuzzy_value__";
        const selectCols = `${colExpr} AS ${fuzzyValAlias}`;
        const baseSql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          selectCols,
        );
        const whereParts = [`${column} IS NOT NULL`];
        if (extraWhereSql !== "") {
          whereParts.push(`(${extraWhereSql})`);
          queryParams.push(...whereParams);
        }
        const query = `${baseSql} WHERE ${whereParts.join(" AND ")} LIMIT 10000`;
        const result = await adapter.executeReadQuery(query, queryParams);

        const matches: {
          rowid?: number | string;
          value: string;
          matchedToken?: string;
          tokenDistance?: number;
          distance: number;
        }[] = [];

        const rows = result.rows ?? [];
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          if (!row) continue;
          const rawValue = row[fuzzyValAlias] ?? row[colName];
          const rowid = extractRowId(row, i + 1);
          const value = normalizeSearchCellValue(rawValue);

          if (input.tokenize) {
            const valueTokens = value
              .split(/[\s\p{P}]+/u)
              .filter((t) => t.length > 0)
              .slice(0, 200);
            if (valueTokens.length === 0) continue;

            // Only pre-seed with full-string distance when search has multiple tokens
            let bestDistance =
              searchTokens.length > 1
                ? levenshtein(input.search, value, input.maxDistance)
                : input.maxDistance + 1;
            let bestToken = "";

            for (const sToken of searchTokens) {
              for (const vToken of valueTokens) {
                const dist = levenshtein(sToken, vToken, input.maxDistance);
                if (
                  dist < bestDistance ||
                  (dist === bestDistance && bestToken === "")
                ) {
                  bestDistance = dist;
                  bestToken = vToken;
                }
                if (bestDistance === 0 && bestToken !== "") break;
              }
              if (bestDistance === 0 && bestToken !== "") break;
            }

            if (bestDistance <= input.maxDistance) {
              const matchObj: {
                rowid?: number | string;
                value: string;
                matchedToken?: string;
                tokenDistance?: number;
                distance: number;
              } = {
                rowid,
                value:
                  value.length > 255
                    ? truncateSurrogateSafe(value, 252, "...")
                    : value,
                tokenDistance: bestDistance,
                distance: bestDistance,
              };
              if (bestToken) {
                matchObj.matchedToken =
                  bestToken.length > 255
                    ? truncateSurrogateSafe(bestToken, 252, "...")
                    : bestToken;
              }
              matches.push(matchObj);
            }
          } else {
            const distance = levenshtein(
              input.search,
              value,
              input.maxDistance,
            );
            if (distance <= input.maxDistance) {
              matches.push({
                rowid,
                value:
                  value.length > 255
                    ? truncateSurrogateSafe(value, 252, "...")
                    : value,
                distance,
              });
            }
          }
        }

        // Sort by distance (ascending) and paginate
        matches.sort((a, b) => a.distance - b.distance);
        const startIdx = input.offset ?? 0;
        const limited = matches.slice(startIdx, startIdx + input.limit);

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
        const shiftedFallback = extractShiftedSearchFallback(
          params,
          "phonetic",
        );
        const { input, deferredError } = parseSearchInputWithFallback(
          PhoneticMatchValidationSchema,
          preprocessPhoneticParams(params),
          shiftedFallback,
        );
        const queryParams: unknown[] = [];

        const tableBeforeAlgo = input.table;
        let algorithm = await resolvePhoneticAlgorithm(adapter, input);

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

        // Validate table, column, and WHERE conditions
        const tableCheck = await resolveSearchTarget(adapter, input, input.table === tableBeforeAlgo ? shiftedFallback : undefined, deferredError);
        algorithm = input.algorithm
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase();
        const resolvedCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );

        const table = formatRegexTable(input.table, tableCheck);
        const existingColumns = await getTableColumnSet(adapter, tableCheck);
        const colName = resolveBareColumnName(
          resolvedCol,
          tableCheck.table,
          existingColumns, tableCheck.schema,
        );
        const column =
          !existingColumns.has(colName.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
            ? colName.toLowerCase()
            : quoteSingleIdentifier(colName);

        const { whereSql: extraWhereSql, whereParams } =
          await buildRegexWhereClause(
            adapter,
            input.table,
            table,
            tableCheck.table,
            input,
            existingColumns,
          );

        const computeCode = algorithm === "metaphone" ? metaphone : soundex;
        const searchWords = input.search
          .split(/[\s\p{P}]+/u)
          .filter((w) => w.length > 0);
        const searchCodes = Array.from(
          new Set(searchWords.map((w) => computeCode(w))),
        ).filter((code) => code !== "0000" && code !== "");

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

        const primarySearchCode =
          searchCodes[0] ?? (algorithm === "soundex" ? "0000" : "");

        const colExpr = isJsonbSupported()
          ? `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`
          : `CASE WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`;
        const phoneticValAlias = existingColumns.has("__mcp_phonetic_value__")
          ? "__mcp_internal_phonetic_val_99__"
          : "__mcp_phonetic_value__";
        const selectCols = input.includeRowData
          ? `*, ${colExpr} AS ${phoneticValAlias}`
          : `${colExpr} AS ${phoneticValAlias}`;
        const baseSql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          selectCols,
        );
        const whereParts = [`${column} IS NOT NULL`];
        if (extraWhereSql !== "") {
          whereParts.push(`(${extraWhereSql})`);
          queryParams.push(...whereParams);
        }
        const query = `${baseSql} WHERE ${whereParts.join(" AND ")} LIMIT 10000`;
        const result = await adapter.executeReadQuery(query, queryParams);

        const matches: {
          rowid?: number | string;
          value: string;
          phoneticCode: string;
          row?: Record<string, unknown>;
        }[] = [];

        const rows = result.rows ?? [];
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          if (!row) continue;
          const rawValue = row[phoneticValAlias] ?? row[colName];
          const rowid = extractRowId(row, i + 1);
          const value = normalizeSearchCellValue(rawValue);
          const words = value
            .split(/[\s\p{P}]+/u)
            .filter((w) => w.length > 0)
            .slice(0, 500);

          for (const word of words) {
            const code = computeCode(word);
            if (searchCodes.includes(code)) {
              const match: {
                rowid?: number | string;
                value: string;
                phoneticCode: string;
                row?: Record<string, unknown>;
              } = {
                rowid,
                value:
                  value.length > 255
                    ? truncateSurrogateSafe(value, 252, "...")
                    : value,
                phoneticCode: code,
              };
              if (input.includeRowData) {
                const cleanRow: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(row)) {
                  if (
                    (k !== "__mcp_rowid__" ||
                      existingColumns.has("__mcp_rowid__")) &&
                    k !== "__mcp_internal_rowid_99__" &&
                    k !== phoneticValAlias
                  ) {
                    cleanRow[k] = typeof v === "bigint" ? v.toString() : v;
                  }
                }
                sanitizeCleanRow(cleanRow);
                match.row = cleanRow;
              }
              matches.push(match);
              break; // Only match once per row
            }
          }
        }

        const startIdx = input.offset ?? 0;
        return {
          success: true,
          searchCode: primarySearchCode,
          matchCount: matches.length,
          matches: matches.slice(startIdx, startIdx + input.limit),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export { createAdvancedSearchTool } from "./advanced-search.js";
export { createHybridSearchTool } from "./hybrid-search.js";
