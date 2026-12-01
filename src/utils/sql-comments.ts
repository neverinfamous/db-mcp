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
