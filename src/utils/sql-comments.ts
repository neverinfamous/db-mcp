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
