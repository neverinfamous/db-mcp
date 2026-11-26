/**
 * Lexically strip JS comments while preserving string literals,
 * template literals, and RegExp literals so patterns with slashes
 * never toggle comment mode and hide trailing code from static checks.
 */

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
  "[",
  "{",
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

function advanceQuotedLiteral(
  code: string,
  index: number,
  quote: string,
): { chunk: string; nextIndex: number; closed: boolean } {
  const ch = code[index] ?? "";
  if (ch === "\\" && index + 1 < code.length) {
    return {
      chunk: ch + (code[index + 1] ?? ""),
      nextIndex: index + 1,
      closed: false,
    };
  }
  return { chunk: ch, nextIndex: index, closed: ch === quote };
}

export function stripJsComments(code: string): string {
  let out = "";
  let mode: JsLexMode = "normal";

  for (let i = 0; i < code.length; i++) {
    const ch = code[i] ?? "";
    const next = code[i + 1] ?? "";

    if (mode === "lineComment") {
      if (ch === "\n" || ch === "\r") {
        mode = "normal";
        out += ch;
      }
      continue;
    }

    if (mode === "blockComment") {
      if (ch === "*" && next === "/") {
        mode = "normal";
        out += " ";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        out += ch;
      }
      continue;
    }

    if (mode === "single" || mode === "double" || mode === "template") {
      const quote = mode === "single" ? "'" : mode === "double" ? '"' : "`";
      const step = advanceQuotedLiteral(code, i, quote);
      out += step.chunk;
      i = step.nextIndex;
      if (step.closed) mode = "normal";
      continue;
    }

    if (mode === "regex" || mode === "regexClass") {
      if (ch === "\\" && i + 1 < code.length) {
        out += ch + next;
        i++;
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        mode = "normal";
      } else if (mode === "regexClass") {
        if (ch === "]") mode = "regex";
      } else if (ch === "[") {
        mode = "regexClass";
      } else if (ch === "/") {
        mode = "normal";
      }
      out += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      mode = "lineComment";
      out += " ";
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      mode = "blockComment";
      out += " ";
      i++;
      continue;
    }

    if (ch === "'") mode = "single";
    else if (ch === '"') mode = "double";
    else if (ch === "`") mode = "template";
    else if (ch === "/" && isRegexLiteralStart(out)) mode = "regex";

    out += ch;
  }

  return out;
}
