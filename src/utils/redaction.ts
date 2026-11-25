import { isUint8Array } from "node:util/types";

export const SENSITIVE_KEY_PATTERN =
  /(?:["']?(?:(?<!unrecognized\s+)token|password|secret|apikey|api_key|(?:db_)?encryption_key|private_key|auth_key|pragma\s+key|AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN|AZURE_[A-Z_]*|DATABASE_URL)["']?\s*[:=]\s*(?:"[^"\r\n]{2,}"|'[^'\r\n]{2,}'|[^\s'",;)}\]]{2,})|(?:sk-|Bearer |ghp_|gho_|ghu_|ghs_|xoxb-|xoxp-|xoxs-|AKIA|sk-ant-api[a-zA-Z0-9_-]+|sk_live_[a-zA-Z0-9_]+|rk_live_[a-zA-Z0-9_]+|SG\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|npm_[a-zA-Z0-9]{30,}|dpl_[a-zA-Z0-9]{30,}|hvs\.[a-zA-Z0-9_-]+)[^\s'",;)}\]]{2,})/i;

const SENSITIVE_VALUE_REGEX = new RegExp(SENSITIVE_KEY_PATTERN.source, "gi");

export const SENSITIVE_KEY_REGEX =
  /^(?:token|authorization)$|(?:password|passwd|secret|credential|(?:api|private|encryption|auth)_?key|(?:access|refresh|auth|bearer|api)_?token|database_url)/i;

/** Redact sensitive substrings (tokens, keys, passwords) from a string. */
export function redactString(value: string): string {
  return value.replace(SENSITIVE_VALUE_REGEX, "[REDACTED]");
}

function redactBytes(bytes: Uint8Array): string {
  if (bytes.length > 256) {
    return `[Buffer: ${bytes.length} bytes]`;
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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
): Record<string, unknown> {
  const redacted: Record<string, unknown> = {};
  const entries: [string, unknown][] = Object.entries(obj);
  for (const [key, value] of entries) {
    const safeValue = SENSITIVE_KEY_REGEX.test(key)
      ? "[REDACTED]"
      : redactObject(value, depth + 1, maxDepth);
    Object.defineProperty(redacted, key, {
      value: safeValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return redacted;
}

/**
 * Recursively redact sensitive data from an arbitrary value.
 *
 * Note: the result may differ in shape from the input (byte arrays become
 * descriptive strings, sensitive keys become "[REDACTED]"), hence `unknown`.
 */
export function redactObject(obj: unknown, depth = 0, maxDepth = 15): unknown {
  if (obj === null || obj === undefined) {
    return obj;
  }

  if (depth > maxDepth) {
    if (typeof obj === "string") {
      return redactString(obj);
    }
    return typeof obj === "object" ? "[REDACTED_DEPTH]" : obj;
  }

  if (typeof obj === "string") {
    return redactString(obj);
  }

  if (typeof obj !== "object") {
    return obj;
  }

  if (isUint8Array(obj)) {
    return redactBytes(obj);
  }

  if (Array.isArray(obj)) {
    return obj.map((item: unknown) => redactObject(item, depth + 1, maxDepth));
  }

  return redactRecord(obj, depth, maxDepth);
}
