/**
 * Scalar Coercion Helpers for Core SQLite Query Schemas
 */

/** Convert JSON `null` to `undefined` and shield Symbols from Zod `"received symbol"` leaks. */
export const nullToUndefined = (val: unknown): unknown =>
  val === null
    ? undefined
    : typeof val === "symbol"
      ? Object.freeze({})
      : val;

/** Coerce numeric strings (preserving hex/octal/binary rejection), safe BigInts, `-0`, and `null`. */
export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "symbol") return Object.freeze({});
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
    if (trimmed === "") return val;
    if (/^[+-]?0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (Number.isNaN(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/** Coerce boolean-like strings, `0`/`1` numbers/BigInts, and `null`. */
export const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "symbol") return Object.freeze({});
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
    if (lower === "") return val;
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
