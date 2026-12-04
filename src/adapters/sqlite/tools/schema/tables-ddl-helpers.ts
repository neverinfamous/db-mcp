/**
 * Table DDL Parsing and Validation Helpers
 */

import { unquoteIdentifier } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";

export function validateParenthesizedDdlExpression(expr: string, label: string): void {
  if (expr.trim() === "" || expr.includes("\x00")) {
    throw new ValidationError(
      `Invalid ${label}: expression cannot be empty or contain null bytes`,
    );
  }
  let depth = 0;
  let inQuote: string | null = null;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i] ?? "";
    const next = expr[i + 1] ?? "";
    if (inQuote !== null) {
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (next === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === "-" && next === "-") {
      const nlIdx = expr.indexOf("\n", i + 2);
      if (nlIdx === -1) {
        throw new ValidationError(
          `Invalid ${label}: cannot end with an unterminated SQL line comment`,
        );
      }
      i = nlIdx;
    } else if (ch === "/" && next === "*") {
      const closeIdx = expr.indexOf("*/", i + 2);
      if (closeIdx === -1) {
        throw new ValidationError(
          `Invalid ${label}: contains an unclosed block comment`,
        );
      }
      i = closeIdx + 1;
    } else if (ch === ";") {
      throw new ValidationError(
        "Multiple stacked statements are not allowed.",
        "DB_DANGEROUS_PATTERN",
      );
    } else if (ch === "," && depth === 0) {
      throw new ValidationError(
        `Invalid ${label}: contains an unparenthesized comma outside of function arguments`,
        "DB_DANGEROUS_PATTERN",
      );
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) {
        throw new ValidationError(
          `Invalid ${label}: contains unbalanced parentheses`,
        );
      }
    }
  }
  if (inQuote !== null || depth !== 0) {
    throw new ValidationError(
      `Invalid ${label}: contains unbalanced parentheses or quotes`,
    );
  }
}

export function skipDdlQuotedOrComment(ddl: string, idx: number): number {
  const ch = ddl[idx];
  const next = ddl[idx + 1] ?? "";
  if (ch === "'" || ch === '"' || ch === "`") {
    let i = idx + 1;
    while (i < ddl.length) {
      if (ddl[i] === ch) {
        if (ddl[i + 1] === ch) {
          i += 2;
          continue;
        }
        return i + 1;
      }
      i++;
    }
    return i;
  }
  if (ch === "[") {
    let i = idx + 1;
    while (i < ddl.length) {
      if (ddl[i] === "]") {
        if (ddl[i + 1] === "]") {
          i += 2;
          continue;
        }
        return i + 1;
      }
      i++;
    }
    return i;
  }
  if (ch === "-" && next === "-") {
    let i = idx + 2;
    while (i < ddl.length && ddl[i] !== "\n" && ddl[i] !== "\r") i++;
    return i;
  }
  if (ch === "/" && next === "*") {
    let i = idx + 2;
    while (i < ddl.length && !(ddl[i] === "*" && ddl[i + 1] === "/")) i++;
    return Math.min(ddl.length, i + 2);
  }
  return idx;
}

export function findMatchingClosingParen(text: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const nextIdx = skipDdlQuotedOrComment(text, i);
    if (nextIdx > i) {
      i = nextIdx;
      continue;
    }
    const ch = text[i];
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

const CONSTRAINT_NAME_PREFIX_RE =
  /^CONSTRAINT\s+(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*|"(?:""|[^"])+"|'(?:''|[^'])+'|`(?:``|[^`])+`|\[[^\]]+\])\s+/i;

export function unwrapOuterConstraintKeyword(
  expr: string,
  kind: "check" | "generated",
): { expr: string; inferredGeneratedType?: "STORED" | "VIRTUAL" } {
  const trimmed = expr.trim();
  const constraintPrefixMatch = CONSTRAINT_NAME_PREFIX_RE.exec(trimmed);
  const withoutConstraintName = constraintPrefixMatch
    ? trimmed.slice(constraintPrefixMatch[0].length).trim()
    : trimmed;
  const prefixMatch =
    kind === "check"
      ? /^CHECK\s*\(/i.exec(withoutConstraintName)
      : /^(?:(?:GENERATED\s+ALWAYS\s+)?AS\s*)?\(/i.exec(withoutConstraintName);
  if (!prefixMatch) {
    return { expr };
  }
  const hasKeywordPrefix =
    prefixMatch[0].length > 1 || constraintPrefixMatch !== null;
  const openIdx = prefixMatch[0].length - 1;
  const closeIdx = findMatchingClosingParen(withoutConstraintName, openIdx);
  if (closeIdx === -1) {
    return { expr };
  }
  const afterClose = withoutConstraintName.slice(closeIdx + 1).trim();
  if (afterClose === "" && hasKeywordPrefix) {
    return {
      expr: withoutConstraintName.slice(openIdx + 1, closeIdx).trim(),
    };
  }
  if (kind === "generated" && /^(?:STORED|VIRTUAL)$/i.test(afterClose)) {
    const inferredGeneratedType =
      afterClose.toUpperCase() === "STORED" ? "STORED" : "VIRTUAL";
    return {
      expr: withoutConstraintName.slice(openIdx + 1, closeIdx).trim(),
      inferredGeneratedType,
    };
  }
  return { expr };
}

function splitCreateTableBodyItems(ddl: string): string[] {
  let i = 0;
  let bodyStart = -1;
  while (i < ddl.length) {
    const nextIdx = skipDdlQuotedOrComment(ddl, i);
    if (nextIdx > i) {
      i = nextIdx;
      continue;
    }
    if (ddl[i] === "(") {
      bodyStart = i + 1;
      break;
    }
    i++;
  }
  if (bodyStart === -1) return [];

  const items: string[] = [];
  let depth = 1;
  let itemStart = bodyStart;
  i = bodyStart;
  while (i < ddl.length && depth > 0) {
    const nextIdx = skipDdlQuotedOrComment(ddl, i);
    if (nextIdx > i) {
      i = nextIdx;
      continue;
    }
    const ch = ddl[i];
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        items.push(ddl.slice(itemStart, i));
        break;
      }
    } else if (ch === "," && depth === 1) {
      items.push(ddl.slice(itemStart, i));
      itemStart = i + 1;
    }
    i++;
  }
  return items;
}

function skipWhitespaceAndDdlComments(text: string, start: number): number {
  let pos = start;
  while (pos < text.length) {
    if (/\s/.test(text[pos] ?? "")) {
      pos++;
      continue;
    }
    if (
      (text[pos] === "-" && text[pos + 1] === "-") ||
      (text[pos] === "/" && text[pos + 1] === "*")
    ) {
      pos = skipDdlQuotedOrComment(text, pos);
      continue;
    }
    break;
  }
  return pos;
}

function readColumnDefIdentifier(
  item: string,
): { ident: string; pos: number } | undefined {
  let pos = skipWhitespaceAndDdlComments(item, 0);
  if (pos >= item.length) return undefined;

  const firstCh = item[pos];
  if (
    firstCh === '"' ||
    firstCh === "'" ||
    firstCh === "`" ||
    firstCh === "["
  ) {
    const endToken = skipDdlQuotedOrComment(item, pos);
    return { ident: unquoteIdentifier(item.slice(pos, endToken)), pos: endToken };
  }
  const startToken = pos;
  while (pos < item.length && !/[\s,()"'`[\]]/.test(item[pos] ?? "")) {
    if (
      (item[pos] === "-" && item[pos + 1] === "-") ||
      (item[pos] === "/" && item[pos + 1] === "*")
    ) {
      break;
    }
    pos++;
  }
  return { ident: item.slice(startToken, pos), pos };
}

function extractGeneratedAsFromItem(
  item: string,
  startPos: number,
): string | undefined {
  let pos = startPos;
  let colDepth = 0;
  while (pos < item.length) {
    const nextIdx = skipDdlQuotedOrComment(item, pos);
    if (nextIdx > pos) {
      pos = nextIdx;
      continue;
    }
    const ch = item[pos];
    if (ch === "(") {
      colDepth++;
      pos++;
      continue;
    }
    if (ch === ")") {
      colDepth = Math.max(0, colDepth - 1);
      pos++;
      continue;
    }
    const prevCh = pos > 0 ? (item[pos - 1] ?? "") : " ";
    if (
      colDepth === 0 &&
      /[\s)/"'`\]]/.test(prevCh) &&
      /^AS(?=[\s(]|--|\/\*)/i.test(item.slice(pos))
    ) {
      const lookahead = skipWhitespaceAndDdlComments(item, pos + 2);
      if (item[lookahead] === "(") {
        const closeIdx = findMatchingClosingParen(item, lookahead);
        if (closeIdx !== -1) {
          return item.slice(lookahead + 1, closeIdx).trim();
        }
      }
    }
    pos++;
  }
  return undefined;
}

/**
 * Extract generated column expression from SQLite table DDL.
 * Supports:
 * - Both `GENERATED ALWAYS AS (...)` and shorthand `AS (...)`
 * - Parameterized types with commas like `DECIMAL(10, 2)` or untyped columns
 * - Column names quoted with quotes, backticks, brackets, or unquoted (including Unicode)
 * - Arbitrary parenthesis nesting before `AS (...)` and quoted string literals
 */
export function extractGeneratedExpression(
  ddl: string,
  colName: string,
): string | undefined {
  if (!ddl || !colName) return undefined;

  for (const item of splitCreateTableBodyItems(ddl)) {
    const leading = readColumnDefIdentifier(item);
    if (leading?.ident.toLowerCase() !== colName.toLowerCase()) {
      continue;
    }
    const expr = extractGeneratedAsFromItem(item, leading.pos);
    if (expr !== undefined) return expr;
  }

  return undefined;
}
