/**
 * db-mcp - Single-Argument Normalization: Migration, Schema, Text, and Stats
 *
 * Extracted from normalizeArgs single-arg branch (L1465–1733).
 */

import { applyMethodAliasDefaults, isUnknownArray } from "../primitives.js";

const BOOL_TF = new Set(["true", "false"]);

function isNonArrayObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function isObjectOrArray(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

function cleanSingleQuotedLower(v: unknown, greedy = false): string {
  if (typeof v !== "string") return "";
  const pattern = greedy ? /^["'`]+|["'`]+$/g : /^["'`]|["'`]$/g;
  return v.trim().replace(pattern, "").trim().toLowerCase();
}

function cleanIdentLower(v: unknown): string {
  return typeof v === "string"
    ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase()
    : "";
}

function isMainOrTemp(v: unknown): boolean {
  const cleaned = cleanIdentLower(v);
  return cleaned === "main" || cleaned === "temp";
}

function isBoolTF(v: unknown, greedy = false): boolean {
  return (
    typeof v === "boolean" ||
    (typeof v === "string" && BOOL_TF.has(cleanSingleQuotedLower(v, greedy)))
  );
}

function isIntString(v: unknown): boolean {
  return (
    typeof v === "number" ||
    typeof v === "bigint" ||
    (typeof v === "string" &&
      v.trim() !== "" &&
      /^-?\d+$/.test(v.trim().replace(/^["'`]|["'`]$/g, "").trim()))
  );
}

function normalizeMigrationRollbackOrHistory(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): Record<string, unknown> | undefined {
  if (
    methodName === "migrationRollback" ||
    (methodName === "rollback" && groupName !== "transactions") ||
    methodName === "undo" ||
    scopedKey === "migration.migrationRollback" ||
    scopedKey === "migration.rollback" ||
    scopedKey === "migration.undo"
  ) {
    if (typeof arg === "string") return { version: arg };
    if (typeof arg === "number" || typeof arg === "bigint") return { id: arg };
    if (typeof arg === "boolean") return { dryRun: arg };
  }
  if (
    methodName === "migrationHistory" ||
    methodName === "history" ||
    methodName === "log" ||
    scopedKey === "migration.migrationHistory" ||
    scopedKey === "migration.history" ||
    scopedKey === "migration.log"
  ) {
    if (isBoolTF(arg, true)) return { compact: arg };
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        arg.trim() !== "" &&
        /^[+-]?\d+(?:\.\d+)?$/.test(arg.trim()))
    ) {
      return { limit: arg };
    }
    if (typeof arg === "string") return { status: arg };
  }
  return undefined;
}

function normalizeListTablesOrViews(
  arg: unknown,
  isListTables: boolean,
  isListViews: boolean,
): Record<string, unknown> | undefined {
  if (isListTables) {
    if (isBoolTF(arg)) return { excludeSystemTables: arg };
    if (isIntString(arg)) return { limit: arg };
    if (isMainOrTemp(arg)) return { schema: arg };
  }
  if (isListViews) {
    if (isBoolTF(arg)) return { excludeSystemViews: arg };
    if (isIntString(arg)) return { limit: arg };
    if (isMainOrTemp(arg)) return { schema: arg };
  }
  return undefined;
}
const COLUMNS_LIST_METHODS = new Set([
  "statsSummary", "summary", "describe", "statsRegression", "regression", "regress",
  "statsHypothesis", "hypothesis", "concat", "textConcat",
]);
const COLUMNS_LIST_SCOPED = new Set([
  "stats.statsSummary", "stats.summary", "stats.describe", "stats.statsRegression",
  "stats.regression", "stats.regress", "stats.statsHypothesis", "stats.hypothesis",
  "text.concat", "text.textConcat",
]);
const ORDER_BY_METHODS = new Set([
  "windowRowNumber", "rowNumber", "statsWindowRowNumber", "windowRank", "rank",
  "statsWindowRank", "denseRank", "windowDenseRank", "percentRank",
  "windowPercentRank", "cumeDist", "windowCumeDist",
]);
const ORDER_BY_SCOPED = new Set([
  "stats.windowRowNumber", "stats.rowNumber", "stats.statsWindowRowNumber",
  "stats.windowRank", "stats.rank", "stats.statsWindowRank", "stats.denseRank",
  "stats.windowDenseRank", "stats.percentRank", "stats.windowPercentRank",
  "stats.cumeDist", "stats.windowCumeDist",
]);
const CORR_REG_METHODS = new Set([
  "statsCorrelation", "correlation", "correlate", "corr", "statsRegression",
  "regression", "regress", "statsHypothesis", "hypothesis",
]);
const CORR_REG_SCOPED = new Set([
  "stats.statsCorrelation", "stats.correlation", "stats.correlate", "stats.corr",
  "stats.statsRegression", "stats.regression", "stats.regress",
  "stats.statsHypothesis", "stats.hypothesis",
]);
const TEXT_COL_METHODS = new Set([
  "trim", "textTrim", "upper", "uppercase", "toUpper", "toUpperCase", "lower", "lowercase", "toLower", "toLowerCase",
]);
const TEXT_COL_SCOPED = new Set([
  "text.trim", "text.textTrim", "text.upper", "text.uppercase", "text.toUpper", "text.toUpperCase",
  "text.lower", "text.lowercase", "text.toLower", "text.toLowerCase",
]);

function normalizeListVirtualTablesArg(arg: unknown): Record<string, unknown> | undefined {
  if (isUnknownArray(arg)) {
    if (arg.length === 0) return {};
    if (arg.length === 1) {
      if (isNonArrayObject(arg[0])) return arg[0];
      return isMainOrTemp(arg[0]) ? { schema: arg[0] } : { pattern: arg[0] };
    }
    const s0 = cleanIdentLower(arg[0]);
    const s1 = cleanIdentLower(arg[1]);
    const isSchemaFirst =
      typeof arg[0] === "string" &&
      typeof arg[1] === "string" &&
      (((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
        (!arg[0].includes("%") && !arg[0].includes("*") && (arg[1].includes("%") || arg[1].includes("*"))) ||
        (!s0.includes(".") && s1.includes(".")));
    if (isSchemaFirst) return { schema: arg[0], pattern: arg[1] };
    const second = isObjectOrArray(arg[1]) ? arg[1] : undefined;
    return { pattern: arg[0], ...(second ?? { schema: arg[1] }) };
  }
  if (isMainOrTemp(arg)) return { schema: arg };
  return undefined;
}

function splitUnquotedDotsSingle(s: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  for (const ch of s) {
    if (quoteChar !== null) {
      current += ch;
      if ((quoteChar === "[" && ch === "]") || (quoteChar !== "[" && ch === quoteChar)) {
        quoteChar = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts.filter((p) => p !== "");
}

function normalizeSingleTextColArg(
  arg: string,
  methodName: string,
): Record<string, unknown> | undefined {
  const trimmedArg = arg.trim();
  let dotParts = splitUnquotedDotsSingle(trimmedArg);
  const isWrapped =
    (trimmedArg.startsWith('"') && trimmedArg.endsWith('"')) ||
    (trimmedArg.startsWith("'") && trimmedArg.endsWith("'")) ||
    (trimmedArg.startsWith("`") && trimmedArg.endsWith("`")) ||
    (trimmedArg.startsWith("[") && trimmedArg.endsWith("]"));
  if (dotParts.length === 1 && trimmedArg.includes(".") && isWrapped) {
    dotParts = splitUnquotedDotsSingle(trimmedArg.slice(1, -1).trim());
  }
  const firstClean = cleanIdentLower(dotParts[0]);
  if ((dotParts.length === 2 && firstClean !== "main" && firstClean !== "temp") || dotParts.length >= 3) {
    const singleRes: Record<string, unknown> = { column: arg };
    applyMethodAliasDefaults(methodName, singleRes);
    return singleRes;
  }
  return undefined;
}

export function normalizeSingleArgSchemaTextStats(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  isListTables: boolean,
  isListViews: boolean,
  isListVirtualTables: boolean,
): Record<string, unknown> | undefined {
  const migRes = normalizeMigrationRollbackOrHistory(arg, methodName, scopedKey, groupName);
  if (migRes !== undefined) return migRes;
  const listRes = normalizeListTablesOrViews(arg, isListTables, isListViews);
  if (listRes !== undefined) return listRes;
  if (isListVirtualTables) {
    const vtableRes = normalizeListVirtualTablesArg(arg);
    if (vtableRes !== undefined) return vtableRes;
  }
  if (
    typeof arg === "string" &&
    (TEXT_COL_METHODS.has(methodName) || (scopedKey !== undefined && TEXT_COL_SCOPED.has(scopedKey)))
  ) {
    const textColRes = normalizeSingleTextColArg(arg, methodName);
    if (textColRes !== undefined) return textColRes;
  }
  if (
    Array.isArray(arg) &&
    (COLUMNS_LIST_METHODS.has(methodName) ||
      (scopedKey !== undefined && COLUMNS_LIST_SCOPED.has(scopedKey)))
  ) {
    return { columns: arg };
  }
  if (
    Array.isArray(arg) &&
    (ORDER_BY_METHODS.has(methodName) ||
      (scopedKey !== undefined && ORDER_BY_SCOPED.has(scopedKey)))
  ) {
    return { orderBy: arg };
  }
  if (
    typeof arg === "string" &&
    (CORR_REG_METHODS.has(methodName) ||
      (scopedKey !== undefined && CORR_REG_SCOPED.has(scopedKey))) &&
    ((arg.trim().startsWith("[") && arg.trim().endsWith("]")) || arg.includes(","))
  ) {
    return { columns: arg };
  }
  return undefined;
}
