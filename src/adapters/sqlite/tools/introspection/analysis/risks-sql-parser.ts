/**
 * Migration Risks SQL Parser Helpers
 *
 * Quote-aware SQL statement splitting, comment/literal stripping,
 * identifier extraction, and top-level clause checks for `sqlite_migration_risks`.
 */

interface SqlScanState {
  inSingleQuote: boolean;
  inDoubleQuote: boolean;
  inBacktick: boolean;
  inBracket: boolean;
  inLineComment: boolean;
  inBlockComment: boolean;
  advance: number;
  out: string;
}

function createSqlScanState(): SqlScanState {
  return {
    inSingleQuote: false,
    inDoubleQuote: false,
    inBacktick: false,
    inBracket: false,
    inLineComment: false,
    inBlockComment: false,
    advance: 1,
    out: "",
  };
}

function stepInsideScanState(
  ch: string,
  nextCh: string,
  state: SqlScanState,
): boolean {
  if (state.inLineComment) {
    state.advance = 1;
    if (ch === "\n") {
      state.inLineComment = false;
      state.out = ch;
    } else {
      state.out = "";
    }
    return true;
  }
  if (state.inBlockComment) {
    if (ch === "*" && nextCh === "/") {
      state.inBlockComment = false;
      state.advance = 2;
      state.out = " ";
    } else {
      state.advance = 1;
      state.out = "";
    }
    return true;
  }
  if (state.inSingleQuote || state.inDoubleQuote || state.inBacktick) {
    const delim = state.inSingleQuote ? "'" : state.inDoubleQuote ? '"' : "`";
    if (ch !== delim) {
      state.advance = 1;
      state.out = "";
    } else if (nextCh === delim) {
      state.advance = 2;
      state.out = "";
    } else {
      state.advance = 1;
      if (state.inSingleQuote) {
        state.inSingleQuote = false;
        state.out = "'";
      } else if (state.inDoubleQuote) {
        state.inDoubleQuote = false;
        state.out = '_" ';
      } else {
        state.inBacktick = false;
        state.out = "_` ";
      }
    }
    return true;
  }
  if (state.inBracket) {
    state.advance = 1;
    if (ch === "]") {
      state.inBracket = false;
      state.out = "_] ";
    } else {
      state.out = "";
    }
    return true;
  }
  return false;
}

function stepOutsideScanState(
  ch: string,
  nextCh: string,
  state: SqlScanState,
): void {
  if (ch === "-" && nextCh === "-") {
    state.inLineComment = true;
    state.advance = 2;
    state.out = "";
  } else if (ch === "/" && nextCh === "*") {
    state.inBlockComment = true;
    state.advance = 2;
    state.out = "";
  } else if (ch === "'") {
    state.inSingleQuote = true;
    state.advance = 1;
    state.out = "'";
  } else if (ch === '"') {
    state.inDoubleQuote = true;
    state.advance = 1;
    state.out = ' "';
  } else if (ch === "`") {
    state.inBacktick = true;
    state.advance = 1;
    state.out = " `";
  } else if (ch === "[") {
    state.inBracket = true;
    state.advance = 1;
    state.out = " [";
  } else {
    state.advance = 1;
    state.out = ch;
  }
}

interface SplitScanMeta {
  parenDepth: number;
  blockDepth: number;
  headerWords: string[];
  sawTriggerEnd: boolean;
}

function createSplitScanMeta(): SplitScanMeta {
  return {
    parenDepth: 0,
    blockDepth: 0,
    headerWords: [],
    sawTriggerEnd: false,
  };
}

function isRiskIdentChar(cc: number): boolean {
  return (
    (cc >= 65 && cc <= 90) ||
    (cc >= 97 && cc <= 122) ||
    (cc >= 48 && cc <= 57) ||
    cc === 95
  );
}

function isRiskTriggerHeader(words: readonly string[]): boolean {
  return (
    words[0] === "CREATE" &&
    (words[1] === "TRIGGER" ||
      ((words[1] === "TEMP" || words[1] === "TEMPORARY") &&
        words[2] === "TRIGGER"))
  );
}

function applyRiskSplitWord(meta: SplitScanMeta, word: string): void {
  if (meta.headerWords.length < 3 && meta.parenDepth === 0) {
    meta.headerWords.push(word);
  }
  if (!isRiskTriggerHeader(meta.headerWords) || meta.parenDepth > 0) {
    return;
  }
  if (word === "BEGIN") {
    meta.blockDepth++;
  } else if (word === "CASE" && meta.blockDepth > 0) {
    meta.blockDepth++;
  } else if (word === "END" && meta.blockDepth > 0) {
    meta.blockDepth--;
    if (meta.blockDepth === 0) {
      meta.sawTriggerEnd = true;
    }
  }
}

// =============================================================================
// Helper: Quote-aware SQL statement splitter
// =============================================================================

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let stmtStart = 0;
  let state = createSqlScanState();
  let meta = createSplitScanMeta();

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";
    if (stepInsideScanState(ch, nextCh, state)) {
      i += state.advance - 1;
      continue;
    }
    if (ch === ";" && meta.blockDepth === 0) {
      const endIdx = meta.sawTriggerEnd ? i + 1 : i;
      const trimmed = sql.substring(stmtStart, endIdx).trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      stmtStart = i + 1;
      state = createSqlScanState();
      meta = createSplitScanMeta();
      continue;
    }
    const cc = ch.charCodeAt(0);
    if (isRiskIdentChar(cc)) {
      let end = i + 1;
      while (end < sql.length && isRiskIdentChar(sql.charCodeAt(end))) {
        end++;
      }
      applyRiskSplitWord(meta, sql.slice(i, end).toUpperCase());
      i = end - 1;
      continue;
    }
    if (ch === "(") {
      meta.parenDepth++;
    } else if (ch === ")" && meta.parenDepth > 0) {
      meta.parenDepth--;
    }
    stepOutsideScanState(ch, nextCh, state);
    i += state.advance - 1;
  }

  if (stmtStart < sql.length) {
    const trimmed = sql.substring(stmtStart).trim();
    if (trimmed.length > 0) {
      statements.push(trimmed);
    }
  }

  return statements;
}

// =============================================================================
// Helper: Strip comments and literals for safe regex analysis
// =============================================================================

export function stripCommentsAndLiterals(sql: string): string {
  let result = "";
  let i = 0;
  const state = createSqlScanState();

  while (i < sql.length) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";
    if (!stepInsideScanState(ch, nextCh, state)) {
      stepOutsideScanState(ch, nextCh, state);
    }
    result += state.out;
    i += state.advance;
  }
  return result;
}

export const SQL_IDENT_CAPTURE =
  `(?:"((?:[^"]|"")+)"|'((?:[^']|'')*)'|\`((?:[^\`]|\`\`)+)\`|\\[([^\\]]+)\\]|([A-Za-z0-9_$\\u0080-\\uFFFF]+))`;
export const SQL_TABLE_REF_PART = `(?:${SQL_IDENT_CAPTURE}\\s*\\.\\s*)?${SQL_IDENT_CAPTURE}`;

export function unescapeMatchedIdent(
  groups: (string | undefined)[],
): string | undefined {
  const [dq, sq, bt, br, bare] = groups;
  if (dq !== undefined) return dq.replace(/""/g, '"');
  if (sq !== undefined) return sq.replace(/''/g, "'");
  if (bt !== undefined) return bt.replace(/``/g, "`");
  if (br !== undefined) return br;
  return bare;
}

export function extractTableRefFromGroups(
  groups: (string | undefined)[],
): { schema: string | undefined; table: string | undefined } {
  const schema = unescapeMatchedIdent(groups.slice(0, 5));
  const table = unescapeMatchedIdent(groups.slice(5, 10));
  return { schema, table };
}

const STICKY_WHERE_RE = /WHERE\b/iy;

/**
 * Check whether an already-sanitized statement contains a top-level WHERE keyword
 * (outside parenthesized subqueries).
 */
export function hasTopLevelWhere(analyzedSql: string): boolean {
  let depth = 0;
  for (let i = 0; i < analyzedSql.length; i++) {
    const ch = analyzedSql[i] ?? "";
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && (ch === "W" || ch === "w")) {
      const prev = i === 0 ? " " : (analyzedSql[i - 1] ?? " ");
      if (/[^a-zA-Z0-9_]/.test(prev)) {
        STICKY_WHERE_RE.lastIndex = i;
        if (STICKY_WHERE_RE.test(analyzedSql)) {
          return true;
        }
      }
    }
  }
  return false;
}
