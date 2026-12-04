/**
 * Text Trim Tool
 *
 * Trims whitespace or specified characters from text column values.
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
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  TextTrimCodeModeValidationSchema,
  TextTrimOutputSchema,
  TextTrimSchema,
  TextTrimValidationSchema,
} from "../../schemas/text.js";
import {
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
} from "./helpers.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  normalizeTrimModeString,
  resolveTrimTarget,
  formatTrimmedValue,
  type TrimMutableState,
} from "./trim-helpers.js";

const DEFAULT_TRIM_WHITESPACE =
  " \t\n\r\x0b\x0c\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

function resolveTrimSqlFunction(normalizedMode: string): string {
  switch (normalizedMode) {
    case "left":
      return "ltrim";
    case "right":
      return "rtrim";
    default:
      return "trim";
  }
}

function collectTrimmedRows(
  rows: Record<string, unknown>[],
  state: TrimMutableState,
): { rowid: number | string; trimmed: unknown }[] {
  const results: { rowid: number | string; trimmed: unknown }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const rawTrimmed =
      row["__mcp_trimmed__"] !== undefined
        ? row["__mcp_trimmed__"]
        : row["trimmed"];
    results.push({
      rowid: extractRowId(row, i),
      trimmed: formatTrimmedValue(
        rawTrimmed,
        state.normalizedMode,
        state.effectiveCharacters,
      ),
    });
  }
  return results;
}

async function handleTextTrim(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? TextTrimCodeModeValidationSchema.parse(params)
      : TextTrimValidationSchema.parse(params);
    const queryParams: unknown[] = [];

    const state: TrimMutableState = {
      effectiveTable: input.table,
      effectiveColumn: input.column,
      effectiveCharacters: input.characters,
      normalizedMode: normalizeTrimModeString(input.mode),
      schema: input.schema,
      rawModeArg: input.mode,
      rawOriginalModeInput: input.mode,
    };

    const { tableCheck, resolvedCol } = await resolveTrimTarget(
      adapter,
      params,
      state,
      isCodeMode,
    );

    const table = formatRegexTable(state.effectiveTable, tableCheck);
    const existingColumns = await getTableColumnSet(adapter, tableCheck);
    const colName = resolveBareColumnName(
      resolvedCol,
      tableCheck.table,
      existingColumns,
      tableCheck.schema,
    );
    const column =
      !existingColumns.has(colName.toLowerCase()) &&
      ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
        ? colName.toLowerCase()
        : quoteSingleIdentifier(colName);

    const trimFunc = resolveTrimSqlFunction(state.normalizedMode);
    const valExpr = isJsonbSupported()
      ? `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) ELSE ${column} END`
      : column;
    const effectiveChars = state.effectiveCharacters ?? DEFAULT_TRIM_WHITESPACE;
    const trimExpr = `${trimFunc}(${valExpr}, ?) AS __mcp_trimmed__`;
    queryParams.push(effectiveChars);

    let sql = await buildRegexSelectSql(adapter, table, tableCheck, trimExpr);
    if (input.conditions || input.whereClause) {
      const { whereSql, whereParams } = await buildRegexWhereClause(
        adapter,
        state.effectiveTable,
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
    const results = collectTrimmedRows(result.rows ?? [], state);

    return {
      success: true,
      rowCount: results.length,
      results,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleTextTrim(adapter, params, context),
  };
}
