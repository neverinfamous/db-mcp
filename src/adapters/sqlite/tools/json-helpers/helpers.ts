/**
 * JSON Helper Utilities
 *
 * Shared helper functions for JSON path operations.
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import { isArrayBuffer } from "../../../../utils/type-guards.js";

/**
 * Extract a meaningful column name from a JSONPath expression.
 * Examples:
 *   $.name -> name
 *   $.user.email -> email
 *   $[0] -> item_0
 *   $[*].name -> name
 *   $.items[0].price -> price
 */
export function extractColumnNameFromPath(path: string): string {
  // Remove leading $
  const remaining = path.slice(1);

  // Find the last meaningful segment
  // Match .key, ."key", .'key', ["key"], ['key'], or [index]
  const segments: string[] = [];
  const regex =
    /\.([\p{L}\p{N}_$@-][\p{L}\p{N}_$@ -]*)|\[(#?-?\d+|\*)\]|\."((?:[^"\\]|\\.)+)"|\.'((?:[^'\\]|\\.)+)'|\["((?:[^"\\]|\\.)+)"\]|\['((?:[^'\\]|\\.)+)'\]/gu;
  let match;
  while ((match = regex.exec(remaining)) !== null) {
    if (match[1]) {
      segments.push(match[1]);
    } else if (match[3]) {
      segments.push(match[3].replace(/\\(["\\])/g, "$1"));
    } else if (match[4]) {
      segments.push(match[4].replace(/\\(['\\])/g, "$1"));
    } else if (match[5]) {
      segments.push(match[5].replace(/\\(["\\])/g, "$1"));
    } else if (match[6]) {
      segments.push(match[6].replace(/\\(['\\])/g, "$1"));
    } else if (match[2] !== undefined) {
      segments.push(match[2] === "*" ? "items" : `item_${match[2]}`);
    }
  }

  // Use the last segment as the column name
  return segments.length > 0
    ? (segments[segments.length - 1] ?? "value")
    : "value";
}

/**
 * Given an array of JSONPath expressions, return unique column names.
 * Duplicates get numeric suffixes (e.g., name, name_2, name_3).
 */
export function getUniqueColumnNames(paths: string[]): string[] {
  const names: string[] = [];
  const counts = new Map<string, number>();
  const usedNames = new Set<string>();

  for (const path of paths) {
    const baseName = extractColumnNameFromPath(path);
    const currentCount = counts.get(baseName) ?? 0;
    if (currentCount === 0 && !usedNames.has(baseName)) {
      counts.set(baseName, 1);
      usedNames.add(baseName);
      names.push(baseName);
    } else {
      let nextCount = Math.max(currentCount + 1, 2);
      let candidate = `${baseName}_${nextCount}`;
      while (usedNames.has(candidate)) {
        nextCount++;
        candidate = `${baseName}_${nextCount}`;
      }
      counts.set(baseName, nextCount);
      usedNames.add(candidate);
      names.push(candidate);
    }
  }

  return names;
}

/** Typed arrays and Buffers are array-like; DataViews are not. */
function isArrayLikeView(
  view: ArrayBufferView,
): view is ArrayBufferView & ArrayLike<unknown> {
  return "length" in view && typeof view.length === "number";
}

export function isDateObject(value: unknown): value is Date {
  return value instanceof Date || Object.prototype.toString.call(value) === "[object Date]";
}

/** True when `value` is a Set (including cross-realm instances). */
export function isSetValue(value: unknown): value is Set<unknown> {
  return (
    value instanceof Set ||
    (typeof value === "object" &&
      value !== null &&
      Object.prototype.toString.call(value) === "[object Set]" &&
      Symbol.iterator in value)
  );
}

/** True when `value` is a Map (including cross-realm instances). */
export function isMapValue(value: unknown): value is Map<unknown, unknown> {
  return (
    value instanceof Map ||
    (typeof value === "object" &&
      value !== null &&
      Object.prototype.toString.call(value) === "[object Map]" &&
      Symbol.iterator in value)
  );
}

/** True when `value` is a BigInt64Array or BigUint64Array (including cross-realm). */
export function isBigIntTypedArray(
  value: unknown,
): value is BigInt64Array | BigUint64Array {
  return (
    value instanceof BigInt64Array ||
    value instanceof BigUint64Array ||
    (typeof value === "object" &&
      value !== null &&
      /^\[object Big(?:Int|Uint)64Array\]$/.test(
        Object.prototype.toString.call(value),
      ) &&
      Symbol.iterator in value)
  );
}

/** True when `value` is a Uint8Array (including cross-realm instances). */
export function isUint8ArrayValue(value: unknown): value is Uint8Array {
  return (
    value instanceof Uint8Array ||
    (typeof value === "object" &&
      value !== null &&
      Object.prototype.toString.call(value) === "[object Uint8Array]")
  );
}

function convertObjectForJson(
  originalValue: object,
  fallbackValue: unknown,
  convertedCollections: WeakMap<object, unknown>,
): unknown {
  const cached = convertedCollections.get(originalValue);
  if (cached !== undefined) {
    return cached;
  }
  if (isSetValue(originalValue)) {
    const arr: unknown[] = [];
    convertedCollections.set(originalValue, arr);
    for (const item of originalValue) {
      arr.push(item);
    }
    return arr;
  }
  if (isMapValue(originalValue)) {
    const obj: Record<string, unknown> = {};
    convertedCollections.set(originalValue, obj);
    for (const [k, v] of originalValue) {
      Object.defineProperty(obj, String(k), {
        value: v,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return obj;
  }
  if (isArrayBuffer(originalValue)) {
    return Array.from(new Uint8Array(originalValue));
  }
  if (ArrayBuffer.isView(originalValue)) {
    return isArrayLikeView(originalValue)
      ? Array.from(originalValue)
      : Array.from(
          new Uint8Array(
            originalValue.buffer,
            originalValue.byteOffset,
            originalValue.byteLength,
          ),
        );
  }
  return fallbackValue;
}

function createJsonReplacer(
  convertedCollections: WeakMap<object, unknown>,
  allowBigIntLiterals: boolean,
): (this: unknown, key: string, value: unknown) => unknown {
  return function (this: unknown, key: string, value: unknown): unknown {
    if (allowBigIntLiterals && key.includes("\x00")) {
      throw new ValidationError(
        "JSON path cannot contain null bytes",
        "INVALID_JSON_PATH",
        { suggestion: "Remove null bytes (\\x00) from the JSON path." },
      );
    }
    const originalValue: unknown =
      typeof this === "object" && this !== null ? Reflect.get(this, key) : value;

    if (typeof originalValue === "number" && !Number.isFinite(originalValue)) {
      throw new ValidationError("Cannot serialize NaN or Infinity to JSON", "VALIDATION_ERROR", {
        suggestion: "Ensure all numeric values are finite numbers before serialization.",
      });
    }

    if (allowBigIntLiterals && typeof originalValue === "bigint") {
      if (
        originalValue < -9223372036854775808n ||
        originalValue > 9223372036854775807n
      ) {
        throw new ValidationError(
          `BigInt value (${originalValue.toString()}) exceeds SQLite 64-bit signed integer range`,
          "VALIDATION_ERROR",
          { suggestion: "Provide a 64-bit signed integer within range." },
        );
      }
      return `__SQLITE_BIGINT_LITERAL_${originalValue.toString()}__`;
    }

    if (isDateObject(originalValue) && isNaN(originalValue.getTime())) {
      throw new ValidationError("Invalid Date object in JSON", "VALIDATION_ERROR", {
        suggestion: "Ensure all Date objects are valid before serialization.",
      });
    }

    if (originalValue !== null && typeof originalValue === "object") {
      return convertObjectForJson(originalValue, value, convertedCollections);
    }
    return value;
  };
}

function mapJsonSerializeError(error: unknown): never {
  if (error instanceof ValidationError) {
    throw error;
  }
  if (error instanceof TypeError && error.message.includes("BigInt")) {
    throw new ValidationError("BigInt values cannot be serialized to JSON", "VALIDATION_ERROR", {
      suggestion: "Convert BigInt values to string or number before serialization.",
    });
  }
  if (error instanceof TypeError && error.message.includes("circular")) {
    throw new ValidationError("Circular reference detected in JSON structure", "VALIDATION_ERROR", {
      suggestion: "Remove circular references before serialization.",
    });
  }
  if (error instanceof Error && error.message.includes("Maximum call stack size exceeded")) {
    throw new ValidationError("JSON structure is too deeply nested to serialize", "VALIDATION_ERROR", {
      suggestion: "Reduce the nesting depth of the JSON structure.",
    });
  }
  throw error;
}

/**
 * Safely serialize data to JSON, converting TypedArrays and Buffers to standard arrays.
 */
export function serializeJson(
  data: unknown,
  options?: { allowBigIntLiterals?: boolean },
): string {
  if (data === undefined || typeof data === "function" || typeof data === "symbol") {
    throw new ValidationError("Cannot serialize undefined, function, or symbol to JSON", "VALIDATION_ERROR", {
      suggestion: "Use null instead of undefined for JSON values.",
    });
  }
  const allowBigIntLiterals = options?.allowBigIntLiterals === true;
  try {
    const convertedCollections = new WeakMap<object, unknown>();
    const serialized = JSON.stringify(
      data,
      createJsonReplacer(convertedCollections, allowBigIntLiterals),
    );
    if (serialized === undefined) {
      throw new ValidationError("Value cannot be serialized to JSON", "VALIDATION_ERROR", {
        suggestion: "Provide a JSON-serializable value.",
      });
    }
    if (allowBigIntLiterals) {
      return serialized.replace(/"__SQLITE_BIGINT_LITERAL_(-?\d+)__"/g, "$1");
    }
    return serialized;
  } catch (error) {
    mapJsonSerializeError(error);
  }
}

/** Extract the first top-level comma-delimited SQL argument outside single quotes in O(N). */
export function extractFirstUnquotedCommaArg(innerArgs: string): string {
  let inSingleQuote = false;
  for (let i = 0; i < innerArgs.length; i++) {
    if (innerArgs[i] === "'") {
      if (inSingleQuote && innerArgs[i + 1] === "'") {
        i++;
      } else {
        inSingleQuote = !inSingleQuote;
      }
    } else if (!inSingleQuote && innerArgs[i] === ",") {
      return innerArgs.slice(0, i).trim();
    }
  }
  return innerArgs.trim();
}
