/**
 * Index Determinism Guard
 *
 * SQLite only rejects "slow-changing" date/time functions (e.g. `date('now')`,
 * `CURRENT_TIMESTAMP`) in index expressions / partial index WHERE clauses when
 * the expression is actually evaluated. On an EMPTY table, `CREATE INDEX`
 * therefore succeeds, but every subsequent INSERT/UPDATE fails with
 * "non-deterministic use of date() in an index". This module detects such
 * time-dependent usage up-front so the index is never created.
 */

import { ValidationError } from "../../../../utils/errors/index.js";

const DATE_TIME_FUNCTIONS = new Set([
  "date",
  "time",
  "datetime",
  "julianday",
  "unixepoch",
  "strftime",
  "timediff",
]);

/** Functions that default to 'now' when called with zero arguments. */
const ZERO_ARG_NOW_FUNCTIONS = new Set([
  "date",
  "time",
  "datetime",
  "julianday",
  "unixepoch",
  "strftime",
]);

/**
 * String literal arguments/modifiers that SQLite's `date.c` marks as
 * non-deterministic at evaluation time (`non-deterministic use of %s() in %s`).
 */
const NON_DETERMINISTIC_DATE_ARGS = new Set([
  "'now'",
  "'localtime'",
  "'utc'",
]);

interface ExprFrame {
  fnName: string | null;
  argCount: number;
  curArgTokenCount: number;
  curArgLiteral: string | null;
  firstArgStart: number;
}

const SQL_KEYWORD_CURRENT_RE = /^CURRENT_(?:TIMESTAMP|DATE|TIME)$/i;

function isWordStartChar(cc: number): boolean {
  return (cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || cc === 95;
}

function isWordContChar(cc: number): boolean {
  return isWordStartChar(cc) || (cc >= 48 && cc <= 57);
}

function skipQuotedIdentEnd(expr: string, start: number, openCh: string): number {
  const closeCh = openCh === "[" ? "]" : openCh;
  let i = start + 1;
  while (i < expr.length) {
    if (expr[i] === closeCh) {
      if (closeCh !== "]" && expr[i + 1] === closeCh) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return expr.length;
}

function readSingleQuotedEnd(expr: string, start: number): number {
  let i = start + 1;
  while (i < expr.length) {
    if (expr[i] === "'") {
      if (expr[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return expr.length;
}

function maskSingleArgIdentifiers(exprSlice: string): string {
  let out = "";
  let inQuote: string | null = null;
  for (let i = 0; i < exprSlice.length; i++) {
    const ch = exprSlice.charAt(i);
    if (inQuote !== null) {
      const closer = inQuote === "[" ? "]" : inQuote;
      if (ch === closer) {
        if (inQuote !== "[" && exprSlice.charAt(i + 1) === closer) {
          out += inQuote === "'" ? ch + ch : "  ";
          i++;
          continue;
        }
        out += inQuote === "'" ? ch : " ";
        inQuote = null;
        continue;
      }
      out += inQuote === "'" ? ch : " ";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = ch;
      out += ch === "'" ? ch : " ";
      continue;
    }
    out += ch;
  }
  return out.trim();
}

function evaluatePoppedFrame(
  frame: ExprFrame,
  parent: ExprFrame | undefined,
  expr: string,
  closeIdx: number,
): string | null {
  if (frame.fnName !== null) {
    const totalArgs =
      frame.argCount === 0 && frame.curArgTokenCount === 0 ? 0 : frame.argCount + 1;
    if (totalArgs === 0 && ZERO_ARG_NOW_FUNCTIONS.has(frame.fnName)) {
      return `${frame.fnName}()`;
    }
    if (frame.fnName === "strftime" && totalArgs === 1) {
      return `strftime(${maskSingleArgIdentifiers(expr.slice(frame.firstArgStart, closeIdx))})`;
    }
    if (frame.curArgLiteral !== null) {
      return `${frame.fnName}(${frame.curArgLiteral})`;
    }
    if (parent !== undefined) {
      parent.curArgTokenCount++;
      parent.curArgLiteral = null;
    }
    return null;
  }
  if (parent !== undefined) {
    const isSingleWrappedLit =
      parent.curArgTokenCount === 0 &&
      frame.argCount === 0 &&
      frame.curArgTokenCount === 1 &&
      frame.curArgLiteral !== null;
    parent.curArgTokenCount++;
    parent.curArgLiteral = isSingleWrappedLit ? frame.curArgLiteral : null;
  }
  return null;
}

function bumpArgToken(top: ExprFrame | undefined, lit: string | null): void {
  if (top !== undefined) {
    top.curArgTokenCount++;
    top.curArgLiteral = lit;
  }
}

function evaluateRemainingFrames(stack: ExprFrame[], expr: string): string | null {
  for (let k = stack.length - 1; k >= 1; k--) {
    const frame = stack[k];
    if (frame !== undefined) {
      const usage = evaluatePoppedFrame(frame, stack[k - 1], expr, expr.length);
      if (usage !== null) return usage;
    }
  }
  return null;
}

/**
 * Return a description of the first time-dependent construct found, or null.
 * Single-pass O(N) stack evaluator avoiding O(N^2) rescanning on nested calls.
 */
export function findTimeDependentUsage(expr: string): string | null {
  const stack: ExprFrame[] = [
    { fnName: null, argCount: 0, curArgTokenCount: 0, curArgLiteral: null, firstArgStart: 0 },
  ];
  let pendingFnName: string | null = null;
  let i = 0;

  while (i < expr.length) {
    const cc = expr.charCodeAt(i);
    if (cc === 32 || (cc >= 9 && cc <= 13)) { i++; continue; }
    const ch = expr.charAt(i);
    const top = stack[stack.length - 1];
    if (ch === '"' || ch === "`" || ch === "[") {
      pendingFnName = null;
      bumpArgToken(top, null);
      i = skipQuotedIdentEnd(expr, i, ch);
      continue;
    }
    if (ch === "'") {
      pendingFnName = null;
      const end = readSingleQuotedEnd(expr, i);
      const litLower = expr.slice(i, end).toLowerCase();
      bumpArgToken(top, top?.curArgTokenCount === 0 && NON_DETERMINISTIC_DATE_ARGS.has(litLower) ? litLower : null);
      i = end;
      continue;
    }
    if (isWordStartChar(cc)) {
      let end = i + 1;
      while (end < expr.length && isWordContChar(expr.charCodeAt(end))) end++;
      const word = expr.slice(i, end);
      if (SQL_KEYWORD_CURRENT_RE.test(word)) return word.toUpperCase();
      pendingFnName = /^[A-Za-z_]+$/.test(word) ? word.toLowerCase() : null;
      bumpArgToken(top, null);
      i = end;
      continue;
    }
    const fnForParen = pendingFnName;
    pendingFnName = null;
    if (ch === "(") {
      stack.push({
        fnName: fnForParen !== null && DATE_TIME_FUNCTIONS.has(fnForParen) ? fnForParen : null,
        argCount: 0,
        curArgTokenCount: 0,
        curArgLiteral: null,
        firstArgStart: i + 1,
      });
    } else if (ch === "," && top !== undefined && stack.length > 1) {
      if (top.fnName !== null && top.curArgLiteral !== null) return `${top.fnName}(${top.curArgLiteral})`;
      top.argCount++;
      top.curArgTokenCount = 0;
      top.curArgLiteral = null;
    } else if (ch === ")" && stack.length > 1) {
      const popped = stack.pop();
      if (popped !== undefined) {
        const usage = evaluatePoppedFrame(popped, stack[stack.length - 1], expr, i);
        if (usage !== null) return usage;
      }
    } else {
      bumpArgToken(top, null);
    }
    i++;
  }

  return evaluateRemainingFrames(stack, expr);
}

/**
 * Throw a NON_DETERMINISTIC_FUNCTION ValidationError if the expression uses a
 * time-dependent function that SQLite prohibits in indexes.
 */
export function assertDeterministicIndexExpression(
  expr: string,
  context: "index expression" | "partial index WHERE clause",
): void {
  const usage = findTimeDependentUsage(expr);
  if (usage !== null) {
    throw new ValidationError(
      `Non-deterministic function '${usage}' is prohibited in ${context}`,
      "NON_DETERMINISTIC_FUNCTION",
      {
        suggestion:
          "Time-dependent functions (date/time/datetime/julianday/unixepoch/strftime with 'now', or CURRENT_TIMESTAMP/CURRENT_DATE/CURRENT_TIME) cannot be used in indexes. Use a fixed literal date instead, e.g. date('2025-01-01').",
      },
    );
  }
}
