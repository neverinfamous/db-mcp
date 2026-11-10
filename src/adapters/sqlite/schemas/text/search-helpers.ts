/**
 * Text Search Coercion & Qualification Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const unwrapSingleElement = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  return Array.isArray(val) && val.length === 1 ? (val as unknown[])[0] : val;
};

export const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return String(val);
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val <= BigInt(Number.MAX_SAFE_INTEGER) &&
      val >= BigInt(Number.MIN_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return val;
    return Object.is(num, -0) ? 0 : num;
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
    const lower = val.trim().replace(/^["'`]+|["'`]+$/g, "").trim().toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off")
      return false;
  }
  return val;
};

export const isRawArrayBuffer = (val: unknown): val is ArrayBuffer =>
  val instanceof ArrayBuffer ||
  Object.prototype.toString.call(val) === "[object ArrayBuffer]" ||
  Object.prototype.toString.call(val) === "[object SharedArrayBuffer]";

const NUMERIC_TYPED_ARRAY_TAGS = new Set([
  "[object Float32Array]", "[object Float64Array]",
  "[object Int8Array]", "[object Uint8ClampedArray]",
  "[object Int16Array]", "[object Uint16Array]",
  "[object Int32Array]", "[object Uint32Array]",
]);

export const isNumericTypedArray = (val: unknown): val is ArrayLike<number> => {
  if (val === null || typeof val !== "object") return false;
  if (
    val instanceof Float32Array || val instanceof Float64Array ||
    val instanceof Int8Array || val instanceof Uint8ClampedArray ||
    val instanceof Int16Array || val instanceof Uint16Array ||
    val instanceof Int32Array || val instanceof Uint32Array
  ) {
    return true;
  }
  return NUMERIC_TYPED_ARRAY_TAGS.has(Object.prototype.toString.call(val));
};

export const isBigIntTypedArray = (val: unknown): val is ArrayLike<bigint> => {
  if (val === null || typeof val !== "object") return false;
  if (val instanceof BigInt64Array || val instanceof BigUint64Array) return true;
  const tag = Object.prototype.toString.call(val);
  return tag === "[object BigInt64Array]" || tag === "[object BigUint64Array]";
};

export const isBinaryBufferOrView = (
  val: unknown,
): val is ArrayBuffer | ArrayBufferView => {
  if (val === null || typeof val !== "object") return false;
  if (
    (typeof Buffer !== "undefined" && Buffer.isBuffer(val)) ||
    val instanceof Uint8Array ||
    val instanceof ArrayBuffer ||
    val instanceof DataView
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Uint8Array]" ||
    tag === "[object ArrayBuffer]" ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]"
  );
};

export const coerceNumberArray = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) return (val as unknown[]).map(coerceNumber);
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>).map(coerceNumber);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return (parsed as unknown[]).map(coerceNumber);
    } catch {
      /* ignore */
    }
    if (trimmed.includes(",")) {
      const hasOpen = trimmed.startsWith("[");
      const hasClose = trimmed.endsWith("]");
      if (hasOpen !== hasClose) return val;
      const cleaned = (hasOpen && hasClose ? trimmed.slice(1, -1) : trimmed)
        .trim()
        .replace(/,\s*$/, "");
      if (cleaned.length > 0) {
        const parts = cleaned.split(",").map((s) => s.trim());
        if (parts.some((s) => s.length === 0)) return val;
        return parts.map(coerceNumber);
      }
    }
  } else if (isNumericTypedArray(val)) {
    return Array.from(val).map(coerceNumber);
  } else if (isBigIntTypedArray(val)) {
    return Array.from(val).map(coerceNumber);
  } else if (isBinaryBufferOrView(val)) {
    try {
      const bytes = isRawArrayBuffer(val)
        ? new Uint8Array(val)
        : new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
      const str =
        bytes.byteLength > 10 * 1024 * 1024
          ? new TextDecoder().decode(bytes.subarray(0, 1024))
          : new TextDecoder().decode(bytes);
      try {
        const parsed: unknown = JSON.parse(str);
        if (Array.isArray(parsed)) return (parsed as unknown[]).map(coerceNumber);
        return val;
      } catch {
        const isPrintableAscii = /^[\x20-\x7E]*$/.test(str);
        if (isPrintableAscii && !str.includes("\uFFFD")) return val;
      }
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      );
      const floatArray = new Float32Array(buffer);
      if (floatArray.length > 0) return Array.from(floatArray).map(coerceNumber);
    } catch {
      /* ignore */
    }
  }
  return val;
};

export const stripSurroundingQuotes = (s: string): string =>
  s.trim().replace(/^["'`]+|["'`]+$/g, "").trim();

export const coerceTechniques = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return (parsed as unknown[]).map((item) =>
            typeof item === "string"
              ? stripSurroundingQuotes(item).toLowerCase()
              : String(item),
          );
        }
      } catch {
        /* ignore */
      }
    }
    if (trimmed.includes(",")) {
      return trimmed
        .split(",")
        .map((s) => stripSurroundingQuotes(s).toLowerCase())
        .filter(Boolean);
    }
    return [stripSurroundingQuotes(trimmed).toLowerCase()];
  }
  if (
    Array.isArray(val) ||
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>).map((item) =>
      typeof item === "string"
        ? stripSurroundingQuotes(item).toLowerCase()
        : String(item),
    );
  }
  return val;
};

export const normalizeWherePolymorphism = (res: Record<string, unknown>): void => {
  if (res["conditions"] === undefined) {
    res["conditions"] = res["condition"] ?? res["filter"];
  }
  if (res["whereClause"] === undefined && res["where"] !== undefined) {
    res["whereClause"] = res["where"];
  }
  if (typeof res["conditions"] === "string") {
    const trimmed = res["conditions"].trim();
    if (trimmed !== "") {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed) || isRecord(parsed)) {
          res["conditions"] = parsed;
        } else {
          res["whereClause"] = res["conditions"];
          delete res["conditions"];
        }
      } catch {
        res["whereClause"] = res["conditions"];
        delete res["conditions"];
      }
    }
  } else if (res["whereClause"] !== undefined) {
    const wc = res["whereClause"];
    if (
      Array.isArray(wc) ||
      isRecord(wc) ||
      wc instanceof Set ||
      Object.prototype.toString.call(wc) === "[object Set]" ||
      wc instanceof Map ||
      Object.prototype.toString.call(wc) === "[object Map]"
    ) {
      res["conditions"] = wc;
      delete res["whereClause"];
    } else if (typeof wc === "string" && res["conditions"] === undefined) {
      const trimmedWhere = wc.trim();
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            res["conditions"] = parsed;
            delete res["whereClause"];
          }
        } catch {
          // Leave as SQL whereClause
        }
      }
    }
  }
};

export const pickAliasValue = (...vals: unknown[]): unknown => {
  for (const v of vals) {
    if (
      v !== undefined &&
      v !== null &&
      !(typeof v === "string" && v.trim() === "")
    ) {
      return v;
    }
  }
  return (
    vals.find((v) => v !== undefined && v !== null) ??
    vals.find((v) => v !== undefined)
  );
};

export const splitUnquotedDots = (ref: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

export const qualifyWithSchema = (
  rawSchema: unknown,
  rawIdentifier: unknown,
): unknown => {
  if (
    typeof rawSchema === "string" &&
    typeof rawIdentifier === "string" &&
    rawIdentifier.trim() !== "" &&
    splitUnquotedDots(rawIdentifier.trim()).length === 1
  ) {
    const sTrim = stripSurroundingQuotes(rawSchema.trim()).trim();
    const tTrim = rawIdentifier.trim();
    if (sTrim === "") return `"".${tTrim}`;
    const isSimpleSchema = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sTrim);
    const isSimpleTable = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tTrim);
    const isQuotedTable =
      (tTrim.startsWith('"') && tTrim.endsWith('"')) ||
      (tTrim.startsWith("`") && tTrim.endsWith("`")) ||
      (tTrim.startsWith("'") && tTrim.endsWith("'")) ||
      (tTrim.startsWith("[") && tTrim.endsWith("]"));
    if (isSimpleSchema && (isSimpleTable || isQuotedTable)) {
      return `${sTrim}.${tTrim}`;
    }
    const qSchema = `"${sTrim.replace(/"/g, '""')}"`;
    const qTable = isQuotedTable ? tTrim : `"${tTrim.replace(/"/g, '""')}"`;
    return `${qSchema}.${qTable}`;
  }
  return rawIdentifier;
};

export const unwrapSingleColumnValue = (rawCol: unknown): unknown => {
  if (
    rawCol instanceof Set ||
    Object.prototype.toString.call(rawCol) === "[object Set]"
  ) {
    const arr = Array.from(rawCol as Iterable<unknown>);
    if (arr.length === 1 && typeof arr[0] === "string") return arr[0];
  } else if (
    Array.isArray(rawCol) &&
    rawCol.length === 1 &&
    typeof rawCol[0] === "string"
  ) {
    return rawCol[0];
  } else if (typeof rawCol === "string") {
    const trimmed = rawCol.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.length === 1 &&
          typeof parsed[0] === "string"
        ) {
          return parsed[0];
        }
      } catch {
        // Preserve bracket-quoted identifier (e.g., "[col]")
      }
    }
  }
  return rawCol;
};

const splitIdentifierDots = (s: string): string[] => {
  const trimmed = s.trim();
  const parts = splitUnquotedDots(trimmed);
  if (parts.length === 1 && stripSurroundingQuotes(trimmed) !== trimmed) {
    return splitUnquotedDots(stripSurroundingQuotes(trimmed).trim());
  }
  return parts;
};

export const deriveTableFromQualifiedColumn = (
  rawTable: unknown,
  column: unknown,
): { table: unknown; column: unknown } => {
  if (
    (rawTable === undefined || rawTable === null) &&
    typeof column === "string" &&
    column.includes(".")
  ) {
    const dotParts = splitIdentifierDots(column);
    if (
      dotParts.length >= 2 &&
      dotParts.every((p) => p !== undefined && p !== "")
    ) {
      return {
        table: dotParts.slice(0, -1).join("."),
        column: dotParts[dotParts.length - 1],
      };
    }
  }
  if (
    (column === undefined || column === null) &&
    typeof rawTable === "string" &&
    rawTable.includes(".")
  ) {
    const dotParts = splitIdentifierDots(rawTable);
    if (
      dotParts.length === 2 &&
      dotParts[0] &&
      dotParts[1] &&
      !["main", "temp"].includes(
        stripSurroundingQuotes(dotParts[0]).toLowerCase(),
      )
    ) {
      return { table: dotParts[0], column: dotParts[1] };
    }
    if (
      dotParts.length >= 3 &&
      dotParts.every((p) => p !== undefined && p !== "")
    ) {
      return {
        table: dotParts.slice(0, -1).join("."),
        column: dotParts[dotParts.length - 1],
      };
    }
  }
  return { table: rawTable, column };
};
