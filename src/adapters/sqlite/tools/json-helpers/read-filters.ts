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
import { isDateObject, serializeJson } from "./helpers.js";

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
  const isSetObj =
    rawValue instanceof Set ||
    Object.prototype.toString.call(rawValue) === "[object Set]";
  const isMapObj =
    rawValue instanceof Map ||
    Object.prototype.toString.call(rawValue) === "[object Map]";
  const isBigIntTypedArr =
    rawValue instanceof BigInt64Array ||
    rawValue instanceof BigUint64Array ||
    /^\[object Big(?:Int|Uint)64Array\]$/.test(
      Object.prototype.toString.call(rawValue),
    );
  if (
    (isSetObj || isMapObj) &&
    typeof rawValue === "object" &&
    rawValue !== null &&
    seen.has(rawValue)
  ) {
    throw new ValidationError(
      "Circular reference detected in JSON structure",
      "VALIDATION_ERROR",
      {
        suggestion: "Remove circular references before serialization.",
      },
    );
  }
  const value: unknown = isSetObj
    ? Array.from(rawValue as Iterable<unknown>)
    : isBigIntTypedArr
      ? Array.from(rawValue as Iterable<bigint>)
      : isMapObj
        ? Object.fromEntries(rawValue as Iterable<[unknown, unknown]>)
        : rawValue;

  if (value === null) {
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'null' ELSE 0 END`,
    );
    queryParams.push(path);
  } else if (isDateObject(value)) {
    if (isNaN(value.getTime())) {
      throw new ValidationError(
        "Invalid Date object in filterPaths",
        "VALIDATION_ERROR",
        {
          suggestion: "Ensure all Date objects are valid.",
        },
      );
    }
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_extract(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, value.toISOString());
  } else if (
    Buffer.isBuffer(value) ||
    value instanceof Uint8Array ||
    Object.prototype.toString.call(value) === "[object Uint8Array]"
  ) {
    const bufferVal = Buffer.isBuffer(value)
      ? value
      : Buffer.from(value as Uint8Array);
    const byteArrayJson = JSON.stringify(Array.from(bufferVal));
    try {
      const jsonStr = bufferVal.toString("utf8");
      const parsed = JSON.parse(jsonStr) as unknown;
      const subConds: string[] = [];
      const subParams: unknown[] = [];
      appendFilterPathCondition(
        path,
        parsed,
        safeColumn,
        isValidExpr,
        subConds,
        subParams,
        depth,
        seen,
      );
      if (subConds.length > 0) {
        conditions.push(
          `((${subConds.join(" AND ")}) OR (CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) = 'array' THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END))`,
        );
        queryParams.push(...subParams, path, path, byteArrayJson);
      }
    } catch {
      conditions.push(
        `CASE WHEN ${isValidExpr} THEN (json_extract(${safeColumn}, ?) = ? OR (CASE WHEN json_type(${safeColumn}, ?) = 'array' THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?)) ELSE 0 END`,
      );
      queryParams.push(
        path,
        bufferVal.toString("utf8"),
        path,
        path,
        byteArrayJson,
      );
    }
  } else if (typeof value === "string") {
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'text' AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, path, value);
  } else if (typeof value === "boolean") {
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, value ? "true" : "false");
  } else if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ValidationError(
        "Filter value cannot be NaN or Infinity",
        "VALIDATION_ERROR",
        {
          suggestion: "Provide a finite number or null.",
        },
      );
    }
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) IN ('integer', 'real') AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, path, value);
  } else if (typeof value === "bigint") {
    if (value < -9223372036854775808n || value > 9223372036854775807n) {
      throw new ValidationError(
        `BigInt value (${value.toString()}) exceeds SQLite 64-bit signed integer range`,
        "VALIDATION_ERROR",
        {
          suggestion: "Provide a 64-bit signed integer within range.",
        },
      );
    }
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) IN ('integer', 'real') AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, path, value);
  } else if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new ValidationError(
        "Circular reference detected in JSON structure",
        "VALIDATION_ERROR",
        {
          suggestion: "Remove circular references before serialization.",
        },
      );
    }
    if (value.length === 0) {
      conditions.push(
        `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'array' AND json_array_length(${safeColumn}, ?) = 0 ELSE 0 END`,
      );
      queryParams.push(path, path);
    } else if (value.length <= 20 && depth < 10 && queryParams.length < 500) {
      seen.add(value);
      if (
        (isSetObj || isMapObj) &&
        typeof rawValue === "object" &&
        rawValue !== null
      ) {
        seen.add(rawValue);
      }
      try {
        conditions.push(
          `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'array' AND json_array_length(${safeColumn}, ?) = ? ELSE 0 END`,
        );
        queryParams.push(path, path, value.length);
        for (let i = 0; i < value.length; i++) {
          appendFilterPathCondition(
            `${path}[${i}]`,
            value[i] ?? null,
            safeColumn,
            isValidExpr,
            conditions,
            queryParams,
            depth + 1,
            seen,
          );
        }
      } finally {
        seen.delete(value);
        if (
          (isSetObj || isMapObj) &&
          typeof rawValue === "object" &&
          rawValue !== null
        ) {
          seen.delete(rawValue);
        }
      }
    } else {
      const jsonStr = serializeJson(value, { allowBigIntLiterals: true });
      conditions.push(
        `CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`,
      );
      queryParams.push(path, path, jsonStr);
    }
  } else if (
    isRecord(value) &&
    !ArrayBuffer.isView(value) &&
    !(value instanceof ArrayBuffer) &&
    Object.prototype.toString.call(value) !== "[object ArrayBuffer]"
  ) {
    if (seen.has(value)) {
      throw new ValidationError(
        "Circular reference detected in JSON structure",
        "VALIDATION_ERROR",
        {
          suggestion: "Remove circular references before serialization.",
        },
      );
    }
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    for (const [k] of entries) {
      if (k.includes("\x00")) {
        throw new ValidationError(
          "JSON path cannot contain null bytes",
          "INVALID_JSON_PATH",
          {
            suggestion: "Remove null bytes (\\x00) from the JSON path.",
          },
        );
      }
    }
    if (
      entries.length > 0 &&
      entries.length <= 20 &&
      depth < 10 &&
      queryParams.length < 500
    ) {
      seen.add(value);
      if (
        (isSetObj || isMapObj) &&
        typeof rawValue === "object" &&
        rawValue !== null
      ) {
        seen.add(rawValue);
      }
      try {
        const removePlaceholders = entries.map(() => "?").join(", ");
        conditions.push(
          `CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) = 'object' THEN json(json_remove(json_extract(${safeColumn}, ?), ${removePlaceholders})) = '{}' ELSE 0 END) ELSE 0 END`,
        );
        queryParams.push(
          path,
          path,
          ...entries.map(([k]) => `$."${escapeJsonKeyForPath(k)}"`),
        );
        for (const [k, v] of entries) {
          const childPath = `${path}."${escapeJsonKeyForPath(k)}"`;
          appendFilterPathCondition(
            childPath,
            v,
            safeColumn,
            isValidExpr,
            conditions,
            queryParams,
            depth + 1,
            seen,
          );
        }
      } finally {
        seen.delete(value);
        if (
          (isSetObj || isMapObj) &&
          typeof rawValue === "object" &&
          rawValue !== null
        ) {
          seen.delete(rawValue);
        }
      }
    } else {
      const jsonStr = serializeJson(value, { allowBigIntLiterals: true });
      conditions.push(
        `CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`,
      );
      queryParams.push(path, path, jsonStr);
    }
  } else {
    const jsonStr = serializeJson(value, { allowBigIntLiterals: true });
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`,
    );
    queryParams.push(path, path, jsonStr);
  }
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
