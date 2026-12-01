/**
 * db-mcp — Code Mode Auto-Return Transform
 *
 * Transforms user code so the last expression statement is implicitly
 * returned from the async IIFE wrapper.  Mimics Node REPL / Chrome
 * DevTools semantics where bare expressions surface their value.
 *
 * Uses Acorn to locate exact top-level statement boundaries inside the
 * wrapper block so multiline template literals, strings containing `;`,
 * unbalanced parens in strings/comments, and trailing comments work
 * without lexical corruption.
 */

import * as acorn from "acorn";

const WRAPPER_PREFIX = "async function __wrapper() {\n";

/** Extract the 0-based start offset of a trailing ExpressionStatement from a parsed wrapper AST. */
export function extractLastExpressionStartFromAst(
  ast: unknown,
): number | null {
  if (
    typeof ast !== "object" ||
    ast === null ||
    !("body" in ast) ||
    !Array.isArray(ast.body)
  ) {
    return null;
  }
  const fnNode: unknown = ast.body[0];
  if (
    typeof fnNode !== "object" ||
    fnNode === null ||
    !("body" in fnNode) ||
    typeof fnNode.body !== "object" ||
    fnNode.body === null ||
    !("body" in fnNode.body) ||
    !Array.isArray(fnNode.body.body)
  ) {
    return null;
  }
  const stmts: unknown[] = fnNode.body.body;
  const lastStmt: unknown = stmts[stmts.length - 1];
  if (
    typeof lastStmt === "object" &&
    lastStmt !== null &&
    "type" in lastStmt &&
    lastStmt.type === "ExpressionStatement" &&
    "start" in lastStmt &&
    typeof lastStmt.start === "number"
  ) {
    return lastStmt.start - WRAPPER_PREFIX.length;
  }
  return null;
}

function extractLastExpressionStart(trimmedCode: string): number | null {
  try {
    const ast: unknown = acorn.parse(`${WRAPPER_PREFIX}${trimmedCode}\n}`, {
      ecmaVersion: "latest",
      sourceType: "script",
    });
    return extractLastExpressionStartFromAst(ast);
  } catch {
    return null;
  }
}

/** Apply auto-return rewrite using a previously located expression start offset. */
export function applyAutoReturnAt(
  code: string,
  trimmed: string,
  exprStart: number | null,
): string {
  if (exprStart === null || exprStart < 0 || exprStart >= trimmed.length) {
    return code;
  }

  const before = trimmed.slice(0, exprStart);
  const lastStmt = trimmed.slice(exprStart);
  if (!before) {
    return `return ${lastStmt}`;
  }
  return `${before}return ${lastStmt}`;
}

/**
 * Transform user code so the last expression statement gets an
 * implicit `return`, enabling the IIFE wrapper to propagate the value.
 */
export function transformAutoReturn(code: string): string {
  const trimmed = code.trimEnd();
  if (!trimmed) return code;

  const exprStart = extractLastExpressionStart(trimmed);
  return applyAutoReturnAt(code, trimmed, exprStart);
}
