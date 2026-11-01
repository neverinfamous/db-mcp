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

function unwrapOuterParens(arg: string): string {
  let s = arg.trim();
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < s.length - 1; i++) {
      const ch = s.charAt(i);
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          balanced = false;
          break;
        }
      }
    }
    if (!balanced || depth !== 1) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

/**
 * Build two position-aligned views of the expression:
 * - `withStrings`: quoted identifiers blanked, single-quoted literals kept
 * - `bare`: both quoted identifiers and string literals blanked
 */
function maskExpression(expr: string): { withStrings: string; bare: string } {
  let withStrings = "";
  let bare = "";
  let inQuote: string | null = null;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr.charAt(i);
    if (inQuote !== null) {
      const closer = inQuote === "[" ? "]" : inQuote;
      if (ch === closer) {
        if (inQuote !== "[" && expr.charAt(i + 1) === closer) {
          // Escaped quote — keep both chars
          withStrings += inQuote === "'" ? ch + ch : "  ";
          bare += "  ";
          i++;
          continue;
        }
        withStrings += inQuote === "'" ? ch : " ";
        bare += " ";
        inQuote = null;
        continue;
      }
      withStrings += inQuote === "'" ? ch : " ";
      bare += " ";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = ch;
      withStrings += ch === "'" ? ch : " ";
      bare += " ";
      continue;
    }
    withStrings += ch;
    bare += ch;
  }
  return { withStrings, bare };
}

/** Split the argument list starting right after an opening paren. */
function extractArgs(withStrings: string, bare: string, start: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = start; i < bare.length; i++) {
    const ch = bare.charAt(i);
    if (ch === "(") depth++;
    if (ch === ")") {
      if (depth === 0) break;
      depth--;
    }
    if (ch === "," && depth === 0) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += withStrings.charAt(i);
  }
  args.push(current.trim());
  return args.length === 1 && args[0] === "" ? [] : args;
}

/**
 * Return a description of the first time-dependent construct found, or null.
 */
export function findTimeDependentUsage(expr: string): string | null {
  const { withStrings, bare } = maskExpression(expr);

  const keywordMatch = /\bcurrent_(?:timestamp|date|time)\b/i.exec(bare);
  if (keywordMatch !== null) {
    return keywordMatch[0].toUpperCase();
  }

  const fnPattern = /\b([A-Za-z_]+)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = fnPattern.exec(bare)) !== null) {
    const fnName = (match[1] ?? "").toLowerCase();
    if (!DATE_TIME_FUNCTIONS.has(fnName)) continue;
    const args = extractArgs(withStrings, bare, match.index + match[0].length);
    if (args.length === 0 && ZERO_ARG_NOW_FUNCTIONS.has(fnName)) {
      return `${fnName}()`;
    }
    if (fnName === "strftime" && args.length === 1) {
      return `strftime(${args[0]})`;
    }
    for (const rawArg of args) {
      const unwrapped = unwrapOuterParens(rawArg).toLowerCase();
      if (NON_DETERMINISTIC_DATE_ARGS.has(unwrapped)) {
        return `${fnName}(${unwrapped})`;
      }
    }
  }
  return null;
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
