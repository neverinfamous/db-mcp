/**
 * Text Concat Tool
 *
 * Concatenates multiple columns with an optional separator.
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
  TextConcatCodeModeValidationSchema,
  TextConcatOutputSchema,
  TextConcatSchema,
  TextConcatValidationSchema,
} from "../../schemas/text.js";
import {
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  formatTextColumnValueExpr,
  buildRegexSelectSql,
  buildRegexWhereClause,
} from "./helpers.js";
import {
  resolveConcatTargetAndCols,
  buildConcatOutputRows,
  type ConcatMutableTarget,
} from "./concat-helpers.js";

async function executeTextConcatQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const input = isCodeMode
    ? TextConcatCodeModeValidationSchema.parse(params)
    : TextConcatValidationSchema.parse(params);

  const state: ConcatMutableTarget = {
    effectiveTable: input.table,
    effectiveColumns: input.columns,
  };
  const { tableCheck, resolvedCols } = await resolveConcatTargetAndCols(
    adapter,
    params,
    input,
    state,
    isCodeMode,
  );

  const table = formatRegexTable(state.effectiveTable, tableCheck);
  const existingColumns = await getTableColumnSet(adapter, tableCheck);

  const colInfo = state.effectiveColumns.map((col, idx) => {
    const resolvedCol = resolvedCols[idx] ?? col;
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
    return {
      colName,
      quotedCol,
      colAlias: `__mcp_concat_${String(idx)}__`,
    };
  });

  const valExprs = colInfo.map((c) =>
    formatTextColumnValueExpr(c.quotedCol, quoteSingleIdentifier(c.colAlias)),
  );
  let sql = await buildRegexSelectSql(
    adapter,
    table,
    tableCheck,
    valExprs.join(", "),
  );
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
  const outputRows = buildConcatOutputRows(
    result.rows ?? [],
    colInfo,
    input.separator,
  );

  return {
    success: true,
    rowCount: outputRows.length,
    rows: outputRows,
  };
}

async function handleTextConcat(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeTextConcatQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createTextConcatTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_concat",
    description: "Concatenate multiple columns with optional separator.",
    group: "text",
    inputSchema: TextConcatSchema,
    outputSchema: TextConcatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Concat"),
    handler: (params: unknown, context: RequestContext) =>
      handleTextConcat(adapter, params, context),
  };
}
