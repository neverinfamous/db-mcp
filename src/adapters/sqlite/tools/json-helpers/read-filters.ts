/**
 * JSON Read Path & Filter Helpers
 *
 * Shared path validation, filter SQL construction, and nested object collection
 * for JSON read and schema analysis tools.
 */

import { Buffer } from "node:buffer";
import { validateJsonPath } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isBigIntTypedArray,
  isDateObject,
  isMapValue,
  isSetValue,
  isUint8ArrayValue,
  serializeJson,
} from "./helpers.js";

export function validateJsonReadPath(path: string, toolName: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      `SQLite ${toolName} does not support wildcard '[*]' paths. Use sqlite_json_each or specify an array index like $[0].`,
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      `SQLite ${toolName} does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.`,
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      `SQLite ${toolName} does not support '[#]' append paths. Use $[#-1] to reference the last element of an array.`,
      "INVALID_JSON_PATH",
    );
  }
}

export function escapeJsonKeyForPath(key: string): string {
  if (key.includes("\x00")) {
    throw new ValidationError(
      "JSON path cannot contain null bytes",
      "INVALID_JSON_PATH",
      {
        suggestion: "Remove null bytes (\\x00) from the JSON path.",
      },
    );
  }
  return key.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function setOwnRowProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

interface FilterPathContext {
  path: string;
  safeColumn: string;
  isValidExpr: string;
  conditions: string[];
  queryParams: unknown[];
  depth: number;
  seen: WeakSet<object>;
}

function throwCircularFilterError(): never {
  throw new ValidationError(
    "Circular reference detected in JSON structure",
    "VALIDATION_ERROR",
    { suggestion: "Remove circular references before serialization." },
  );
}

function normalizeFilterRawValue(
  rawValue: unknown,
  seen: WeakSet<object>,
): { value: unknown; trackedRaw: object | null } {
  if (isSetValue(rawValue)) {
    if (seen.has(rawValue)) throwCircularFilterError();
    return { value: Array.from(rawValue), trackedRaw: rawValue };
  }
  if (isBigIntTypedArray(rawValue)) {
    return { value: Array.from(rawValue), trackedRaw: null };
  }
  if (isMapValue(rawValue)) {
    if (seen.has(rawValue)) throwCircularFilterError();
    return { value: Object.fromEntries(rawValue), trackedRaw: rawValue };
  }
  return { value: rawValue, trackedRaw: null };
}

function withSeenTracking(
  seen: WeakSet<object>,
  value: object,
  trackedRaw: object | null,
  fn: () => void,
): void {
  seen.add(value);
  if (trackedRaw !== null) {
    seen.add(trackedRaw);
  }
  try {
    fn();
  } finally {
    seen.delete(value);
    if (trackedRaw !== null) {
      seen.delete(trackedRaw);
    }
  }
}

function appendSerializedFilterFallback(
  ctx: FilterPathContext,
  value: unknown,
): void {
  const jsonStr = serializeJson(value, { allowBigIntLiterals: true });
  ctx.conditions.push(
    `CASE WHEN ${ctx.isValidExpr} THEN (CASE WHEN json_type(${ctx.safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${ctx.safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`,
  );
  ctx.queryParams.push(ctx.path, ctx.path, jsonStr);
}

function appendBufferFilterCondition(
  ctx: FilterPathContext,
  bufferVal: Buffer,
): void {
  const byteArrayJson = JSON.stringify(Array.from(bufferVal));
  try {
    const jsonStr = bufferVal.toString("utf8");
    const parsed: unknown = JSON.parse(jsonStr);
    const subConds: string[] = [];
    const subParams: unknown[] = [];
    appendFilterPathCondition(
      ctx.path,
      parsed,
      ctx.safeColumn,
      ctx.isValidExpr,
      subConds,
      subParams,
      ctx.depth,
      ctx.seen,
    );
    if (subConds.length > 0) {
      ctx.conditions.push(
        `((${subConds.join(" AND ")}) OR (CASE WHEN ${ctx.isValidExpr} THEN (CASE WHEN json_type(${ctx.safeColumn}, ?) = 'array' THEN json(json_extract(${ctx.safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END))`,
      );
      ctx.queryParams.push(...subParams, ctx.path, ctx.path, byteArrayJson);
    }
  } catch {
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN (json_extract(${ctx.safeColumn}, ?) = ? OR (CASE WHEN json_type(${ctx.safeColumn}, ?) = 'array' THEN json(json_extract(${ctx.safeColumn}, ?)) ELSE NULL END) = json(?)) ELSE 0 END`,
    );
    ctx.queryParams.push(
      ctx.path,
      bufferVal.toString("utf8"),
      ctx.path,
      ctx.path,
      byteArrayJson,
    );
  }
}

function appendScalarFilterCondition(
  ctx: FilterPathContext,
  value: unknown,
): boolean {
  if (value === null) {
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN json_type(${ctx.safeColumn}, ?) = 'null' ELSE 0 END`,
    );
    ctx.queryParams.push(ctx.path);
    return true;
  }
  if (isDateObject(value)) {
    if (isNaN(value.getTime())) {
      throw new ValidationError(
        "Invalid Date object in filterPaths",
        "VALIDATION_ERROR",
        { suggestion: "Ensure all Date objects are valid." },
      );
    }
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN json_extract(${ctx.safeColumn}, ?) = ? ELSE 0 END`,
    );
    ctx.queryParams.push(ctx.path, value.toISOString());
    return true;
  }
  if (typeof value === "string") {
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN json_type(${ctx.safeColumn}, ?) = 'text' AND json_extract(${ctx.safeColumn}, ?) = ? ELSE 0 END`,
    );
    ctx.queryParams.push(ctx.path, ctx.path, value);
    return true;
  }
  if (typeof value === "boolean") {
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN json_type(${ctx.safeColumn}, ?) = ? ELSE 0 END`,
    );
    ctx.queryParams.push(ctx.path, value ? "true" : "false");
    return true;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ValidationError(
        "Filter value cannot be NaN or Infinity",
        "VALIDATION_ERROR",
        { suggestion: "Provide a finite number or null." },
      );
    }
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN json_type(${ctx.safeColumn}, ?) IN ('integer', 'real') AND json_extract(${ctx.safeColumn}, ?) = ? ELSE 0 END`,
    );
    ctx.queryParams.push(ctx.path, ctx.path, value);
    return true;
  }
  if (typeof value === "bigint") {
    if (value < -9223372036854775808n || value > 9223372036854775807n) {
      throw new ValidationError(
        `BigInt value (${value.toString()}) exceeds SQLite 64-bit signed integer range`,
        "VALIDATION_ERROR",
        { suggestion: "Provide a 64-bit signed integer within range." },
      );
    }
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN json_type(${ctx.safeColumn}, ?) IN ('integer', 'real') AND json_extract(${ctx.safeColumn}, ?) = ? ELSE 0 END`,
    );
    ctx.queryParams.push(ctx.path, ctx.path, value);
    return true;
  }
  return false;
}

function appendArrayFilterCondition(
  ctx: FilterPathContext,
  value: unknown[],
  trackedRaw: object | null,
): void {
  if (ctx.seen.has(value)) throwCircularFilterError();
  if (value.length === 0) {
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN json_type(${ctx.safeColumn}, ?) = 'array' AND json_array_length(${ctx.safeColumn}, ?) = 0 ELSE 0 END`,
    );
    ctx.queryParams.push(ctx.path, ctx.path);
    return;
  }
  if (value.length > 20 || ctx.depth >= 10 || ctx.queryParams.length >= 500) {
    appendSerializedFilterFallback(ctx, value);
    return;
  }
  withSeenTracking(ctx.seen, value, trackedRaw, () => {
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN json_type(${ctx.safeColumn}, ?) = 'array' AND json_array_length(${ctx.safeColumn}, ?) = ? ELSE 0 END`,
    );
    ctx.queryParams.push(ctx.path, ctx.path, value.length);
    for (let i = 0; i < value.length; i++) {
      appendFilterPathCondition(
        `${ctx.path}[${i}]`,
        value[i] ?? null,
        ctx.safeColumn,
        ctx.isValidExpr,
        ctx.conditions,
        ctx.queryParams,
        ctx.depth + 1,
        ctx.seen,
      );
    }
  });
}

function appendObjectFilterCondition(
  ctx: FilterPathContext,
  value: Record<string, unknown>,
  trackedRaw: object | null,
): void {
  if (ctx.seen.has(value)) throwCircularFilterError();
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  for (const [k] of entries) {
    if (k.includes("\x00")) {
      throw new ValidationError(
        "JSON path cannot contain null bytes",
        "INVALID_JSON_PATH",
        { suggestion: "Remove null bytes (\\x00) from the JSON path." },
      );
    }
  }
  if (
    entries.length === 0 ||
    entries.length > 20 ||
    ctx.depth >= 10 ||
    ctx.queryParams.length >= 500
  ) {
    appendSerializedFilterFallback(ctx, value);
    return;
  }
  withSeenTracking(ctx.seen, value, trackedRaw, () => {
    const removePlaceholders = entries.map(() => "?").join(", ");
    ctx.conditions.push(
      `CASE WHEN ${ctx.isValidExpr} THEN (CASE WHEN json_type(${ctx.safeColumn}, ?) = 'object' THEN json(json_remove(json_extract(${ctx.safeColumn}, ?), ${removePlaceholders})) = '{}' ELSE 0 END) ELSE 0 END`,
    );
    ctx.queryParams.push(
      ctx.path,
      ctx.path,
      ...entries.map(([k]) => `$."${escapeJsonKeyForPath(k)}"`),
    );
    for (const [k, v] of entries) {
      const childPath = `${ctx.path}."${escapeJsonKeyForPath(k)}"`;
      appendFilterPathCondition(
        childPath,
        v,
        ctx.safeColumn,
        ctx.isValidExpr,
        ctx.conditions,
        ctx.queryParams,
        ctx.depth + 1,
        ctx.seen,
      );
    }
  });
}

export function appendFilterPathCondition(
  path: string,
  rawValue: unknown,
  safeColumn: string,
  isValidExpr: string,
  conditions: string[],
  queryParams: unknown[],
  depth = 0,
  seen = new WeakSet(),
): void {
  const { value, trackedRaw } = normalizeFilterRawValue(rawValue, seen);
  const ctx: FilterPathContext = {
    path,
    safeColumn,
    isValidExpr,
    conditions,
    queryParams,
    depth,
    seen,
  };

  if (appendScalarFilterCondition(ctx, value)) return;

  if (Buffer.isBuffer(value) || isUint8ArrayValue(value)) {
    const bufferVal = Buffer.isBuffer(value) ? value : Buffer.from(value);
    appendBufferFilterCondition(ctx, bufferVal);
    return;
  }
  if (Array.isArray(value)) {
    appendArrayFilterCondition(ctx, value, trackedRaw);
    return;
  }
  if (
    isRecord(value) &&
    !ArrayBuffer.isView(value) &&
    !(value instanceof ArrayBuffer) &&
    Object.prototype.toString.call(value) !== "[object ArrayBuffer]"
  ) {
    appendObjectFilterCondition(ctx, value, trackedRaw);
    return;
  }
  appendSerializedFilterFallback(ctx, value);
}

/**
 * Collect plain-object elements from an array, descending into nested arrays
 * up to `maxDepth` levels. Samples at most 100 items per array level.
 */
export function collectNestedObjects(
  arr: unknown[],
  maxDepth: number,
  currentDepth = 1,
  out: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (currentDepth > maxDepth) return out;
  const len = Math.min(arr.length, 100);
  for (let i = 0; i < len; i++) {
    const item: unknown = arr[i];
    if (Array.isArray(item)) {
      collectNestedObjects(item, maxDepth, currentDepth + 1, out);
    } else if (isRecord(item)) {
      out.push(item);
    }
  }
  return out;
}
