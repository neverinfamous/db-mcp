/**
 * Text Tool Preprocessing Collection & Splitting Utilities
 *
 * Extracted runtime guards and identifier splitting helpers.
 */

export function isOneOf<T extends string>(
  value: string,
  allowed: readonly T[],
): value is T {
  return allowed.some((item) => item === value);
}

export function isSetInstance(val: unknown): val is ReadonlySet<unknown> {
  return (
    val instanceof Set ||
    (typeof val === "object" &&
      val !== null &&
      Object.prototype.toString.call(val) === "[object Set]")
  );
}

export function isMapInstance(
  val: unknown,
): val is ReadonlyMap<unknown, unknown> {
  return (
    val instanceof Map ||
    (typeof val === "object" &&
      val !== null &&
      Object.prototype.toString.call(val) === "[object Map]")
  );
}

export function mapToRecord(
  map: ReadonlyMap<unknown, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of map.entries()) {
    const propKey = typeof key === "symbol" ? key : String(key);
    Object.defineProperty(out, propKey, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function splitUnquotedByChar(input: string, sep: "." | ","): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (input[i + 1] === inQuote) {
          current += input[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === sep) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}
