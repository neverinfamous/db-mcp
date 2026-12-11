/**
 * Lexically strip JS comments while preserving string literals,
 * template literals, and RegExp literals so patterns with slashes
 * never toggle comment mode and hide trailing code from static checks.
 */

import * as acorn from "acorn";

type JsLexMode =
  | "normal"
  | "single"
  | "double"
  | "template"
  | "regex"
  | "regexClass"
  | "lineComment"
  | "blockComment";

const REGEX_PRECEDER_PUNCT = new Set([
  "(",
  ")",
  "[",
  "{",
  "}",
  ",",
  ";",
  ":",
  "=",
  "!",
  "&",
  "|",
  "?",
  "+",
  "-",
  "*",
  "/",
  "%",
  "^",
  "~",
  "<",
  ">",
]);

const REGEX_PRECEDER_KEYWORDS = new Set([
  "return",
  "throw",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "case",
  "else",
  "await",
  "yield",
  "new",
  "do",
  "of",
]);

function isRegexLiteralStart(out: string): boolean {
  let i = out.length - 1;
  while (i >= 0 && /\s/.test(out[i] ?? "")) i--;
  if (i < 0) return true;
  const last = out[i] ?? "";
  if (REGEX_PRECEDER_PUNCT.has(last)) return true;
  const end = i + 1;
  while (i >= 0 && /[A-Za-z0-9_$]/.test(out[i] ?? "")) i--;
  const word = out.slice(i + 1, end);
  return word.length > 0 && REGEX_PRECEDER_KEYWORDS.has(word);
}

function advanceEscapeOrChar(
  code: string,
  index: number,
  stopChar: string,
): { chunk: string; nextIndex: number; closed: boolean } {
  const ch = code[index] ?? "";
  if (ch === "\\" && index + 1 < code.length) {
    return {
      chunk: ch + (code[index + 1] ?? ""),
      nextIndex: index + 1,
      closed: false,
    };
  }
  return { chunk: ch, nextIndex: index, closed: ch === stopChar };
}

function isLineBreak(ch: string): boolean {
  return ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
}

function stripWithCommentSpans(
  code: string,
  comments: readonly acorn.Comment[],
): string {
  if (comments.length === 0) return code;
  let out = "";
  let cursor = 0;
  for (const c of comments) {
    if (c.start < cursor) continue;
    out += code.slice(cursor, c.start);
    let replacement = "";
    for (let j = c.start; j < c.end; j++) {
      const ch = code[j] ?? "";
      if (ch === "\n" || ch === "\r") replacement += ch;
    }
    out += replacement === "" ? " " : replacement;
    cursor = c.end;
  }
  out += code.slice(cursor);
  return out;
}

interface FallbackState {
  out: string;
  mode: JsLexMode;
  templateBraceStack: number[];
  lineHasNonWs: boolean;
}

function appendFallbackOut(state: FallbackState, chunk: string): void {
  state.out += chunk;
  for (let k = 0; k < chunk.length; k++) {
    const c = chunk.charCodeAt(k);
    if (c === 10 || c === 13) state.lineHasNonWs = false;
    else if (c !== 32 && c !== 9) state.lineHasNonWs = true;
  }
}

function stepNonNormalMode(
  code: string,
  i: number,
  state: FallbackState,
): number | undefined {
  const ch = code[i] ?? "";
  const next = code[i + 1] ?? "";
  if (state.mode === "lineComment") {
    if (isLineBreak(ch)) {
      state.mode = "normal";
      appendFallbackOut(state, ch);
    }
    return i;
  }
  if (state.mode === "blockComment") {
    if (ch === "*" && next === "/") {
      state.mode = "normal";
      appendFallbackOut(state, " ");
      return i + 1;
    }
    if (ch === "\n" || ch === "\r") appendFallbackOut(state, ch);
    return i;
  }
  if (state.mode === "single" || state.mode === "double") {
    const step = advanceEscapeOrChar(code, i, state.mode === "single" ? "'" : '"');
    appendFallbackOut(state, step.chunk);
    if (step.closed) state.mode = "normal";
    return step.nextIndex;
  }
  if (state.mode === "template") {
    if (ch === "$" && next === "{") {
      appendFallbackOut(state, "${");
      state.templateBraceStack.push(0);
      state.mode = "normal";
      return i + 1;
    }
    const step = advanceEscapeOrChar(code, i, "`");
    appendFallbackOut(state, step.chunk);
    if (step.closed) state.mode = "normal";
    return step.nextIndex;
  }
  if (state.mode === "regex" || state.mode === "regexClass") {
    if (ch === "\\" && i + 1 < code.length) {
      appendFallbackOut(state, ch + next);
      return i + 1;
    }
    if (isLineBreak(ch)) state.mode = "normal";
    else if (state.mode === "regexClass") {
      if (ch === "]") state.mode = "regex";
    } else if (ch === "[") state.mode = "regexClass";
    else if (ch === "/") state.mode = "normal";
    appendFallbackOut(state, ch);
    return i;
  }
  return undefined;
}

function stripJsCommentsFallback(code: string): string {
  const state: FallbackState = {
    out: "",
    mode: "normal",
    templateBraceStack: [],
    lineHasNonWs: false,
  };

  for (let i = 0; i < code.length; i++) {
    const handledIdx = stepNonNormalMode(code, i, state);
    if (handledIdx !== undefined) {
      i = handledIdx;
      continue;
    }

    const ch = code[i] ?? "";
    const next = code[i + 1] ?? "";
    if (ch === "{") {
      const top = state.templateBraceStack.length - 1;
      if (top >= 0) state.templateBraceStack[top] = (state.templateBraceStack[top] ?? 0) + 1;
    } else if (ch === "}") {
      const top = state.templateBraceStack.length - 1;
      if (top >= 0) {
        if ((state.templateBraceStack[top] ?? 0) === 0) {
          state.templateBraceStack.pop();
          appendFallbackOut(state, ch);
          state.mode = "template";
          continue;
        }
        state.templateBraceStack[top] = (state.templateBraceStack[top] ?? 0) - 1;
      }
    }

    if (ch === "/" && next === "/") {
      state.mode = "lineComment";
      appendFallbackOut(state, " ");
      i++;
      continue;
    }
    if (ch === "<" && code.startsWith("<!--", i)) {
      state.mode = "lineComment";
      appendFallbackOut(state, " ");
      i += 3;
      continue;
    }
    if (ch === "-" && !state.lineHasNonWs && code.startsWith("-->", i)) {
      state.mode = "lineComment";
      appendFallbackOut(state, " ");
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      state.mode = "blockComment";
      appendFallbackOut(state, " ");
      i++;
      continue;
    }

    if (ch === "'") state.mode = "single";
    else if (ch === '"') state.mode = "double";
    else if (ch === "`") state.mode = "template";
    else if (ch === "/" && isRegexLiteralStart(state.out)) state.mode = "regex";

    appendFallbackOut(state, ch);
  }

  return state.out;
}

export function stripJsComments(code: string): string {
  if (
    !code.includes("//") &&
    !code.includes("/*") &&
    !code.includes("<!--") &&
    !code.includes("-->")
  ) {
    return code;
  }
  try {
    const comments: acorn.Comment[] = [];
    const tokenizer = acorn.tokenizer(code, {
      ecmaVersion: "latest",
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      onComment: comments,
    });
    while (tokenizer.getToken().type !== acorn.tokTypes.eof) {
      // Consume all tokens so acorn collects every comment span accurately.
    }
    return stripWithCommentSpans(code, comments);
  } catch {
    return stripJsCommentsFallback(code);
  }
}
