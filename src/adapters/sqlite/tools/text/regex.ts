import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { validateColumnExists, validateTableExists } from "./helpers.js";
/**
 * Regex and Split Tools
 *
 * Pattern matching: regex-extract, regex-match, text-split.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier, parseTableReference } from "../../../../utils/identifiers.js";
import { formatHandlerError, isDbMcpError, TimeoutError, ValidationError } from "../../../../utils/errors/index.js";
import vm from "node:vm";
import {
  RegexMatchOutputSchema,
  TextSplitOutputSchema,
} from "../../schemas/text.js";
import {
  RegexExtractSchema,
  RegexMatchSchema,
  TextSplitSchema,
} from "../../schemas/text.js";

export function executeRegexSafely(
  pattern: string,
  values: (string | null)[],
  operation: "match" | "extract",
  groupIndex = 0,
  matchLimit = 100,
  flags = "",
  invertMatch = false,
): (boolean | string | null | undefined)[] {
  const context = vm.createContext({
    pattern,
    flags,
    values,
    groupIndex,
    matchLimit,
    invertMatch,
    results: []
  });

  const code = operation === "match" 
    ? `
      const regex = new RegExp(pattern, flags);
      let count = 0;
      for (let i = 0; i < values.length; i++) {
        if (values[i] === null) {
          results.push(false);
          continue;
        }
        regex.lastIndex = 0;
        const isMatch = regex.test(values[i]);
        const finalMatch = invertMatch ? !isMatch : isMatch;
        results.push(finalMatch);
        if (finalMatch) {
          count++;
          if (count >= matchLimit) break;
        }
      }
    `
    : `
      const regex = new RegExp(pattern, flags);
      let count = 0;
      for (let i = 0; i < values.length; i++) {
        if (values[i] === null) {
          results.push(undefined);
          continue;
        }
        regex.lastIndex = 0;
        const match = regex.exec(values[i]);
        if (match) {
          results.push(match[groupIndex] !== undefined ? match[groupIndex] : null);
          count++;
          if (count >= matchLimit) break;
        } else {
          results.push(undefined);
        }
      }
    `;

  try {
    vm.runInContext(code, context, { timeout: 1000 });
    return context["results"] as (boolean | string | null | undefined)[];
  } catch (err: unknown) {
    const errorMsg =
      err instanceof Error
        ? err.message
        : typeof err === "object" &&
            err !== null &&
            "message" in err &&
            typeof err.message === "string"
          ? err.message
          : String(err);
    if (/timed out/i.test(errorMsg)) {
      throw new TimeoutError(
        "Regex execution timed out. Pattern may be too complex (possible ReDoS).",
        "REGEX_TIMEOUT",
        { timeoutMs: 1000 },
      );
    }
    if (/Invalid regular expression/i.test(errorMsg) || /Invalid flags/i.test(errorMsg)) {
      throw new ValidationError(
        `Invalid regex pattern or flags: ${errorMsg}`,
        "INVALID_REGEX_PATTERN",
        { suggestion: "Check your regex pattern and flags for syntax errors." }
      );
    }
    throw err instanceof Error ? err : new Error(errorMsg);
  }
}

/**
 * Extract text using regex pattern
 * Note: SQLite doesn't have native regex, we do this in JS
 */
export function createRegexExtractTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_regex_extract",
    description:
      "Extract text matching a regex pattern. Processed in JavaScript after fetching data.",
    group: "text",
    inputSchema: RegexExtractSchema,
    outputSchema: RegexMatchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Regex Extract"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = RegexExtractSchema.parse(params);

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
        const quotedCol = quoteSingleIdentifier(colName);
        const selectCols = input.includeRowData ? "*" : quotedCol;
        let sql = `SELECT rowid as __mcp_rowid__, ${selectCols} FROM ${table}`;
        
        try {
          await adapter.executeReadQuery(`SELECT rowid FROM ${table} LIMIT 1`);
        } catch (err: unknown) {
          const isRowidError =
            (err instanceof Error && (err.message.includes("no such column: rowid") || err.message.includes("Column 'rowid' not found"))) ||
            (isDbMcpError(err) && err.code === "COLUMN_NOT_FOUND" && err.details !== undefined && err.details !== null && "resourceName" in err.details && err.details["resourceName"] === "rowid");
          if (isRowidError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              sql = `SELECT ${pkExpr} as __mcp_rowid__, ${selectCols} FROM ${table}`;
            } else {
              sql = `SELECT ${selectCols} FROM ${table}`;
            }
          } else {
            throw err;
          }
        }

        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const targetLimit = input.limit ?? 100;
        const targetOffset = input.offset ?? 0;
        const totalMatchesNeeded = targetOffset + targetLimit;

        const extracts: Record<string, unknown>[] = [];
        let matchesFound = 0;
        let currentSqlOffset = 0;
        const chunkSize = 10000;

        while (matchesFound < totalMatchesNeeded) {
          const chunkSql = sql + ` LIMIT ${chunkSize} OFFSET ${currentSqlOffset}`;
          const result = await adapter.executeReadQuery(chunkSql, queryParams);
          const rawRows = result.rows ?? [];
          if (rawRows.length === 0) break;

          const values = rawRows.map(row => {
            const expectedCol = colName;
            const colKey = Object.keys(row).find(k => k.toLowerCase() === expectedCol.toLowerCase()) || expectedCol;
            const rawValue = row[colKey];
            let value: string | null;
            if (rawValue === null || rawValue === undefined) {
              value = null;
            } else if (typeof rawValue === "string") {
              value = rawValue.length > 500000 ? rawValue.substring(0, 500000) : rawValue;
            } else if (rawValue instanceof Uint8Array) {
              const slice = rawValue.length > 30000 ? rawValue.subarray(0, 30000) : rawValue;
              value = new TextDecoder().decode(slice);
            } else if (typeof rawValue === "object") {
              try {
                value = JSON.stringify(rawValue, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2);
              } catch {
                value = "[unserializable]";
              }
            } else {
              value = typeof rawValue === "string" ? rawValue : (typeof rawValue === "number" || typeof rawValue === "boolean") ? String(rawValue) : (typeof rawValue === "bigint" ? rawValue.toString() : "");
            }
            return value;
          });

          const remainingNeeded = totalMatchesNeeded - matchesFound;
          const extractResults = executeRegexSafely(input.pattern, values, "extract", input.groupIndex, remainingNeeded, input.flags) as (string | null | undefined)[];

          for (let i = 0; i < rawRows.length; i++) {
            if (matchesFound >= totalMatchesNeeded) break;
            const extracted = extractResults[i];
            const row = rawRows[i];
            if (extracted !== undefined && row) {
              matchesFound++;
              if (matchesFound > targetOffset) {
                const cleanRow = { ...row };
                if (cleanRow["__mcp_rowid__"] !== undefined) {
                  if (cleanRow["rowid"] === undefined) {
                    cleanRow["rowid"] = cleanRow["__mcp_rowid__"];
                  }
                  delete cleanRow["__mcp_rowid__"];
                }
                if (input.includeRowData) {
                  for (const k of Object.keys(cleanRow)) {
                    if (typeof cleanRow[k] === "string" && cleanRow[k].length > 500000) {
                      cleanRow[k] = cleanRow[k].substring(0, 500000);
                    } else if (cleanRow[k] instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(cleanRow[k]))) {
                      cleanRow[k] = "[Blob: " + cleanRow[k].length + " bytes]";
                    }
                  }
                }
                extracts.push({ ...cleanRow, extracted });
              }
            }
          }
          
          if (rawRows.length < chunkSize) break;
          currentSqlOffset += chunkSize;
        }

        return {
          success: true,
          rowCount: extracts.length,
          matches: extracts,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Match rows using regex pattern
 */
export function createRegexMatchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_regex_match",
    description:
      "Find rows where column matches a regex pattern. Processed in JavaScript.",
    group: "text",
    inputSchema: RegexMatchSchema,
    outputSchema: RegexMatchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Regex Match"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = RegexMatchSchema.parse(params);
        const queryParams: unknown[] = [];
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
        const quotedCol = quoteSingleIdentifier(colName);
        const selectCols = input.includeRowData ? "*" : quotedCol;
        let sql = `SELECT rowid as __mcp_rowid__, ${selectCols} FROM ${table}`;
        
        try {
          await adapter.executeReadQuery(`SELECT rowid FROM ${table} LIMIT 1`);
        } catch (err: unknown) {
          const isRowidError =
            (err instanceof Error && (err.message.includes("no such column: rowid") || err.message.includes("Column 'rowid' not found"))) ||
            (isDbMcpError(err) && err.code === "COLUMN_NOT_FOUND" && err.details !== undefined && err.details !== null && "resourceName" in err.details && err.details["resourceName"] === "rowid");
          if (isRowidError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              sql = `SELECT ${pkExpr} as __mcp_rowid__, ${selectCols} FROM ${table}`;
            } else {
              sql = `SELECT ${selectCols} FROM ${table}`;
            }
          } else {
            throw err;
          }
        }

        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const targetLimit = input.limit ?? 100;
        const targetOffset = input.offset ?? 0;
        const totalMatchesNeeded = targetOffset + targetLimit;

        const matches: Record<string, unknown>[] = [];
        let matchesFound = 0;
        let currentSqlOffset = 0;
        const chunkSize = 10000;

        while (matchesFound < totalMatchesNeeded) {
          const chunkSql = sql + ` LIMIT ${chunkSize} OFFSET ${currentSqlOffset}`;
          const result = await adapter.executeReadQuery(chunkSql, queryParams);
          const rawRows = result.rows ?? [];
          if (rawRows.length === 0) break;

          const values = rawRows.map(row => {
            const expectedCol = colName;
            const colKey = Object.keys(row).find(k => k.toLowerCase() === expectedCol.toLowerCase()) || expectedCol;
            const rawValue = row[colKey];
            let value: string | null;
            if (rawValue === null || rawValue === undefined) {
              value = null;
            } else if (typeof rawValue === "string") {
              value = rawValue.length > 500000 ? rawValue.substring(0, 500000) : rawValue;
            } else if (rawValue instanceof Uint8Array) {
              const slice = rawValue.length > 30000 ? rawValue.subarray(0, 30000) : rawValue;
              value = new TextDecoder().decode(slice);
            } else if (typeof rawValue === "object") {
              try {
                value = JSON.stringify(rawValue, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2);
              } catch {
                value = "[unserializable]";
              }
            } else {
              value = typeof rawValue === "string" ? rawValue : (typeof rawValue === "number" || typeof rawValue === "boolean") ? String(rawValue) : (typeof rawValue === "bigint" ? rawValue.toString() : "");
            }
            return value;
          });

          const remainingNeeded = totalMatchesNeeded - matchesFound;
          const matchResults = executeRegexSafely(input.pattern, values, "match", 0, remainingNeeded, input.flags, input.invertMatch) as (boolean | undefined)[];

          for (let i = 0; i < rawRows.length; i++) {
            if (matchesFound >= totalMatchesNeeded) break;
            const row = rawRows[i];
            if (matchResults[i] && row) {
              matchesFound++;
              if (matchesFound > targetOffset) {
                const cleanRow = { ...row };
                if (cleanRow["__mcp_rowid__"] !== undefined) {
                  if (cleanRow["rowid"] === undefined) {
                    cleanRow["rowid"] = cleanRow["__mcp_rowid__"];
                  }
                  delete cleanRow["__mcp_rowid__"];
                }
                if (input.includeRowData) {
                  for (const k of Object.keys(cleanRow)) {
                    if (typeof cleanRow[k] === "string" && cleanRow[k].length > 500000) {
                      cleanRow[k] = cleanRow[k].substring(0, 500000);
                    } else if (cleanRow[k] instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(cleanRow[k]))) {
                      cleanRow[k] = "[Blob: " + cleanRow[k].length + " bytes]";
                    }
                  }
                }
                matches.push(cleanRow);
              }
            }
          }

          if (rawRows.length < chunkSize) break;
          currentSqlOffset += chunkSize;
        }

        return {
          success: true,
          rowCount: matches.length,
          matches: matches,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Split text into array
 */
export function createTextSplitTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_split",
    description: "Split a text column by delimiter into array results.",
    group: "text",
    inputSchema: TextSplitSchema,
    outputSchema: TextSplitOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Split"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextSplitSchema.parse(params);
        const queryParams: unknown[] = [];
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
        const quotedCol = quoteSingleIdentifier(colName);
        let sql = `SELECT rowid as __rowid, ${quotedCol} as __col__ FROM ${table}`;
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

        // Split in JavaScript - return per-row results for traceability
        const rawRows = result.rows ?? [];
        const n = rawRows.length;
        const rows: { rowid: number | string; parts: string[] }[] = [];
        for (let i = 0; i < n; i++) {
          if (rows.length >= (input.limit ?? 100)) break;
          const row = rawRows[i];
          if (row) {
            const rawRowid = row["__rowid"];
            const rowid =
              typeof rawRowid === "number"
                ? rawRowid
                : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid))
                  : typeof rawRowid === "string"
                    ? rawRowid
                    : i;
            const expectedCol = colName;
            const colKey = Object.keys(row).find(k => k.toLowerCase() === expectedCol.toLowerCase()) || expectedCol;
            const rawValue = row["__col__"] !== undefined ? row["__col__"] : row[colKey];
            let original: string;
            let parts: string[];
            if (rawValue === null || rawValue === undefined) {
              parts = [];
            } else {
              if (typeof rawValue === "string") {
                original = rawValue;
              } else if (rawValue instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue))) {
                const slice = rawValue.length > 30000 ? rawValue.subarray(0, 30000) : rawValue;
                original = new TextDecoder().decode(slice);
              } else if (typeof rawValue === "object") {
                try {
                  original = JSON.stringify(rawValue, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2);
                } catch {
                  original = "[unserializable]";
                }
              } else {
                original = typeof rawValue === "string" ? rawValue : (typeof rawValue === "number" || typeof rawValue === "boolean") ? String(rawValue) : (typeof rawValue === "bigint" ? rawValue.toString() : "");
              }
              if (original.length > 500000) {
                original = original.substring(0, 500000);
              }
              const maxSplits = input.maxSplits ?? 100;
              if (input.delimiter === "") {
                parts = Array.from(original.substring(0, 200)).slice(0, maxSplits);
              } else {
                parts = original.split(input.delimiter, maxSplits);
              }
              if (input.trim || input.trimParts) {
                parts = parts.map(p => p.trim());
              }
              parts = parts.map(p => p.length > 1000 ? p.substring(0, 1000) : p);
            }
            rows.push({
              rowid,
              parts,
            });
          }
        }

        return {
          success: true,
          rowCount: rows.length,
          rows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
