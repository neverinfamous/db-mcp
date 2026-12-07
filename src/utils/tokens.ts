/**
 * db-mcp - Token Estimation Utility
 */

import { isRecord } from "./type-guards.js";

export type ContentType = "json" | "sql" | "text";

const precomputedTokenEstimates = new WeakMap<object, number>();

/** Cache a precomputed output token estimate keyed by response object identity. */
export function recordPrecomputedTokenEstimate(
  target: object,
  estimate: number,
): void {
  precomputedTokenEstimates.set(target, estimate);
}

/** Retrieve a previously recorded output token estimate for a response object. */
export function getPrecomputedTokenEstimate(
  target: object,
): number | undefined {
  return precomputedTokenEstimates.get(target);
}

/** Patch a trailing `"tokenEstimate":0` (or `": 0"`) placeholder in one serialization pass. */
export function replaceTrailingTokenEstimate(
  serialized: string,
  placeholder: string,
  replacement: string,
): string {
  const idx = serialized.lastIndexOf(placeholder);
  if (idx === -1) return serialized;
  return (
    serialized.slice(0, idx) +
    replacement +
    serialized.slice(idx + placeholder.length)
  );
}

/**
 * Bounded recursive JSON byte estimator (~3 bytes/token) that avoids
 * allocating a full `JSON.stringify()` string on large payloads.
 */
function estimateJsonBytesInner(
  value: unknown,
  seen: WeakSet<object>,
  budget: { remaining: number },
): number {
  if (--budget.remaining < 0) return 16;
  if (value === null) return 4;
  switch (typeof value) {
    case "string":
      return Buffer.byteLength(value, "utf8") + 2;
    case "number":
      return Number.isFinite(value) ? 8 : 4;
    case "boolean":
      return value ? 4 : 5;
    case "bigint":
      return 12;
    case "undefined":
    case "function":
    case "symbol":
      return 0;
    case "object":
      break;
  }
  const obj = value;
  if (seen.has(obj)) return 0;
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      let bytes = 2;
      for (let i = 0; i < obj.length; i++) {
        if (i > 0) bytes += 1;
        bytes += estimateJsonBytesInner(obj[i], seen, budget) || 4;
        if (budget.remaining <= 0) break;
      }
      return bytes;
    }
    if (obj instanceof Date) return 26;
    if (!isRecord(obj)) return 2;
    let bytes = 2;
    let first = true;
    for (const k in obj) {
      if (!Object.hasOwn(obj, k)) continue;
      const v = obj[k];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") {
        continue;
      }
      if (!first) bytes += 1;
      first = false;
      bytes += Buffer.byteLength(k, "utf8") + 3 + estimateJsonBytesInner(v, seen, budget);
      if (budget.remaining <= 0) break;
    }
    return bytes;
  } finally {
    seen.delete(obj);
  }
}

/** Estimate tokens for an arbitrary JSON-compatible value without full stringification. */
export function estimateJsonTokens(value: unknown, maxNodes = 25_000): number {
  const bytes = estimateJsonBytesInner(value, new WeakSet(), { remaining: maxNodes });
  return Math.ceil(bytes / 3);
}

/**
 * Estimates the number of tokens in a given string based on its content type.
 * Replaces the naive Math.ceil(length / 4) heuristic which significantly
 * underestimates JSON and SQL payloads.
 *
 * @param text The string content to estimate tokens for
 * @param contentType The type of content (json, sql, or text)
 * @returns An estimated token count
 */
export function estimateTokens(
  text: string,
  contentType: ContentType = "text",
): number {
  const bytes = Buffer.byteLength(text, "utf8");
  switch (contentType) {
    case "json":
      // JSON has ~3 bytes/token due to structure characters ({, }, ", :)
      return Math.ceil(bytes / 3);
    case "sql":
      // SQL keywords compress well
      return Math.ceil(bytes / 3.5);
    case "text":
    default:
      // English prose default
      return Math.ceil(bytes / 4);
  }
}
