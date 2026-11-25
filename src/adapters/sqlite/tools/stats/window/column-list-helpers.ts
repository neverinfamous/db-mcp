/**
 * Column Selection & Auto-Filtering Helpers for Window Tools
 */

import { validateColumnExists, extractBareColumnName } from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { ROWID_ALIASES } from "./helpers.js";

const TEXT_TYPES = new Set([
  "text",
  "blob",
  "clob",
  "varchar",
  "nvarchar",
  "char",
  "json",
  "jsonb",
]);

const LONG_CONTENT_PATTERNS = [
  "description",
  "body",
  "bio",
  "content",
  "notes",
  "summary",
  "comment",
  "details",
  "html",
  "markdown",
  "text",
  "message",
  "payload",
  "raw",
  "data",
  "log",
  "blob",
  "doc",
  "json",
  "jsonb",
  "embedding",
  "vector",
  "metadata",
];

interface WindowColAccumState {
  sanitizedCols: string[];
  projected: string[];
  seenCols: Set<string>;
  hasWildcard: boolean;
}

function addProjectedCol(state: WindowColAccumState, colName: string): void {
  const lower = colName.toLowerCase();
  if (!state.seenCols.has(lower)) {
    state.seenCols.add(lower);
    state.projected.push(colName);
  }
}

async function stepSelectWindowCols(
  adapter: SqliteAdapter,
  table: string,
  selectColumns: readonly string[],
  index: number,
  state: WindowColAccumState,
  resolvedTableName?: string,
  resolvedSchema?: string,
  allowSwappedSchema = false,
): Promise<void> {
  const col = selectColumns[index];
  if (col === undefined) return;
  const trimmed = col.trim();
  const isWildcard =
    trimmed === "*" ||
    (!/["'`\]]\s*$/.test(trimmed) &&
      resolvedTableName !== undefined &&
      extractBareColumnName(trimmed, resolvedTableName, resolvedSchema) ===
        "*");
  if (isWildcard) {
    if (!state.hasWildcard) {
      state.hasWildcard = true;
      state.sanitizedCols.push("*");
    }
    return stepSelectWindowCols(
      adapter,
      table,
      selectColumns,
      index + 1,
      state,
      resolvedTableName,
      resolvedSchema,
      allowSwappedSchema,
    );
  }

  if (resolvedTableName !== undefined) {
    const resolvedCol = await validateColumnExists(
      adapter,
      table,
      trimmed,
      allowSwappedSchema,
    );
    const lowerCol = resolvedCol.toLowerCase();
    if (!state.seenCols.has(lowerCol)) {
      addProjectedCol(state, resolvedCol);
      state.sanitizedCols.push(
        ROWID_ALIASES.has(lowerCol)
          ? `${quoteSingleIdentifier(resolvedCol)} AS ${quoteSingleIdentifier(resolvedCol)}`
          : quoteSingleIdentifier(resolvedCol),
      );
    }
  } else if (/^["`[].*["`\]]$/.test(trimmed)) {
    const unquoted = unquoteIdentifier(trimmed);
    const lowerCol = unquoted.toLowerCase();
    if (!state.seenCols.has(lowerCol)) {
      addProjectedCol(state, unquoted);
      state.sanitizedCols.push(quoteSingleIdentifier(unquoted));
    }
  } else {
    const lowerCol = trimmed.toLowerCase();
    if (!state.seenCols.has(lowerCol)) {
      addProjectedCol(state, trimmed);
      state.sanitizedCols.push(quoteIdentifier(trimmed));
    }
  }

  return stepSelectWindowCols(
    adapter,
    table,
    selectColumns,
    index + 1,
    state,
    resolvedTableName,
    resolvedSchema,
    allowSwappedSchema,
  );
}

async function resolveExplicitWindowColumns(
  adapter: SqliteAdapter,
  table: string,
  describeTarget: string,
  selectColumns: string[],
  resolvedTableName?: string,
  resolvedSchema?: string,
  allowSwappedSchema = false,
): Promise<{ columnList: string; projectedColumns?: string[] }> {
  const state: WindowColAccumState = {
    sanitizedCols: [],
    projected: [],
    seenCols: new Set<string>(),
    hasWildcard: false,
  };
  await stepSelectWindowCols(
    adapter,
    table,
    selectColumns,
    0,
    state,
    resolvedTableName,
    resolvedSchema,
    allowSwappedSchema,
  );
  if (state.hasWildcard && resolvedTableName !== undefined) {
    const tableInfo = await adapter.describeTable(describeTarget);
    for (const c of tableInfo.columns ?? []) {
      if (c.name !== "") addProjectedCol(state, c.name);
    }
  }
  return {
    columnList: state.sanitizedCols.join(", "),
    ...(state.projected.length > 0 ? { projectedColumns: state.projected } : {}),
  };
}

async function resolveAutoFilteredWindowColumns(
  adapter: SqliteAdapter,
  table: string,
  describeTarget: string,
  resolvedTableName?: string,
  rankCol?: string,
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  const tableInfo = await adapter.describeTable(describeTarget);
  const cols = tableInfo.columns ?? [];
  const excluded: string[] = [];
  const included: string[] = [];

  const unquotedRankCol = rankCol
    ? unquoteIdentifier(rankCol).toLowerCase()
    : undefined;
  const normalizedRankCol = rankCol
    ? unquoteIdentifier(
        resolvedTableName !== undefined
          ? `${quoteSingleIdentifier(resolvedTableName)}.${quoteSingleIdentifier(unquoteIdentifier(rankCol))}`
          : rankCol,
      ).toLowerCase()
    : undefined;

  for (const c of cols) {
    const typeLower = (c.type ?? "").toLowerCase();
    const nameLower = c.name.toLowerCase();
    const isText = [...TEXT_TYPES].some(
      (t) => typeLower === t || typeLower.startsWith(t),
    );
    const isRankCol =
      (unquotedRankCol !== undefined && nameLower === unquotedRankCol) ||
      (normalizedRankCol !== undefined && nameLower === normalizedRankCol);
    const isLongContent =
      LONG_CONTENT_PATTERNS.some(
        (p) =>
          nameLower === p ||
          nameLower.endsWith(`_${p}`) ||
          nameLower.startsWith(`${p}_`),
      ) ||
      typeLower === "blob" ||
      typeLower === "clob";

    if (isText && !isRankCol && isLongContent) {
      excluded.push(c.name);
    } else {
      included.push(c.name);
    }
  }

  if (included.length > 10) {
    throw new ValidationError(
      `Table '${table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
      "VALIDATION_ERROR",
    );
  }

  let columnList: string;
  let hint: string | undefined;
  if (excluded.length > 0) {
    if (included.length === 0) {
      throw new ValidationError(
        `All columns in table '${table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
        "VALIDATION_ERROR",
      );
    }
    columnList = included.map((col) => quoteSingleIdentifier(col)).join(", ");
    hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
  } else {
    columnList = "*";
  }
  return {
    columnList,
    ...(hint ? { hint } : {}),
    ...(included.length > 0 ? { projectedColumns: included } : {}),
  };
}

export async function getWindowColumnList(
  adapter: SqliteAdapter,
  table: string,
  selectColumns?: string[],
  resolvedTableName?: string,
  rankCol?: string,
  resolvedSchema?: string,
  allowSwappedSchema = false,
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  const describeTarget =
    resolvedTableName !== undefined
      ? resolvedSchema
        ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(resolvedTableName)}`
        : quoteSingleIdentifier(resolvedTableName)
      : table;

  if (selectColumns && selectColumns.length > 0) {
    return resolveExplicitWindowColumns(
      adapter,
      table,
      describeTarget,
      selectColumns,
      resolvedTableName,
      resolvedSchema,
      allowSwappedSchema,
    );
  }
  return resolveAutoFilteredWindowColumns(
    adapter,
    table,
    describeTarget,
    resolvedTableName,
    rankCol,
  );
}
