import {
  resolveTextTableTarget,
  validateColumnExists,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildTextTransformValueExpr,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
} from "./helpers.js";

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
  TextSubstringCodeModeValidationSchema,
  TextSubstringOutputSchema,
  TextSubstringSchema,
  TextSubstringValidationSchema,
  extractDirectCaseSubstringDottedContext,
} from "../../schemas/text.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";

async function resolveSubstringTarget(
  adapter: SqliteAdapter,
  params: unknown,
  input: { table: string; column: string; schema?: string | undefined },
  isCodeMode: boolean,
): Promise<{
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  if (!isCodeMode) {
    const resolved = await resolveDirectSingleColumnTarget(
      adapter,
      params,
      {
        table: input.table,
        column: input.column,
        schema: input.schema,
      },
      extractDirectCaseSubstringDottedContext,
      true,
    );
    return {
      effectiveTable: resolved.table,
      tableCheck: resolved.tableCheck,
      resolvedCol: resolved.resolvedCol,
    };
  }
  const resolvedTarget = {
    table: input.table,
    column: input.column,
    schema: input.schema,
  };
  const tableCheck = await resolveTextTableTarget(adapter, resolvedTarget);
  const resolvedCol = await validateColumnExists(
    adapter,
    resolvedTarget.table,
    resolvedTarget.column,
  );
  return {
    effectiveTable: resolvedTarget.table,
    tableCheck,
    resolvedCol,
  };
}

function buildSubstringExpr(
  valExpr: string,
  start: number,
  length: number | undefined,
  queryParams: unknown[],
): string {
  if (length === undefined) {
    queryParams.push(start);
    return `substr(substr(${valExpr}, ?), 1, 10000) AS __mcp_substring__`;
  }
  if (length < 0 || start <= 0) {
    queryParams.push(start, length);
    return `substr(substr(${valExpr}, ?, ?), 1, 10000) AS __mcp_substring__`;
  }
  const safeLength = length > 10000 ? 10000 : length;
  queryParams.push(start, safeLength);
  return `substr(${valExpr}, ?, ?) AS __mcp_substring__`;
}

const UTF8_DECODER = new TextDecoder();

function collectSubstringResults(
  rows: Record<string, unknown>[],
): { rowid: number | string; substring: unknown }[] {
  const results: { rowid: number | string; substring: unknown }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const rowid = extractRowId(row, i);
    let substring =
      row["__mcp_substring__"] !== undefined
        ? row["__mcp_substring__"]
        : row["substring"];
    if (substring instanceof Uint8Array) {
      const slice =
        substring.length > 300000 ? substring.subarray(0, 300000) : substring;
      substring = UTF8_DECODER.decode(slice);
    }
    if (typeof substring === "string" && substring.length > 10000) {
      substring = truncateSurrogateSafe(substring, 10000);
    }
    results.push({ rowid, substring });
  }
  return results;
}

async function handleTextSubstring(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? TextSubstringCodeModeValidationSchema.parse(params)
      : TextSubstringValidationSchema.parse(params);
    const queryParams: unknown[] = [];

    const { effectiveTable, tableCheck, resolvedCol } =
      await resolveSubstringTarget(adapter, params, input, isCodeMode);

    const table = formatRegexTable(effectiveTable, tableCheck);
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

    const valExpr = buildTextTransformValueExpr(column);
    const substrExpr = buildSubstringExpr(
      valExpr,
      input.start,
      input.length,
      queryParams,
    );

    let sql = await buildRegexSelectSql(adapter, table, tableCheck, substrExpr);
    if (input.conditions || input.whereClause) {
      const { whereSql, whereParams } = await buildRegexWhereClause(
        adapter,
        effectiveTable,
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
    const results = collectSubstringResults(result.rows ?? []);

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
 * Extract substring
 */
export function createTextSubstringTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_text_substring",
    description: "Extract a substring from text column using substr().",
    group: "text",
    inputSchema: TextSubstringSchema,
    outputSchema: TextSubstringOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Substring"),
    handler: (params: unknown, context: RequestContext) =>
      handleTextSubstring(adapter, params, context),
  };
}

