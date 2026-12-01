/**
 * Expression Table-Reference Normalization
 *
 * Single-pass linear-time helper for stripping redundant `schema.table.` qualifiers
 * inside validated SQL expression strings (skipping single-quoted string literals).
 */

import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

interface ExprToken {
  isIdent: boolean;
  text: string;
}

function findClosingExprDelim(
  expr: string,
  startIdx: number,
  delim: string,
  allowDoubled: boolean,
): number {
  let j = startIdx;
  while (j < expr.length) {
    const idx = expr.indexOf(delim, j);
    if (idx === -1) return -1;
    if (allowDoubled && expr[idx + 1] === delim) {
      j = idx + 2;
      continue;
    }
    return idx;
  }
  return -1;
}

function isBareExprWordChar(cc: number): boolean {
  return (
    (cc >= 65 && cc <= 90) ||
    (cc >= 97 && cc <= 122) ||
    (cc >= 48 && cc <= 57) ||
    cc === 95
  );
}

function tokenizeExprForTableNorm(expr: string): ExprToken[] {
  const tokens: ExprToken[] = [];
  let i = 0;
  let noSingle = false;
  let noDouble = false;
  let noBacktick = false;
  let noBracket = false;
  while (i < expr.length) {
    const ch = expr[i] ?? "";
    if (ch === "'" && !noSingle) {
      const close = findClosingExprDelim(expr, i + 1, "'", true);
      if (close === -1) {
        noSingle = true;
      } else {
        tokens.push({ isIdent: false, text: expr.slice(i, close + 1) });
        i = close + 1;
        continue;
      }
    }
    if (
      (ch === '"' && !noDouble) ||
      (ch === "`" && !noBacktick) ||
      (ch === "[" && !noBracket)
    ) {
      const delim = ch === "[" ? "]" : ch;
      const close = findClosingExprDelim(expr, i + 1, delim, ch !== "[");
      if (close === -1) {
        if (ch === '"') noDouble = true;
        else if (ch === "`") noBacktick = true;
        else noBracket = true;
      } else {
        const end = close + 1;
        tokens.push({ isIdent: end - i > 2, text: expr.slice(i, end) });
        i = end;
        continue;
      }
    }
    const cc = expr.charCodeAt(i);
    if ((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || cc === 95) {
      let end = i + 1;
      while (end < expr.length && isBareExprWordChar(expr.charCodeAt(end))) {
        end++;
      }
      tokens.push({ isIdent: true, text: expr.slice(i, end) });
      i = end;
      continue;
    }
    tokens.push({ isIdent: false, text: ch });
    i++;
  }
  return tokens;
}

/**
 * Strip `schema.table.` qualifiers from three-part references matching
 * `resolvedSchema.resolvedTableName` while preserving single-quoted literals.
 */
export function normalizeExpressionTableReferences(
  expr: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): string {
  if (
    resolvedSchema === undefined ||
    resolvedSchema === null ||
    resolvedSchema === "" ||
    !expr.includes(".")
  ) {
    return expr;
  }
  const tokens = tokenizeExprForTableNorm(expr);
  const schemaLower = resolvedSchema.toLowerCase();
  const tableLower = resolvedTableName.toLowerCase();
  const quotedTable = quoteSingleIdentifier(resolvedTableName);
  const out: string[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const t0 = tokens[k];
    const t1 = tokens[k + 1];
    const t2 = tokens[k + 2];
    const t3 = tokens[k + 3];
    const t4 = tokens[k + 4];
    if (
      tokens[k - 1]?.text !== "." &&
      t0?.isIdent === true &&
      t1?.text === "." &&
      t2?.isIdent === true &&
      t3?.text === "." &&
      t4?.isIdent === true &&
      unquoteIdentifier(t0.text).toLowerCase() === schemaLower &&
      unquoteIdentifier(t2.text).toLowerCase() === tableLower
    ) {
      out.push(`${quotedTable}.${t4.text}`);
      k += 4;
      continue;
    }
    if (t0 !== undefined) out.push(t0.text);
  }
  return out.join("");
}
