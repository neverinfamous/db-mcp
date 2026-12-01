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
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    return true;
  }
  return (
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

export const FORBIDDEN_PROTOTYPE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** True when `obj` has an own `__proto__`, `constructor`, or `prototype` key (enumerable or not). */
export function hasForbiddenOwnKey(obj: object): boolean {
  return (
    Object.hasOwn(obj, "__proto__") ||
    Object.hasOwn(obj, "constructor") ||
    Object.hasOwn(obj, "prototype")
  );
}

const isSetObject = (val: unknown): val is ReadonlySet<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

const isMapObject = (val: unknown): val is ReadonlyMap<unknown, unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

const isBinaryOrSpecialObject = (val: object): boolean => {
  if (
    val instanceof Date ||
    val instanceof RegExp ||
    val instanceof ArrayBuffer ||
    ArrayBuffer.isView(val)
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Date]" ||
    tag === "[object RegExp]" ||
    tag === "[object ArrayBuffer]" ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]" ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
      tag,
    )
  );
};

/** True when `val` is a `Map` with extra properties, symbols, forbidden own keys, or invalid entry keys/values. */
export function isDirtyMapContainer(val: unknown): boolean {
  if (!isMapObject(val)) {
    return false;
  }
  if (hasExtraContainerProperties(val, false) || hasForbiddenOwnKey(val)) {
    return true;
  }
  for (const [k, v] of val) {
    if (
      typeof k === "symbol" ||
      typeof k === "function" ||
      (typeof k === "object" && k !== null) ||
      (typeof k === "string" && FORBIDDEN_PROTOTYPE_KEYS.has(k)) ||
      typeof v === "symbol" ||
      typeof v === "function"
    ) {
      return true;
    }
  }
  return false;
}

/** True when `val` is a `Set` with extra own properties, symbols, or forbidden own keys. */
export function isDirtySetContainer(val: unknown): boolean {
  return (
    isSetObject(val) &&
    (hasExtraContainerProperties(val, false) || hasForbiddenOwnKey(val))
  );
}

/** True when `obj` has own Symbol keys, non-plain prototype, or forbidden own prototype keys. */
export function hasDirtyObjectContainer(obj: object): boolean {
  return (
    Object.getOwnPropertySymbols(obj).length > 0 ||
    !isPlainZeroArgObject(obj) ||
    hasForbiddenOwnKey(obj)
  );
}

/** Preserve own Symbol keys and own forbidden prototype keys on `target` via `Object.defineProperty` so schemas/API fail closed. */
export function preserveDirtyObjectKeys(
  source: object,
  target: Record<string, unknown>,
): void {
  for (const sym of Object.getOwnPropertySymbols(source)) {
    Object.defineProperty(target, sym, {
      value: Reflect.get(source, sym),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const key of ["__proto__", "constructor", "prototype"] as const) {
    if (Object.hasOwn(source, key)) {
      Object.defineProperty(target, key, {
        value: Object.getOwnPropertyDescriptor(source, key)?.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
}

/** Cycle-safe deep check for Symbol/function values, extra container properties, or non-plain objects. */
export function hasAnyDirtyContainerInValue(
  val: unknown,
  seen = new Set<object>(),
): boolean {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (val === null || typeof val !== "object") {
    return false;
  }
  if (seen.has(val)) {
    return false;
  }
  seen.add(val);

  if (isSetObject(val)) {
    if (hasExtraContainerProperties(val, false) || hasForbiddenOwnKey(val)) {
      return true;
    }
    for (const item of val) {
      if (hasAnyDirtyContainerInValue(item, seen)) {
        return true;
      }
    }
    return false;
  }
  if (isMapObject(val)) {
    if (isDirtyMapContainer(val)) {
      return true;
    }
    for (const [, v] of val) {
      if (hasAnyDirtyContainerInValue(v, seen)) {
        return true;
      }
    }
    return false;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true) || hasForbiddenOwnKey(val)) {
      return true;
    }
    for (const item of val) {
      if (hasAnyDirtyContainerInValue(item, seen)) {
        return true;
      }
    }
    return false;
  }
  if (isBinaryOrSpecialObject(val)) {
    return Object.getOwnPropertySymbols(val).length > 0 || hasForbiddenOwnKey(val);
  }
  if (hasDirtyObjectContainer(val)) {
    return true;
  }
  for (const v of Object.values(val)) {
    if (hasAnyDirtyContainerInValue(v, seen)) {
      return true;
    }
  }
  return false;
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
