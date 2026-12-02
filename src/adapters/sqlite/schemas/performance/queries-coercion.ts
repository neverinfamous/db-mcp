/**
 * Scalar Coercion Helpers for `performance/queries-and-indexes.ts`
 */

import { isSetLike } from "../schema-container-guards.js";

/** Convert JSON `null` to `undefined` and shield Symbols from Zod `"received symbol"` leaks. */
export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : typeof val === "symbol" ? NaN : val;

/** Shield raw `Symbol` values on typed Zod slots so Zod never leaks `"received symbol"`. */
export const shieldSymbolInput = (val: unknown): unknown =>
  typeof val === "symbol" ? NaN : val;

export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "symbol") return NaN;
  if (isSetLike(val)) {
    val = Array.from(val);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceNumber(val[0]);
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceScalarNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) return undefined;
  if (typeof val === "symbol") return NaN;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim();
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceScalarBoolean = (val: unknown): unknown => {
  if (val === null || val === undefined) return undefined;
  if (typeof val === "symbol") return NaN;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
    return val;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
    return val;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
  }
  return val;
};

export const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "symbol") return NaN;
  if (isSetLike(val)) {
    val = Array.from(val);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceBoolean(val[0]);
    return val;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};
