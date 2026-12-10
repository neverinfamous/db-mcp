/**
 * Shared slice-based SQL scanner and adapter DDL/tool-filtering helpers.
 */

import type { AdapterCapabilities, ToolDefinition } from "../types/index.js";
import { stripSqlComments } from "./sqlite-helpers.js";

export interface ScannedSqlStrings {
  strippedCommentsOnly: string;
  strippedStringsOnly: string;
  strippedAll: string;
}

const DDL_NAME_REGEX =
  /(?:table|view|index)(?:\s+IF\s+(?:NOT\s+)?EXISTS)?\s+((?:"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[a-zA-Z0-9_]+)(?:\s*\.\s*(?:"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[a-zA-Z0-9_]+))?)/i;

const SPATIALITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "sqlite_spatialite_load",
  "sqlite_spatialite_create_table",
  "sqlite_spatialite_query",
  "sqlite_spatialite_analyze",
  "sqlite_spatialite_index",
  "sqlite_spatialite_transform",
  "sqlite_spatialite_import",
]);

/**
 * Extract target table/view/index name from single-object DDL statements.
 * Returns `null` for `ALTER ... RENAME` or multi-object DDL where full cache clear is safer.
 */
export function extractDdlTargetTable(sql: string): string | null {
  const cleanSql = stripSqlComments(sql);
  if (/\bRENAME\b/i.test(cleanSql)) {
    return null;
  }
  const match = DDL_NAME_REGEX.exec(cleanSql);
  return match?.[1] ?? null;
}

/** Filter adapter tool definitions according to declared capabilities. */
export function filterAdapterToolsByCapabilities(
  allTools: ToolDefinition[],
  capabilities: AdapterCapabilities,
): ToolDefinition[] {
  return allTools.filter((tool) => {
    if (!capabilities.transactions && tool.group === "transactions") {
      return false;
    }
    if (!capabilities.vector && tool.group === "vector") {
      return false;
    }
    if (!capabilities.geospatial && SPATIALITE_TOOL_NAMES.has(tool.name)) {
      return false;
    }
    if (!capabilities.fullTextSearch && tool.name.startsWith("sqlite_fts_")) {
      return false;
    }
    return true;
  });
}

function flushSlice(
  chunks: string[],
  sql: string,
  start: number,
  end: number,
): void {
  if (end > start) {
    chunks.push(sql.slice(start, end));
  }
}

function findQuotedTokenEnd(sql: string, start: number, closeCh: string): number {
  const len = sql.length;
  let j = start + 1;
  while (j < len) {
    if (sql[j] !== closeCh) {
      j++;
      continue;
    }
    if (closeCh !== "]" && sql[j + 1] === closeCh) {
      j += 2;
      continue;
    }
    return j + 1;
  }
  return len;
}

interface SqlScanBuffers {
  commentsOnlyChunks: string[];
  stringsOnlyChunks: string[];
  allChunks: string[];
  copyStart: number;
}

function flushAllScanSlices(buf: SqlScanBuffers, sql: string, end: number): void {
  flushSlice(buf.commentsOnlyChunks, sql, buf.copyStart, end);
  flushSlice(buf.stringsOnlyChunks, sql, buf.copyStart, end);
  flushSlice(buf.allChunks, sql, buf.copyStart, end);
}

function consumeQuotedSqlToken(
  buf: SqlScanBuffers,
  sql: string,
  start: number,
  ch: string,
): number {
  const closeCh = ch === "[" ? "]" : ch;
  const isSingleQuote = closeCh === "'";
  flushAllScanSlices(buf, sql, start);

  const j = findQuotedTokenEnd(sql, start, closeCh);
  const rawToken = sql.slice(start, j);
  buf.commentsOnlyChunks.push(rawToken);
  if (isSingleQuote) {
    buf.allChunks.push("'", j > start + 1 && sql[j - 1] === "'" ? "'" : "");
  } else {
    buf.stringsOnlyChunks.push(rawToken);
    buf.allChunks.push(ch, j > start + 1 && sql[j - 1] === closeCh ? closeCh : "");
  }
  buf.copyStart = j;
  return j;
}

/**
 * Single-pass slice-based scanner producing:
 * - `strippedCommentsOnly`: SQL with `--` and `/* * /` comments stripped
 * - `strippedStringsOnly`: comments stripped AND `'...'` literal contents stripped
 * - `strippedAll`: comments, literals, and quoted identifiers stripped (opening/closing quotes preserved)
 */
export function scanSqlCommentsAndLiterals(sql: string): ScannedSqlStrings {
  if (
    !sql.includes("'") &&
    !sql.includes('"') &&
    !sql.includes("`") &&
    !sql.includes("[") &&
    !sql.includes("--") &&
    !sql.includes("/*")
  ) {
    return {
      strippedCommentsOnly: sql,
      strippedStringsOnly: sql,
      strippedAll: sql,
    };
  }

  const buf: SqlScanBuffers = {
    commentsOnlyChunks: [],
    stringsOnlyChunks: [],
    allChunks: [],
    copyStart: 0,
  };
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i] ?? "";
    const next = sql[i + 1] ?? "";

    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      i = consumeQuotedSqlToken(buf, sql, i, ch);
      continue;
    }

    if (ch === "-" && next === "-") {
      flushAllScanSlices(buf, sql, i);
      const nlIdx = sql.indexOf("\n", i + 2);
      if (nlIdx === -1) {
        buf.copyStart = len;
        break;
      }
      // Preserve '\n' on next uncopied slice
      buf.copyStart = nlIdx;
      i = nlIdx + 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      flushAllScanSlices(buf, sql, i);
      const endIdx = sql.indexOf("*/", i + 2);
      if (endIdx === -1) {
        buf.copyStart = len;
        break;
      }
      buf.commentsOnlyChunks.push(" ");
      buf.stringsOnlyChunks.push(" ");
      buf.allChunks.push(" ");
      buf.copyStart = endIdx + 2;
      i = endIdx + 2;
      continue;
    }

    i++;
  }

  flushAllScanSlices(buf, sql, len);
  return {
    strippedCommentsOnly: buf.commentsOnlyChunks.join(""),
    strippedStringsOnly: buf.stringsOnlyChunks.join(""),
    strippedAll: buf.allChunks.join(""),
  };
}
