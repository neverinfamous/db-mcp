import { isRecord } from "../../../../utils/type-guards.js";

function isSetValue(val: unknown): val is Set<unknown> {
  return (
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
  );
}

function isMapValue(val: unknown): val is Map<unknown, unknown> {
  return (
    val instanceof Map || Object.prototype.toString.call(val) === "[object Map]"
  );
}

function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every((v) => typeof v === "string");
}

export const RANK_TYPE_MAP: ReadonlyMap<string, string> = new Map([
  ["rank", "rank"], ["dense_rank", "dense_rank"], ["denserank", "dense_rank"],
  ["dense-rank", "dense_rank"], ["dense", "dense_rank"],
  ["percent_rank", "percent_rank"], ["percentrank", "percent_rank"],
  ["percent-rank", "percent_rank"], ["percent", "percent_rank"],
  ["pct_rank", "percent_rank"], ["pctrank", "percent_rank"],
  ["pct-rank", "percent_rank"], ["pct", "percent_rank"],
  ["cume_dist", "cume_dist"], ["cumedist", "cume_dist"],
  ["cume-dist", "cume_dist"], ["cume", "cume_dist"],
  ["cumulative", "cume_dist"], ["cumulative_dist", "cume_dist"],
  ["cumulative-dist", "cume_dist"], ["cumulativedist", "cume_dist"],
  ["cumulative_distribution", "cume_dist"],
  ["cumulative-distribution", "cume_dist"],
  ["cumulativedistribution", "cume_dist"],
]);

export const coerceRankType = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    return RANK_TYPE_MAP.get(normalized) ?? val;
  }
  return val;
};

export const parseSelectColumnsString = (raw: string): unknown => {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* fall through */
    }
  }
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (trimmed[i + 1] === quoteChar) {
          current += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      const item = current.trim();
      if (item !== "") parts.push(item);
      current = "";
    } else {
      current += ch;
    }
  }

  if (hasUnquotedComma) {
    const last = current.trim();
    if (last !== "") parts.push(last);
    return parts;
  }
  return [trimmed];
};

export const splitLastUnquotedDot = (
  raw: string,
): { table: string; column: string } | null => {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
};

export const unwrapSingleStringTarget = (val: unknown): unknown => {
  if (isSetValue(val)) {
    const arr = Array.from(val);
    if (arr.length === 1 && typeof arr[0] === "string") return arr[0];
  }
  if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
    return val[0];
  }
  return val;
};

export const normalizeWindowClauseList = (val: unknown): unknown => {
  let target = val;
  if (isSetValue(target)) {
    target = Array.from(target);
  } else if (typeof target === "string") {
    const trimmed = target.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isStringArray(parsed)) {
          target = parsed;
        }
      } catch {
        /* keep string */
      }
    }
  }
  if (isStringArray(target)) {
    return target.join(", ");
  }
  return target;
};

export const normalizeSelectColumnsInput = (val: unknown): unknown => {
  let target = val;
  if (isSetValue(target)) {
    target = Array.from(target);
  }
  if (typeof target === "string") return parseSelectColumnsString(target);
  if (isStringArray(target)) {
    return target.flatMap((item) => {
      const parsed = parseSelectColumnsString(item);
      return isStringArray(parsed) && parsed.length > 1 ? parsed : [item];
    });
  }
  return target;
};

const FORBIDDEN_WINDOW_ALIAS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const toWindowAliasRecord = (
  raw: unknown,
): Record<string, unknown> | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  if (isSetValue(raw)) return null;
  if (isMapValue(raw)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of raw.entries()) {
      const strKey = String(k);
      if (!FORBIDDEN_WINDOW_ALIAS_KEYS.has(strKey)) {
        out[strKey] = v;
      }
    }
    return out;
  }
  if (!isRecord(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!FORBIDDEN_WINDOW_ALIAS_KEYS.has(k)) {
      out[k] = v;
    }
  }
  return out;
};
