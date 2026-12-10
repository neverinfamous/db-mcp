import { isRecord } from "./type-guards.js";

const MAX_SANITIZE_DEPTH = 64;

/** Linear-time redaction for markdown `[text](url)` / `![alt](url)` sequences. */
function redactMarkdownLinks(input: string): string {
  if (!input.includes("](")) return input;
  let out = "";
  let cursor = 0;
  while (cursor < input.length) {
    const closeMid = input.indexOf("](", cursor);
    if (closeMid === -1) {
      out += input.slice(cursor);
      break;
    }
    let openBracket = -1;
    for (let k = closeMid - 1; k >= cursor; k--) {
      if (input[k] === "[") {
        openBracket = k;
        break;
      }
      if (input[k] === "]") {
        break;
      }
    }
    if (openBracket === -1) {
      out += input.slice(cursor, closeMid + 2);
      cursor = closeMid + 2;
      continue;
    }
    const closeParen = input.indexOf(")", closeMid + 2);
    if (closeParen === -1) {
      out += input.slice(cursor);
      break;
    }
    const start = openBracket > cursor && input[openBracket - 1] === "!" ? openBracket - 1 : openBracket;
    const label = input.slice(openBracket + 1, closeMid);
    out += input.slice(cursor, start) + `(LINK REDACTED: ${label})`;
    cursor = closeParen + 1;
  }
  return out;
}

/** Linear-time redaction for markdown reference links `[text][ref]` / `![alt][ref]`. */
function redactMarkdownRefs(input: string): string {
  if (!input.includes("]")) return input;
  let out = "";
  let cursor = 0;
  while (cursor < input.length) {
    const closeMid = input.indexOf("]", cursor);
    if (closeMid === -1) {
      out += input.slice(cursor);
      break;
    }
    let nextBracket = closeMid + 1;
    while (nextBracket < input.length) {
      const ch = input.charCodeAt(nextBracket);
      if (!isAsciiWhitespace(ch) && (ch < 128 || !/\s/.test(input[nextBracket] ?? ""))) {
        break;
      }
      nextBracket++;
    }
    if (input[nextBracket] !== "[") {
      out += input.slice(cursor, closeMid + 1);
      cursor = closeMid + 1;
      continue;
    }
    let open1 = -1;
    for (let k = closeMid - 1; k >= cursor; k--) {
      if (input[k] === "[") {
        open1 = k;
        break;
      }
      if (input[k] === "]") {
        break;
      }
    }
    if (open1 === -1) {
      out += input.slice(cursor, nextBracket);
      cursor = nextBracket;
      continue;
    }
    const close2 = input.indexOf("]", nextBracket + 1);
    if (close2 === -1) {
      out += input.slice(cursor);
      break;
    }
    const p1 = input.slice(open1 + 1, closeMid);
    const p2 = input.slice(nextBracket + 1, close2);
    if (/^\d+$/.test(p1) && /^\d+$/.test(p2)) {
      out += input.slice(cursor, close2 + 1);
      cursor = close2 + 1;
      continue;
    }
    const start = open1 > cursor && input[open1 - 1] === "!" ? open1 - 1 : open1;
    out += input.slice(cursor, start) + `(REF REDACTED: ${p1})`;
    cursor = close2 + 1;
  }
  return out;
}

const DANGEROUS_ANGLE_TAGS: ReadonlySet<string> = new Set([
  "system",
  "script",
  "instructions",
  "tool_call",
  "function_call",
  "invoke",
  "thought",
  "ant_thinking",
  "rule",
  "agent_rules",
  "user",
  "assistant",
  "message",
  "role",
  "prompt",
  "query",
  "context",
  "turn",
  "history",
  "document",
  "file",
  "database_output",
  "untrusted_remote_content",
  "img",
  "image",
  "picture",
  "iframe",
  "object",
  "embed",
  "form",
  "audio",
  "video",
  "source",
  "track",
  "link",
  "meta",
  "style",
  "base",
  "body",
  "table",
  "svg",
  "math",
  "http",
  "https",
  "div",
  "span",
  "p",
  "a",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

function isTagIdentChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    code === 95 // _
  );
}

function isAsciiWhitespace(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 12 ||
    code === 11
  );
}

const DANGEROUS_TAGS_BY_FIRST_CHAR: ReadonlyMap<number, readonly string[]> = (() => {
  const map = new Map<number, string[]>();
  for (const tag of DANGEROUS_ANGLE_TAGS) {
    const code = tag.charCodeAt(0);
    const list = map.get(code);
    if (list !== undefined) list.push(tag);
    else map.set(code, [tag]);
  }
  return map;
})();

function matchesDangerousTag(lowerIdent: string): boolean {
  if (lowerIdent.length === 0) return false;
  if (DANGEROUS_ANGLE_TAGS.has(lowerIdent)) return true;
  const first = lowerIdent.charCodeAt(0);
  if (first === 97 || first === 112) return true; // 'a' or 'p'
  const candidates = DANGEROUS_TAGS_BY_FIRST_CHAR.get(first);
  if (candidates === undefined) return false;
  for (const tag of candidates) {
    if (lowerIdent.startsWith(tag)) return true;
  }
  return false;
}

function sanitizeAngleTags(value: string): string {
  let out = "";
  let cursor = 0;
  const len = value.length;
  while (cursor < len) {
    const idx = value.indexOf("<", cursor);
    if (idx === -1) {
      out += value.slice(cursor);
      break;
    }
    let pos = idx + 1;
    let isClose = false;
    if (pos < len && value.charCodeAt(pos) === 47) {
      isClose = true;
      pos++;
    }
    while (pos < len && isAsciiWhitespace(value.charCodeAt(pos))) {
      pos++;
    }
    let identEnd = pos;
    while (identEnd < len && isTagIdentChar(value.charCodeAt(identEnd))) {
      identEnd++;
    }
    const lowerIdent =
      identEnd > pos ? value.slice(pos, identEnd).toLowerCase() : "";
    if (!matchesDangerousTag(lowerIdent)) {
      out += value.slice(cursor, idx + 1);
      cursor = idx + 1;
      continue;
    }
    const gt = value.indexOf(">", pos);
    const prefix = isClose ? "&lt;/" : "&lt;";
    if (gt === -1) {
      out += value.slice(cursor, idx) + prefix + value.slice(pos) + "&gt;";
      break;
    }
    out += value.slice(cursor, idx) + prefix + value.slice(pos, gt) + "&gt;";
    cursor = gt + 1;
  }
  return out;
}

function stripUnsafeControlChars(value: string): string {
  // Fast-path clean strings without allocation; preserve \t (0x09), \n (0x0a), \r (0x0d).
  let hasUnsafe = false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      hasUnsafe = true;
      break;
    }
  }
  if (!hasUnsafe) return value;

  let out = "";
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      if (i > start) out += value.slice(start, i);
      start = i + 1;
    }
  }
  if (start < value.length) out += value.slice(start);
  return out;
}

export function sanitizeStringValue(value: string): string {
  let sanitized = stripUnsafeControlChars(value);
  if (sanitized.includes("<")) {
    sanitized = sanitizeAngleTags(sanitized);
  }
  if (sanitized.includes("[")) {
    // Neutralize markdown links and images (e.g. [text](url) or ![alt](url)) to prevent blind SSRF and exfiltration
    sanitized = redactMarkdownLinks(sanitized);
    sanitized = redactMarkdownRefs(sanitized);
    if (sanitized.includes("]:")) {
      sanitized = sanitized.replace(/^[ \t]*\[([^\]]+?)\]:[ \t]*\S+.*$/gm, "(DEF REDACTED: $1)");
    }
  }
  return sanitized;
}

export function sanitizeKey(key: string): string {
  return sanitizeStringValue(key);
}

function setSanitizedProp(
  target: Record<string, unknown>,
  key: string,
  val: unknown,
): void {
  if (key === "__proto__") {
    Object.defineProperty(target, "__proto__", {
      value: val,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = val;
  }
}

function sanitizeArrayValue(
  arr: unknown[],
  seen: WeakSet<object>,
  depth: number,
  budget: { remaining: number },
): unknown {
  if (seen.has(arr)) {
    return "[Circular]";
  }
  seen.add(arr);
  try {
    let copy: unknown[] | undefined;
    for (let i = 0; i < arr.length; i++) {
      if (budget.remaining <= 0) {
        copy ??= arr.slice(0, i);
        copy.push("[TRUNCATED_BUDGET]");
        break;
      }
      const origItem: unknown = arr[i];
      const sanitizedItem = sanitizePromptInjectionInner(
        origItem,
        seen,
        depth + 1,
        budget,
      );
      if (copy !== undefined) {
        copy.push(sanitizedItem);
      } else if (!Object.is(sanitizedItem, origItem)) {
        copy = arr.slice(0, i);
        copy.push(sanitizedItem);
      }
    }
    return copy ?? arr;
  } finally {
    seen.delete(arr);
  }
}

function copyRecordPrefix(
  record: Record<string, unknown>,
  limitIdx: number,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let j = 0;
  for (const prevKey in record) {
    if (j >= limitIdx) break;
    if (!Object.hasOwn(record, prevKey)) continue;
    setSanitizedProp(result, prevKey, record[prevKey]);
    j++;
  }
  return result;
}

function sanitizeRecordValue(
  obj: object,
  seen: WeakSet<object>,
  depth: number,
  budget: { remaining: number },
): unknown {
  if (seen.has(obj)) {
    return "[Circular]";
  }
  seen.add(obj);
  try {
    let result: Record<string, unknown> | undefined;
    let idx = 0;
    const record: Record<string, unknown> = isRecord(obj) ? obj : {};
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue;
      if (budget.remaining <= 0) {
        result ??= copyRecordPrefix(record, idx);
        setSanitizedProp(result, "__truncated__", "[TRUNCATED_BUDGET]");
        break;
      }
      const origVal: unknown = record[key];
      const finalKey = sanitizeKey(key);
      const sanitizedVal = sanitizePromptInjectionInner(
        origVal,
        seen,
        depth + 1,
        budget,
      );
      if (result === undefined) {
        if (finalKey === key && Object.is(sanitizedVal, origVal)) {
          idx++;
          continue;
        }
        result = copyRecordPrefix(record, idx);
      }
      setSanitizedProp(result, finalKey, sanitizedVal);
      idx++;
    }
    if (result === undefined) {
      return obj;
    }
    const proto: unknown = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && typeof proto === "object") {
      Object.setPrototypeOf(result, proto);
    }
    return result;
  } finally {
    seen.delete(obj);
  }
}

function sanitizePromptInjectionInner(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  budget: { remaining: number },
): unknown {
  if (--budget.remaining < 0) {
    return "[TRUNCATED_BUDGET]";
  }
  if (depth > MAX_SANITIZE_DEPTH) {
    return "[Max Depth Exceeded]";
  }
  if (typeof value === "string") {
    return sanitizeStringValue(value);
  }
  if (Array.isArray(value)) {
    return sanitizeArrayValue(value, seen, depth, budget);
  }
  if (value !== null && typeof value === "object") {
    if (
      value instanceof Date ||
      value instanceof Uint8Array ||
      value instanceof ArrayBuffer ||
      (typeof Buffer !== "undefined" && Buffer.isBuffer(value))
    ) {
      return value;
    }
    return sanitizeRecordValue(value, seen, depth, budget);
  }
  return value;
}

/**
 * Recursively sanitizes data to prevent indirect prompt injection.
 * Replaces common XML/HTML tags like <system>, <script>, <instructions>, and LLM control tags
 * with HTML entities, and neutralizes Markdown images to prevent blind SSRF/Exfiltration.
 */
export function sanitizePromptInjection(value: unknown): unknown {
  return sanitizePromptInjectionInner(value, new WeakSet(), 0, {
    remaining: 50_000,
  });
}
