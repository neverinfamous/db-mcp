export interface StatementScanState {
  parenDepth: number;
  blockDepth: number;
  headerWords: string[];
  sawTriggerBegin: boolean;
  triggerBeginIndex: number;
  sawTriggerEnd: boolean;
  hasTrailingTokensAfterEnd: boolean;
  hasOuterSemicolon: boolean;
}

export function isWordChar(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95
  );
}

export function advanceQuotedOrComment(sql: string, i: number): number | undefined {
  const ch = sql[i];
  const next = sql[i + 1];
  if (ch === "-" && next === "-") {
    const nl = sql.indexOf("\n", i + 2);
    return nl === -1 ? sql.length : nl + 1;
  }
  if (ch === "/" && next === "*") {
    const close = sql.indexOf("*/", i + 2);
    return close === -1 ? sql.length : close + 2;
  }
  if (ch === "'" || ch === '"' || ch === "`") {
    let j = i + 1;
    while (j < sql.length) {
      if (sql[j] === ch) {
        if (sql[j + 1] === ch) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    return sql.length;
  }
  if (ch === "[") {
    const close = sql.indexOf("]", i + 1);
    return close === -1 ? sql.length : close + 1;
  }
  return undefined;
}

function isTriggerHeaderWords(words: readonly string[]): boolean {
  return words[0] === "CREATE" && words[1] === "TRIGGER";
}

function createScanState(): StatementScanState {
  return {
    parenDepth: 0,
    blockDepth: 0,
    headerWords: [],
    sawTriggerBegin: false,
    triggerBeginIndex: -1,
    sawTriggerEnd: false,
    hasTrailingTokensAfterEnd: false,
    hasOuterSemicolon: false,
  };
}

function handleScannedWord(
  state: StatementScanState,
  word: string,
  wordIndex: number,
): void {
  if (state.sawTriggerEnd) {
    state.hasTrailingTokensAfterEnd = true;
    return;
  }
  if (state.headerWords.length < 3 && state.parenDepth === 0) {
    state.headerWords.push(word);
  }
  if (!isTriggerHeaderWords(state.headerWords) || state.parenDepth > 0) {
    return;
  }
  if (word === "BEGIN") {
    if (!state.sawTriggerBegin) {
      state.triggerBeginIndex = wordIndex;
    }
    state.sawTriggerBegin = true;
    state.blockDepth++;
  } else if (word === "CASE" && state.blockDepth > 0) {
    state.blockDepth++;
  } else if (word === "END" && state.blockDepth > 0) {
    state.blockDepth--;
    if (state.blockDepth === 0) {
      state.sawTriggerEnd = true;
    }
  }
}

/**
 * Split SQLite DDL into individual statements while respecting quoted literals,
 * quoted identifiers, SQL comments, and `CREATE TRIGGER ... BEGIN ... END;`.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let state = createScanState();
  let i = 0;

  while (i < sql.length) {
    const skipped = advanceQuotedOrComment(sql, i);
    if (skipped !== undefined) {
      i = skipped;
      continue;
    }

    const ch = sql[i];
    if (isWordChar(ch)) {
      let j = i + 1;
      while (j < sql.length && isWordChar(sql[j])) j++;
      handleScannedWord(state, sql.slice(i, j).toUpperCase(), i);
      i = j;
      continue;
    }

    if (ch === "(") {
      state.parenDepth++;
    } else if (ch === ")" && state.parenDepth > 0) {
      state.parenDepth--;
    } else if (ch === ";" && state.blockDepth === 0) {
      const stmt = sql.slice(start, i).trim();
      if (stmt.length > 0) statements.push(stmt);
      start = i + 1;
      state = createScanState();
    }
    i++;
  }

  const tail = sql.slice(start).trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

export function scanSingleStatementStructure(stmt: string): StatementScanState {
  const state = createScanState();
  let i = 0;
  while (i < stmt.length) {
    const skipped = advanceQuotedOrComment(stmt, i);
    if (skipped !== undefined) {
      i = skipped;
      continue;
    }
    const ch = stmt[i];
    if (isWordChar(ch)) {
      let j = i + 1;
      while (j < stmt.length && isWordChar(stmt[j])) j++;
      handleScannedWord(state, stmt.slice(i, j).toUpperCase(), i);
      i = j;
      continue;
    }
    if (ch === "(") {
      if (state.sawTriggerEnd) state.hasTrailingTokensAfterEnd = true;
      state.parenDepth++;
    } else if (ch === ")" && state.parenDepth > 0) {
      state.parenDepth--;
    } else if (ch === ";" && state.blockDepth === 0) {
      state.hasOuterSemicolon = true;
    } else if (state.sawTriggerEnd && ch !== undefined && ch.trim() !== "") {
      state.hasTrailingTokensAfterEnd = true;
    }
    i++;
  }
  return state;
}

export function extractParenGroup(
  sql: string,
  openIdx: number,
): { inner: string; endIdx: number } | null {
  if (sql[openIdx] !== "(") return null;
  let depth = 0;
  for (let i = openIdx; i < sql.length; i++) {
    const skipped = advanceQuotedOrComment(sql, i);
    if (skipped !== undefined) {
      i = skipped - 1;
      continue;
    }
    if (sql[i] === "(") depth++;
    else if (sql[i] === ")") {
      depth--;
      if (depth === 0) {
        return { inner: sql.slice(openIdx + 1, i), endIdx: i };
      }
    }
  }
  return null;
}

export function readDdlToken(
  sql: string,
  startPos: number,
): { text: string; upper: string; nextPos: number } | null {
  let pos = startPos;
  while (pos < sql.length && /\s/.test(sql[pos] ?? "")) pos++;
  if (pos >= sql.length) return null;
  const skipped = advanceQuotedOrComment(sql, pos);
  if (skipped !== undefined) {
    const text = sql.slice(pos, skipped);
    return { text, upper: text.toUpperCase(), nextPos: skipped };
  }
  if (isWordChar(sql[pos])) {
    let end = pos + 1;
    while (end < sql.length && isWordChar(sql[end])) end++;
    const text = sql.slice(pos, end);
    return { text, upper: text.toUpperCase(), nextPos: end };
  }
  const ch = sql[pos] ?? "";
  return { text: ch, upper: ch, nextPos: pos + 1 };
}

export function splitTopLevelComma(inner: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const skipped = advanceQuotedOrComment(inner, i);
    if (skipped !== undefined) {
      i = skipped - 1;
      continue;
    }
    if (inner[i] === "(") depth++;
    else if (inner[i] === ")" && depth > 0) depth--;
    else if (inner[i] === "," && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts;
}
