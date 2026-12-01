/**
 * db-mcp - Code Mode Result & Log Sanitization Helpers
 *
 * Extracted from security.ts to keep modules under 450 lines while providing
 * fast-path sanitization for string errors and log arrays without unnecessary
 * JSON re-serialization or Buffer.byteLength overhead.
 */

import { redactObject, redactString } from "../utils/redaction.js";
import { InternalError } from "../utils/errors/classes.js";
import { sanitizePromptInjection } from "../utils/index.js";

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
  const redacted = redactString(input);
  const sanitized = sanitizePromptInjection(redacted);
  return typeof sanitized === "string" ? sanitized : redacted;
}

export function sanitizeCodeModeResultCore(
  result: unknown,
  maxResultSize: number,
  skipPreStringify: boolean,
  computeBytes: boolean,
): { result: unknown; serializedBytes?: number } {
  if (result === undefined) {
    return { result: undefined };
  }

  if (typeof result === "string") {
    const cleanStr = sanitizeCleanText(result);
    if (!computeBytes && cleanStr.length * 6 + 2 <= maxResultSize) {
      return { result: cleanStr };
    }
    const serialized = JSON.stringify(cleanStr);
    if (serialized.length > maxResultSize) {
      const truncated = buildTruncatedEnvelope(
        serialized.length,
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
      ...(computeBytes ? { serializedBytes: Buffer.byteLength(serialized, "utf8") } : {}),
    };
  }

  try {
    // Fail closed on circular or non-JSON-serializable values unless caller guarantees JSON-parsed input
    if (!skipPreStringify && JSON.stringify(result) === undefined) {
      throw new InternalError("Not serializable");
    }
    const redactedResult = redactObject(result, 0, 15);
    const sanitizedResult = sanitizePromptInjection(redactedResult);
    const serialized = JSON.stringify(sanitizedResult);

    if (serialized === undefined) {
      throw new InternalError("Not serializable");
    }

    if (serialized.length > maxResultSize) {
      const truncated = buildTruncatedEnvelope(
        serialized.length,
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
      ...(computeBytes ? { serializedBytes: Buffer.byteLength(serialized, "utf8") } : {}),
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
  const s = sanitizeCodeModeResultCore(clean, maxResultSize, false, false).result;
  return typeof s === "string" ? s : JSON.stringify(s);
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
  if (serialized.length <= maxResultSize) {
    return cleanLogs;
  }
  const truncated = buildTruncatedEnvelope(
    serialized.length,
    maxResultSize,
    serialized.substring(0, 1000) + "...",
  );
  return [JSON.stringify(truncated)];
}
