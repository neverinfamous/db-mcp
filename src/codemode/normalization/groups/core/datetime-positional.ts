/**
 * db-mcp - Core DateTime Multi-Arg Positional Resolution
 */

import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function isQualifiedDateColRef(s: string): boolean {
  const trimmed = s.trim();
  if (!trimmed.includes(".")) return false;
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return false;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return false;
  return true;
}

export function hasCol1InObj(obj: Record<string, unknown>): boolean {
  return (
    "column1" in obj ||
    "col1" in obj ||
    "columnName1" in obj ||
    "endColumn" in obj
  );
}

export function hasCol2InObj(obj: Record<string, unknown>): boolean {
  return (
    "column2" in obj ||
    "col2" in obj ||
    "columnName2" in obj ||
    "startColumn" in obj
  );
}

const stripOuterQuotes = (s: string): string =>
  s.trim().replace(/^([`"'])(.*)\1$/, "$2").trim();

const isNumericAmountArg = (v: unknown): boolean =>
  typeof v === "number" ||
  typeof v === "bigint" ||
  (typeof v === "string" &&
    stripOuterQuotes(v) !== "" &&
    /^[+-]?\d+(?:\.\d+)?$/.test(stripOuterQuotes(v)));

const isDateDiffUnitStr = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:days?|d|hours?|hrs?|h|minutes?|mins?|seconds?|secs?|s)$/i.test(
    stripOuterQuotes(v),
  );

const isSetInstance = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const splitCommaColumnPair = (trimmed: string): string[] | undefined => {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar && trimmed[i + 1] === quoteChar) {
        current += trimmed[i + 1] ?? "";
        i++;
      } else if (ch === quoteChar) {
        quoteChar = null;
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
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (!hasUnquotedComma || quoteChar !== null || bracketDepth !== 0) {
    return undefined;
  }
  parts.push(current.trim());
  return parts.length === 2 && parts[0] !== "" && parts[1] !== ""
    ? parts
    : undefined;
};

const parseTwoElementColumnListStr = (s: string): string[] | undefined => {
  const trimmed = s.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        parsed.length === 2 &&
        parsed.every((item): item is string => typeof item === "string")
      ) {
        return parsed;
      }
    } catch {
      // fall through
    }
  }
  if (trimmed.includes(",")) {
    return splitCommaColumnPair(trimmed);
  }
  return undefined;
};

const toDateTimeStringListArg = (
  isDateAdd: boolean,
  v: unknown,
  nextArg?: unknown,
  nextNextArg?: unknown,
): string[] | undefined => {
  if (Array.isArray(v) && v.every((item) => typeof item === "string")) {
    return v;
  }
  if (isSetInstance(v)) {
    const items = Array.from(v);
    if (items.every((item) => typeof item === "string")) {
      return items;
    }
  }
  if (
    !isDateAdd &&
    typeof v === "string" &&
    (isDateDiffUnitStr(nextArg) ||
      (isRecord(nextArg) && !Array.isArray(nextArg) && "unit" in nextArg)) &&
    !isDateDiffUnitStr(nextNextArg)
  ) {
    return parseTwoElementColumnListStr(v);
  }
  return undefined;
};

const detectOmittedDateTimeTable = (
  args: readonly unknown[],
  isDateAdd: boolean,
  arg0StringList: string[] | undefined,
): boolean => {
  if (isDateAdd) {
    return (
      (args.length === 2 &&
        arg0StringList?.length === 1 &&
        isQualifiedDateColRef(arg0StringList[0] ?? "") &&
        isRecord(args[1]) &&
        !Array.isArray(args[1]) &&
        ("amount" in args[1] || "unit" in args[1])) ||
      (args.length >= 3 &&
        ((typeof args[0] === "string" && isQualifiedDateColRef(args[0])) ||
          (arg0StringList?.length === 1 &&
            isQualifiedDateColRef(arg0StringList[0] ?? ""))) &&
        isNumericAmountArg(args[1]) &&
        (typeof args[2] === "string" ||
          (args.length === 3 &&
            isRecord(args[2]) &&
            !Array.isArray(args[2]) &&
            "unit" in args[2])) &&
        !(
          args.length >= 4 &&
          isNumericAmountArg(args[2]) &&
          typeof args[3] === "string"
        ))
    );
  }
  return (
    (args.length >= 2 &&
      arg0StringList?.length === 2 &&
      arg0StringList.some((c) => isQualifiedDateColRef(c)) &&
      (isDateDiffUnitStr(args[1]) ||
        (args.length === 2 &&
          isRecord(args[1]) &&
          !Array.isArray(args[1]) &&
          "unit" in args[1]))) ||
    (args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (isQualifiedDateColRef(args[0]) || isQualifiedDateColRef(args[1])) &&
      (isDateDiffUnitStr(args[2]) ||
        (args.length === 3 &&
          isRecord(args[2]) &&
          !Array.isArray(args[2]) &&
          "unit" in args[2] &&
          !hasCol1InObj(args[2]) &&
          !hasCol2InObj(args[2]) &&
          !("columns" in args[2]))) &&
      !(args.length >= 4 && isDateDiffUnitStr(args[3])))
  );
};

const detectLeadingDateTimeSchema = (
  args: readonly unknown[],
  isDateAdd: boolean,
  hasOmittedTable: boolean,
  arg2StringList: string[] | undefined,
): boolean => {
  if (
    hasOmittedTable ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string"
  ) {
    return false;
  }
  if (isDateAdd) {
    return (
      (args.length >= 5 &&
        (typeof args[2] === "string" || arg2StringList?.length === 1) &&
        isNumericAmountArg(args[3]) &&
        typeof args[4] === "string") ||
      (args.length === 4 &&
        (typeof args[2] === "string" || arg2StringList?.length === 1) &&
        isRecord(args[3]) &&
        !Array.isArray(args[3]) &&
        ("amount" in args[3] || "unit" in args[3]))
    );
  }
  return (
    (args.length >= 4 &&
      arg2StringList?.length === 2 &&
      typeof args[3] === "string") ||
    (args.length === 4 &&
      arg2StringList?.length === 2 &&
      isRecord(args[3]) &&
      !Array.isArray(args[3]) &&
      "unit" in args[3]) ||
    (args.length >= 5 &&
      typeof args[2] === "string" &&
      typeof args[3] === "string" &&
      isDateDiffUnitStr(args[4])) ||
    (args.length === 5 &&
      typeof args[2] === "string" &&
      typeof args[3] === "string" &&
      isRecord(args[4]) &&
      !Array.isArray(args[4]) &&
      "unit" in args[4])
  );
};

const isJsonStringArrayOfStrings = (v: string): boolean => {
  const trimmed = v.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every((item) => typeof item === "string")
    );
  } catch {
    return false;
  }
};

const isLikelyConditionString = (v: string): boolean => {
  const trimmed = v.trim();
  return (
    trimmed.startsWith("{") ||
    trimmed.startsWith("[") ||
    /[=<>!;()]|--|\/\*|\b(?:where|is|in|like|glob|between|and|or|not)\b/i.test(
      trimmed,
    )
  );
};

const isDateTimeConditionArg = (v: unknown): boolean =>
  isRecord(v) ||
  (Array.isArray(v) && (v.length === 0 || v.some((item) => isRecord(item)))) ||
  (typeof v === "string" &&
    !isJsonStringArrayOfStrings(v) &&
    isLikelyConditionString(v));

const isDateTimeSelectColumnsString = (
  args: readonly unknown[],
  dynamicMapping: readonly string[],
  v: string,
  idx: number,
): boolean => {
  const trimmed = v.trim();
  if (trimmed === "") return false;
  if (isJsonStringArrayOfStrings(trimmed)) return true;
  if (/^(?:\*|[a-zA-Z0-9_."'`[\]]+\.\*)$/.test(trimmed)) return true;
  if (dynamicMapping.includes("conditions")) return true;
  if (isLikelyConditionString(trimmed)) return false;
  if (trimmed.includes(",")) return true;
  if (args.slice(idx + 1).some((later) => isDateTimeConditionArg(later))) {
    return true;
  }
  return (
    !/^(?:true|false)$/i.test(trimmed) &&
    /^(?:[a-zA-Z_][a-zA-Z0-9_]*|["'`[][^"'`\]]+["'`\]])(?:\.(?:[a-zA-Z_][a-zA-Z0-9_]*|\*|["'`[][^"'`\]]+["'`\]]))?$/.test(
      trimmed,
    )
  );
};

const buildDateTimeBaseKeys = (
  hasOmittedTable: boolean,
  hasLeadingSchema: boolean,
  isDateAdd: boolean,
  colStartList: string[] | undefined,
): string[] => {
  const hasTupleColumns = !isDateAdd && colStartList?.length === 2;
  const hasSingleTupleColumn = isDateAdd && colStartList?.length === 1;
  const rawBaseKeys = hasOmittedTable
    ? isDateAdd
      ? hasSingleTupleColumn
        ? ["columns", "amount", "unit"]
        : ["column", "amount", "unit"]
      : hasTupleColumns
        ? ["columns", "unit"]
        : ["column1", "column2", "unit"]
    : isDateAdd
      ? hasSingleTupleColumn
        ? ["table", "columns", "amount", "unit"]
        : ["table", "column", "amount", "unit"]
      : hasTupleColumns
        ? ["table", "columns", "unit"]
        : ["table", "column1", "column2", "unit"];
  return hasLeadingSchema ? ["schema", ...rawBaseKeys] : rawBaseKeys;
};

const appendOptionalDateTimeKeys = (
  args: unknown[],
  baseKeys: readonly string[],
  isDateAdd: boolean,
): string[] => {
  const dynamicMapping: string[] = [...baseKeys];
  const optionalKeys = ["conditions", "selectColumns", "limit"];
  for (let i = baseKeys.length; i < args.length; i++) {
    let arg = args[i];
    const argList = toDateTimeStringListArg(isDateAdd, arg);
    if (argList !== undefined && isSetInstance(arg)) {
      args[i] = argList;
      arg = argList;
    }
    if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          stripOuterQuotes(arg) !== "" &&
          /^-?\d+(?:\.\d+)?$/.test(stripOuterQuotes(arg)))) &&
      !dynamicMapping.includes("limit")
    ) {
      dynamicMapping.push("limit");
    } else if (
      ((Array.isArray(arg) &&
        arg.length > 0 &&
        arg.every((item) => typeof item === "string")) ||
        (typeof arg === "string" &&
          isDateTimeSelectColumnsString(args, dynamicMapping, arg, i))) &&
      !dynamicMapping.includes("selectColumns")
    ) {
      dynamicMapping.push("selectColumns");
    } else if (
      (isRecord(arg) ||
        (Array.isArray(arg) &&
          (arg.length === 0 || arg.some((item) => isRecord(item)))) ||
        typeof arg === "string") &&
      !dynamicMapping.includes("conditions")
    ) {
      dynamicMapping.push("conditions");
    } else {
      const fallback = optionalKeys.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) {
        dynamicMapping.push(fallback);
      }
    }
  }
  for (const key of optionalKeys) {
    if (!dynamicMapping.includes(key)) {
      dynamicMapping.push(key);
    }
  }
  return dynamicMapping;
};

export function resolveDateTimePositionalMapping(
  state: PositionalNormalizationState,
  isDateAdd: boolean,
): void {
  const { args } = state;
  const arg0StringList = toDateTimeStringListArg(
    isDateAdd,
    args[0],
    args[1],
    args[2],
  );
  if (arg0StringList !== undefined && isSetInstance(args[0])) {
    args[0] = arg0StringList;
  }
  const hasOmittedTable = detectOmittedDateTimeTable(
    args,
    isDateAdd,
    arg0StringList,
  );
  const arg2StringList = toDateTimeStringListArg(
    isDateAdd,
    args[2],
    args[3],
    args[4],
  );
  const hasLeadingSchema = detectLeadingDateTimeSchema(
    args,
    isDateAdd,
    hasOmittedTable,
    arg2StringList,
  );
  const colStartIdx = hasOmittedTable ? 0 : hasLeadingSchema ? 2 : 1;
  const colStartList = toDateTimeStringListArg(
    isDateAdd,
    args[colStartIdx],
    args[colStartIdx + 1],
    args[colStartIdx + 2],
  );
  if (
    colStartList !== undefined &&
    (isSetInstance(args[colStartIdx]) || typeof args[colStartIdx] === "string")
  ) {
    args[colStartIdx] = colStartList;
  }
  const baseKeys = buildDateTimeBaseKeys(
    hasOmittedTable,
    hasLeadingSchema,
    isDateAdd,
    colStartList,
  );
  state.effectiveParamMapping = appendOptionalDateTimeKeys(
    args,
    baseKeys,
    isDateAdd,
  );
}
