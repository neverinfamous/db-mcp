/**
 * Linear O(N) Migration SQL Lexical Scanner & Virtual Table Validator
 *
 * Replaces multi-pass unanchored regex scanning over up to 1MB migration SQL
 * strings to prevent O(N^2) backtracking on unclosed delimiters.
 */

import { ValidationError } from "../../../../utils/errors/classes.js";
import {
  UNSAFE_FUNCTIONS,
  UNSAFE_PREFIX_PATTERN,
} from "../../../query-validation-constants.js";

const CREATE_VTABLE_KW_RE = /\bCREATE\s+VIRTUAL\s+TABLE\b/gi;

interface ScanBuffer {
  sql: string;
  blockedTable: string;
  blockedUpper: string;
  cleanParts: string[];
  vtableParts: string[];
  quotedRanges: [number, number][];
  quotedEndByStart: Map<number, number>;
  i: number;
  rawStart: number;
  vtableLen: number;
  noCloseSingle: boolean;
  noCloseDouble: boolean;
  noCloseBacktick: boolean;
  noCloseBracket: boolean;
}

function findClosingDelimiter(
  sql: string,
  startIdx: number,
  delim: string,
  allowDoubledEscape: boolean,
): number {
  let j = startIdx;
  while (j < sql.length) {
    const idx = sql.indexOf(delim, j);
    if (idx === -1) return -1;
    if (allowDoubledEscape && sql[idx + 1] === delim) {
      j = idx + 2;
      continue;
    }
    return idx;
  }
  return -1;
}

function isFollowedByCallParen(sql: string, startIdx: number): boolean {
  let i = startIdx;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2);
      i = nl === -1 ? sql.length : nl + 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) return false;
      i = end + 2;
      continue;
    }
    return ch === "(";
  }
  return false;
}

function unquoteVtableModule(token: string): string {
  if (token.startsWith('"') && token.endsWith('"')) {
    return token.slice(1, -1).replace(/""/g, '"').trim().toLowerCase();
  }
  if (token.startsWith("`") && token.endsWith("`")) {
    return token.slice(1, -1).replace(/``/g, "`").trim().toLowerCase();
  }
  if (token.startsWith("[") && token.endsWith("]")) {
    return token.slice(1, -1).trim().toLowerCase();
  }
  return token.trim().toLowerCase();
}

function assertValidQuotedIdentifier(
  token: string,
  fullSql: string,
  endOffset: number,
  blockedTable: string,
  blockedUpper: string,
): void {
  const identifier = token
    .slice(1, -1)
    .replace(/""/g, '"')
    .replace(/``/g, "`")
    .trim()
    .toUpperCase();
  if (identifier === blockedUpper) {
    throw new ValidationError(
      `Migration validation failed: migration SQL cannot reference the tracking table '${blockedTable}'`,
    );
  }
  const isBlockedFnCall =
    (UNSAFE_FUNCTIONS.has(identifier) || UNSAFE_PREFIX_PATTERN.test(identifier)) &&
    isFollowedByCallParen(fullSql, endOffset);
  if (identifier === "LOAD_EXTENSION" || isBlockedFnCall) {
    throw new ValidationError(
      `Migration validation failed: unauthorized command or function call (transaction control and pragmas are not allowed inside migrations)`,
    );
  }
}

function skipWs(sql: string, pos: number): number {
  let i = pos;
  while (i < sql.length) {
    const c = sql.charCodeAt(i);
    if (c === 32 || c === 9 || c === 13 || c === 10 || c === 11 || c === 12) {
      i++;
    } else {
      break;
    }
  }
  return i;
}

function isIdentCharCode(c: number): boolean {
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36
  );
}

function readIdentOrQuoted(
  sql: string,
  pos: number,
  quotedEndByStart: Map<number, number>,
): { token: string; nextPos: number } | null {
  const qEnd = quotedEndByStart.get(pos);
  if (qEnd !== undefined) {
    return { token: sql.slice(pos, qEnd), nextPos: qEnd };
  }
  const first = sql.charCodeAt(pos);
  const isBareStart =
    (first >= 65 && first <= 90) ||
    (first >= 97 && first <= 122) ||
    first === 95;
  if (!isBareStart) return null;
  let end = pos + 1;
  while (end < sql.length && isIdentCharCode(sql.charCodeAt(end))) {
    end++;
  }
  return { token: sql.slice(pos, end), nextPos: end };
}

function readWordCi(sql: string, pos: number, expectedUpper: string): number {
  const end = pos + expectedUpper.length;
  if (end > sql.length) return -1;
  if (sql.slice(pos, end).toUpperCase() !== expectedUpper) return -1;
  if (end < sql.length && isIdentCharCode(sql.charCodeAt(end))) return -1;
  return end;
}

function extractVtableModuleToken(
  vtableCheckSql: string,
  afterCreateVtablePos: number,
  quotedEndByStart: Map<number, number>,
): string | null {
  let pos = skipWs(vtableCheckSql, afterCreateVtablePos);
  const ifEnd = readWordCi(vtableCheckSql, pos, "IF");
  if (ifEnd !== -1) {
    const notEnd = readWordCi(vtableCheckSql, skipWs(vtableCheckSql, ifEnd), "NOT");
    if (notEnd === -1) return null;
    const existsEnd = readWordCi(vtableCheckSql, skipWs(vtableCheckSql, notEnd), "EXISTS");
    if (existsEnd === -1) return null;
    pos = skipWs(vtableCheckSql, existsEnd);
  }

  const firstObj = readIdentOrQuoted(vtableCheckSql, pos, quotedEndByStart);
  if (firstObj === null) return null;
  pos = skipWs(vtableCheckSql, firstObj.nextPos);

  if (vtableCheckSql[pos] === ".") {
    const tableObj = readIdentOrQuoted(vtableCheckSql, skipWs(vtableCheckSql, pos + 1), quotedEndByStart);
    if (tableObj === null) return null;
    pos = skipWs(vtableCheckSql, tableObj.nextPos);
  }

  const usingEnd = readWordCi(vtableCheckSql, pos, "USING");
  if (usingEnd === -1) return null;
  const mod = readIdentOrQuoted(vtableCheckSql, skipWs(vtableCheckSql, usingEnd), quotedEndByStart);
  return mod !== null ? mod.token : null;
}

function assertVtableModulesLinear(
  vtableCheckSql: string,
  quotedRanges: [number, number][],
  quotedEndByStart: Map<number, number>,
  allowedVtableModules: ReadonlySet<string>,
): void {
  CREATE_VTABLE_KW_RE.lastIndex = 0;
  let rangeCursor = 0;
  let match: RegExpExecArray | null;
  while ((match = CREATE_VTABLE_KW_RE.exec(vtableCheckSql)) !== null) {
    while (
      rangeCursor < quotedRanges.length &&
      (quotedRanges[rangeCursor]?.[1] ?? 0) <= match.index
    ) {
      rangeCursor++;
    }
    const activeRange = quotedRanges[rangeCursor];
    if (activeRange !== undefined && match.index >= activeRange[0]) {
      continue;
    }
    const rawModule = extractVtableModuleToken(
      vtableCheckSql,
      match.index + match[0].length,
      quotedEndByStart,
    );
    if (rawModule === null) {
      throw new ValidationError(
        "Migration validation failed: unable to verify virtual table module in CREATE VIRTUAL TABLE statement.",
      );
    }
    const moduleName = unquoteVtableModule(rawModule);
    if (!allowedVtableModules.has(moduleName)) {
      throw new ValidationError(
        `Migration validation failed: virtual table module '${moduleName}' is not allowed in migrations.`,
      );
    }
  }
}

function flushRawSpan(st: ScanBuffer, endIdx: number): void {
  if (endIdx <= st.rawStart) return;
  const chunk = st.sql.slice(st.rawStart, endIdx);
  st.cleanParts.push(chunk);
  st.vtableParts.push(chunk);
  st.vtableLen += chunk.length;
}

function pushTokenPair(
  st: ScanBuffer,
  cleanTok: string,
  vtableTok: string,
  isQuoted: boolean,
): void {
  st.cleanParts.push(cleanTok);
  const vStart = st.vtableLen;
  st.vtableParts.push(vtableTok);
  st.vtableLen += vtableTok.length;
  if (isQuoted) {
    st.quotedRanges.push([vStart, st.vtableLen]);
    st.quotedEndByStart.set(vStart, st.vtableLen);
  }
}

function tryConsumeSpecialToken(st: ScanBuffer): boolean {
  const { sql, i } = st;
  const ch = sql[i];
  if (ch === "-" && sql[i + 1] === "-") {
    flushRawSpan(st, i);
    const nl = sql.indexOf("\n", i + 2);
    st.i = nl === -1 ? sql.length : nl;
    st.rawStart = st.i;
    pushTokenPair(st, " ", " ", false);
    return true;
  }
  if (ch === "/" && sql[i + 1] === "*") {
    const close = sql.indexOf("*/", i + 2);
    if (close === -1) {
      throw new ValidationError(
        "Migration validation failed: SQL contains an unclosed block comment",
      );
    }
    flushRawSpan(st, i);
    st.i = close + 2;
    st.rawStart = st.i;
    pushTokenPair(st, " ", " ", false);
    return true;
  }
  if (ch === "'" && !st.noCloseSingle) {
    const close = findClosingDelimiter(sql, i + 1, "'", true);
    if (close === -1) {
      st.noCloseSingle = true;
      return false;
    }
    flushRawSpan(st, i);
    const literal = sql.slice(i + 1, close).replace(/''/g, "'").trim().toUpperCase();
    if (literal === st.blockedUpper) {
      throw new ValidationError(
        `Migration validation failed: migration SQL cannot reference the tracking table '${st.blockedTable}'`,
      );
    }
    st.i = close + 1;
    st.rawStart = st.i;
    pushTokenPair(st, " __MCP_TOKEN__ ", " __MCP_STR__ ", false);
    return true;
  }
  if (
    (ch === '"' && !st.noCloseDouble) ||
    (ch === "`" && !st.noCloseBacktick) ||
    (ch === "[" && !st.noCloseBracket)
  ) {
    const delim = ch === "[" ? "]" : ch;
    const close = findClosingDelimiter(sql, i + 1, delim, ch !== "[");
    if (close === -1) {
      if (ch === '"') st.noCloseDouble = true;
      else if (ch === "`") st.noCloseBacktick = true;
      else st.noCloseBracket = true;
      return false;
    }
    flushRawSpan(st, i);
    const endOffset = close + 1;
    const token = sql.slice(i, endOffset);
    assertValidQuotedIdentifier(token, sql, endOffset, st.blockedTable, st.blockedUpper);
    st.i = endOffset;
    st.rawStart = st.i;
    pushTokenPair(st, " __MCP_TOKEN__ ", token, true);
    return true;
  }
  return false;
}

export function scanAndValidateMigrationSql(
  sql: string,
  blockedTable: string,
  allowedVtableModules: ReadonlySet<string>,
): string {
  const st: ScanBuffer = {
    sql,
    blockedTable,
    blockedUpper: blockedTable.toUpperCase(),
    cleanParts: [],
    vtableParts: [],
    quotedRanges: [],
    quotedEndByStart: new Map<number, number>(),
    i: 0,
    rawStart: 0,
    vtableLen: 0,
    noCloseSingle: false,
    noCloseDouble: false,
    noCloseBacktick: false,
    noCloseBracket: false,
  };

  while (st.i < sql.length) {
    if (!tryConsumeSpecialToken(st)) {
      st.i++;
    }
  }

  flushRawSpan(st, sql.length);
  const cleanSql = st.cleanParts.join("");
  if (cleanSql.includes("/*")) {
    throw new ValidationError(
      "Migration validation failed: SQL contains an unclosed block comment",
    );
  }
  if (!cleanSql.replace(/;/g, "").trim()) {
    throw new ValidationError(
      "Migration validation failed: SQL contains no executable statements",
    );
  }
  assertVtableModulesLinear(
    st.vtableParts.join(""),
    st.quotedRanges,
    st.quotedEndByStart,
    allowedVtableModules,
  );
  return cleanSql;
}

const NON_CLOSING_END_PREDECESSORS = new Set([
  "CASE", "WHEN", "THEN", "ELSE", "AND", "OR", "NOT", "IS", "IN", "LIKE",
  "GLOB", "BETWEEN", ".", "(", ",", "=", "<", ">", "!", "+", "-", "*", "/",
  "|", "%", "&", "~",
]);

function isRegexWordChar(c: number): boolean {
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95
  );
}

function closeCaseExpression(
  caseStack: number[],
  closedSpans: [number, number][],
  end: number,
): void {
  const openStart = caseStack.pop();
  if (openStart === undefined) return;
  while (
    closedSpans.length > 0 &&
    (closedSpans[closedSpans.length - 1]?.[0] ?? -1) > openStart
  ) {
    closedSpans.pop();
  }
  closedSpans.push([openStart, end]);
}

/**
 * Remove balanced CASE ... END blocks (without crossing statement semicolons)
 * in strict O(N) single-pass stack time rather than O(D^2) repeated regex passes.
 */
export function stripNestedCaseExpressions(upperSql: string): string {
  if (!upperSql.includes("CASE")) return upperSql;
  const caseStack: number[] = [];
  const closedSpans: [number, number][] = [];
  let prevSigToken = "";
  let i = 0;

  while (i < upperSql.length) {
    const c = upperSql.charCodeAt(i);
    if (c === 32 || c === 9 || c === 13 || c === 10 || c === 11 || c === 12) {
      i++;
      continue;
    }
    if (c === 59) {
      caseStack.length = 0;
      prevSigToken = ";";
      i++;
      continue;
    }
    if (isRegexWordChar(c)) {
      let end = i + 1;
      while (end < upperSql.length && isRegexWordChar(upperSql.charCodeAt(end))) {
        end++;
      }
      const word = upperSql.slice(i, end);
      if (word === "CASE") {
        caseStack.push(i);
        prevSigToken = "CASE";
      } else if (
        word === "END" &&
        caseStack.length > 0 &&
        !NON_CLOSING_END_PREDECESSORS.has(prevSigToken)
      ) {
        closeCaseExpression(caseStack, closedSpans, end);
        prevSigToken = "__MCP_TOKEN__";
      } else {
        prevSigToken = word;
      }
      i = end;
      continue;
    }
    prevSigToken = upperSql[i] ?? "";
    i++;
  }

  if (closedSpans.length === 0) return upperSql;
  const out: string[] = [];
  let cursor = 0;
  for (const [start, end] of closedSpans) {
    if (start > cursor) out.push(upperSql.slice(cursor, start));
    out.push(" __MCP_TOKEN__ ");
    cursor = end;
  }
  if (cursor < upperSql.length) out.push(upperSql.slice(cursor));
  return out.join("");
}
