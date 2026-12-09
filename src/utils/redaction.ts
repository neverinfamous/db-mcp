import { isUint8Array } from "node:util/types";
import { isRecord } from "./type-guards.js";

const TOKEN_PREFIX_SOURCE =
  String.raw`(?:(?:sk-|Bearer\s+|ghp_|gho_|ghu_|ghs_|xox[bps]-|AKIA|sk-ant-api[a-zA-Z0-9_-]+|sk_live_[a-zA-Z0-9_]+|rk_live_[a-zA-Z0-9_]+|hvs\.[a-zA-Z0-9_-]+)[^\s'",;)}\]]{2,}|(?:SG\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|npm_[a-zA-Z0-9]{30,}|dpl_[a-zA-Z0-9]{30,})[^\s'",;)}\]]*)`;

const KEY_VALUE_SOURCE =
  String.raw`["']?(?:--)?(?:(?<!unrecognized\s+)token|password|passwd|secret|passphrase|credential|authorization|api[_-]?key|(?:db[_-]?)?encryption[_-]?key|private[_-]?key|auth[_-]?key|cipher[_-]?key|hexkey|(?:hex)?rekey|pragma\s+(?:key|rekey|hexkey|hexrekey)|AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN|AZURE_[A-Z_]*|database[_-]?url)["']?\s*[:=]\s*(?:"[^"\r\n]+(?:"|(?=[\r\n])|$)|'[^'\r\n]+(?:'|(?=[\r\n])|$)|[^\s'",;)}\]]+)`;

export const SENSITIVE_KEY_PATTERN = new RegExp(
  `(?:${TOKEN_PREFIX_SOURCE}|${KEY_VALUE_SOURCE})`,
  "i",
);

const TOKEN_PREFIX_REGEX = new RegExp(TOKEN_PREFIX_SOURCE, "gi");
const SENSITIVE_VALUE_REGEX = new RegExp(KEY_VALUE_SOURCE, "gi");
const URL_CREDENTIAL_REGEX = /(?<![a-zA-Z0-9+.-])([a-zA-Z][a-zA-Z0-9+.-]{0,31}:\/\/[^:\s/@]*:)[^@\s]+(@)/g;
const URL_QUERY_CREDENTIAL_REGEX = /([?&](?:password|secret|key|token)=)[^&\s'"#]+/gi;

export const SENSITIVE_KEY_REGEX =
  /^(?:token|authorization|(?:hex)?rekey|hexkey|passphrase|cipher[_-]?key)$|(?:password|passwd|secret|credential|(?:api|private|encryption|auth|cipher|hex)[_-]?key|(?:access|refresh|auth|bearer|api)[_-]?token|database[_-]?url|jwks[_-]?uri)/i;

/** Redact sensitive substrings (URL credentials, tokens, keys, passwords) from a string. */
export function redactString(value: string): string {
  let out = value;
  if (out.includes("://")) {
    out = out.replace(URL_CREDENTIAL_REGEX, "$1[REDACTED]$2");
  }
  if (out.includes("=") && (out.includes("?") || out.includes("&"))) {
    out = out.replace(URL_QUERY_CREDENTIAL_REGEX, "$1[REDACTED]");
  }
  if (out.length >= 5) {
    out = out.replace(TOKEN_PREFIX_REGEX, "[REDACTED]");
  }
  if (out.includes(":") || out.includes("=")) {
    out = out.replace(SENSITIVE_VALUE_REGEX, "[REDACTED]");
  }
  return out;
}

function findClosingDoubledQuote(
  text: string,
  start: number,
  quote: string,
): number {
  let j = start + 1;
  while (j < text.length) {
    if (text[j] === quote) {
      if (text[j + 1] === quote) {
        j += 2;
        continue;
      }
      return j;
    }
    j++;
  }
  return -1;
}

/**
 * Quote- and comment-aware SQL lexer that masks `'...'` string literals (and
 * fails closed on unterminated single-quoted strings) while skipping `"..."`,
 * `` `...` ``, and `[...]` identifiers as well as `--` and `/* ... *\/` comments.
 */
export function scanSqlStringLiterals(
  text: string,
  maskUnterminated = true,
): {
  masked: string;
  hasUnterminatedQuote: boolean;
} {
  if (
    !text.includes("'") &&
    !text.includes('"') &&
    !text.includes("`") &&
    !text.includes("[") &&
    !text.includes("--") &&
    !text.includes("/*")
  ) {
    return { masked: text, hasUnterminatedQuote: false };
  }

  let out = "";
  let segmentStart = 0;
  let i = 0;
  let hasUnterminatedQuote = false;

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === "-" && next === "-") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close === -1) {
        hasUnterminatedQuote = true;
        break;
      }
      i = close + 2;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      const closeIdx = findClosingDoubledQuote(text, i, ch);
      if (closeIdx === -1) {
        hasUnterminatedQuote = true;
        if (ch === "'" && maskUnterminated) {
          out += text.slice(segmentStart, i) + "'***'";
          segmentStart = text.length;
        }
        break;
      }
      if (ch === "'") {
        out += text.slice(segmentStart, i) + "'***'";
        segmentStart = closeIdx + 1;
      }
      i = closeIdx + 1;
      continue;
    }

    if (ch === "[") {
      const close = text.indexOf("]", i + 1);
      if (close === -1) {
        hasUnterminatedQuote = true;
        break;
      }
      i = close + 1;
      continue;
    }

    i++;
  }

  if (segmentStart === 0) {
    return { masked: text, hasUnterminatedQuote };
  }
  if (segmentStart < text.length) {
    out += text.slice(segmentStart);
  }
  return { masked: out, hasUnterminatedQuote };
}

/**
 * Force redaction of SQL string literals to prevent secret exposure
 * in audit logs and backups, regardless of operator configuration.
 */
export function redactSqlLiterals(
  text: string,
  maskUnterminated = true,
): string {
  return scanSqlStringLiterals(text, maskUnterminated).masked;
}

export function redactBytes(bytes: Uint8Array): string {
  if (bytes.length > 256) {
    return `[Buffer: ${bytes.length} bytes]`;
  }
  const hex = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    "hex",
  );
  return `[Buffer: ${hex}]`;
}

/**
 * Redact every key/value of a plain record. Keys matching
 * SENSITIVE_KEY_REGEX are masked; values are redacted recursively.
 */
export function redactRecord(
  obj: object,
  depth = 0,
  maxDepth = 15,
  seen = new WeakSet(),
  budget = { remaining: 50_000 },
): Record<string, unknown> {
  if (budget.remaining <= 0) {
    return { redacted: "[REDACTED_BUDGET]" };
  }
  if (seen.has(obj)) {
    return { circular: "[Circular]" };
  }
  seen.add(obj);
  try {
    const redacted: Record<string, unknown> = {};
    const record: Record<string, unknown> = isRecord(obj) ? obj : {};
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue;
      if (budget.remaining <= 0) {
        redacted["__truncated__"] = "[REDACTED_BUDGET]";
        break;
      }
      budget.remaining -= 1;
      const value: unknown = record[key];
      const safeValue = SENSITIVE_KEY_REGEX.test(key)
        ? "[REDACTED]"
        : redactObject(value, depth + 1, maxDepth, seen, budget);
      if (key === "__proto__") {
        Object.defineProperty(redacted, key, {
          value: safeValue,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        redacted[key] = safeValue;
      }
    }
    return redacted;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Recursively redact sensitive data from an arbitrary value.
 *
 * Note: the result may differ in shape from the input (byte arrays become
 * descriptive strings, sensitive keys become "[REDACTED]"), hence `unknown`.
 */
export function redactObject(
  obj: unknown,
  depth = 0,
  maxDepth = 15,
  seen = new WeakSet(),
  budget = { remaining: 50_000 },
): unknown {
  if (--budget.remaining < 0) {
    return "[REDACTED_BUDGET]";
  }

  if (obj === null || obj === undefined) {
    return obj;
  }

  if (depth > maxDepth) {
    if (typeof obj === "string") {
      return redactString(obj);
    }
    if (typeof obj === "bigint") {
      return obj.toString();
    }
    return typeof obj === "object" ? "[REDACTED_DEPTH]" : obj;
  }

  if (typeof obj === "string") {
    return redactString(obj);
  }

  if (typeof obj === "bigint") {
    return obj.toString();
  }

  if (typeof obj !== "object") {
    return obj;
  }

  if (obj instanceof Date) {
    return Number.isNaN(obj.getTime()) ? "[Invalid Date]" : obj.toISOString();
  }

  if (obj instanceof RegExp) {
    return redactString(String(obj));
  }

  if (isUint8Array(obj)) {
    return redactBytes(obj);
  }

  if (seen.has(obj)) {
    return "[Circular]";
  }

  if (Array.isArray(obj)) {
    seen.add(obj);
    try {
      const out: unknown[] = [];
      for (const item of obj) {
        if (budget.remaining <= 0) {
          out.push("[REDACTED_BUDGET]");
          break;
        }
        out.push(redactObject(item, depth + 1, maxDepth, seen, budget));
      }
      return out;
    } finally {
      seen.delete(obj);
    }
  }

  return redactRecord(obj, depth, maxDepth, seen, budget);
}
