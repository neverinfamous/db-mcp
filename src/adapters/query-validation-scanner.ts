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

/**
 * Single-pass slice-based scanner producing:
 * - `strippedCommentsOnly`: SQL with `--` and `/* * /` comments stripped
 * - `strippedStringsOnly`: comments stripped AND `'...'` literal contents stripped
 * - `strippedAll`: comments, literals, and quoted identifiers stripped (opening/closing quotes preserved)
 */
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

  const commentsOnlyChunks: string[] = [];
  const stringsOnlyChunks: string[] = [];
  const allChunks: string[] = [];
  let commentsCopyStart = 0;
  let stringsCopyStart = 0;
  let allCopyStart = 0;

  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i] ?? "";
    const next = sql[i + 1] ?? "";

    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const closeCh = ch === "[" ? "]" : ch;
      const isSingleQuote = closeCh === "'";
      flushSlice(commentsOnlyChunks, sql, commentsCopyStart, i);
      flushSlice(stringsOnlyChunks, sql, stringsCopyStart, i);
      flushSlice(allChunks, sql, allCopyStart, i);

      const j = findQuotedTokenEnd(sql, i, closeCh);
      const rawToken = sql.slice(i, j);
      commentsOnlyChunks.push(rawToken);
      if (isSingleQuote) {
        allChunks.push("'", j > i + 1 && sql[j - 1] === "'" ? "'" : "");
      } else {
        stringsOnlyChunks.push(rawToken);
        allChunks.push(ch, j > i + 1 && sql[j - 1] === closeCh ? closeCh : "");
      }
      commentsCopyStart = j;
      stringsCopyStart = j;
      allCopyStart = j;
      i = j;
      continue;
    }

    if (ch === "-" && next === "-") {
      flushSlice(commentsOnlyChunks, sql, commentsCopyStart, i);
      flushSlice(stringsOnlyChunks, sql, stringsCopyStart, i);
      flushSlice(allChunks, sql, allCopyStart, i);
      const nlIdx = sql.indexOf("\n", i + 2);
      if (nlIdx === -1) {
        commentsCopyStart = len;
        stringsCopyStart = len;
        allCopyStart = len;
        break;
      }
      // Preserve '\n' on next uncopied slice
      commentsCopyStart = nlIdx;
      stringsCopyStart = nlIdx;
      allCopyStart = nlIdx;
      i = nlIdx + 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      flushSlice(commentsOnlyChunks, sql, commentsCopyStart, i);
      flushSlice(stringsOnlyChunks, sql, stringsCopyStart, i);
      flushSlice(allChunks, sql, allCopyStart, i);
      const endIdx = sql.indexOf("*/", i + 2);
      if (endIdx === -1) {
        commentsCopyStart = len;
        stringsCopyStart = len;
        allCopyStart = len;
        break;
      }
      commentsOnlyChunks.push(" ");
      stringsOnlyChunks.push(" ");
      allChunks.push(" ");
      commentsCopyStart = endIdx + 2;
      stringsCopyStart = endIdx + 2;
      allCopyStart = endIdx + 2;
      i = endIdx + 2;
      continue;
    }

    i++;
  }

  flushSlice(commentsOnlyChunks, sql, commentsCopyStart, len);
  flushSlice(stringsOnlyChunks, sql, stringsCopyStart, len);
  flushSlice(allChunks, sql, allCopyStart, len);

  return {
    strippedCommentsOnly: commentsOnlyChunks.join(""),
    strippedStringsOnly: stringsOnlyChunks.join(""),
    strippedAll: allChunks.join(""),
  };
}
