/**
 * db-mcp - Text Sentiment Positional Normalization
 *
 * Normalizes positional arguments for text.sentiment / textSentiment.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  applyConditionPolymorphism,
  isSetOrMap,
} from "../../primitives.js";
import {
  cleanTextSchemaStr,
  isTextSchemaIdentifier,
  splitUnquotedDots,
  stripTextQuotes,
} from "./helpers.js";

const SENTIMENT_BOOL_STR_RE = /^(?:true|false|1|0|yes|no|on|off)$/i;
const SENTIMENT_WORD_BOOL_RE = /^(?:true|false|yes|no|on|off)$/i;
const SENTIMENT_PREFIX_STOP_RE = /^(?:true|false|yes|no|on|off|-?\d+)$/i;
const SENTIMENT_WHERE_RE =
  /[=<>!]|\s(?:is|in|like|glob|between|and|or)\s/i;

const SENTIMENT_BASE_OPT_KEYS = [
  "returnWords",
  "words",
  "includeWords",
  "matchedWords",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "schema",
  "database",
  "db",
  "alias",
] as const;
const SENTIMENT_OPT_KEYS = new Set<string>(SENTIMENT_BASE_OPT_KEYS);
const SENTIMENT_OPT_KEYS_WITH_COL = new Set<string>([
  ...SENTIMENT_BASE_OPT_KEYS,
  "column",
  "columnName",
  "col",
  "field",
]);

interface SentimentTablePrefix {
  result: Record<string, unknown>;
  startIdx: number;
  hasSchemaTableOptionsOnly: boolean;
}

function isSentimentMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "sentiment" ||
    scopedKey === "text.sentiment" ||
    methodName === "textSentiment" ||
    scopedKey === "text.textSentiment" ||
    methodName === "analyzeSentiment" ||
    scopedKey === "text.analyzeSentiment"
  );
}

function isSentIdentPart(p: string): boolean {
  const trimmed = p.trim();
  if (trimmed === "") return false;
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) return true;
  return (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  );
}

function isQualifiedSentimentTableCol(s: string): boolean {
  const trimmed = s.trim();
  if (!trimmed.includes(".")) return false;
  let parts = splitUnquotedDots(trimmed);
  if (parts.length === 1 && stripTextQuotes(trimmed) !== trimmed) {
    parts = splitUnquotedDots(stripTextQuotes(trimmed));
  }
  if (parts.length === 2) {
    const p0 = parts[0] ?? "";
    const p1 = parts[1] ?? "";
    return (
      isSentIdentPart(p0) &&
      isSentIdentPart(p1) &&
      !["main", "temp"].includes(stripTextQuotes(p0).toLowerCase())
    );
  }
  return parts.length >= 3 && parts.every((p) => isSentIdentPart(p));
}

function isSentimentSchemaIdentifier(s: string): boolean {
  const cleaned = cleanTextSchemaStr(s);
  return isTextSchemaIdentifier(s) && !/^(?:true|false)$/i.test(cleaned);
}

function isSentimentWhereStr(v: unknown): boolean {
  if (typeof v !== "string" || /[;]|--|\/\*/.test(v)) return false;
  const t = v.trim();
  return (
    (t.startsWith("{") && t.endsWith("}")) ||
    (t.startsWith("[") && t.endsWith("]")) ||
    SENTIMENT_WHERE_RE.test(v)
  );
}

const FORBIDDEN_PROTOTYPE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function copyCamelEntries(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  excludedKeys?: readonly string[],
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
  for (const [k, v] of Object.entries(source)) {
    const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (
      !FORBIDDEN_PROTOTYPE_KEYS.has(camelKey) &&
      excludedKeys?.includes(camelKey) !== true
    ) {
      Object.defineProperty(target, camelKey, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
}

function tryNormalizeTextSentimentTextArgs(
  args: unknown[],
): Record<string, unknown> | undefined {
  if (
    args.length < 2 ||
    typeof args[0] !== "string" ||
    isQualifiedSentimentTableCol(args[0])
  ) {
    return undefined;
  }
  const second = args[1];
  const isBoolReturnWords =
    typeof second === "boolean" ||
    second === 1 ||
    second === 0 ||
    second === 1n ||
    second === 0n ||
    (typeof second === "string" &&
      SENTIMENT_BOOL_STR_RE.test(stripTextQuotes(second)) &&
      (args.length === 2 || /\s/.test(args[0].trim())));
  if (!isBoolReturnWords) return undefined;

  const result: Record<string, unknown> = {
    text: args[0],
    returnWords: second,
  };
  if (args.length >= 3 && isRecord(args[2])) {
    copyCamelEntries(result, args[2], ["text", "returnWords"]);
  }
  return result;
}

function tryNormalizeTwoArgSentimentOptions(
  args: unknown[],
): Record<string, unknown> | undefined {
  if (
    args.length !== 2 ||
    typeof args[0] !== "string" ||
    !isRecord(args[1]) ||
    isSetOrMap(args[1]) ||
    "text" in args[1]
  ) {
    return undefined;
  }
  const opts = args[1];
  const isWhereCond =
    ("column" in opts || "field" in opts || "col" in opts) &&
    ("operator" in opts || "op" in opts);
  const hasTableOpt =
    "table" in opts ||
    "tableName" in opts ||
    "table_name" in opts ||
    "name" in opts ||
    "tbl" in opts;
  const hasSchemaOpt =
    "schema" in opts || "database" in opts || "db" in opts || "alias" in opts;
  const hasColumnOpt =
    !isWhereCond &&
    ("column" in opts ||
      "columnName" in opts ||
      "column_name" in opts ||
      "col" in opts ||
      "field" in opts);
  const hasReturnWordsOpt =
    "returnWords" in opts ||
    "return_words" in opts ||
    "words" in opts ||
    "includeWords" in opts ||
    "include_words" in opts ||
    "matchedWords" in opts ||
    "matched_words" in opts;
  const hasTableModeOnlyOpt =
    hasSchemaOpt ||
    "limit" in opts ||
    "maxResults" in opts ||
    "max_results" in opts ||
    "maxRows" in opts ||
    "max_rows" in opts ||
    "topK" in opts ||
    "top_k" in opts ||
    "offset" in opts ||
    "skip" in opts ||
    "conditions" in opts ||
    "condition" in opts ||
    "filter" in opts ||
    "where" in opts ||
    "whereClause" in opts ||
    "where_clause" in opts;

  if (hasTableOpt && !hasSchemaOpt) {
    const result: Record<string, unknown> = { schema: args[0] };
    copyCamelEntries(result, opts, ["schema"]);
    applyConditionPolymorphism(result);
    return result;
  }
  if (
    hasColumnOpt ||
    ((hasTableModeOnlyOpt || hasReturnWordsOpt) &&
      isQualifiedSentimentTableCol(args[0])) ||
    (hasTableModeOnlyOpt && args[0].includes("."))
  ) {
    const result: Record<string, unknown> = { table: args[0] };
    copyCamelEntries(result, opts, ["table"]);
    applyConditionPolymorphism(result);
    return result;
  }
  return undefined;
}

function buildSentimentTablePrefix(
  args: unknown[],
  firstArg: string,
): SentimentTablePrefix {
  const isQualifiedSingleArgTableCol =
    isQualifiedSentimentTableCol(firstArg) &&
    (typeof args[1] !== "string" ||
      isSentimentWhereStr(args[1]) ||
      SENTIMENT_PREFIX_STOP_RE.test(stripTextQuotes(args[1])));
  const isSwappedSchema =
    typeof args[1] === "string" &&
    ((["main", "temp"].includes(cleanTextSchemaStr(args[1])) &&
      !["main", "temp"].includes(cleanTextSchemaStr(firstArg))) ||
      (!isSentimentSchemaIdentifier(firstArg) &&
        isSentimentSchemaIdentifier(args[1])));
  const hasLeadingSchema =
    !isQualifiedSingleArgTableCol &&
    args.length >= 3 &&
    typeof args[1] === "string" &&
    (isSentimentSchemaIdentifier(firstArg) ||
      isSentimentSchemaIdentifier(args[1])) &&
    typeof args[2] === "string" &&
    !SENTIMENT_PREFIX_STOP_RE.test(stripTextQuotes(args[2])) &&
    !isSentimentWhereStr(args[2]);
  const hasSchemaTableOptionsOnly =
    !isQualifiedSingleArgTableCol &&
    !hasLeadingSchema &&
    args.length === 3 &&
    typeof args[1] === "string" &&
    (isSentimentSchemaIdentifier(firstArg) ||
      isSentimentSchemaIdentifier(args[1])) &&
    isRecord(args[2]) &&
    !isSetOrMap(args[2]) &&
    !("text" in args[2]) &&
    ("column" in args[2] ||
      "columnName" in args[2] ||
      "column_name" in args[2] ||
      "col" in args[2] ||
      "field" in args[2]);

  if (isQualifiedSingleArgTableCol) {
    return {
      result: { table: firstArg },
      startIdx: 1,
      hasSchemaTableOptionsOnly,
    };
  }
  if (hasLeadingSchema) {
    return {
      result: {
        schema: isSwappedSchema ? args[1] : firstArg,
        table: isSwappedSchema ? firstArg : args[1],
        column: args[2],
      },
      startIdx: 3,
      hasSchemaTableOptionsOnly,
    };
  }
  if (hasSchemaTableOptionsOnly) {
    return {
      result: {
        schema: isSwappedSchema ? args[1] : firstArg,
        table: isSwappedSchema ? firstArg : args[1],
      },
      startIdx: 2,
      hasSchemaTableOptionsOnly,
    };
  }
  return {
    result: { table: firstArg, column: args[1] },
    startIdx: 2,
    hasSchemaTableOptionsOnly,
  };
}

function assignSentimentTailArg(
  result: Record<string, unknown>,
  arg: unknown,
  isLast: boolean,
  hasSchemaTableOptionsOnly: boolean,
  optionKeys: Set<string>,
): void {
  if (
    (typeof arg === "boolean" ||
      arg === 1n ||
      arg === 0n ||
      (typeof arg === "string" &&
        SENTIMENT_WORD_BOOL_RE.test(stripTextQuotes(arg)))) &&
    result["returnWords"] === undefined
  ) {
    result["returnWords"] = arg;
    return;
  }
  if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    (typeof arg === "string" && /^-?\d+$/.test(stripTextQuotes(arg)))
  ) {
    if (result["limit"] === undefined) result["limit"] = arg;
    else if (result["offset"] === undefined) result["offset"] = arg;
    return;
  }
  if (
    (Array.isArray(arg) || isSetOrMap(arg) || typeof arg === "string") &&
    result["conditions"] === undefined
  ) {
    result["conditions"] = arg;
    return;
  }
  if (!isRecord(arg)) return;

  const isWhereCond =
    ("column" in arg || "field" in arg || "col" in arg) &&
    ("operator" in arg || "op" in arg);
  const argKeys = Object.keys(arg);
  const isOptionsObj =
    !isWhereCond &&
    isLast &&
    (argKeys.length === 0 ||
      argKeys.every((k) =>
        optionKeys.has(
          k.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
        ),
      ));
  if (isOptionsObj) {
    const options: Record<string, unknown> = {};
    copyCamelEntries(options, arg);
    applyConditionPolymorphism(options);
    delete options["table"];
    if (!hasSchemaTableOptionsOnly) delete options["column"];
    copyCamelEntries(result, options);
  } else if (result["conditions"] === undefined) {
    result["conditions"] = arg;
  }
}

export function normalizeTextSentiment(
  args: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  _preserveFilter?: boolean,
): Record<string, unknown> | undefined {
  if (!isSentimentMethod(methodName, scopedKey)) {
    return undefined;
  }

  const textResult = tryNormalizeTextSentimentTextArgs(args);
  if (textResult !== undefined) return textResult;

  const twoArgResult = tryNormalizeTwoArgSentimentOptions(args);
  if (twoArgResult !== undefined) return twoArgResult;

  if (
    args.length >= 2 &&
    typeof args[0] === "string" &&
    (typeof args[1] === "string" || isQualifiedSentimentTableCol(args[0]))
  ) {
    const prefix = buildSentimentTablePrefix(args, args[0]);
    const optionKeys = prefix.hasSchemaTableOptionsOnly
      ? SENTIMENT_OPT_KEYS_WITH_COL
      : SENTIMENT_OPT_KEYS;
    for (let i = prefix.startIdx; i < args.length; i++) {
      assignSentimentTailArg(
        prefix.result,
        args[i],
        i === args.length - 1,
        prefix.hasSchemaTableOptionsOnly,
        optionKeys,
      );
    }
    applyConditionPolymorphism(prefix.result);
    return prefix.result;
  }
  return undefined;
}
