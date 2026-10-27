/**
 * Generic runtime type guards
 *
 * Shared narrowing helpers used in place of structural type assertions
 * (`value as Record<string, unknown>`).
 */

/**
 * True when `value` is a non-null, non-array object (e.g. a database row or
 * a parsed JSON object).
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !ArrayBuffer.isView(value) &&
    !(value instanceof Set) &&
    !(value instanceof Map) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp) &&
    !(value instanceof ArrayBuffer) &&
    !/^\[object (?:Set|Map|Date|RegExp|ArrayBuffer|SharedArrayBuffer|DataView|(?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array)\]$/.test(
      Object.prototype.toString.call(value),
    )
  );
}

/**
 * True when `value` is an ArrayBuffer, including instances from other realms
 * where `instanceof ArrayBuffer` fails.
 */
export function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer ||
    Object.prototype.toString.call(value) === "[object ArrayBuffer]"
  );
}
