import type { WhereCondition } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  resolveTextValidateTableExists,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  buildRegexSelectSql,
  buildRegexWhereClause,
  sanitizeCleanRow,
  extractCellStringValues,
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
  ResourceNotFoundError,
  TimeoutError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import vm from "node:vm";
import {
  RegexMatchOutputSchema,
  RegexExtractSchema,
  RegexExtractValidationSchema,
  RegexMatchSchema,
  RegexMatchValidationSchema,
} from "../../schemas/text.js";

export { createTextSplitTool } from "./split.js";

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
      /(?<!\\)(?:\\\\)*\\(?:[pP]\{[^}]+\}|u\{[0-9a-fA-F]+\})/.test(pattern);
    if (hasUnicodeEscape) {
      try {
        new RegExp(pattern, effectiveFlags + "u");
        effectiveFlags += "u";
      } catch {
        // Leave effectiveFlags unchanged if valid without "u" or let VM report error
      }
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
        /Invalid regular expression:\s*\/.*\/[a-z]*:\s*/is,
        "Invalid regular expression: ",
      );
      const hasInlineFlag = /\(\?[imsux-]+[:)]/.test(pattern);
      throw new ValidationError(
        `Invalid regex pattern or flags: ${cleanErrorMsg}`,
        "INVALID_REGEX_PATTERN",
        {
          suggestion: hasInlineFlag
            ? "JavaScript RegExp does not support inline modifiers like (?i). Remove them and pass flags (e.g., flags: 'i') instead."
            : "Check your regex pattern and flags for syntax errors.",
        },
      );
    }
    throw err instanceof Error ? err : new Error(errorMsg);
  }
}

async function resolveRegexTableTarget(
  adapter: SqliteAdapter,
  input: {
    table: string;
    column: string;
    schema?: string | undefined;
    pattern?: string | undefined;
    flags?: string | undefined;
    groupIndex?: number | undefined;
    invertMatch?: boolean | undefined;
    whereClause?: string | undefined;
    limit?: number | undefined;
  },
): Promise<{ schema: string; table: string }> {
  if (input.schema === undefined) {
    return await resolveTextValidateTableExists(adapter, input);
  }

  const rawSchema = validateAdminSchemaIdentifier(input.schema);
  const dbNames = await getAttachedDatabaseNames(adapter);
  const matchedDb = dbNames.find(
    (d) => d.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (matchedDb !== undefined) {
    return await resolveTextValidateTableExists(adapter, input);
  }

  try {
    return await resolveTextValidateTableExists(adapter, input);
  } catch (err: unknown) {
    if (
      err instanceof ResourceNotFoundError &&
      err.code === "TABLE_NOT_FOUND"
    ) {
      throw new ResourceNotFoundError(
        `Database schema '${rawSchema}' does not exist`,
        "DATABASE_NOT_FOUND",
        {
          suggestion:
            "Use 'main', 'temp', or an attached database alias from PRAGMA database_list.",
          details: { resourceType: "database", resourceName: rawSchema },
        },
      );
    }
    throw err;
  }
}

async function runChunkedRegexOperation(
  adapter: SqliteAdapter,
  input: {
    table: string;
    column: string;
    schema?: string | undefined;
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
  const tableCheck = await resolveRegexTableTarget(adapter, input);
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
  const regexColAlias = existingColumns.has("__mcp_regex_col__")
    ? "__mcp_internal_regex_col_99__"
    : "__mcp_regex_col__";
  const colExpr = `CASE WHEN typeof(${quotedCol}) = 'blob' AND COALESCE(json_valid(${quotedCol}, 8), 0) = 1 THEN json(${quotedCol}) WHEN typeof(${quotedCol}) = 'integer' AND (${quotedCol} > 9007199254740991 OR ${quotedCol} < -9007199254740991) THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END`;
  const selectCols = input.includeRowData
    ? `*, ${colExpr} AS ${regexColAlias}`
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

    const values = extractCellStringValues(rawRows, colName, regexColAlias);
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
          if (cleanRow[regexColAlias] !== undefined) {
            const colKey =
              Object.keys(cleanRow).find(
                (k) =>
                  k !== regexColAlias &&
                  k.toLowerCase() === colName.toLowerCase(),
              ) ?? colName;
            if (
              (typeof cleanRow[regexColAlias] === "string" &&
                (typeof cleanRow[colKey] === "number" ||
                  cleanRow[colKey] instanceof Uint8Array ||
                  (typeof Buffer !== "undefined" &&
                    Buffer.isBuffer(cleanRow[colKey])))) ||
              (cleanRow[colKey] === undefined &&
                colKey.toLowerCase() !== "rowid")
            ) {
              cleanRow[colKey] = cleanRow[regexColAlias];
            }
            Reflect.deleteProperty(cleanRow, regexColAlias);
          }
          if (cleanRow["__mcp_internal_rowid_99__"] !== undefined) {
            if (cleanRow["rowid"] === undefined) {
              cleanRow["rowid"] = cleanRow["__mcp_internal_rowid_99__"];
            }
            delete cleanRow["__mcp_internal_rowid_99__"];
          } else if (
            !existingColumns.has("__mcp_rowid__") &&
            cleanRow["__mcp_rowid__"] !== undefined
          ) {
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
        const input = RegexExtractValidationSchema.parse(params);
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
        const input = RegexMatchValidationSchema.parse(params);
        return await runChunkedRegexOperation(adapter, input, "match");
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
