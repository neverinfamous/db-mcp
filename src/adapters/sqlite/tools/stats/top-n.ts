import {
  validateColumnExists,
  validateColumnsExist,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  extractBareColumnName,
} from "./helpers.js";
import {
  fetchTableColumns,
  filterLongContentColumns,
  isWildcardColumn,
} from "./sample-helpers.js";
import { resolveTopNDistinctInputAndTarget } from "./topn-distinct-resolution.js";
import { extractDirectTopNDottedContext } from "../../schemas/stats/topn-distinct-direct-preprocess.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  preprocessTopNCodeModeInput,
  preprocessTopNDirectParams,
  StatsTopNOutputSchema,
  TopNCodeModeValidationSchema,
  TopNPostPreprocessSchema,
  TopNSchema,
  TopNValidationSchema,
} from "../../schemas/stats.js";

function appendTopNWildcardColumns(
  cachedWildcardCols: { name: string; type?: string }[] | undefined,
  seenCols: Set<string>,
  projectedCols: string[],
  innerParts: string[],
): boolean {
  if (cachedWildcardCols === undefined || cachedWildcardCols.length === 0) {
    return false;
  }
  for (const wc of cachedWildcardCols) {
    const lowerWc = wc.name.toLowerCase();
    if (seenCols.has(lowerWc)) continue;
    seenCols.add(lowerWc);
    projectedCols.push(wc.name);
    const quotedWc = quoteSingleIdentifier(wc.name);
    innerParts.push(`${quotedWc} AS ${quotedWc}`);
  }
  return true;
}

async function resolveTopNProjection(
  adapter: SqliteAdapter,
  tableName: string,
  tableCheck: { schema: string; table: string },
  selectColumns: string[] | undefined,
  rawRankColName: string,
  isCodeMode: boolean,
): Promise<{
  innerColumnList: string;
  projectedCols: string[];
  hasWildcard: boolean;
  hint: string | undefined;
}> {
  if (selectColumns !== undefined && selectColumns.length > 0) {
    const colsToValidate = selectColumns.filter(
      (c) => !isWildcardColumn(c, tableCheck),
    );
    const resolvedSelectCols =
      colsToValidate.length > 0
        ? await validateColumnsExist(
            adapter,
            tableName,
            colsToValidate,
            isCodeMode,
          )
        : [];
    const needsWildcardLookup = selectColumns.some((c) =>
      isWildcardColumn(c, tableCheck),
    );
    const cachedWildcardCols = needsWildcardLookup
      ? await fetchTableColumns(adapter, tableName, tableCheck)
      : undefined;
    let resolvedIdx = 0;
    let hasWildcard = false;
    const seenCols = new Set<string>();
    const projectedCols: string[] = [];
    const innerParts: string[] = [];

    for (const col of selectColumns) {
      if (isWildcardColumn(col, tableCheck)) {
        const expanded = appendTopNWildcardColumns(
          cachedWildcardCols,
          seenCols,
          projectedCols,
          innerParts,
        );
        if (!expanded && !hasWildcard) {
          hasWildcard = true;
          innerParts.push("*");
        }
        continue;
      }
      const resolvedCol =
        resolvedSelectCols[resolvedIdx++] ??
        extractBareColumnName(col, tableCheck.table, tableCheck.schema);
      const lowerCol = resolvedCol.toLowerCase();
      if (seenCols.has(lowerCol)) continue;
      seenCols.add(lowerCol);
      projectedCols.push(resolvedCol);
      const quotedCol = quoteSingleIdentifier(resolvedCol);
      innerParts.push(`${quotedCol} AS ${quotedCol}`);
    }
    return {
      innerColumnList: innerParts.join(", "),
      projectedCols,
      hasWildcard,
      hint: undefined,
    };
  }

  const cols = await fetchTableColumns(adapter, tableName, tableCheck);
  const filtered = filterLongContentColumns(cols, tableName, rawRankColName);
  return {
    innerColumnList: filtered.columnList,
    projectedCols: filtered.projectedCols,
    hasWildcard: filtered.hasWildcard,
    hint: filtered.hint,
  };
}

function buildTopNSql(
  table: string,
  innerColumnList: string,
  column: string,
  effectiveDirection: "asc" | "desc",
  n: number,
  whereSql: string,
  projectedCols: string[],
  hasWildcard: boolean,
): string {
  let innerSql = `SELECT ${innerColumnList} FROM ${table}`;
  if (whereSql !== "") {
    innerSql += ` WHERE ${whereSql}`;
  }
  innerSql += ` ORDER BY ${column} ${effectiveDirection.toUpperCase()} NULLS LAST LIMIT ${n}`;

  const uniqueProjectedCols = [...new Set(projectedCols)];
  if (!hasWildcard && uniqueProjectedCols.length > 0) {
    const outerSelect = uniqueProjectedCols
      .map((col) => {
        const qc = quoteSingleIdentifier(col);
        return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
      })
      .join(", ");
    return `SELECT ${outerSelect} FROM (${innerSql})`;
  }
  return innerSql;
}

async function executeTopNToolQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const resolved = await resolveTopNDistinctInputAndTarget(
    adapter,
    params,
    isCodeMode,
    {
      methodName: "statsTopN",
      limitKey: "n",
      directPreprocess: preprocessTopNDirectParams,
      extractDirectDotted: extractDirectTopNDottedContext,
      parseDirect: (raw) => TopNValidationSchema.parse(raw),
      codeModePreprocess: preprocessTopNCodeModeInput,
      parseCodeMode: (raw) => TopNCodeModeValidationSchema.parse(raw),
      reparsePostPreprocess: (overrides) => {
        TopNPostPreprocessSchema.parse(overrides);
      },
    },
  );
  const { input, tableName, columnName, tableCheck } = resolved;
  const effectiveDirection: "asc" | "desc" =
    resolved.recoveredOrderDirection ?? input.orderDirection;
  const rawRankColName = await validateColumnExists(
    adapter,
    tableName,
    columnName,
    isCodeMode,
  );
  const { innerColumnList, projectedCols, hasWildcard, hint } =
    await resolveTopNProjection(
      adapter,
      tableName,
      tableCheck,
      input.selectColumns,
      rawRankColName,
      isCodeMode,
    );

  const table = formatStatTable(tableName, tableCheck);
  const column = quoteSingleIdentifier(rawRankColName);
  const { whereSql, whereParams: queryParams } = await buildStatWhereClause(
    adapter,
    tableName,
    tableCheck.table,
    input,
    isCodeMode,
  );
  const sql = buildTopNSql(
    table,
    innerColumnList,
    column,
    effectiveDirection,
    input.n,
    whereSql,
    projectedCols,
    hasWildcard,
  );

  const result = await adapter.executeReadQuery(sql, queryParams);
  const rows = (result.rows ?? []).map((row) => {
    const newRow: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      newRow[k] = formatCellValue(v);
    }
    return newRow;
  });

  const response: Record<string, unknown> = {
    success: true,
    column: rawRankColName,
    direction: effectiveDirection,
    count: rows.length,
    rows,
  };
  if (hint !== undefined) response["hint"] = hint;
  return response;
}

async function handleTopNTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeTopNToolQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Top N values
 */
export function createTopNTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_top_n",
    description: "Get top N values from a column.",
    group: "stats",
    inputSchema: TopNSchema,
    outputSchema: StatsTopNOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Top N Values"),
    handler: (params: unknown, context: RequestContext) =>
      handleTopNTool(adapter, params, context),
  };
}
