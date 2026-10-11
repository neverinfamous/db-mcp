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
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
