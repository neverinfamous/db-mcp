import type { WhereCondition } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  resolveTextValidateTableExists,
  preprocessRegexParams,
  preprocessSplitParams,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
  sanitizeCleanRow,
  extractCellStringValues,
  truncateSurrogateSafe,
} from "./helpers.js";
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
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  TimeoutError,
  ValidationError,
} from "../../../../utils/errors/index.js";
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
  if (!/^[gimsuy]*$/.test(flags)) {
    throw new ValidationError(
      `Invalid regex pattern or flags: Invalid flags supplied to RegExp constructor '${flags}'`,
      "INVALID_REGEX_PATTERN",
      { suggestion: "Check your regex pattern and flags for syntax errors." },
    );
  }
  let effectiveFlags = flags;
  if (!effectiveFlags.includes("u") && !effectiveFlags.includes("v")) {
    const hasUnicodeEscape =
      /\\[pP]\{[^}]+\}/.test(pattern) || /\\u\{[0-9a-fA-F]+\}/.test(pattern);
    if (hasUnicodeEscape) {
      effectiveFlags += "u";
    } else {
      try {
        new RegExp(pattern, effectiveFlags);
      } catch {
        try {
          new RegExp(pattern, effectiveFlags + "u");
          effectiveFlags += "u";
        } catch {
          // Leave effectiveFlags unchanged so VM reports the original error
        }
      }
    }
  }
  const context = vm.createContext({
    pattern,
    flags: effectiveFlags,
    values,
    groupIndex,
    matchLimit,
    invertMatch,
    results: [],
  });

  const code =
    operation === "match"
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
      if (groupIndex > 0) {
        const countRegex = new RegExp("(?:|" + pattern + ")", flags);
        const countMatch = countRegex.exec("");
        const maxGroupIndex = countMatch ? countMatch.length - 1 : 0;
        if (groupIndex > maxGroupIndex) {
          throw new Error("INVALID_GROUP_INDEX:" + String(maxGroupIndex));
        }
      }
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
    if (errorMsg.startsWith("INVALID_GROUP_INDEX:")) {
      const maxGroupStr = errorMsg.slice("INVALID_GROUP_INDEX:".length);
      throw new ValidationError(
        `Capture group index ${String(groupIndex)} exceeds the number of capture groups in pattern (max group index: ${maxGroupStr}).`,
        "INVALID_GROUP_INDEX",
        {
          suggestion: `Use groupIndex between 0 and ${maxGroupStr}.`,
        },
      );
    }
    if (
      /Invalid regular expression/i.test(errorMsg) ||
      /Invalid flags/i.test(errorMsg)
    ) {
      // Strip V8's `/pattern/flags:` segment so DbMcpError path sanitization does not mistake it for a file path
      const cleanErrorMsg = errorMsg.replace(
        /Invalid regular expression:\s*\/.*\/[a-z]*:\s*/i,
        "Invalid regular expression: ",
      );
      throw new ValidationError(
        `Invalid regex pattern or flags: ${cleanErrorMsg}`,
        "INVALID_REGEX_PATTERN",
        { suggestion: "Check your regex pattern and flags for syntax errors." },
      );
    }
    throw err instanceof Error ? err : new Error(errorMsg);
  }
}

async function runChunkedRegexOperation(
  adapter: SqliteAdapter,
  input: {
    table: string;
    column: string;
    pattern: string;
    flags?: string | undefined;
    groupIndex?: number | undefined;
    invertMatch?: boolean | undefined;
    conditions?: WhereCondition[] | undefined;
    whereClause?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
    includeRowData?: boolean | undefined;
  },
  operation: "extract" | "match",
): Promise<{
  success: true;
  rowCount: number;
  matches: Record<string, unknown>[];
}> {
  const queryParams: unknown[] = [];
  const tableCheck = await resolveTextValidateTableExists(adapter, input);
  const resolvedCol = await validateColumnExists(
    adapter,
    input.table,
    input.column,
  );

  executeRegexSafely(
    input.pattern,
    [],
    operation,
    input.groupIndex ?? 0,
    1,
    input.flags ?? "",
    input.invertMatch ?? false,
  );

  const table = formatRegexTable(input.table, tableCheck);
  const existingColumns = await getTableColumnSet(adapter, tableCheck);
  const colName = resolveBareColumnName(
    resolvedCol,
    tableCheck.table,
    existingColumns,
    tableCheck.schema,
  );
  const quotedCol =
    !existingColumns.has(colName.toLowerCase()) &&
    ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
      ? colName.toLowerCase()
      : quoteSingleIdentifier(colName);
  const colExpr = `CASE WHEN typeof(${quotedCol}) = 'blob' AND COALESCE(json_valid(${quotedCol}, 8), 0) = 1 THEN json(${quotedCol}) WHEN typeof(${quotedCol}) = 'integer' AND (${quotedCol} > 9007199254740991 OR ${quotedCol} < -9007199254740991) THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END`;
  const selectCols = input.includeRowData
    ? `*, ${colExpr} AS __mcp_regex_col__`
    : `${colExpr} AS ${quotedCol}`;
  let sql = await buildRegexSelectSql(adapter, table, tableCheck, selectCols);

  if (input.conditions || input.whereClause) {
    const { whereSql, whereParams } = await buildRegexWhereClause(
      adapter,
      input.table,
      table,
      tableCheck.table,
      input,
      existingColumns,
    );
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
    const chunkSql =
      sql + ` LIMIT ${String(chunkSize)} OFFSET ${String(currentSqlOffset)}`;
    const result = await adapter.executeReadQuery(chunkSql, queryParams);
    const rawRows = result.rows ?? [];
    if (rawRows.length === 0) break;

    const values = extractCellStringValues(rawRows, colName);
    const remainingNeeded = totalMatchesNeeded - matchesFound;
    const evalResults = executeRegexSafely(
      input.pattern,
      values,
      operation,
      input.groupIndex ?? 0,
      remainingNeeded,
      input.flags ?? "",
      input.invertMatch ?? false,
    );

    for (let i = 0; i < rawRows.length; i++) {
      if (matchesFound >= totalMatchesNeeded) break;
      const evalItem = evalResults[i];
      const row = rawRows[i];
      const isHit =
        operation === "extract" ? evalItem !== undefined : Boolean(evalItem);
      if (isHit && row) {
        matchesFound++;
        if (matchesFound > targetOffset) {
          const cleanRow = { ...row };
          if (cleanRow["__mcp_regex_col__"] !== undefined) {
            const colKey =
              Object.keys(cleanRow).find(
                (k) =>
                  k !== "__mcp_regex_col__" &&
                  k.toLowerCase() === colName.toLowerCase(),
              ) ?? colName;
            if (
              (typeof cleanRow["__mcp_regex_col__"] === "string" &&
                (typeof cleanRow[colKey] === "number" ||
                  cleanRow[colKey] instanceof Uint8Array ||
                  (typeof Buffer !== "undefined" &&
                    Buffer.isBuffer(cleanRow[colKey])))) ||
              (cleanRow[colKey] === undefined &&
                colKey.toLowerCase() !== "rowid")
            ) {
              cleanRow[colKey] = cleanRow["__mcp_regex_col__"];
            }
            delete cleanRow["__mcp_regex_col__"];
          }
          if (cleanRow["__mcp_internal_rowid_99__"] !== undefined) {
            if (cleanRow["rowid"] === undefined) {
              cleanRow["rowid"] = cleanRow["__mcp_internal_rowid_99__"];
            }
            delete cleanRow["__mcp_internal_rowid_99__"];
          } else if (cleanRow["__mcp_rowid__"] !== undefined) {
            if (cleanRow["rowid"] === undefined) {
              cleanRow["rowid"] = cleanRow["__mcp_rowid__"];
            }
            delete cleanRow["__mcp_rowid__"];
          }
          sanitizeCleanRow(cleanRow);
          matches.push(
            operation === "extract"
              ? { ...cleanRow, extracted: evalItem }
              : cleanRow,
          );
        }
      }
    }

    if (rawRows.length < chunkSize) break;
    currentSqlOffset += chunkSize;
  }

  return {
    success: true,
    rowCount: matches.length,
    matches,
  };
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
      try {
        const input = RegexExtractSchema.parse(preprocessRegexParams(params));
        return await runChunkedRegexOperation(adapter, input, "extract");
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
        const input = RegexMatchSchema.parse(preprocessRegexParams(params));
        return await runChunkedRegexOperation(adapter, input, "match");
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
        const input = TextSplitSchema.parse(preprocessSplitParams(params));
        const queryParams: unknown[] = [];
        // Validate and quote identifiers, then verify column exists
        const tableCheck = await resolveTextValidateTableExists(adapter, input);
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
          existingColumns,
          tableCheck.schema,
        );
        const quotedCol =
          !existingColumns.has(colName.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
            ? colName.toLowerCase()
            : quoteSingleIdentifier(colName);
        const colExpr = `CASE WHEN typeof(${quotedCol}) = 'blob' AND COALESCE(json_valid(${quotedCol}, 8), 0) = 1 THEN json(${quotedCol}) WHEN typeof(${quotedCol}) = 'integer' AND (${quotedCol} > 9007199254740991 OR ${quotedCol} < -9007199254740991) THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END as __col__`;
        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          colExpr,
        );
        if (input.conditions || input.whereClause) {
          const { whereSql, whereParams } = await buildRegexWhereClause(
            adapter,
            input.table,
            table,
            tableCheck.table,
            input,
            existingColumns,
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${String(input.limit)}`;
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${String(input.offset)}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        // Split in JavaScript - return per-row results for traceability
        const rawRows = result.rows ?? [];
        const n = rawRows.length;
        const rows: { rowid: number | string; parts: string[] }[] = [];
        for (let i = 0; i < n; i++) {
          if (rows.length >= (input.limit ?? 100)) break;
          const row = rawRows[i];
          if (row) {
            const rowid = extractRowId(row, i);
            const expectedCol = colName;
            const colKey =
              Object.keys(row).find(
                (k) => k.toLowerCase() === expectedCol.toLowerCase(),
              ) ?? expectedCol;
            const rawValue =
              row["__col__"] !== undefined ? row["__col__"] : row[colKey];
            let original: string;
            let parts: string[];
            if (rawValue === null || rawValue === undefined) {
              parts = [];
            } else {
              if (typeof rawValue === "string") {
                original = rawValue;
              } else if (
                rawValue instanceof Uint8Array ||
                (typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue))
              ) {
                const slice =
                  rawValue.length > 30000
                    ? rawValue.subarray(0, 30000)
                    : rawValue;
                original = new TextDecoder().decode(slice);
              } else if (typeof rawValue === "object") {
                try {
                  original = JSON.stringify(
                    rawValue,
                    (_: string, v: unknown) =>
                      typeof v === "bigint" ? v.toString() : v,
                    2,
                  );
                } catch {
                  original = "[unserializable]";
                }
              } else {
                original =
                  typeof rawValue === "number" || typeof rawValue === "boolean"
                    ? String(rawValue)
                    : typeof rawValue === "bigint"
                      ? rawValue.toString()
                      : "";
              }
              if (original.length > 500000) {
                original = truncateSurrogateSafe(original, 500000);
              }
              const maxSplits = input.maxSplits ?? 100;
              if (input.delimiter === "") {
                parts = Array.from(truncateSurrogateSafe(original, 402)).slice(
                  0,
                  Math.min(200, maxSplits),
                );
              } else {
                parts = original.split(input.delimiter, maxSplits);
              }
              if (input.trim || (input.trimParts ?? false)) {
                parts = parts.map((p) => p.trim());
              }
              parts = parts.map((p) =>
                p.length > 1000 ? truncateSurrogateSafe(p, 1000) : p,
              );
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
