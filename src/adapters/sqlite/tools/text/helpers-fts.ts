/**
 * FTS5 Query Sanitizer
 *
 * Sanitizes FTS5 search queries by balancing quotes/parentheses, normalizing
 * operators, and escaping invalid column filters or special characters.
 */

/**
 * Sanitizes an FTS5 search query by:
 * 1. Stripping unbalanced double quotes or balancing them.
 * 2. Normalizing whitespace.
 * 3. Removing stray/invalid operators (AND, OR, NOT) that would crash FTS5.
 * 4. Escaping single quotes to prevent SQL injection.
 * Allows balanced double quotes for exact phrase matching.
 */
export function sanitizeFtsQuery(query: string, validColumns?: string[]): string {
  if (!query) return "";

  // 1. Remove null bytes and normalize whitespace
  let clean = query.replaceAll("\x00", " ").replace(/\s+/g, " ").trim();

  // 2. Balance double quotes for exact phrase matching
  clean = clean.replace(/""+/g, " ").replace(/\s+/g, " ").trim();
  const quoteCount = (clean.match(/"/g) ?? []).length;
  if (quoteCount % 2 !== 0) {
    // Unbalanced: either strip all or add one at the end. Stripping is safer for search.
    clean = clean.replace(/"/g, "");
  }

  // Collapse consecutive operators before extracting quoted literals
  clean = clean
    .replace(/\bAND\s+NOT\b/gi, "NOT")
    .replace(/(?:\s+(?:AND|OR|NOT)\b){2,}\s+/gi, " AND ");

  // Temporarily extract balanced double-quoted phrases into safe alphanumeric placeholders
  // so inner special characters, parentheses, colons, commas, and operators are preserved.
  const quotedLiterals: string[] = [];
  clean = clean.replace(
    /(^|[\s(:])?"([^"]+)"(?=[\s)*,:]|$)?/g,
    (
      match: string,
      pre: string | undefined,
      inner: string,
      offset: number,
      fullStr: string,
    ) => {
      const idx = quotedLiterals.length;
      quotedLiterals.push(`"${inner}"`);
      const leading = pre ?? " ";
      const nextChar = fullStr[offset + match.length];
      const trailing = nextChar === ":" ? "" : " ";
      return `${leading}__FTS_QUOTE_${String(idx)}__${trailing}`;
    },
  );
  clean = clean.replace(/\s+/g, " ").trim();

  const restoreQuotes = (str: string, stripOuterQuotes = false): string =>
    str.replace(/__FTS_QUOTE_(\d+)__/g, (_m: string, idxStr: string) => {
      const lit = quotedLiterals[Number(idxStr)] ?? "";
      return stripOuterQuotes ? lit.replace(/"/g, "") : lit;
    });

  // 2.5 Balance parentheses
  let depth = 0;
  let balanced = true;
  for (const char of clean) {
    if (char === "(") depth++;
    else if (char === ")") depth--;
    if (depth < 0) {
      balanced = false;
      break;
    }
  }
  if (depth !== 0) balanced = false;
  if (!balanced) {
    clean = clean.replace(/[()]/g, "").trim();
  }

  // 3-5. Iteratively clean empty parens, dangling/leading colons, invalid asterisks, and stray operators
  clean = clean.replace(/\bAND\s+NOT\b/gi, "NOT");
  let prev = "";
  while (clean !== prev) {
    prev = clean;
    // Strip empty parentheses
    clean = clean.replace(/\(\s*\)/g, " ").trim();

    // Strip dangling colons and leading colons to prevent FTS syntax errors
    clean = clean.replace(/(^|\s):+(?=\s|\)|$)/g, " ").trim();
    clean = clean.replace(/(^|[^a-zA-Z0-9_]):+/g, "$1").trim();
    clean = clean.replace(/:+(?=\s|\)|$)/g, "").trim();

    // Remove invalid asterisks (FTS5 only supports * at the end of a token for prefix search)
    clean = clean.replace(/(^|[\s(])\*+/g, "$1");
    clean = clean.replace(/([():])\*+/g, "$1");
    clean = clean.replace(/\*+/g, "*");
    clean = clean.replace(/\*(?=[^\s)])/g, "");

    // Remove stray or invalid operators at start/end of string or parentheses
    clean = clean.replace(/((?:^|\()\s*)(?:AND|OR|NOT)\b(?=\s|\)|$)/gi, "$1");
    clean = clean.replace(/(?:^|\s|\()(?:AND|OR|NOT)\b(\s*(?:\)|$))/gi, "$1");
    // Replace 2 or more consecutive operators with a single AND
    clean = clean.replace(/(?:\s+(?:AND|OR|NOT)\b){2,}\s+/gi, " AND ");
    clean = clean.replace(/\s+/g, " ").trim();
  }

  // 6. Prevent invalid column filters (e.g. http://... or badcol:(...))
  if (validColumns && validColumns.length > 0) {
    const colGroupRegex = /(^|\s|AND |OR |NOT |\()([^\s(),:]+):(?=\()/gi;
    clean = clean.replace(colGroupRegex, (_match: string, prefix: string, col: string) => {
      const candidateCol = restoreQuotes(col, true);
      const matchedCol = validColumns.find(
        (vc) => vc.toLowerCase() === candidateCol.toLowerCase(),
      );
      if (!matchedCol) {
        const qIdx = quotedLiterals.length;
        quotedLiterals.push(`"${candidateCol.replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__ AND `;
      }
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedCol)) {
        return `${prefix}${matchedCol}:`;
      }
      const qIdx = quotedLiterals.length;
      quotedLiterals.push(`"${matchedCol.replace(/"/g, '""')}"`);
      return `${prefix}__FTS_QUOTE_${String(qIdx)}__:`;
    });
    const colFilterRegex = /(^|\s|AND |OR |NOT |\()([^\s(),:]+):([^\s(),]+)/gi;
    clean = clean.replace(colFilterRegex, (_match: string, prefix: string, col: string, val: string) => {
      const candidateCol = restoreQuotes(col, true);
      const matchedCol = validColumns.find(
        (vc) => vc.toLowerCase() === candidateCol.toLowerCase(),
      );
      if (!matchedCol) {
        // Not a valid column, so it's not a column filter. Escape the colon by wrapping the whole thing in quotes
        const qIdx = quotedLiterals.length;
        const fullLiteral = `${candidateCol}:${restoreQuotes(val, true)}`;
        quotedLiterals.push(`"${fullLiteral.replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__`;
      }
      let safeVal = val;
      if (val.includes(":")) {
        const vIdx = quotedLiterals.length;
        quotedLiterals.push(`"${restoreQuotes(val, true).replace(/"/g, '""')}"`);
        safeVal = `__FTS_QUOTE_${String(vIdx)}__`;
      }
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedCol)) {
        return `${prefix}${matchedCol}:${safeVal}`;
      }
      const qIdx = quotedLiterals.length;
      quotedLiterals.push(`"${matchedCol.replace(/"/g, '""')}"`);
      return `${prefix}__FTS_QUOTE_${String(qIdx)}__:${safeVal}`;
    });
  } else {
    clean = clean.replace(
      /(^|\s|AND |OR |NOT |\()([^\s(),:]+):(?=\()/gi,
      (match: string, prefix: string, col: string) => {
        if (!/^__FTS_QUOTE_\d+__$/.test(col) && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col)) {
          return match;
        }
        const qIdx = quotedLiterals.length;
        quotedLiterals.push(`"${restoreQuotes(col, true).replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__ AND `;
      },
    );
    clean = clean.replace(
      /(^|\s|AND |OR |NOT |\()([^\s(),:]+):([^\s(),]+)/gi,
      (match: string, prefix: string, col: string, val: string) => {
        if (
          !/^__FTS_QUOTE_\d+__$/.test(col) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col) &&
          !val.includes(":")
        ) {
          return match;
        }
        const qIdx = quotedLiterals.length;
        const fullLiteral = `${restoreQuotes(col, true)}:${restoreQuotes(val, true)}`;
        quotedLiterals.push(`"${fullLiteral.replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__`;
      },
    );
  }

  // 7. Prevent FTS5 syntax errors from bare commas.
  // A comma is only valid syntax when used as the distance parameter in NEAR(..., N).
  clean = clean.replace(/,(?!\s*\d+\s*\))/g, " ");

  // 7.5. Ensure parenthesized groups have explicit boolean operators when adjacent to terms/groups.
  // In FTS5's grammar, parenthesized expressions `( ... )` are `expr` (not `phrase`), so adjacent
  // tokens before `(` or after `)` without an explicit operator cause FTS5 syntax errors.
  clean = clean.replace(
    /\)\s*(?![)\s]|(?:AND|OR|NOT)\b(?=\s|\(|$)|$)/g,
    ") AND ",
  );
  clean = clean.replace(
    /(^|[\s(:])([^\s(:]+)\s*(?=\()/g,
    (_match: string, prefix: string, token: string) => {
      if (/^(?:AND|OR|NOT)$/.test(token)) {
        return `${prefix}${token} `;
      }
      if (token === "NEAR") {
        return `${prefix}NEAR`;
      }
      return `${prefix}${token} AND `;
    },
  );

  // 8. Wrap words containing special chars in double quotes if not already quoted.
  // This prevents FTS5 syntax errors (e.g. from dangling single quotes).
  // Also wrap reserved operators (AND/OR/NOT) if used as search terms (e.g. title:AND or AND*)
  clean = clean.replace(
    /(^|[\s(:])(?!")([^\s":(),]+?)(?!")(\*?)(?=[\s),]|$)/g,
    (match: string, prefix: string, word: string, ast: string) => {
      if (/^__FTS_QUOTE_\d+__$/.test(word)) {
        return match;
      }
      const isOperator = /^(AND|OR|NOT)$/i.test(word);

      // If it's a bare operator (not a column filter, no asterisk), leave it as an operator
      if (isOperator && prefix !== ":" && ast === "") {
        return match;
      }

      // Wrap if it contains non-alphanumerics (excluding FTS syntax chars like (),) OR if it's an operator used as a search term
      if (/[^a-zA-Z0-9_(),]/.test(word) || isOperator) {
        return `${prefix}"${word}"${ast}`;
      }

      return match;
    },
  );

  // 9. Restore double-quoted literals and normalize spacing around parens/asterisks
  clean = restoreQuotes(clean, false);
  clean = clean.replace(/"\s+\*/g, '"*');
  clean = clean.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");

  return clean.replace(/\s+/g, " ").trim();
}
