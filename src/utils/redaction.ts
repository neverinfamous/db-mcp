export const SENSITIVE_KEY_PATTERN =
  /(?:sk-|Bearer |(?<!unrecognized\s+)token\s*[:=]\s*|password\s*[:=]\s*|secret\s*[:=]\s*|apikey\s*[:=]\s*|api_key\s*[:=]\s*|AWS_SECRET_ACCESS_KEY\s*[:=]\s*|GITHUB_TOKEN\s*[:=]\s*|ghp_|gho_|ghu_|ghs_|xoxb-|xoxp-|xoxs-|AZURE_[A-Z_]*\s*[:=]\s*|DATABASE_URL\s*[:=]\s*|AKIA|sk-ant-api[a-zA-Z0-9_-]+|sk_live_[a-zA-Z0-9_]+|rk_live_[a-zA-Z0-9_]+|SG\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|npm_[a-zA-Z0-9]{30,}|dpl_[a-zA-Z0-9]{30,}|hvs\.[a-zA-Z0-9_-]+)[^\s'",;)}\]]{2,}/i;

const SENSITIVE_VALUE_REGEX = new RegExp(SENSITIVE_KEY_PATTERN.source, "gi");

export const SENSITIVE_KEY_REGEX =
  /^(password|passwd|token|secret|authorization|api_?key|credential|private_?key|access_?token|refresh_?token|database_url)$/i;

export function redactObject<T>(obj: T, depth = 0, maxDepth = 15): T {
  if (depth > maxDepth || obj === null || obj === undefined) {
    return obj;
  }

  if (typeof obj === "string") {
    return obj.replace(SENSITIVE_VALUE_REGEX, "[REDACTED]") as T;
  }

  if (typeof obj !== "object") {
    return obj;
  }

  if (
    obj instanceof Uint8Array ||
    (typeof Buffer !== "undefined" && Buffer.isBuffer(obj)) ||
    ((obj as Record<string, unknown>).constructor?.name === "Uint8Array" || (obj as Record<string, unknown>).constructor?.name === "Buffer")
  ) {
    const bytes = obj as unknown as Uint8Array;
    if (bytes.length > 256) {
      return `[Buffer: ${bytes.length} bytes]` as unknown as T;
    }
    // Convert to hex
    const hex = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return `[Buffer: ${hex}]` as unknown as T;
  }

  if (Array.isArray(obj)) {
    return obj.map((item: unknown) => redactObject(item, depth + 1, maxDepth)) as T;
  }

  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_KEY_REGEX.test(key)) {
      redacted[key] = "[REDACTED]";
    } else {
      redacted[key] = redactObject(value, depth + 1, maxDepth);
    }
  }
  return redacted as T;
}
