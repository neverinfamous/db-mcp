/**
 * FTS5 Query Sanitizer
 *
 * Sanitizes FTS5 search queries by balancing quotes/parentheses, normalizing
 * operators, and escaping invalid column filters or special characters.
 */

function normalizeAndExtractQuotes(
  query: string,
  quotedLiterals: string[],
): string {
  let clean = query.replaceAll("\x00", " ").replace(/\s+/g, " ").trim();
  clean = clean.replace(/""+/g, " ").replace(/\s+/g, " ").trim();
  const quoteCount = (clean.match(/"/g) ?? []).length;
  if (quoteCount % 2 !== 0) {
    clean = clean.replace(/"/g, "");
  }

  clean = clean
    .replace(/\bAND\s+NOT\b/gi, "NOT")
    .replace(/(?:\s+(?:AND|OR|NOT)\b){2,}\s+/gi, " AND ");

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
  return clean.replace(/\s+/g, " ").trim();
}

function cleanParensColonsAndOperators(initial: string): string {
  let clean = initial;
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

  clean = clean.replace(/\bAND\s+NOT\b/gi, "NOT");
  let prev = "";
  while (clean !== prev) {
    prev = clean;
    clean = clean.replace(/\(\s*\)/g, " ").trim();
    clean = clean.replace(/(^|\s):+(?=\s|\)|$)/g, " ").trim();
    clean = clean.replace(/(^|[^a-zA-Z0-9_]):+/g, "$1").trim();
    clean = clean.replace(/:+(?=\s|\)|$)/g, "").trim();
    clean = clean.replace(/(^|[\s(])\*+/g, "$1");
    clean = clean.replace(/([():])\*+/g, "$1");
    clean = clean.replace(/\*+/g, "*");
    clean = clean.replace(/\*(?=[^\s)])/g, "");
    clean = clean.replace(/((?:^|\()\s*)(?:AND|OR|NOT)\b(?=\s|\)|$)/gi, "$1");
    clean = clean.replace(/(?:^|\s|\()(?:AND|OR|NOT)\b(\s*(?:\)|$))/gi, "$1");
    clean = clean.replace(/(?:\s+(?:AND|OR|NOT)\b){2,}\s+/gi, " AND ");
    clean = clean.replace(/\s+/g, " ").trim();
  }
  return clean;
}

function sanitizeFtsColumnFiltersWithSchema(
  initial: string,
  validColumns: string[],
  quotedLiterals: string[],
  restoreQuotes: (str: string, stripOuterQuotes?: boolean) => string,
): string {
  const colGroupRegex = /(^|\s|AND |OR |NOT |\()([^\s(),:]+):(?=\()/gi;
  let clean = initial.replace(
    colGroupRegex,
    (_match: string, prefix: string, col: string) => {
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
    },
  );

  const colFilterRegex = /(^|\s|AND |OR |NOT |\()([^\s(),:]+):([^\s(),]+)/gi;
  clean = clean.replace(
    colFilterRegex,
    (_match: string, prefix: string, col: string, val: string) => {
      const candidateCol = restoreQuotes(col, true);
      const matchedCol = validColumns.find(
        (vc) => vc.toLowerCase() === candidateCol.toLowerCase(),
      );
      if (!matchedCol) {
        const qIdx = quotedLiterals.length;
        const fullLiteral = `${candidateCol}:${restoreQuotes(val, true)}`;
        quotedLiterals.push(`"${fullLiteral.replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__`;
      }
      let safeVal = val;
      if (val.includes(":")) {
        const vIdx = quotedLiterals.length;
        quotedLiterals.push(
          `"${restoreQuotes(val, true).replace(/"/g, '""')}"`,
        );
        safeVal = `__FTS_QUOTE_${String(vIdx)}__`;
      }
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedCol)) {
        return `${prefix}${matchedCol}:${safeVal}`;
      }
      const qIdx = quotedLiterals.length;
      quotedLiterals.push(`"${matchedCol.replace(/"/g, '""')}"`);
      return `${prefix}__FTS_QUOTE_${String(qIdx)}__:${safeVal}`;
    },
  );
  return clean;
}

function sanitizeFtsColumnFiltersUnchecked(
  initial: string,
  quotedLiterals: string[],
  restoreQuotes: (str: string, stripOuterQuotes?: boolean) => string,
): string {
  let clean = initial.replace(
    /(^|\s|AND |OR |NOT |\()([^\s(),:]+):(?=\()/gi,
    (match: string, prefix: string, col: string) => {
      if (
        !/^__FTS_QUOTE_\d+__$/.test(col) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col)
      ) {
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
  return clean;
}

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

  const quotedLiterals: string[] = [];
  const restoreQuotes = (str: string, stripOuterQuotes = false): string =>
    str.replace(/__FTS_QUOTE_(\d+)__/g, (_m: string, idxStr: string) => {
      const lit = quotedLiterals[Number(idxStr)] ?? "";
      return stripOuterQuotes ? lit.replace(/"/g, "") : lit;
    });

  let clean = normalizeAndExtractQuotes(query, quotedLiterals);
  clean = cleanParensColonsAndOperators(clean);

  clean =
    validColumns && validColumns.length > 0
      ? sanitizeFtsColumnFiltersWithSchema(
          clean,
          validColumns,
          quotedLiterals,
          restoreQuotes,
        )
      : sanitizeFtsColumnFiltersUnchecked(clean, quotedLiterals, restoreQuotes);

  clean = clean.replace(/,(?!\s*\d+\s*\))/g, " ");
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

  clean = clean.replace(
    /(^|[\s(:])(?!")([^\s":(),]+?)(?!")(\*?)(?=[\s),]|$)/g,
    (match: string, prefix: string, word: string, ast: string) => {
      if (/^__FTS_QUOTE_\d+__$/.test(word)) {
        return match;
      }
      const isOperator = /^(AND|OR|NOT)$/i.test(word);
      if (isOperator && prefix !== ":" && ast === "") {
        return match;
      }
      if (/[^a-zA-Z0-9_(),]/.test(word) || isOperator) {
        return `${prefix}"${word}"${ast}`;
      }
      return match;
    },
  );

  clean = restoreQuotes(clean, false);
  clean = clean.replace(/"\s+\*/g, '"*');
  clean = clean.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");

  return clean.replace(/\s+/g, " ").trim();
}
