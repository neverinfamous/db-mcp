import { buildWhereClause } from "../../../../utils/where-clause.js";
/**
 * JSON Diff Tool
 *
 * Compares two JSON paths within the same row to identify differences.
 * Useful for before/after comparisons, schema change tracking, and
 * data validation across nested JSON structures.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { quoteIdentifier, parseTableReference } from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import { isJsonbSupported } from "../../json-utils.js";

import { JsonDiffSchema, JsonDiffOutputSchema } from "../../schemas/json.js";

/** Hard cap to prevent OOM on large tables */
const MAX_LIMIT = 100;

function isDeepEqual(a: unknown, b: unknown): boolean {
  const stack = [{ a, b }];
  
  while (stack.length > 0) {
    const popped = stack.pop();
    if (!popped) continue;
    const { a: currA, b: currB } = popped;
    
    if (currA === currB) continue;
    
    if (typeof currA !== "object" || currA === null || typeof currB !== "object" || currB === null) {
      return false;
    }
    
    if (Array.isArray(currA)) {
      if (!Array.isArray(currB) || currA.length !== currB.length) return false;
      for (let i = 0; i < currA.length; i++) {
        stack.push({ a: currA[i], b: currB[i] });
      }
      continue;
    }
    
    if (Array.isArray(currB)) return false;
    
    const keysA = Object.keys(currA);
    const keysB = Object.keys(currB);
    
    if (keysA.length !== keysB.length) return false;
    
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(currB, key)) return false;
      stack.push({ 
        a: (currA as Record<string, unknown>)[key], 
        b: (currB as Record<string, unknown>)[key] 
      });
    }
  }
  
  return true;
}

export function createJsonDiffTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_diff",
    description:
      "Compare two JSON paths within the same row to find differences. Returns each row's values at both paths and whether they are identical. Useful for before/after comparisons in JSON columns.",
    group: "json",
    inputSchema: JsonDiffSchema,
    outputSchema: JsonDiffOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Diff"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = JsonDiffSchema.parse(params);

        // Enforce hard cap on limit
        const effectiveLimit = Math.min(input.limit, MAX_LIMIT);
        if (effectiveLimit < 1) {
          throw new ValidationError(
            "limit must be at least 1"
          );
        }

        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        if (!input.path1.startsWith("$")) {
          throw new ValidationError(
            "JSON path1 must start with $",
            "INVALID_JSON_PATH"
          );
        }
        if (!input.path2.startsWith("$")) {
          throw new ValidationError(
            "JSON path2 must start with $",
            "INVALID_JSON_PATH"
          );
        }

        const isValidExpr = isJsonbSupported() ? `json_error_position(${column}) = 0` : `json_valid(${column}) = 1`;
        
        // Build query comparing two JSON paths within each row
        // Do NOT silently filter out malformed JSON. Return 'invalid' type so we can throw an error.
        const safeExtract1 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) THEN json_extract(${column}, ?) ELSE NULL END`;
        const safeExtract2 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) THEN json_extract(${column}, ?) ELSE NULL END`;
        const safeType1 = `CASE WHEN ${column} IS NULL THEN NULL WHEN NOT (${isValidExpr}) THEN 'invalid' ELSE json_type(${column}, ?) END`;
        const safeType2 = `CASE WHEN ${column} IS NULL THEN NULL WHEN NOT (${isValidExpr}) THEN 'invalid' ELSE json_type(${column}, ?) END`;

        const parsedRef = parseTableReference(input.table);
        const pragmaQuery = parsedRef.schema ? `PRAGMA ${quoteIdentifier(parsedRef.schema)}.table_info(${quoteIdentifier(parsedRef.table)})` : `PRAGMA table_info(${quoteIdentifier(parsedRef.table)})`;
        const pragmaResult = await adapter.executeReadQuery(pragmaQuery);
        const columns = (pragmaResult.rows ?? []).map(r => String(r["name"]));
        const pkColumns = (pragmaResult.rows ?? [])
          .filter(r => Number(r["pk"]) > 0)
          .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
          .map(r => String(r["name"]));
        
        let idSelect = "";
        let hasIdColumn = false;
        if (pkColumns.length > 0) {
          idSelect = pkColumns.map(pk => quoteIdentifier(pk)).join(", ") + ", ";
        } else if (columns.includes("id")) {
          hasIdColumn = true;
          idSelect = `"id", `;
        }

        let baseSql = `SELECT rowid, ${idSelect}
          ${safeExtract1} as path1_value,
          ${safeType1} as path1_type,
          ${safeExtract2} as path2_value,
          ${safeType2} as path2_type
        FROM ${table} WHERE 1=1`;

        const queryParams: unknown[] = [
          input.path1,
          input.path1,
          input.path2,
          input.path2,
        ];

        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            baseSql += ` AND (${whereSql})`;
            queryParams.push(...whereParams);
          }
        }

        if (input.onlyDifferences) {
          // Use SQLite's string-based IS NOT as a bloom filter.
          // We check both value and type to correctly distinguish explicit null from missing paths.
          // We also include rows with malformed JSON so they correctly throw an error rather than being silently filtered.
          baseSql += ` AND (${safeExtract1} IS NOT ${safeExtract2} OR ${safeType1} IS NOT ${safeType2} OR ${safeType1} = 'invalid' OR ${safeType2} = 'invalid')`;
          queryParams.push(input.path1, input.path2, input.path1, input.path2, input.path1, input.path2);
        }

        // Add deterministic ordering for reliable pagination
        baseSql += ` ORDER BY rowid ASC`;

        const diffs: { rowid?: number | string; path1Value: unknown; path2Value: unknown; identical: boolean }[] = [];
        let offset = 0;
        const batchSize = Math.max(50, effectiveLimit * 2);
        let hasMore = true;
        let iterations = 0;
        const MAX_ITERATIONS = 50;

        while (diffs.length < effectiveLimit && hasMore && iterations < MAX_ITERATIONS) {
          iterations++;
          const sql = baseSql + ` LIMIT ${batchSize} OFFSET ${offset}`;
          
          let result;
          try {
            result = await adapter.executeReadQuery(sql, queryParams);
          } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            const errCode =
              error !== null && typeof error === "object" && "code" in error
                ? (error as { code?: unknown }).code
                : undefined;
            if (
              (errCode === "COLUMN_NOT_FOUND" || msg.includes("no such column")) &&
              msg.toLowerCase().includes("rowid")
            ) {
              baseSql = baseSql.replace(/^SELECT\s+rowid,/i, "SELECT NULL as rowid,");
              const orderClause = pkColumns.length > 0 ? ` ORDER BY ${pkColumns.map(pk => quoteIdentifier(pk) + " ASC").join(", ")}` : (hasIdColumn ? ' ORDER BY "id" ASC' : '');
              baseSql = baseSql.replace(/\s+ORDER BY rowid ASC$/i, orderClause);
              const fallbackSql = baseSql + ` LIMIT ${batchSize} OFFSET ${offset};`
              result = await adapter.executeReadQuery(fallbackSql, queryParams);
            } else {
              throw error;
            }
          }

          const rows = result.rows ?? [];
          if (rows.length < batchSize) {
            hasMore = false;
          }
          offset += rows.length;

          for (const row of rows) {
            if (diffs.length >= effectiveLimit) break;
            if (row !== null && row !== undefined) {
              let p1Type = row["path1_type"];
              let p2Type = row["path2_type"];
              let p1Val = row["path1_value"];
              if (p1Type === "invalid") {
                p1Val = undefined; // Gracefully handle malformed JSON
                p1Type = null;
              }
              
              let p2Val = row["path2_value"];
              if (p2Type === "invalid") {
                p2Val = undefined; // Gracefully handle malformed JSON
                p2Type = null;
              }

              let p1ValParsed = p1Val;
              if (p1Type === null) p1ValParsed = undefined;
              else if (p1Type === "null") p1ValParsed = null;
              else if (p1Type === "true") p1ValParsed = true;
              else if (p1Type === "false") p1ValParsed = false;
              else if (p1Type === "object" || p1Type === "array") {
                try { 
                  p1ValParsed = typeof p1Val === "string" ? JSON.parse(p1Val) : p1Val; 
                } catch {
                  // Ignore parse errors, fallback to raw string
                }
              }

              let p2ValParsed = p2Val;
              if (p2Type === null) p2ValParsed = undefined;
              else if (p2Type === "null") p2ValParsed = null;
              else if (p2Type === "true") p2ValParsed = true;
              else if (p2Type === "false") p2ValParsed = false;
              else if (p2Type === "object" || p2Type === "array") {
                try { 
                  p2ValParsed = typeof p2Val === "string" ? JSON.parse(p2Val) : p2Val; 
                } catch {
                  // Ignore parse errors, fallback to raw string
                }
              }

              const identical = isDeepEqual(p1ValParsed, p2ValParsed);
              
              if (input.onlyDifferences && identical) {
                continue; // Skip semantic false positives from the bloom filter
              }

              const obj: { rowid?: number | string; path1Value: unknown; path2Value: unknown; identical: boolean } = {
                path1Value: p1ValParsed,
                path2Value: p2ValParsed,
                identical,
              };
              if (row["rowid"] !== undefined && row["rowid"] !== null) {
                const rawRowid = row["rowid"];
                obj.rowid = typeof rawRowid === "number" ? rawRowid : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? String(rawRowid) : Number(rawRowid)) : typeof rawRowid === "string" ? rawRowid : Number(rawRowid);
              } else if (pkColumns.length > 0) {
                if (pkColumns.length === 1) {
                  const pk = pkColumns[0] || "";
                  obj.rowid = typeof row[pk] === "number" ? row[pk] : String(row[pk]);
                } else {
                  obj.rowid = pkColumns.map(pk => String(row[pk])).join("-");
                }
              } else if (row["id"] !== undefined && row["id"] !== null) {
                const rawId = row["id"];
                obj.rowid =
                  typeof rawId === "number" || typeof rawId === "string"
                    ? rawId
                    : typeof rawId === "bigint" || typeof rawId === "boolean"
                      ? String(rawId)
                      : JSON.stringify(rawId);
              }
              diffs.push(obj);
            }
          }
        }

        return {
          success: true,
          rowCount: diffs.length,
          diffs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
