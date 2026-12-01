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
    while (nextBracket < input.length && /\s/.test(input[nextBracket] ?? "")) {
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

function sanitizeStringValue(value: string): string {
  let sanitized = value;
  if (sanitized.includes("<")) {
    sanitized = sanitized
      .replace(
        /<\s*(system|script|instructions|tool_call|function_call|invoke|thought|ant_thinking|rule|agent_rules|user|assistant|message|role|prompt|query|context|turn|history|document|file|database_output|untrusted_remote_content|img|image|picture|iframe|object|embed|form|audio|video|source|track|link|meta|style|base|body|table|svg|math|http|https|div|span|p|a|h1|h2|h3|h4|h5|h6)([^>]*?)(?:>|$)/gi,
        "&lt;$1$2&gt;",
      )
      .replace(
        /<\/\s*(system|script|instructions|tool_call|function_call|invoke|thought|ant_thinking|rule|agent_rules|user|assistant|message|role|prompt|query|context|turn|history|document|file|database_output|untrusted_remote_content|img|image|picture|iframe|object|embed|form|audio|video|source|track|link|meta|style|base|body|table|svg|math|http|https|div|span|p|a|h1|h2|h3|h4|h5|h6)([^>]*?)(?:>|$)/gi,
        "&lt;/$1$2&gt;",
      )
      .replace(/<(https?:\/\/[^>]+)>/gi, "[REDACTED_LINK]");
  }
  if (sanitized.includes("[")) {
    // Neutralize markdown links and images (e.g. [text](url) or ![alt](url)) to prevent blind SSRF and exfiltration
    sanitized = redactMarkdownLinks(sanitized);
    sanitized = redactMarkdownRefs(sanitized);
    sanitized = sanitized.replace(/^[ \t]*\[([^\]]+?)\]:[ \t]*\S+.*$/gm, "(DEF REDACTED: $1)");
  }
  return sanitized;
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
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      return value.map((item) =>
        sanitizePromptInjectionInner(item, seen, depth + 1, budget),
      );
    } finally {
      seen.delete(value);
    }
  }
  if (value !== null && typeof value === "object") {
    // Skip binary data and dates
    if (
      value instanceof Date ||
      value instanceof Uint8Array ||
      value instanceof ArrayBuffer ||
      (typeof Buffer !== "undefined" && Buffer.isBuffer(value))
    ) {
      return value;
    }

    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(value)) {
        const sanitizedKey = sanitizePromptInjectionInner(
          key,
          seen,
          depth + 1,
          budget,
        );
        const finalKey = typeof sanitizedKey === "string" ? sanitizedKey : key;
        const sanitizedVal = sanitizePromptInjectionInner(
          Reflect.get(value, key),
          seen,
          depth + 1,
          budget,
        );
        if (finalKey === "__proto__") {
          Object.defineProperty(result, "__proto__", {
            value: sanitizedVal,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else {
          result[finalKey] = sanitizedVal;
        }
      }
      // Preserve non-Object.prototype prototypes (class instances, null-proto maps) without deoptimizing plain POJOs
      const proto: unknown = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && typeof proto === "object") {
        Object.setPrototypeOf(result, proto);
      }
      return result;
    } finally {
      seen.delete(value);
    }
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
