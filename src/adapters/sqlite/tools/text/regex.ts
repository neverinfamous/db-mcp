/**
 * Regex and Split Tools
 *
 * Pattern matching: regex-extract, regex-match, text-split.
 */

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
import { isMissingRowidError } from "./helpers-sql.js";
import { runAsyncChunkLoop, setSafeOwnProp } from "../../../sqlite-helpers.js";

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
  createRegexVmSession,
  executeRegexSafely,
  type RegexVmSession,
} from "./regex-vm-helpers.js";

export { createTextSplitTool } from "./split.js";
export { executeRegexSafely };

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
  hasWhere: boolean;
  rowidCol: string | null;
  rowidAlias: string;
  vmSession: RegexVmSession;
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
  const stripInternalRowid =
    row["__mcp_internal_rowid_99__"] !== undefined;
  const stripAliasRowid =
    !stripInternalRowid &&
    !existingColumns.has("__mcp_rowid__") &&
    row["__mcp_rowid__"] !== undefined;
  const cleanRow: Record<string, unknown> = {};
  for (const k in row) {
    if (!Object.hasOwn(row, k)) continue;
    if (
      k === regexColAlias ||
      (stripInternalRowid && k === "__mcp_internal_rowid_99__") ||
      (stripAliasRowid && k === "__mcp_rowid__")
    ) {
      continue;
    }
    setSafeOwnProp(cleanRow, k, row[k]);
  }
  if (row[regexColAlias] !== undefined) {
    let colKey = colName;
    for (const k in cleanRow) {
      if (Object.hasOwn(cleanRow, k) && k.toLowerCase() === colName.toLowerCase()) {
        colKey = k;
        break;
      }
    }
    const isScalarOrBlob =
      typeof cleanRow[colKey] === "number" ||
      cleanRow[colKey] instanceof Uint8Array ||
      (typeof Buffer !== "undefined" && Buffer.isBuffer(cleanRow[colKey]));
    const shouldOverwrite =
      (typeof row[regexColAlias] === "string" && isScalarOrBlob) ||
      (cleanRow[colKey] === undefined && colKey.toLowerCase() !== "rowid");
    if (shouldOverwrite) {
      setSafeOwnProp(cleanRow, colKey, row[regexColAlias]);
    }
  }
  if (stripInternalRowid) {
    cleanRow["rowid"] ??= row["__mcp_internal_rowid_99__"];
  } else if (stripAliasRowid) {
    cleanRow["rowid"] ??= row["__mcp_rowid__"];
  }
  sanitizeCleanRow(cleanRow);
  return operation === "extract"
    ? { ...cleanRow, extracted: evalItem }
    : cleanRow;
}

const REGEX_CHUNK_SIZE = 10000;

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

  const vmSession = createRegexVmSession(
    input.pattern,
    operation,
    input.groupIndex ?? 0,
    input.flags ?? "",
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
  let hasWhere = false;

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
      hasWhere = true;
    }
  }

  const rowidCol =
    (["rowid", "_rowid_", "oid"] as const).find(
      (a) => !existingColumns.has(a) && sql.includes(`typeof(${a})`),
    ) ?? null;
  const rowidAlias = existingColumns.has("__mcp_rowid__")
    ? "__mcp_internal_rowid_99__"
    : "__mcp_rowid__";

  return {
    sql,
    queryParams,
    colName,
    regexColAlias,
    existingColumns,
    input,
    operation,
    hasWhere,
    rowidCol,
    rowidAlias,
    vmSession,
  };
}

interface RegexChunkCursor {
  useKeyset: boolean;
  lastRowid: number | undefined;
  currentSqlOffset: number;
}

function collectMatchedRegexRows(
  cfg: RegexChunkQueryConfig,
  state: RegexChunkState,
  rawRows: Record<string, unknown>[],
): void {
  const values = extractCellStringValues(
    rawRows,
    cfg.colName,
    cfg.regexColAlias,
  );
  const remainingNeeded = state.totalMatchesNeeded - state.matchesFound;
  const evalResults = cfg.vmSession.evaluateChunk(
    values,
    remainingNeeded,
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
}

async function executeNextRegexChunk(
  adapter: SqliteAdapter,
  cfg: RegexChunkQueryConfig,
  state: RegexChunkState,
  cursor: RegexChunkCursor,
): Promise<void> {
  await runAsyncChunkLoop(async (): Promise<boolean> => {
    if (state.matchesFound >= state.totalMatchesNeeded) {
      return false;
    }
    if (state.deadlineMs - Date.now() <= 0) {
      throw new TimeoutError(
        "Regex operation exceeded 5000ms cumulative time budget",
        "REGEX_TIMEOUT",
      );
    }

    let chunkSql: string;
    let chunkParams: unknown[];
    if (cursor.useKeyset && cfg.rowidCol !== null) {
      if (cursor.lastRowid !== undefined) {
        const connector = cfg.hasWhere ? " AND" : " WHERE";
        chunkSql = `${cfg.sql}${connector} ${cfg.rowidCol} > ? ORDER BY ${cfg.rowidCol} ASC LIMIT ${String(REGEX_CHUNK_SIZE)}`;
        chunkParams = [...cfg.queryParams, cursor.lastRowid];
      } else {
        chunkSql = `${cfg.sql} ORDER BY ${cfg.rowidCol} ASC LIMIT ${String(REGEX_CHUNK_SIZE)}`;
        chunkParams = cfg.queryParams;
      }
    } else {
      chunkSql = `${cfg.sql} LIMIT ${String(REGEX_CHUNK_SIZE)} OFFSET ${String(cursor.currentSqlOffset)}`;
      chunkParams = cfg.queryParams;
    }

    let rawRows: Record<string, unknown>[];
    try {
      const result = await adapter.executeReadQuery(chunkSql, chunkParams);
      rawRows = result.rows ?? [];
    } catch (err: unknown) {
      if (
        cursor.useKeyset &&
        cursor.lastRowid === undefined &&
        cfg.rowidCol !== null &&
        isMissingRowidError(err, cfg.rowidCol)
      ) {
        cursor.useKeyset = false;
        return true;
      }
      throw err;
    }

    if (rawRows.length === 0) {
      return false;
    }

    const lastRow = rawRows[rawRows.length - 1];
    const nextRowidVal = lastRow?.[cfg.rowidAlias];
    collectMatchedRegexRows(cfg, state, rawRows);

    if (rawRows.length < REGEX_CHUNK_SIZE) {
      return false;
    }
    cursor.currentSqlOffset += rawRows.length;
    if (
      cursor.useKeyset &&
      typeof nextRowidVal === "number" &&
      Number.isSafeInteger(nextRowidVal)
    ) {
      cursor.lastRowid = nextRowidVal;
    } else {
      cursor.useKeyset = false;
    }
    return true;
  });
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
  const cfg = await prepareRegexChunkConfig(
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

  await executeNextRegexChunk(adapter, cfg, state, {
    useKeyset: cfg.rowidCol !== null,
    lastRowid: undefined,
    currentSqlOffset: 0,
  });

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

function buildRegexToolDef(
  adapter: SqliteAdapter,
  name: string,
  description: string,
  title: string,
  inputSchema: typeof RegexExtractSchema | typeof RegexMatchSchema,
  operation: "extract" | "match",
): ToolDefinition {
  return {
    name,
    description,
    group: "text",
    inputSchema,
    outputSchema: RegexMatchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly(title),
    handler: (params: unknown, context: RequestContext) =>
      handleRegexTool(adapter, params, context, operation),
  };
}

/**
 * Extract text using regex pattern
 * Note: SQLite doesn't have native regex, we do this in JS
 */
export function createRegexExtractTool(adapter: SqliteAdapter): ToolDefinition {
  return buildRegexToolDef(
    adapter,
    "sqlite_regex_extract",
    "Extract text matching a regex pattern. Processed in JavaScript after fetching data.",
    "Regex Extract",
    RegexExtractSchema,
    "extract",
  );
}

/**
 * Match rows using regex pattern
 */
export function createRegexMatchTool(adapter: SqliteAdapter): ToolDefinition {
  return buildRegexToolDef(
    adapter,
    "sqlite_regex_match",
    "Find rows where column matches a regex pattern. Processed in JavaScript.",
    "Regex Match",
    RegexMatchSchema,
    "match",
  );
}
