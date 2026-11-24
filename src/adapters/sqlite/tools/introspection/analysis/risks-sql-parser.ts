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
}

interface ScanStepResult {
  handled: boolean;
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
  };
}

function stepDelimitedQuote(
  ch: string,
  nextCh: string,
  delimiter: string,
  endOut: string,
  clearState: () => void,
): ScanStepResult {
  if (ch !== delimiter) return { handled: true, advance: 1, out: "" };
  if (nextCh === delimiter) return { handled: true, advance: 2, out: "" };
  clearState();
  return { handled: true, advance: 1, out: endOut };
}

function stepInsideScanState(
  ch: string,
  nextCh: string,
  state: SqlScanState,
): ScanStepResult {
  if (state.inLineComment) {
    if (ch === "\n") {
      state.inLineComment = false;
      return { handled: true, advance: 1, out: ch };
    }
    return { handled: true, advance: 1, out: "" };
  }
  if (state.inBlockComment) {
    if (ch === "*" && nextCh === "/") {
      state.inBlockComment = false;
      return { handled: true, advance: 2, out: " " };
    }
    return { handled: true, advance: 1, out: "" };
  }
  if (state.inSingleQuote) {
    return stepDelimitedQuote(ch, nextCh, "'", "'", () => {
      state.inSingleQuote = false;
    });
  }
  if (state.inDoubleQuote) {
    return stepDelimitedQuote(ch, nextCh, '"', '_" ', () => {
      state.inDoubleQuote = false;
    });
  }
  if (state.inBacktick) {
    return stepDelimitedQuote(ch, nextCh, "`", "_` ", () => {
      state.inBacktick = false;
    });
  }
  if (state.inBracket) {
    if (ch === "]") {
      state.inBracket = false;
      return { handled: true, advance: 1, out: "_] " };
    }
    return { handled: true, advance: 1, out: "" };
  }
  return { handled: false, advance: 1, out: "" };
}

function stepOutsideScanState(
  ch: string,
  nextCh: string,
  state: SqlScanState,
): ScanStepResult {
  if (ch === "-" && nextCh === "-") {
    state.inLineComment = true;
    return { handled: true, advance: 2, out: "" };
  }
  if (ch === "/" && nextCh === "*") {
    state.inBlockComment = true;
    return { handled: true, advance: 2, out: "" };
  }
  if (ch === "'") {
    state.inSingleQuote = true;
    return { handled: true, advance: 1, out: "'" };
  }
  if (ch === '"') {
    // Preserve quote delimiters with a single neutral placeholder and surrounding
    // spaces so regexes matching quoted identifiers work even without whitespace.
    state.inDoubleQuote = true;
    return { handled: true, advance: 1, out: ' "' };
  }
  if (ch === "`") {
    state.inBacktick = true;
    return { handled: true, advance: 1, out: " `" };
  }
  if (ch === "[") {
    state.inBracket = true;
    return { handled: true, advance: 1, out: " [" };
  }
  return { handled: true, advance: 1, out: ch };
}

function flushStatementAtSemicolon(
  sql: string,
  stmtStart: number,
  semicolonIdx: number,
  statements: string[],
): number {
  const currentAnalyzed = stripCommentsAndLiterals(
    sql.substring(stmtStart, semicolonIdx),
  ).trim();
  const isTriggerBody =
    /^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(currentAnalyzed) &&
    /\bBEGIN\b/i.test(currentAnalyzed);

  if (isTriggerBody) {
    if (!/(?:;|\bBEGIN)\s*END$/i.test(currentAnalyzed)) {
      return stmtStart;
    }
    const trimmed = sql.substring(stmtStart, semicolonIdx + 1).trim();
    if (trimmed.length > 0) {
      statements.push(trimmed);
    }
    return semicolonIdx + 1;
  }

  const trimmed = sql.substring(stmtStart, semicolonIdx).trim();
  if (trimmed.length > 0) {
    statements.push(trimmed);
  }
  return semicolonIdx + 1;
}

// =============================================================================
// Helper: Quote-aware SQL statement splitter
// =============================================================================

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let stmtStart = 0;
  const state = createSqlScanState();

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";
    const inside = stepInsideScanState(ch, nextCh, state);
    if (inside.handled) {
      i += inside.advance - 1;
      continue;
    }
    if (ch === ";") {
      stmtStart = flushStatementAtSemicolon(sql, stmtStart, i, statements);
      continue;
    }
    const outside = stepOutsideScanState(ch, nextCh, state);
    i += outside.advance - 1;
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
    const inside = stepInsideScanState(ch, nextCh, state);
    const step = inside.handled
      ? inside
      : stepOutsideScanState(ch, nextCh, state);
    result += step.out;
    i += step.advance;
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
    } else if (depth === 0) {
      const prev = i === 0 ? " " : (analyzedSql[i - 1] ?? " ");
      if (
        /[^a-zA-Z0-9_]/.test(prev) &&
        /^WHERE\b/i.test(analyzedSql.slice(i))
      ) {
        return true;
      }
    }
  }
  return false;
}
