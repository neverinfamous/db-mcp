/**
 * Shared Container Runtime Type Guards for SQLite Schemas
 *
 * Cycle-free pure runtime guards (no sibling imports) used to eliminate
 * unsafe type assertions when normalizing Sets, Maps, TypedArrays, and arrays.
 */

import { types } from "node:util";

function isPotentiallySpecialContainer(val: unknown): val is object {
  if (typeof val !== "object" || val === null) return false;
  const proto: unknown = Object.getPrototypeOf(val);
  return proto !== Object.prototype && proto !== Array.prototype && proto !== null;
}

/** Return `true` when `val` is a Set (including cross-realm Set instances). */
export const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  isPotentiallySpecialContainer(val) &&
  types.isSet(val) &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/** Return `true` when `val` is a Map (including cross-realm Map instances). */
export const isMapLike = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  isPotentiallySpecialContainer(val) &&
  types.isMap(val) &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/** Return `true` when `val` is an iterable `ArrayBufferView` (e.g. numeric/BigInt TypedArray). */
export const isIterableArrayBufferView = (
  val: ArrayBufferView,
): val is ArrayBufferView & Iterable<unknown> =>
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/** Return `true` when `val` is an `Array`, narrowed to `unknown[]`. */
export const isUnknownArray = (val: unknown): val is unknown[] =>
  Array.isArray(val);

/** Return `true` when every item in a readonly array is a `string`. */
export const isStringList = (
  items: readonly unknown[],
): items is readonly string[] =>
  items.every((item): item is string => typeof item === "string");

/** Convert a Map-like iterable into a plain object record matching `Object.fromEntries` semantics. */
export const mapLikeToRecord = (
  val: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [rawKey, rawValue] of val) {
    const propKey: PropertyKey =
      typeof rawKey === "symbol" ? rawKey : String(rawKey);
    Object.defineProperty(out, propKey, {
      value: rawValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
};

/**
 * Convert a Map-like iterable into a plain object record only when all keys are strings.
 * Returns `undefined` if any key is not a string.
 */
export const mapLikeToStringKeyedRecord = (
  val: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | undefined => {
  const out: Record<string, unknown> = {};
  for (const [rawKey, rawValue] of val) {
    if (typeof rawKey !== "string") {
      return undefined;
    }
    Object.defineProperty(out, rawKey, {
      value: rawValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
};
