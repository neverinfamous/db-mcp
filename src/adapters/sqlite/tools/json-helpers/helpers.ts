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

/**
 * Safely serialize data to JSON, converting TypedArrays and Buffers to standard arrays.
 */
export function serializeJson(data: unknown): string {
  if (data === undefined || typeof data === "function" || typeof data === "symbol") {
    throw new ValidationError("Cannot serialize undefined, function, or symbol to JSON", "VALIDATION_ERROR", {
      suggestion: "Use null instead of undefined for JSON values."
    });
  }
  try {
    const serialized = JSON.stringify(data, function (this: unknown, key: string, value: unknown) {
      const originalValue: unknown =
        typeof this === "object" && this !== null ? Reflect.get(this, key) : value;

      if (typeof originalValue === "number" && !Number.isFinite(originalValue)) {
        throw new ValidationError("Cannot serialize NaN or Infinity to JSON", "VALIDATION_ERROR", {
          suggestion: "Ensure all numeric values are finite numbers before serialization."
        });
      }

      if (isDateObject(originalValue) && isNaN(originalValue.getTime())) {
        throw new ValidationError("Invalid Date object in JSON", "VALIDATION_ERROR", {
          suggestion: "Ensure all Date objects are valid before serialization."
        });
      }

      if (originalValue !== null && typeof originalValue === "object") {
        // Handle Set (including cross-realm instances)
        if (
          originalValue instanceof Set ||
          Object.prototype.toString.call(originalValue) === "[object Set]"
        ) {
          return Array.from(originalValue as Iterable<unknown>);
        }
        // Handle Map (including cross-realm instances)
        if (
          originalValue instanceof Map ||
          Object.prototype.toString.call(originalValue) === "[object Map]"
        ) {
          return Object.fromEntries(
            originalValue as Iterable<[string, unknown]>,
          );
        }
        // Handle raw ArrayBuffer (including cross-realm instances)
        if (isArrayBuffer(originalValue)) {
          return Array.from(new Uint8Array(originalValue));
        }
        // Handle TypedArrays (Float32Array, Uint8Array, etc.), Node.js Buffers and DataViews
        if (ArrayBuffer.isView(originalValue)) {
          return isArrayLikeView(originalValue)
            ? Array.from(originalValue)
            : Array.from(new Uint8Array(originalValue.buffer, originalValue.byteOffset, originalValue.byteLength));
        }
      }
      return value;
    });
    if (serialized === undefined) {
      throw new ValidationError("Value cannot be serialized to JSON", "VALIDATION_ERROR", {
        suggestion: "Provide a JSON-serializable value."
      });
    }
    return serialized;
  } catch (error) {
    if (error instanceof ValidationError) {
      throw error;
    }
    if (error instanceof TypeError && error.message.includes('BigInt')) {
      throw new ValidationError("BigInt values cannot be serialized to JSON", "VALIDATION_ERROR", {
        suggestion: "Convert BigInt values to string or number before serialization."
      });
    }
    if (error instanceof TypeError && error.message.includes('circular')) {
      throw new ValidationError("Circular reference detected in JSON structure", "VALIDATION_ERROR", {
        suggestion: "Remove circular references before serialization."
      });
    }
    if (error instanceof Error && error.message.includes('Maximum call stack size exceeded')) {
      throw new ValidationError("JSON structure is too deeply nested to serialize", "VALIDATION_ERROR", {
        suggestion: "Reduce the nesting depth of the JSON structure."
      });
    }
    throw error;
  }
}
