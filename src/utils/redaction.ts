export const SENSITIVE_KEY_PATTERN =
  /(?:sk-|Bearer |(?<!unrecognized\s+)token\s*[:=]\s*|password\s*[:=]\s*|secret\s*[:=]\s*|apikey\s*[:=]\s*|api_key\s*[:=]\s*|AWS_SECRET_ACCESS_KEY\s*[:=]\s*|GITHUB_TOKEN\s*[:=]\s*|ghp_|gho_|ghu_|ghs_|xoxb-|xoxp-|xoxs-|AZURE_[A-Z_]*\s*[:=]\s*|DATABASE_URL\s*[:=]\s*|AKIA|sk-ant-api[a-zA-Z0-9_-]+|sk_live_[a-zA-Z0-9_]+|rk_live_[a-zA-Z0-9_]+|SG\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|npm_[a-zA-Z0-9]{30,}|dpl_[a-zA-Z0-9]{30,}|hvs\.[a-zA-Z0-9_-]+)[^\s'",;)}\]]{2,}/i;

const SENSITIVE_VALUE_REGEX = new RegExp(SENSITIVE_KEY_PATTERN.source, "gi");

export const SENSITIVE_KEY_REGEX =
  /^(?:token|authorization)$|(?:password|passwd|secret|credential|(?:api|private|encryption|auth)_?key|(?:access|refresh|auth|bearer|api)_?token|database_url)/i;

/** Redact sensitive substrings (tokens, keys, passwords) from a string. */
export function redactString(value: string): string {
  return value.replace(SENSITIVE_VALUE_REGEX, "[REDACTED]");
}

/**
 * Detect Uint8Array/Buffer values, including cross-realm instances (e.g.
 * values returned from the Code Mode sandbox) that fail `instanceof`.
 */
function isByteArray(value: object): value is Uint8Array {
  if (value instanceof Uint8Array) return true;
  if (!ArrayBuffer.isView(value)) return false;
  const ctorName = value.constructor.name;
  return ctorName === "Uint8Array" || ctorName === "Buffer";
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
    redacted[key] = SENSITIVE_KEY_REGEX.test(key)
      ? "[REDACTED]"
      : redactObject(value, depth + 1, maxDepth);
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

  if (isByteArray(obj)) {
    return redactBytes(obj);
  }

  if (Array.isArray(obj)) {
    return obj.map((item: unknown) => redactObject(item, depth + 1, maxDepth));
  }

  return redactRecord(obj, depth, maxDepth);
}
