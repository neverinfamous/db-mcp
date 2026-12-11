/**
 * Fast-path JSON serialization with BigInt fallback.
 * Uses V8's native C++ JSON.stringify path and falls back to BigInt stringification only on BigInt TypeError.
 */
export function stringifyWithBigInt(value: unknown, space?: number): string {
  try {
    return space !== undefined
      ? JSON.stringify(value, null, space)
      : JSON.stringify(value);
  } catch (err: unknown) {
    if (err instanceof TypeError && err.message.includes("BigInt")) {
      return JSON.stringify(
        value,
        (_key: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v),
        space,
      );
    }
    throw err;
  }
}
