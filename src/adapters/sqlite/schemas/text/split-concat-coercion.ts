/**
 * Shared Scalar & Column-List Coercion Helpers for Split & Concat Tools
 */

import { isSetLike } from "../schema-container-guards.js";
import { splitUnquotedBySep } from "./regex-codemode-helpers.js";

const unwrapSingleElement = (val: unknown): unknown => {
  if (isSetLike(val)) {
    const arr = Array.from(val);
    return arr.length === 1 ? arr[0] : val;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    return items.length === 1 ? items[0] : val;
  }
  return val;
};

export const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Number.isFinite(val)
      ? Object.is(val, -0)
        ? 0
        : val
      : String(val);
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return String(val);
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (
      lower === "true" ||
      lower === "1" ||
      lower === "yes" ||
      lower === "on"
    )
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
    if (lower === "") return undefined;
  }
  return val;
};

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const splitTopLevelCommaList = (input: string): string[] =>
  splitUnquotedBySep(input, ",");

export const coerceConcatColumns = (val: unknown): unknown => {
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [val];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        /* ignore */
      }
    }
    if (trimmed.includes(",")) {
      const splitParts = splitTopLevelCommaList(trimmed);
      if (splitParts.length > 1) {
        return splitParts;
      }
    }
    return [val];
  }
  return val;
};
