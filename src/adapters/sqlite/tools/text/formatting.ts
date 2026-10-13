import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  VALID_TEXT_CASE_MODES,
  VALID_TRIM_MODES,
  validateTableExists,
  validateColumnExists,
  validateColumnsExist,
} from "./helpers.js";
/**
 * Text Formatting Tools
 *
 * String manipulation: concat, replace, trim, case, substring.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier, parseTableReference } from "../../../../utils/identifiers.js";
import {
  formatHandlerError, isDbMcpError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  TextConcatOutputSchema,
  TextTrimOutputSchema,
  TextCaseOutputSchema,
} from "../../schemas/text.js";
import {
  TextConcatSchema,
  TextTrimSchema,
  TextCaseSchema,
} from "../../schemas/text.js";

export function createTextConcatTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_concat",
    description: "Concatenate multiple columns with optional separator.",
    group: "text",
    inputSchema: TextConcatSchema,
    outputSchema: TextConcatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Concat"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = TextConcatSchema.parse(params);

        // Validate and quote identifiers, then verify columns exist
        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnsExist(adapter, input.table, input.columns);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colInfo = input.columns.map((col, idx) => {
          const colParsed = parseTableReference(col);
          const colName = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
            ? colParsed.table
            : unquoteIdentifier(col);
          const quotedCol = quoteSingleIdentifier(colName);
          const colAlias = `__mcp_concat_${idx}__`;
          return {
            colName,
            quotedCol,
            colAlias,
          };
        });

        const valExprs = colInfo.map(c => `CASE WHEN json_valid(${c.quotedCol}, 9) THEN json(${c.quotedCol}) ELSE ${c.quotedCol} END AS ${quoteSingleIdentifier(c.colAlias)}`);
        let sql = `SELECT rowid as __rowid, ${valExprs.join(", ")} FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${input.offset}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          let isRowidError = false;
          if (error instanceof Error && (error.message.includes("no such column: rowid") || error.message.includes("Column 'rowid' not found"))) {
            isRowidError = true;
          } else if (isDbMcpError(error) && error.code === "COLUMN_NOT_FOUND" && error.details !== undefined && error.details !== null && "resourceName" in error.details && error.details["resourceName"] === "rowid") {
            isRowidError = true;
          }
          if (isRowidError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            let fallbackSql;
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              fallbackSql = sql.replace("rowid as id, ", `${pkExpr} as id, `).replace("rowid as __rowid, ", `${pkExpr} as __rowid, `);
            } else {
              fallbackSql = sql.replace("rowid as id, ", "").replace("rowid as __rowid, ", "");
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }
        const rows = result.rows ?? [];
        const outputRows = rows.map((r, i) => {
          const parts = [];
          for (const c of colInfo) {
            const val = r[c.colAlias] !== undefined ? r[c.colAlias] : r[c.colName];
            if (val !== null && val !== undefined) {
              let strVal: string;
              if (typeof val === "string") {
                strVal = val;
              } else if (val instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(val))) {
                const slice = val.length > 300000 ? val.subarray(0, 300000) : val;
                strVal = new TextDecoder().decode(slice);
              } else if (typeof val === "object") {
                try {
                  strVal = JSON.stringify(val, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2);
                } catch {
                  strVal = "[unserializable]";
                }
              } else {
                strVal = typeof val === "string" ? val : (typeof val === "number" || typeof val === "boolean") ? String(val) : (typeof val === "bigint" ? val.toString() : "");
              }
              if (strVal.length > 10000) {
                strVal = strVal.substring(0, 10000);
              }
              parts.push(strVal);
            }
          }
          const joined = parts.join(input.separator);
          const finalVal = joined.length > 10000 ? joined.substring(0, 10000) : joined;
          
          const rawRowid = r["__rowid"];
          const rowid =
            typeof rawRowid === "number"
              ? rawRowid
              : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid))
                : typeof rawRowid === "string"
                  ? rawRowid
                  : i;

          return { rowid, value: finalVal };
        });

        return {
          success: true,
          rowCount: outputRows.length,
          rows: outputRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export { createTextReplaceTool } from "./replace.js";

/**
 * Trim whitespace
 */
export function createTextTrimTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_trim",
    description: "Trim whitespace from text column values.",
    group: "text",
    inputSchema: TextTrimSchema,
    outputSchema: TextTrimOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Trim"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextTrimSchema.parse(params);
        const queryParams: unknown[] = [];

        const normalizedMode = input.mode ? input.mode.trim().toLowerCase() : "both";

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        if (
          !VALID_TRIM_MODES.includes(
            normalizedMode as (typeof VALID_TRIM_MODES)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid mode '${input.mode}'. Must be one of: ${VALID_TRIM_MODES.join(", ")}`,
          );
        }

        const tableStr = input.table || input.tableName || "";
        const columnStr = input.column || input.columnName || "";

        if (!tableStr || !columnStr) {
          throw new ValidationError("Table and column are required");
        }

        // Validate and quote identifiers, then verify column exists
        const tableCheck = await validateTableExists(adapter, tableStr);
        await validateColumnExists(adapter, tableStr, columnStr);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(columnStr);
        const colName = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
          ? colParsed.table
          : unquoteIdentifier(columnStr);
        const column = quoteSingleIdentifier(colName);

        let trimFunc: string;
        switch (normalizedMode) {
          case "left":
            trimFunc = "ltrim";
            break;
          case "right":
            trimFunc = "rtrim";
            break;
          default:
            trimFunc = "trim";
        }

        const valExpr = `CASE WHEN json_valid(${column}, 9) THEN json(${column}) ELSE ${column} END`;
        let sql = "";
        if (input.characters !== undefined) {
          sql = `SELECT rowid as __rowid, ${trimFunc}(${valExpr}, ?) as trimmed FROM ${table}`;
          queryParams.push(input.characters);
        } else {
          sql = `SELECT rowid as __rowid, ${trimFunc}(${valExpr}) as trimmed FROM ${table}`;
        }
        
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined) {
          sql += ` OFFSET ${input.offset}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          let isRowidError = false;
          if (error instanceof Error && (error.message.includes("no such column: rowid") || error.message.includes("Column 'rowid' not found"))) {
            isRowidError = true;
          } else if (isDbMcpError(error) && error.code === "COLUMN_NOT_FOUND" && error.details !== undefined && error.details !== null && "resourceName" in error.details && error.details["resourceName"] === "rowid") {
            isRowidError = true;
          }
          if (isRowidError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            let fallbackSql;
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              fallbackSql = sql.replace("rowid as id, ", `${pkExpr} as id, `).replace("rowid as __rowid, ", `${pkExpr} as __rowid, `);
            } else {
              fallbackSql = sql.replace("rowid as id, ", "").replace("rowid as __rowid, ", "");
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const rows = result.rows ?? [];
        const n = rows.length;
        const results: { rowid: number | string; trimmed: unknown }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const rawRowid = row["__rowid"];
            const rowid =
              typeof rawRowid === "number"
                ? rawRowid
                : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid))
                  : typeof rawRowid === "string"
                    ? rawRowid
                    : i;
            let trimmed = row["trimmed"];
            if (trimmed instanceof Uint8Array) {
              const slice = trimmed.length > 300000 ? trimmed.subarray(0, 300000) : trimmed;
              trimmed = new TextDecoder().decode(slice);
            }
            if (typeof trimmed === "string" && trimmed.length > 10000) {
              trimmed = trimmed.substring(0, 10000);
            }
            results.push({ rowid, trimmed });
          }
        }

        return {
          success: true,
          rowCount: results.length,
          results,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Change text case
 */
export function createTextCaseTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_case",
    description: "Convert text to uppercase or lowercase.",
    group: "text",
    inputSchema: TextCaseSchema,
    outputSchema: TextCaseOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Case"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextCaseSchema.parse(params);
        const queryParams: unknown[] = [];

        const normalizedMode = input.mode ? input.mode.trim().toLowerCase() : "";

        // Handler-side enum validation (schema uses z.string() to provide friendly error messages)
        if (
          !normalizedMode ||
          !VALID_TEXT_CASE_MODES.includes(
            normalizedMode as (typeof VALID_TEXT_CASE_MODES)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid mode '${input.mode ?? ""}'. Must be one of: ${VALID_TEXT_CASE_MODES.join(", ")}`,
          );
        }

        // Validate and quote identifiers, then verify column exists
        const tableStr = input.table || input.tableName || "";
        const columnStr = input.column || input.columnName || "";
        if (!tableStr || !columnStr) throw new ValidationError("Table and column are required");
        const tableCheck = await validateTableExists(adapter, tableStr);
        await validateColumnExists(adapter, tableStr, columnStr);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(columnStr);
        const colName = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
          ? colParsed.table
          : unquoteIdentifier(columnStr);
        const column = quoteSingleIdentifier(colName);

        const valExpr = `CASE WHEN json_valid(${column}, 9) THEN json(${column}) ELSE ${column} END`;
        const sqlFunc = normalizedMode === "upper" ? "upper" : "lower";
        let sql = `SELECT rowid as __rowid, ${sqlFunc}(substr(${valExpr}, 1, 10000)) as transformed FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${input.offset}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          let isRowidError = false;
          if (error instanceof Error && (error.message.includes("no such column: rowid") || error.message.includes("Column 'rowid' not found"))) {
            isRowidError = true;
          } else if (isDbMcpError(error) && error.code === "COLUMN_NOT_FOUND" && error.details !== undefined && error.details !== null && "resourceName" in error.details && error.details["resourceName"] === "rowid") {
            isRowidError = true;
          }
          if (isRowidError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            let fallbackSql;
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              fallbackSql = sql.replace("rowid as id, ", `${pkExpr} as id, `).replace("rowid as __rowid, ", `${pkExpr} as __rowid, `);
            } else {
              fallbackSql = sql.replace("rowid as id, ", "").replace("rowid as __rowid, ", "");
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const rows = result.rows ?? [];
        const n = rows.length;
        const results: { rowid: number | string; transformed: unknown }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const rawRowid = row["__rowid"];
            const rowid =
              typeof rawRowid === "number"
                ? rawRowid
                : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid))
                  : typeof rawRowid === "string"
                    ? rawRowid
                    : i;
            let transformed = row["transformed"];
            if (transformed !== null && transformed !== undefined) {
              if (transformed instanceof Uint8Array) {
                const slice = transformed.length > 300000 ? transformed.subarray(0, 300000) : transformed;
                transformed = new TextDecoder().decode(slice);
              } else if (typeof transformed !== "string") {
                if (typeof transformed === "object") {
                  try {
                    transformed = JSON.stringify(transformed, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v);
                  } catch {
                    transformed = "[unserializable]";
                  }
                } else {
                  transformed = typeof transformed === "string" ? transformed : (typeof transformed === "number" || typeof transformed === "boolean") ? String(transformed) : (typeof transformed === "bigint" ? transformed.toString() : "");
                }
              }
              
              if (typeof transformed === "string") {
                let strValue: string = transformed;
                strValue = normalizedMode === "upper" ? strValue.toUpperCase() : strValue.toLowerCase();
                if (strValue.length > 10000) {
                  strValue = strValue.substring(0, 10000);
                }
                transformed = strValue;
              }
            }
            results.push({ rowid, transformed });
          }
        }

        return {
          success: true,
          rowCount: results.length,
          results,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export { createTextSubstringTool } from "./substring.js";

// =============================================================================
// New Text Tools: Fuzzy, Phonetic, Normalize, Validate
// =============================================================================

/**
 * Calculate Levenshtein distance between two strings
 */
export function levenshtein(
  a: string,
  b: string,
  maxDistance?: number,
): number {
  let aLower = a.toLowerCase();
  let bLower = b.toLowerCase();

  // Handle edge cases
  if (aLower === bLower) return 0;
  if (aLower.length === 0) return bLower.length;
  if (bLower.length === 0) return aLower.length;

  // Early exit if length difference exceeds maxDistance
  if (
    maxDistance !== undefined &&
    Math.abs(aLower.length - bLower.length) > maxDistance
  ) {
    return Math.abs(aLower.length - bLower.length);
  }

  // Guard against massive strings to prevent OOM / CPU exhaustion
  // Cap at 255 characters (similar to phonetic matching) for reasonable performance
  // const origLenA = aLower.length;
  // const origLenB = bLower.length;

  if (aLower.length > 255) aLower = aLower.substring(0, 255);
  if (bLower.length > 255) bLower = bLower.substring(0, 255);

  let prevRow = new Int32Array(aLower.length + 1);
  let currRow = new Int32Array(aLower.length + 1);

  for (let j = 0; j <= aLower.length; j++) {
    prevRow[j] = j;
  }

  for (let i = 1; i <= bLower.length; i++) {
    currRow[0] = i;
    for (let j = 1; j <= aLower.length; j++) {
      const cost = (bLower[i - 1] === aLower[j - 1]) ? 0 : 1;
      const del = (prevRow[j] ?? 0) + 1;
      const ins = (currRow[j - 1] ?? 0) + 1;
      const sub = (prevRow[j - 1] ?? 0) + cost;
      currRow[j] = Math.min(del, ins, sub);
    }
    const temp = prevRow;
    prevRow = currRow;
    currRow = temp;
  }

  return prevRow[aLower.length] ?? 0;
}

/**
 * Simple Metaphone implementation
 */
export function metaphone(word: string): string {
  const vowels = "AEIOU";
  let result = "";
  // Guard against massive strings to prevent OOM / CPU exhaustion
  if (word.length > 255) word = word.slice(0, 255);
  const w = word.toUpperCase().replace(/[^A-Z]/g, "");

  for (let i = 0; i < w.length && result.length < 4; i++) {
    const c = w.charAt(i);
    const prev = i > 0 ? w.charAt(i - 1) : "";
    const next = i < w.length - 1 ? w.charAt(i + 1) : "";

    // Skip duplicate adjacent letters
    if (c === prev && c !== "C") continue;

    // Skip vowels except at start
    if (vowels.includes(c) && i > 0) continue;

    // Consonant rules (simplified)
    if (c === "B" && i === w.length - 1 && prev === "M") continue;
    if (c === "C") {
      if (next === "H") {
        result += "X";
        i++;
      } else if ("IEY".includes(next)) result += "S";
      else result += "K";
    } else if (c === "D") {
      const afterNext = w.charAt(i + 2);
      if (next === "G" && "IEY".includes(afterNext)) {
        result += "J";
        i++;
      } else result += "T";
    } else if (c === "G") {
      if (next === "H") continue;
      if ("IEY".includes(next)) result += "J";
      else result += "K";
    } else if (c === "K" && prev === "C") continue;
    else if (c === "P" && next === "H") {
      result += "F";
      i++;
    } else if (c === "Q") result += "K";
    else if (c === "S" && next === "H") {
      result += "X";
      i++;
    } else if (c === "T" && next === "H") {
      result += "0";
      i++;
    } else if (c === "W" && vowels.includes(next)) result += "W";
    else if (c === "X") result += "KS";
    else if (c === "Z") result += "S";
    else if (!"HW".includes(c)) result += c;
  }

  return result;
}

/**
 * Strip accents from text
 */
export function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Simple Soundex implementation for phonetic matching
 */
export function soundex(word: string): string {
  if (!word) return "0000";
  // Guard against massive strings to prevent OOM / CPU exhaustion
  if (word.length > 255) word = word.slice(0, 255);
  const upper = word.toUpperCase().replace(/[^A-Z]/g, "");
  if (!upper) return "0000";

  const first = upper[0] ?? "0";
  const mapping: Record<string, string> = {
    B: "1",
    F: "1",
    P: "1",
    V: "1",
    C: "2",
    G: "2",
    J: "2",
    K: "2",
    Q: "2",
    S: "2",
    X: "2",
    Z: "2",
    D: "3",
    T: "3",
    L: "4",
    M: "5",
    N: "5",
    R: "6",
  };

  let result = first;
  for (let i = 1; i < upper.length && result.length < 4; i++) {
    const char = upper[i];
    if (char && mapping[char]) {
      const code = mapping[char];
      if (code && !result.endsWith(code)) {
        result += code;
      }
    }
  }
  return (result + "000").slice(0, 4);
}

/**
 * Validation patterns
 */
export const VALIDATION_PATTERNS: Record<string, RegExp> = {
  email: /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/,
  phone: /^[+]?[(]?[0-9]{1,4}[)]?[-\s./0-9]{7,}$/,
  url: /^https?:\/\/[^\s/$.?#].[^\s]*$/i,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  ipv4: /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/,
};

/**
 * Fuzzy match using Levenshtein distance
 */


