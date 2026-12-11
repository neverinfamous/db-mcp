/**
 * Text Split Tool
 *
 * Splits a text column by delimiter into array results.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { stringifyWithBigInt } from "../../../../utils/json-stringify.js";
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
  TextSplitCodeModeValidationSchema,
  TextSplitOutputSchema,
  TextSplitSchema,
  TextSplitValidationSchema,
} from "../../schemas/text.js";
import {
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  formatTextColumnValueExpr,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
} from "./helpers.js";
import { resolveRegexTarget } from "./regex-target.js";

const UTF8_DECODER = new TextDecoder();

function decodeSplitCellText(rawValue: unknown): string | null {
  if (rawValue === null || rawValue === undefined) {
    return null;
  }
  if (typeof rawValue === "string") {
    return rawValue.length > 500000
      ? truncateSurrogateSafe(rawValue, 500000)
      : rawValue;
  }
  if (
    rawValue instanceof Uint8Array ||
    (typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue))
  ) {
    const slice =
      rawValue.length > 30000 ? rawValue.subarray(0, 30000) : rawValue;
    return UTF8_DECODER.decode(slice);
  }
  if (typeof rawValue === "object") {
    try {
      const jsonStr = stringifyWithBigInt(rawValue, 2);
      return jsonStr.length > 500000
        ? truncateSurrogateSafe(jsonStr, 500000)
        : jsonStr;
    } catch {
      return "[unserializable]";
    }
  }
  return typeof rawValue === "number" || typeof rawValue === "boolean"
    ? String(rawValue)
    : typeof rawValue === "bigint"
      ? rawValue.toString()
      : "";
}

function splitCellText(
  rawValue: unknown,
  delimiter: string,
  maxSplits: number,
  shouldTrim: boolean,
): string[] {
  const original = decodeSplitCellText(rawValue);
  if (original === null) {
    return [];
  }
  let parts =
    delimiter === ""
      ? Array.from(truncateSurrogateSafe(original, 402)).slice(
          0,
          Math.min(200, maxSplits),
        )
      : original.split(delimiter, maxSplits);
  if (shouldTrim) {
    parts = parts.map((p) => p.trim());
  }
  return parts.map((p) =>
    p.length > 1000 ? truncateSurrogateSafe(p, 1000) : p,
  );
}

async function handleTextSplit(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? TextSplitCodeModeValidationSchema.parse(params)
      : TextSplitValidationSchema.parse(params);
    const queryParams: unknown[] = [];

    const resolved = await resolveRegexTarget(adapter, params, input, isCodeMode);
    input.table = resolved.table;
    input.column = resolved.column;
    const { tableCheck, resolvedCol } = resolved;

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
    const colExpr = formatTextColumnValueExpr(quotedCol, "__col__");
    let sql = await buildRegexSelectSql(adapter, table, tableCheck, colExpr);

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
    const rawRows = result.rows ?? [];
    const maxRows = input.limit ?? 100;
    const maxSplits = input.maxSplits ?? 100;
    const rows: { rowid: number | string; parts: string[] }[] = [];

    for (let i = 0; i < rawRows.length && rows.length < maxRows; i++) {
      const row = rawRows[i];
      if (!row) continue;
      const rowid = extractRowId(row, i);
      const colKey =
        Object.keys(row).find(
          (k) => k.toLowerCase() === colName.toLowerCase(),
        ) ?? colName;
      const rawValue =
        row["__col__"] !== undefined ? row["__col__"] : row[colKey];
      rows.push({
        rowid,
        parts: splitCellText(rawValue, input.delimiter, maxSplits, input.trim),
      });
    }

    return {
      success: true,
      rowCount: rows.length,
      rows,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (params: unknown, context: RequestContext) =>
      handleTextSplit(adapter, params, context),
  };
}
