/**
 * db-mcp - Code Mode Result & Log Sanitization Helpers
 *
 * Extracted from security.ts to keep modules under 450 lines while providing
 * fast-path sanitization for string errors and log arrays without unnecessary
 * JSON re-serialization or Buffer.byteLength overhead.
 */

import { isUint8Array } from "node:util/types";
import {
  redactBytes,
  redactString,
  SENSITIVE_KEY_REGEX,
} from "../utils/redaction.js";
import { InternalError } from "../utils/errors/classes.js";
import {
  sanitizeKey,
  sanitizeStringValue,
} from "../utils/prompt-injection.js";
import { sanitizeMessage } from "../utils/logger/context-sanitizer.js";
import { isRecord } from "../utils/type-guards.js";

const MAX_REDACT_DEPTH = 15;
const INITIAL_BUDGET = 50_000;

function buildTruncatedEnvelope(
  serializedLength: number,
  maxResultSize: number,
  preview: string,
): Record<string, unknown> {
  return {
    _truncated: true,
    _originalSize: serializedLength,
    _maxSize: maxResultSize,
    preview,
  };
}

function sanitizeCleanText(input: string): string {
  return sanitizeStringValue(redactString(input));
}

function setPropSafe(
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

function redactAndSanitizeFused(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  budget: { remaining: number },
  failOnUnserializable: boolean,
): unknown {
  if (--budget.remaining < 0) {
    return "[REDACTED_BUDGET]";
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return sanitizeCleanText(value);
  }
  if (typeof value === "bigint") {
    if (failOnUnserializable) {
      throw new InternalError("Not serializable");
    }
    return value.toString();
  }
  const t = typeof value;
  if (t === "function" || t === "symbol") {
    if (failOnUnserializable) {
      throw new InternalError("Not serializable");
    }
    return undefined;
  }
  if (t !== "object") {
    return value;
  }
  if (depth > MAX_REDACT_DEPTH) {
    return "[REDACTED_DEPTH]";
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "[Invalid Date]" : value.toISOString();
  }
  if (value instanceof RegExp) {
    return sanitizeCleanText(String(value));
  }
  if (isUint8Array(value)) {
    return redactBytes(value);
  }
  const obj = value;
  if (seen.has(obj)) {
    if (failOnUnserializable) {
      throw new InternalError("Not serializable");
    }
    return "[Circular]";
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      return redactAndSanitizeArray(obj, depth, seen, budget, failOnUnserializable);
    }
    return isRecord(obj)
      ? redactAndSanitizeRecord(obj, depth, seen, budget, failOnUnserializable)
      : obj;
  } finally {
    seen.delete(obj);
  }
}

function redactAndSanitizeArray(
  arr: unknown[],
  depth: number,
  seen: WeakSet<object>,
  budget: { remaining: number },
  failOnUnserializable: boolean,
): unknown[] {
  let copy: unknown[] | undefined;
  for (let i = 0; i < arr.length; i++) {
    if (budget.remaining <= 0) {
      copy ??= arr.slice(0, i);
      copy.push("[REDACTED_BUDGET]");
      break;
    }
    const origItem: unknown = arr[i];
    const nextItem = redactAndSanitizeFused(
      origItem,
      depth + 1,
      seen,
      budget,
      failOnUnserializable,
    );
    if (copy !== undefined) {
      copy.push(nextItem);
    } else if (!Object.is(nextItem, origItem)) {
      copy = arr.slice(0, i);
      copy.push(nextItem);
    }
  }
  return copy ?? arr;
}

function clonePrefixProps(
  record: Record<string, unknown>,
  count: number,
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  let j = 0;
  for (const prevKey in record) {
    if (j >= count) break;
    if (!Object.hasOwn(record, prevKey)) continue;
    setPropSafe(copy, prevKey, record[prevKey]);
    j++;
  }
  return copy;
}

const MAX_KEY_CACHE_SIZE = 512;
const keySanitizeCache = new Map<
  string,
  { readonly sanitizedKey: string; readonly isSensitive: boolean }
>();

function getSanitizedKeyMeta(key: string): {
  readonly sanitizedKey: string;
  readonly isSensitive: boolean;
} {
  const cached = keySanitizeCache.get(key);
  if (cached !== undefined) return cached;
  const sanitizedKey = sanitizeKey(key);
  const isSensitive =
    SENSITIVE_KEY_REGEX.test(key) ||
    (sanitizedKey !== key && SENSITIVE_KEY_REGEX.test(sanitizedKey));
  const entry = { sanitizedKey, isSensitive };
  if (keySanitizeCache.size >= MAX_KEY_CACHE_SIZE) {
    const oldest = keySanitizeCache.keys().next().value;
    if (oldest !== undefined) keySanitizeCache.delete(oldest);
  }
  keySanitizeCache.set(key, entry);
  return entry;
}

function redactAndSanitizeRecord(
  record: Record<string, unknown>,
  depth: number,
  seen: WeakSet<object>,
  budget: { remaining: number },
  failOnUnserializable: boolean,
): Record<string, unknown> {
  let copy: Record<string, unknown> | undefined;
  let idx = 0;
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    if (budget.remaining <= 0) {
      copy ??= clonePrefixProps(record, idx);
      setPropSafe(copy, "_truncatedBudget", "[REDACTED_BUDGET]");
      break;
    }
    const origVal: unknown = record[key];
    const { sanitizedKey, isSensitive } = getSanitizedKeyMeta(key);
    let nextVal: unknown;
    if (isSensitive) {
      budget.remaining--;
      nextVal = "[REDACTED]";
    } else {
      nextVal = redactAndSanitizeFused(
        origVal,
        depth + 1,
        seen,
        budget,
        failOnUnserializable,
      );
    }
    if (copy === undefined) {
      if (sanitizedKey === key && Object.is(nextVal, origVal)) {
        idx++;
        continue;
      }
      copy = clonePrefixProps(record, idx);
    }
    setPropSafe(copy, sanitizedKey, nextVal);
    idx++;
  }
  return copy ?? record;
}

function sanitizeStringResult(
  result: string,
  maxResultSize: number,
  computeBytes: boolean,
  rawResultBytes?: number,
): { result: unknown; serializedBytes?: number } {
  const cleanStr = sanitizeCleanText(result);
  if (
    cleanStr === result &&
    rawResultBytes !== undefined &&
    rawResultBytes <= maxResultSize
  ) {
    return computeBytes
      ? { result: cleanStr, serializedBytes: rawResultBytes }
      : { result: cleanStr };
  }
  if (!computeBytes && cleanStr.length * 6 + 2 <= maxResultSize) {
    return { result: cleanStr };
  }
  const serialized = JSON.stringify(cleanStr);
  const serializedBytes = Buffer.byteLength(serialized, "utf8");
  if (serializedBytes > maxResultSize) {
    const truncated = buildTruncatedEnvelope(
      serializedBytes,
      maxResultSize,
      serialized.substring(0, 1000) + "...",
    );
    return {
      result: truncated,
      ...(computeBytes
        ? { serializedBytes: Buffer.byteLength(JSON.stringify(truncated), "utf8") }
        : {}),
    };
  }
  return {
    result: cleanStr,
    ...(computeBytes ? { serializedBytes } : {}),
  };
}

export function sanitizeCodeModeResultCore(
  result: unknown,
  maxResultSize: number,
  skipPreStringify: boolean,
  computeBytes: boolean,
  rawResultBytes?: number,
): { result: unknown; serializedBytes?: number } {
  if (result === undefined) {
    return { result: undefined };
  }

  if (typeof result === "string") {
    return sanitizeStringResult(
      result,
      maxResultSize,
      computeBytes,
      rawResultBytes,
    );
  }

  try {
    const sanitizedResult = redactAndSanitizeFused(
      result,
      0,
      new WeakSet(),
      { remaining: INITIAL_BUDGET },
      !skipPreStringify,
    );
    if (
      Object.is(sanitizedResult, result) &&
      rawResultBytes !== undefined &&
      rawResultBytes <= maxResultSize
    ) {
      return {
        result: sanitizedResult,
        ...(computeBytes ? { serializedBytes: rawResultBytes } : {}),
      };
    }
    const serialized = JSON.stringify(sanitizedResult);

    if (serialized === undefined) {
      throw new InternalError("Not serializable");
    }

    if (!computeBytes && serialized.length * 3 <= maxResultSize) {
      return { result: sanitizedResult };
    }

    const serializedBytes = Buffer.byteLength(serialized, "utf8");
    if (serializedBytes > maxResultSize) {
      const truncated = buildTruncatedEnvelope(
        serializedBytes,
        maxResultSize,
        serialized.substring(0, 1000) + "...",
      );
      return {
        result: truncated,
        ...(computeBytes
          ? { serializedBytes: Buffer.byteLength(JSON.stringify(truncated), "utf8") }
          : {}),
      };
    }

    return {
      result: sanitizedResult,
      ...(computeBytes ? { serializedBytes } : {}),
    };
  } catch {
    const errorObj = {
      _error: "Result could not be serialized",
      _type: typeof result,
    };
    return {
      result: errorObj,
      ...(computeBytes
        ? { serializedBytes: Buffer.byteLength(JSON.stringify(errorObj), "utf8") }
        : {}),
    };
  }
}

export function sanitizeCodeModeErrorText(
  error: string,
  maxResultSize: number,
): string {
  const clean = sanitizeCleanText(error);
  if (clean.length * 6 + 2 <= maxResultSize) {
    return clean;
  }
  const serialized = JSON.stringify(clean);
  const serializedBytes = Buffer.byteLength(serialized, "utf8");
  if (serializedBytes <= maxResultSize) {
    return clean;
  }
  return JSON.stringify(
    buildTruncatedEnvelope(
      serializedBytes,
      maxResultSize,
      serialized.substring(0, 1000) + "...",
    ),
  );
}

export function sanitizeCodeModeLogList(
  logs: readonly string[],
  maxResultSize: number,
): string[] {
  const cleanLogs: string[] = [];
  let worstCaseJsonBytes = 2;
  for (const entry of logs) {
    const clean = sanitizeCleanText(entry);
    cleanLogs.push(clean);
    worstCaseJsonBytes += clean.length * 6 + 3;
  }
  if (worstCaseJsonBytes <= maxResultSize) {
    return cleanLogs;
  }
  const serialized = JSON.stringify(cleanLogs);
  const serializedBytes = Buffer.byteLength(serialized, "utf8");
  if (serializedBytes <= maxResultSize) {
    return cleanLogs;
  }
  const truncated = buildTruncatedEnvelope(
    serializedBytes,
    maxResultSize,
    serialized.substring(0, 1000) + "...",
  );
  return [JSON.stringify(truncated)];
}

const MAX_PROGRESS_MESSAGE_LEN = 1024;

export function sanitizeCodeModeProgressArgs(
  progress: unknown,
  total?: unknown,
  message?: unknown,
): { progress: number; total?: number; message?: string } {
  const safeProgress =
    typeof progress === "number" && Number.isFinite(progress) ? progress : 0;
  const safeTotal =
    typeof total === "number" && Number.isFinite(total) ? total : undefined;
  let safeMessage: string | undefined;
  if (typeof message === "string") {
    const capped =
      message.length > MAX_PROGRESS_MESSAGE_LEN
        ? `${message.slice(0, MAX_PROGRESS_MESSAGE_LEN)}... [TRUNCATED]`
        : message;
    safeMessage = sanitizeStringValue(redactString(sanitizeMessage(capped)));
  }
  return {
    progress: safeProgress,
    ...(safeTotal !== undefined ? { total: safeTotal } : {}),
    ...(safeMessage !== undefined ? { message: safeMessage } : {}),
  };
}
