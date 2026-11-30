import type { WhereCondition } from "../../../../utils/where-clause.js";
import {
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  buildRegexSelectSql,
  buildRegexWhereClause,
  formatTextColumnValueExpr,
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
  TimeoutError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import vm from "node:vm";
import {
  RegexMatchOutputSchema,
  RegexExtractSchema,
  RegexMatchSchema,
} from "../../schemas/text.js";
import {
  parseRegexExtractInput,
  parseRegexMatchInput,
  resolveRegexTarget,
} from "./regex-target.js";
import {
  resolveEffectiveRegexFlags,
  buildRegexVmCode,
  translateRegexVmError,
} from "./regex-vm-helpers.js";

export { createTextSplitTool } from "./split.js";

export function executeRegexSafely(
  pattern: string,
  values: (string | null)[],
  operation: "match" | "extract",
  groupIndex = 0,
  matchLimit = 100,
  flags = "",
  invertMatch = false,
  timeoutMs = 1000,
): (boolean | string | null | undefined)[] {
  const effectiveFlags = resolveEffectiveRegexFlags(pattern, flags);
  const results: (boolean | string | null | undefined)[] = [];
  const context = vm.createContext({
    pattern,
    flags: effectiveFlags,
    values,
    groupIndex,
    matchLimit,
    invertMatch,
    results,
  });

  const code = buildRegexVmCode(operation);
  try {
    vm.runInContext(code, context, { timeout: timeoutMs });
    return results;
  } catch (err: unknown) {
    translateRegexVmError(err, pattern, groupIndex, timeoutMs);
  }
}

interface RegexChunkInput {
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
}

interface RegexChunkQueryConfig {
  sql: string;
  queryParams: unknown[];
  colName: string;
  regexColAlias: string;
  existingColumns: ReadonlySet<string>;
  input: RegexChunkInput;
  operation: "extract" | "match";
}

interface RegexChunkState {
  matches: Record<string, unknown>[];
  matchesFound: number;
  targetOffset: number;
  totalMatchesNeeded: number;
  deadlineMs: number;
}

function cleanMatchedRegexRow(
  row: Record<string, unknown>,
  evalItem: boolean | string | null | undefined,
  colName: string,
  regexColAlias: string,
  existingColumns: ReadonlySet<string>,
  operation: "extract" | "match",
): Record<string, unknown> {
  const cleanRow = { ...row };
  if (cleanRow[regexColAlias] !== undefined) {
    const colKey =
      Object.keys(cleanRow).find(
        (k) =>
          k !== regexColAlias && k.toLowerCase() === colName.toLowerCase(),
      ) ?? colName;
    const isScalarOrBlob =
      typeof cleanRow[colKey] === "number" ||
      cleanRow[colKey] instanceof Uint8Array ||
      (typeof Buffer !== "undefined" && Buffer.isBuffer(cleanRow[colKey]));
    const shouldOverwrite =
      (typeof cleanRow[regexColAlias] === "string" && isScalarOrBlob) ||
      (cleanRow[colKey] === undefined && colKey.toLowerCase() !== "rowid");
    if (shouldOverwrite) {
      cleanRow[colKey] = cleanRow[regexColAlias];
    }
    Reflect.deleteProperty(cleanRow, regexColAlias);
  }

  if (cleanRow["__mcp_internal_rowid_99__"] !== undefined) {
    cleanRow["rowid"] ??= cleanRow["__mcp_internal_rowid_99__"];
    delete cleanRow["__mcp_internal_rowid_99__"];
  } else if (
    !existingColumns.has("__mcp_rowid__") &&
    cleanRow["__mcp_rowid__"] !== undefined
  ) {
    cleanRow["rowid"] ??= cleanRow["__mcp_rowid__"];
    delete cleanRow["__mcp_rowid__"];
  }
  sanitizeCleanRow(cleanRow);
  return operation === "extract"
    ? { ...cleanRow, extracted: evalItem }
    : cleanRow;
}

const REGEX_CHUNK_SIZE = 10000;

async function fetchNextRegexChunk(
  adapter: SqliteAdapter,
  cfg: RegexChunkQueryConfig,
  state: RegexChunkState,
  currentSqlOffset: number,
): Promise<void> {
  if (state.matchesFound >= state.totalMatchesNeeded) {
    return;
  }
  const remainingBudgetMs = state.deadlineMs - Date.now();
  if (remainingBudgetMs <= 0) {
    throw new TimeoutError(
      "Regex operation exceeded 5000ms cumulative time budget",
      "REGEX_TIMEOUT",
    );
  }
  const chunkSql =
    cfg.sql +
    ` LIMIT ${String(REGEX_CHUNK_SIZE)} OFFSET ${String(currentSqlOffset)}`;
  const result = await adapter.executeReadQuery(chunkSql, cfg.queryParams);
  const rawRows = result.rows ?? [];
  if (rawRows.length === 0) {
    return;
  }

  const values = extractCellStringValues(
    rawRows,
    cfg.colName,
    cfg.regexColAlias,
  );
  const remainingNeeded = state.totalMatchesNeeded - state.matchesFound;
  const evalResults = executeRegexSafely(
    cfg.input.pattern,
    values,
    cfg.operation,
    cfg.input.groupIndex ?? 0,
    remainingNeeded,
    cfg.input.flags ?? "",
    cfg.input.invertMatch ?? false,
    Math.min(1000, Math.max(10, state.deadlineMs - Date.now())),
  );

  for (let i = 0; i < rawRows.length; i++) {
    if (state.matchesFound >= state.totalMatchesNeeded) break;
    const evalItem = evalResults[i];
    const row = rawRows[i];
    const isHit =
      cfg.operation === "extract" ? evalItem !== undefined : Boolean(evalItem);
    if (!isHit || !row) continue;

    state.matchesFound++;
    if (state.matchesFound > state.targetOffset) {
      state.matches.push(
        cleanMatchedRegexRow(
          row,
          evalItem,
          cfg.colName,
          cfg.regexColAlias,
          cfg.existingColumns,
          cfg.operation,
        ),
      );
    }
  }

  if (rawRows.length < REGEX_CHUNK_SIZE) {
    return;
  }
  return fetchNextRegexChunk(
    adapter,
    cfg,
    state,
    currentSqlOffset + REGEX_CHUNK_SIZE,
  );
}

async function prepareRegexChunkConfig(
  adapter: SqliteAdapter,
  input: RegexChunkInput,
  operation: "extract" | "match",
  rawParams: unknown,
  isCodeMode: boolean,
): Promise<RegexChunkQueryConfig> {
  const queryParams: unknown[] = [];
  const resolved = await resolveRegexTarget(
    adapter,
    rawParams,
    input,
    isCodeMode,
  );
  input.table = resolved.table;
  input.column = resolved.column;
  const { tableCheck, resolvedCol } = resolved;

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
  const selectCols = input.includeRowData
    ? `*, ${formatTextColumnValueExpr(quotedCol, regexColAlias)}`
    : formatTextColumnValueExpr(quotedCol, quotedCol);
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

  return {
    sql,
    queryParams,
    colName,
    regexColAlias,
    existingColumns,
    input,
    operation,
  };
}

async function runChunkedRegexOperation(
  adapter: SqliteAdapter,
  input: RegexChunkInput,
  operation: "extract" | "match",
  rawParams: unknown,
  isCodeMode: boolean,
): Promise<{
  success: true;
  rowCount: number;
  matches: Record<string, unknown>[];
}> {
  const chunkConfig = await prepareRegexChunkConfig(
    adapter,
    input,
    operation,
    rawParams,
    isCodeMode,
  );

  const targetLimit = input.limit ?? 100;
  const targetOffset = input.offset ?? 0;
  const state: RegexChunkState = {
    matches: [],
    matchesFound: 0,
    targetOffset,
    totalMatchesNeeded: targetOffset + targetLimit,
    deadlineMs: Date.now() + 5_000,
  };

  await fetchNextRegexChunk(adapter, chunkConfig, state, 0);

  return {
    success: true,
    rowCount: state.matches.length,
    matches: state.matches,
  };
}

async function handleRegexTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
  operation: "extract" | "match",
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input =
      operation === "extract"
        ? parseRegexExtractInput(params, isCodeMode)
        : parseRegexMatchInput(params, isCodeMode);
    return await runChunkedRegexOperation(
      adapter,
      input,
      operation,
      params,
      isCodeMode,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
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
    handler: (params: unknown, context: RequestContext) =>
      handleRegexTool(adapter, params, context, "extract"),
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
    handler: (params: unknown, context: RequestContext) =>
      handleRegexTool(adapter, params, context, "match"),
  };
}
