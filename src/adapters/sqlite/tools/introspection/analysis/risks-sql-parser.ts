/**
 * Migration Risks SQL Parser Helpers
 *
 * Quote-aware SQL statement splitting, comment/literal stripping,
 * identifier extraction, and top-level clause checks for `sqlite_migration_risks`.
 */

// =============================================================================
// Helper: Quote-aware SQL statement splitter
// =============================================================================

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let stmtStart = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
      }
    } else if (inBlockComment) {
      if (ch === "*" && nextCh === "/") {
        i++;
        inBlockComment = false;
      }
    } else if (inSingleQuote) {
      if (ch === "'") {
        if (nextCh === "'") {
          i++;
        } else {
          inSingleQuote = false;
        }
      }
    } else if (inDoubleQuote) {
      if (ch === '"') {
        if (nextCh === '"') {
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
    } else if (inBacktick) {
      if (ch === "`") {
        if (nextCh === "`") {
          i++;
        } else {
          inBacktick = false;
        }
      }
    } else if (inBracket) {
      if (ch === "]") {
        inBracket = false;
      }
    } else {
      if (ch === "-" && nextCh === "-") {
        inLineComment = true;
        i++;
      } else if (ch === "/" && nextCh === "*") {
        inBlockComment = true;
        i++;
      } else if (ch === "'") {
        inSingleQuote = true;
      } else if (ch === '"') {
        inDoubleQuote = true;
      } else if (ch === "`") {
        inBacktick = true;
      } else if (ch === "[") {
        inBracket = true;
      } else if (ch === ";") {
        const currentAnalyzed = stripCommentsAndLiterals(
          sql.substring(stmtStart, i),
        ).trim();
        const isTriggerBody =
          /^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(
            currentAnalyzed,
          ) && /\bBEGIN\b/i.test(currentAnalyzed);

        if (isTriggerBody) {
          if (/(?:;|\bBEGIN)\s*END$/i.test(currentAnalyzed)) {
            const trimmed = sql.substring(stmtStart, i + 1).trim();
            if (trimmed.length > 0) {
              statements.push(trimmed);
            }
            stmtStart = i + 1;
          }
        } else {
          const trimmed = sql.substring(stmtStart, i).trim();
          if (trimmed.length > 0) {
            statements.push(trimmed);
          }
          stmtStart = i + 1;
        }
      }
    }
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
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < sql.length) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        result += ch;
      }
      i++;
    } else if (inBlockComment) {
      if (ch === "*" && nextCh === "/") {
        inBlockComment = false;
        result += " ";
        i += 2;
      } else {
        i++;
      }
    } else if (inSingleQuote) {
      if (ch === "'") {
        if (nextCh === "'") {
          i += 2; // skip escaped quote
        } else {
          inSingleQuote = false;
          result += "'";
          i++;
        }
      } else {
        i++;
      }
    } else if (inDoubleQuote) {
      if (ch === '"') {
        if (nextCh === '"') {
          i += 2; // skip escaped quote
        } else {
          inDoubleQuote = false;
          result += '_" ';
          i++;
        }
      } else {
        i++;
      }
    } else if (inBacktick) {
      if (ch === "`") {
        if (nextCh === "`") {
          i += 2; // skip escaped backtick
        } else {
          inBacktick = false;
          result += "_` ";
          i++;
        }
      } else {
        i++;
      }
    } else if (inBracket) {
      if (ch === "]") {
        inBracket = false;
        result += "_] ";
      }
      i++;
    } else {
      if (ch === "-" && nextCh === "-") {
        inLineComment = true;
        i += 2;
      } else if (ch === "/" && nextCh === "*") {
        inBlockComment = true;
        i += 2;
      } else if (ch === "'") {
        inSingleQuote = true;
        result += "'";
        i++;
      } else if (ch === '"') {
        // Preserve quote delimiters with a single neutral placeholder and surrounding
        // spaces so regexes matching quoted identifiers work even without whitespace.
        inDoubleQuote = true;
        result += ' "';
        i++;
      } else if (ch === "`") {
        inBacktick = true;
        result += " `";
        i++;
      } else if (ch === "[") {
        inBracket = true;
        result += " [";
        i++;
      } else {
        result += ch;
        i++;
      }
    }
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
