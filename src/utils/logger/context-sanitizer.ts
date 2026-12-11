import type { LogContext } from "./types.js";
import { redactString } from "../redaction.js";

/**
 * Sensitive keys to redact from context objects.
 * Includes OAuth 2.1 configuration fields that may contain sensitive data.
 */
const SENSITIVE_KEYS = new Set([
  // Authentication credentials
  "password",
  "passwd",
  "secret",
  "token",
  "authorization",
  "apikey",
  "api_key",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "credential",
  "credentials",
  "client_secret",
  "clientsecret",
  "encryptionkey",
  "encryption_key",
  "privatekey",
  "private_key",
  "authkey",
  "auth_key",
  "hexkey",
  "rekey",
  "hexrekey",
  "passphrase",
  "cipher_key",
  "cipherkey",
  "database_url",
  "databaseurl",
  // OAuth 2.1 configuration (may expose auth infrastructure)
  "issuer",
  "audience",
  "jwksuri",
  "jwks_uri",
  "authorizationserverurl",
  "authorization_server_url",
  "bearerformat",
  "bearer_format",
  "oauthconfig",
  "oauth_config",
  "oauth",
  "scopes_supported",
  "scopessupported",
]);

/**
 * Pre-compiled regex matching any sensitive key substring in a single linear scan.
 */
const SENSITIVE_KEY_SUBSTRING_RE = new RegExp(
  [...SENSITIVE_KEYS].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
  "i",
);
const MAX_CONTEXT_DEPTH = 10;
const MAX_CONTEXT_NODES = 10_000;
const MAX_CONTEXT_STRING_LEN = 4096;

const MESSAGE_CONTROL_CHAR_PATTERN = new RegExp(
  `[${String.fromCharCode(0x00)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}-\\u009f\\u2028\\u2029]`,
  "g",
);
const STACK_CONTROL_CHAR_PATTERN = new RegExp(
  `[${String.fromCharCode(0x00)}-${String.fromCharCode(0x08)}${String.fromCharCode(0x0b)}${String.fromCharCode(0x0c)}${String.fromCharCode(0x0e)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}-\\u009f\\u2028\\u2029]`,
  "g",
);
const STACK_NEWLINE_PATTERN = /\r\n|\r|\n/g;

/**
 * Sanitize message to prevent log injection.
 * Removes newlines, carriage returns, and all control characters.
 */
export function sanitizeMessage(message: string): string {
  return message.replace(MESSAGE_CONTROL_CHAR_PATTERN, " ");
}

/**
 * Sanitize stack trace to prevent log injection.
 * Preserves structure but removes dangerous control characters.
 */
export function sanitizeStack(stack: string): string {
  return stack
    .replace(STACK_NEWLINE_PATTERN, " \u2192 ")
    .replace(STACK_CONTROL_CHAR_PATTERN, "");
}

function setSafeOwnProperty(
  target: LogContext,
  key: string,
  value: unknown,
): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

function sanitizeContextString(value: string): string {
  const truncated =
    value.length > MAX_CONTEXT_STRING_LEN
      ? `${value.slice(0, MAX_CONTEXT_STRING_LEN)}... [TRUNCATED]`
      : value;
  return redactString(sanitizeMessage(truncated));
}

function sanitizeContextValue(
  value: unknown,
  seen: { set?: WeakSet<object> },
  root: object,
  depth: number,
  budget: { remaining: number },
): unknown {
  if (budget.remaining <= 0) return "[MaxNodes]";
  budget.remaining--;
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeContextString(value);
  if (typeof value === "bigint") return `${value.toString()}n`;
  if (typeof value !== "object") return value;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeContextString(value.message),
    };
  }
  if (depth >= MAX_CONTEXT_DEPTH) return "[MaxDepth]";
  if (value === root) return "[Circular]";
  seen.set ??= new WeakSet([root]);
  if (seen.set.has(value)) return "[Circular]";
  seen.set.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) {
        if (budget.remaining <= 0) {
          out.push("[MaxNodes]");
          break;
        }
        out.push(sanitizeContextValue(item, seen, root, depth + 1, budget));
      }
      return out;
    }
    return sanitizeContextRecord(value, seen, root, depth + 1, budget, false);
  } finally {
    seen.set.delete(value);
  }
}

function sanitizeContextRecord(
  context: object,
  seen: { set?: WeakSet<object> },
  root: object,
  depth: number,
  budget: { remaining: number },
  excludeTopLevelFormatKeys: boolean,
  excludedKeys?: ReadonlySet<string>,
): LogContext | undefined {
  let result: LogContext | undefined;
  for (const key in context) {
    if (!Object.hasOwn(context, key)) continue;
    if (key === "error") continue;
    if (excludeTopLevelFormatKeys && excludedKeys?.has(key)) continue;

    result ??= {};
    if (budget.remaining <= 0) {
      setSafeOwnProperty(result, "__truncated__", "[MaxNodes]");
      break;
    }
    const value: unknown = Reflect.get(context, key);
    const isSensitive =
      SENSITIVE_KEYS.has(key) || SENSITIVE_KEY_SUBSTRING_RE.test(key);

    if (isSensitive && value !== undefined && value !== null) {
      budget.remaining--;
      setSafeOwnProperty(result, key, "[REDACTED]");
    } else {
      setSafeOwnProperty(
        result,
        key,
        sanitizeContextValue(value, seen, root, depth, budget),
      );
    }
  }
  return result;
}

/**
 * Sanitize context by redacting sensitive keys, string secrets, arrays, BigInts, and cycles.
 */
export function sanitizeContext(
  context: object,
  excludeTopLevelFormatKeys = false,
  excludedKeys?: ReadonlySet<string>,
): LogContext | undefined {
  return sanitizeContextRecord(
    context,
    {},
    context,
    0,
    { remaining: MAX_CONTEXT_NODES },
    excludeTopLevelFormatKeys,
    excludedKeys,
  );
}
