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

/** Decimal/scientific numeric string pattern (rejects hex, octal, binary, NaN, Infinity). */
export const DECIMAL_NUMBER_REGEX =
  /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/;

/** Verify that a value is a plain object (null/Object prototype, including cross-realm Objects). */
export function isPlainZeroArgObject(
  val: unknown,
): val is Record<string, unknown> {
  if (!isRecord(val)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  if (proto === null || proto === Object.prototype) {
    return true;
  }
  const protoParent: unknown = Object.getPrototypeOf(proto);
  if (
    protoParent === null &&
    typeof proto === "object" &&
    Object.prototype.toString.call(val) === "[object Object]" &&
    "constructor" in proto
  ) {
    const ctor: unknown = proto.constructor;
    return typeof ctor === "function" && ctor.name === "Object";
  }
  return false;
}

/** Detect extra own enumerable string keys (beyond array indices if permitted) or Symbol keys on a container/object. */
export function hasExtraContainerProperties(
  val: object,
  allowArrayIndices: boolean,
): boolean {
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return true;
  }
  const keys = Object.keys(val);
  if (!allowArrayIndices) {
    return keys.length > 0;
  }
  return keys.some(
    (k) => !/^(?:0|[1-9]\d*)$/.test(k) || Number(k) >= 4294967295,
  );
}

/**
 * Safely extract a string POSIX/Node `code` (e.g. `'ENOENT'`) from an unknown error value.
 */
export function getErrnoCode(err: unknown): string | undefined {
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof err.code === "string"
  ) {
    return err.code;
  }
  return undefined;
}

/**
 * Create a null-prototype dictionary without `Object.create(null) as ...` type assertions.
 */
export function createNullProtoRecord<T = unknown>(
  init?: Record<string, T>,
): Record<string, T> {
  const out: Record<string, T> = init !== undefined ? { ...init } : {};
  Object.setPrototypeOf(out, null);
  return out;
}
