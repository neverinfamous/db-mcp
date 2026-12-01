/**
 * Comment- and quote-aware SQL comment stripper.
 * Extracted into utils so audit/server layers never depend on adapters/sqlite-helpers.
 */
export function stripSqlComments(sql: string): string {
  if (!sql.includes("--") && !sql.includes("/*")) {
    return sql;
  }

  let result = "";
  let inString = false;
  let stringChar = "";
  let inLineComment = false;
  let inBlockComment = false;
  let segmentStart = 0;

  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const nextC = sql[i + 1] ?? "";

    if (inLineComment) {
      if (c === "\n") {
        inLineComment = false;
        segmentStart = i;
      }
      continue;
    }

    if (inBlockComment) {
      if (c === "*" && nextC === "/") {
        inBlockComment = false;
        result += " ";
        i++;
        segmentStart = i + 1;
      }
      continue;
    }

    if (inString) {
      if (c === stringChar) {
        inString = false;
      }
      continue;
    }

    if (c === "'" || c === '"' || c === "`" || c === "[") {
      inString = true;
      stringChar = c === "[" ? "]" : c;
      continue;
    }

    if (c === "-" && nextC === "-") {
      if (i > segmentStart) {
        result += sql.slice(segmentStart, i);
      }
      inLineComment = true;
      i++;
      continue;
    }

    if (c === "/" && nextC === "*") {
      if (i > segmentStart) {
        result += sql.slice(segmentStart, i);
      }
      inBlockComment = true;
      i++;
      continue;
    }
  }

  if (!inLineComment && !inBlockComment && segmentStart < sql.length) {
    result += sql.slice(segmentStart);
  }

  return result;
}

interface LiteralCommentScanState {
  sql: string;
  parts: string[];
  i: number;
  rawStart: number;
  noCloseSingle: boolean;
  noCloseDouble: boolean;
  noCloseBacktick: boolean;
  noCloseBracket: boolean;
  noCloseBlockComment: boolean;
}

function findClosingSqlDelim(
  sql: string,
  startIdx: number,
  delim: string,
  doubledEscape: boolean,
): number {
  let j = startIdx;
  while (j < sql.length) {
    const idx = sql.indexOf(delim, j);
    if (idx === -1) return -1;
    if (doubledEscape && sql[idx + 1] === delim) {
      j = idx + 2;
      continue;
    }
    return idx;
  }
  return -1;
}

function tryConsumeSqlLiteralOrComment(st: LiteralCommentScanState): boolean {
  const { sql, i } = st;
  const ch = sql[i];
  if (ch === "-" && sql[i + 1] === "-") {
    if (i > st.rawStart) st.parts.push(sql.slice(st.rawStart, i));
    let end = i + 2;
    while (end < sql.length) {
      const cc = sql.charCodeAt(end);
      if (cc === 10 || cc === 13) break;
      end++;
    }
    st.parts.push(" ");
    st.i = end;
    st.rawStart = end;
    return true;
  }
  if (ch === "/" && sql[i + 1] === "*" && !st.noCloseBlockComment) {
    const close = sql.indexOf("*/", i + 2);
    if (close === -1) {
      st.noCloseBlockComment = true;
      return false;
    }
    if (i > st.rawStart) st.parts.push(sql.slice(st.rawStart, i));
    st.parts.push(" ");
    st.i = close + 2;
    st.rawStart = st.i;
    return true;
  }
  const canTryQuote =
    (ch === "'" && !st.noCloseSingle) ||
    (ch === '"' && !st.noCloseDouble) ||
    (ch === "`" && !st.noCloseBacktick) ||
    (ch === "[" && !st.noCloseBracket);
  if (!canTryQuote) return false;
  const delim = ch === "[" ? "]" : ch;
  const close = findClosingSqlDelim(sql, i + 1, delim, ch !== "[");
  if (close === -1) {
    if (ch === "'") st.noCloseSingle = true;
    else if (ch === '"') st.noCloseDouble = true;
    else if (ch === "`") st.noCloseBacktick = true;
    else st.noCloseBracket = true;
    return false;
  }
  if (i > st.rawStart) st.parts.push(sql.slice(st.rawStart, i));
  st.parts.push(" ");
  st.i = close + 1;
  st.rawStart = st.i;
  return true;
}

/**
 * Replace SQL string literals, quoted/bracketed identifiers, and comments
 * with spaces in strict O(N) time without unanchored regex backtracking.
 */
export function stripSqlLiteralsAndComments(sql: string): string {
  if (
    !sql.includes("'") &&
    !sql.includes('"') &&
    !sql.includes("`") &&
    !sql.includes("[") &&
    !sql.includes("--") &&
    !sql.includes("/*")
  ) {
    return sql;
  }
  const st: LiteralCommentScanState = {
    sql,
    parts: [],
    i: 0,
    rawStart: 0,
    noCloseSingle: false,
    noCloseDouble: false,
    noCloseBacktick: false,
    noCloseBracket: false,
    noCloseBlockComment: false,
  };
  while (st.i < sql.length) {
    if (!tryConsumeSqlLiteralOrComment(st)) {
      st.i++;
    }
  }
  if (st.rawStart < sql.length) {
    st.parts.push(sql.slice(st.rawStart));
  }
  return st.parts.join("");
}

/**
 * Replace closed SQL string/identifier segments ('...', "...", `...`, [...])
 * in strict O(N) time with per-delimiter unclosed tracking.
 */
export function maskSqlQuotedSegments(
  sql: string,
  replacement: string | ((match: string) => string) = " ",
): string {
  if (!sql.includes("'") && !sql.includes('"') && !sql.includes("`") && !sql.includes("[")) {
    return sql;
  }
  const parts: string[] = [];
  let i = 0;
  let rawStart = 0;
  let noSingle = false;
  let noDouble = false;
  let noBacktick = false;
  let noBracket = false;
  while (i < sql.length) {
    const ch = sql[i];
    const tryDelim =
      (ch === "'" && !noSingle) || (ch === '"' && !noDouble) ||
      (ch === "`" && !noBacktick) || (ch === "[" && !noBracket);
    if (!tryDelim) {
      i++;
      continue;
    }
    const delim = ch === "[" ? "]" : ch;
    const close = findClosingSqlDelim(sql, i + 1, delim, ch !== "[");
    if (close === -1) {
      if (ch === "'") noSingle = true;
      else if (ch === '"') noDouble = true;
      else if (ch === "`") noBacktick = true;
      else noBracket = true;
      i++;
      continue;
    }
    if (i > rawStart) parts.push(sql.slice(rawStart, i));
    const end = close + 1;
    parts.push(typeof replacement === "function" ? replacement(sql.slice(i, end)) : replacement);
    i = end;
    rawStart = end;
  }
  if (rawStart < sql.length) parts.push(sql.slice(rawStart));
  return parts.join("");
}

/** Split SQL text on commas outside closed quoted/bracketed segments in O(N). */
export function splitSqlByUnquotedComma(sql: string): string[] {
  const out: string[] = [];
  let i = 0;
  let segStart = 0;
  let noSingle = false;
  let noDouble = false;
  let noBacktick = false;
  let noBracket = false;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === ",") {
      if (i > segStart) out.push(sql.slice(segStart, i));
      i++;
      segStart = i;
      continue;
    }
    const tryDelim =
      (ch === "'" && !noSingle) || (ch === '"' && !noDouble) ||
      (ch === "`" && !noBacktick) || (ch === "[" && !noBracket);
    if (tryDelim) {
      const delim = ch === "[" ? "]" : ch;
      const close = findClosingSqlDelim(sql, i + 1, delim, ch !== "[");
      if (close !== -1) {
        i = close + 1;
        continue;
      }
      if (ch === "'") noSingle = true;
      else if (ch === '"') noDouble = true;
      else if (ch === "`") noBacktick = true;
      else noBracket = true;
    }
    i++;
  }
  if (segStart < sql.length) out.push(sql.slice(segStart));
  return out;
}

function isAsciiOrNbspWs(sql: string, idx: number): boolean {
  const c = sql.charCodeAt(idx);
  return c === 32 || (c >= 9 && c <= 13) || c === 160;
}

/** Tokenize SQL text by unquoted whitespace while keeping quoted segments intact in O(N). */
export function tokenizeSqlSpaceAware(sql: string): string[] {
  const out: string[] = [];
  let i = 0;
  let tokStart = -1;
  let noSingle = false;
  let noDouble = false;
  let noBacktick = false;
  let noBracket = false;
  while (i < sql.length) {
    if (isAsciiOrNbspWs(sql, i)) {
      if (tokStart !== -1) {
        out.push(sql.slice(tokStart, i));
        tokStart = -1;
      }
      i++;
      continue;
    }
    if (tokStart === -1) tokStart = i;
    const ch = sql[i];
    const tryDelim =
      (ch === "'" && !noSingle) || (ch === '"' && !noDouble) ||
      (ch === "`" && !noBacktick) || (ch === "[" && !noBracket);
    if (tryDelim) {
      const delim = ch === "[" ? "]" : ch;
      const close = findClosingSqlDelim(sql, i + 1, delim, ch !== "[");
      if (close !== -1) {
        i = close + 1;
        continue;
      }
      if (ch === "'") noSingle = true;
      else if (ch === '"') noDouble = true;
      else if (ch === "`") noBacktick = true;
      else noBracket = true;
    }
    i++;
  }
  if (tokStart !== -1) out.push(sql.slice(tokStart));
  return out;
}

function readTrailingWordBounds(
  trimmed: string,
  endPos: number,
): { upper: string; wordStart: number; wsStart: number } | null {
  if (endPos <= 0) return null;
  let wordStart = endPos;
  while (wordStart > 0 && !isAsciiOrNbspWs(trimmed, wordStart - 1)) {
    wordStart--;
  }
  if (wordStart === endPos) return null;
  let wsStart = wordStart;
  while (wsStart > 0 && isAsciiOrNbspWs(trimmed, wsStart - 1)) {
    wsStart--;
  }
  if (wsStart === wordStart) return null;
  return {
    upper: trimmed.slice(wordStart, endPos).toUpperCase(),
    wordStart,
    wsStart,
  };
}

/**
 * Split trailing ORDER BY modifier (`ASC|DESC`, `NULLS FIRST|LAST`, or both)
 * from a clause in O(N) without regex backtracking on whitespace runs.
 */
export function splitTrailingOrderByModifier(clause: string): {
  base: string;
  modifier: string;
} {
  const trimmed = clause.trimEnd();
  const t1 = readTrailingWordBounds(trimmed, trimmed.length);
  if (t1 === null) return { base: trimmed, modifier: "" };

  let beforeWsStart = -1;
  if (t1.upper === "ASC" || t1.upper === "DESC") {
    beforeWsStart = t1.wsStart;
  } else if (t1.upper === "FIRST" || t1.upper === "LAST") {
    const t2 = readTrailingWordBounds(trimmed, t1.wsStart);
    if (t2 !== null && t2.upper === "NULLS") {
      beforeWsStart = t2.wsStart;
      const t3 = readTrailingWordBounds(trimmed, t2.wsStart);
      if (t3 !== null && (t3.upper === "ASC" || t3.upper === "DESC")) {
        beforeWsStart = t3.wsStart;
      }
    }
  }
  if (beforeWsStart === -1) {
    return { base: trimmed, modifier: "" };
  }
  return {
    base: trimmed.slice(0, beforeWsStart),
    modifier: trimmed.slice(beforeWsStart),
  };
}

/** Strip trailing ORDER BY direction / NULLS modifiers without backtracking. */
export function stripTrailingOrderByModifier(clause: string): string {
  return splitTrailingOrderByModifier(clause).base.trimEnd();
}

const COLLATE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Extract trailing index column modifiers (`ASC|DESC` and `COLLATE <name>`)
 * from a trimmed column definition in O(N) without regex backtracking.
 */
export function extractTrailingIndexModifiers(trimmed: string): {
  working: string;
  dirSuffix: string;
  collateSuffix: string;
} {
  let working = trimmed;
  let dirSuffix = "";
  let collateSuffix = "";

  const t1 = readTrailingWordBounds(working, working.length);
  if (t1 !== null && (t1.upper === "ASC" || t1.upper === "DESC")) {
    dirSuffix = ` ${t1.upper}`;
    working = working.slice(0, t1.wsStart).trim();
  }

  const colNameTok = readTrailingWordBounds(working, working.length);
  if (colNameTok !== null) {
    const rawName = working.slice(colNameTok.wordStart);
    if (COLLATE_NAME_RE.test(rawName)) {
      const collateKwTok = readTrailingWordBounds(working, colNameTok.wsStart);
      if (collateKwTok !== null && collateKwTok.upper === "COLLATE") {
        collateSuffix = ` COLLATE ${rawName}`;
        working = working.slice(0, collateKwTok.wsStart).trim();
      }
    }
  }

  if (dirSuffix === "") {
    const t3 = readTrailingWordBounds(working, working.length);
    if (t3 !== null && (t3.upper === "ASC" || t3.upper === "DESC")) {
      dirSuffix = ` ${t3.upper}`;
      working = working.slice(0, t3.wsStart).trim();
    }
  }

  return { working, dirSuffix, collateSuffix };
}

/** Collapse ASCII/Unicode whitespace around `.` delimiters in O(N) without regex backtracking. */
export function collapseSpacesAroundDots(str: string): string {
  if (!str.includes(".")) return str;
  const parts = str.split(".");
  const lastIdx = parts.length - 1;
  for (let i = 0; i < parts.length; i++) {
    let part = parts[i] ?? "";
    if (i > 0) part = part.trimStart();
    if (i < lastIdx) part = part.trimEnd();
    parts[i] = part;
  }
  return parts.join(".");
}

function isTrimWsOrSemicolon(str: string, idx: number): boolean {
  const c = str.charCodeAt(idx);
  if (c === 59 || c === 32 || (c >= 9 && c <= 13) || c === 160) return true;
  return c > 127 && /\s/.test(str[idx] ?? "");
}

/** Trim leading and trailing whitespace and semicolons in O(N). */
export function trimSpacesAndSemicolons(str: string): string {
  let start = 0;
  let end = str.length;
  while (start < end && isTrimWsOrSemicolon(str, start)) start++;
  while (end > start && isTrimWsOrSemicolon(str, end - 1)) end--;
  return start === 0 && end === str.length ? str : str.slice(start, end);
}
