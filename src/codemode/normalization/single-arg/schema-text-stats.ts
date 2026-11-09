/**
 * db-mcp - Single-Argument Normalization: Migration, Schema, Text, and Stats
 *
 * Extracted from normalizeArgs single-arg branch (L1465–1733).
 */

import { applyMethodAliasDefaults } from "../primitives.js";

export function normalizeSingleArgSchemaTextStats(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  isListTables: boolean,
  isListViews: boolean,
  isListVirtualTables: boolean,
): Record<string, unknown> | undefined {
  if (
    methodName === "migrationRollback" ||
    (methodName === "rollback" && groupName !== "transactions") ||
    methodName === "undo" ||
    scopedKey === "migration.migrationRollback" ||
    scopedKey === "migration.rollback" ||
    scopedKey === "migration.undo"
  ) {
    if (typeof arg === "string") {
      return { version: arg };
    }
    if (typeof arg === "number" || typeof arg === "bigint") {
      return { id: arg };
    }
    if (typeof arg === "boolean") {
      return { dryRun: arg };
    }
  }
  if (
    methodName === "migrationHistory" ||
    methodName === "history" ||
    methodName === "log" ||
    scopedKey === "migration.migrationHistory" ||
    scopedKey === "migration.history" ||
    scopedKey === "migration.log"
  ) {
    if (
      typeof arg === "boolean" ||
      (typeof arg === "string" &&
        ["true", "false"].includes(
          arg
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { compact: arg };
    }
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        arg.trim() !== "" &&
        /^[+-]?\d+(?:\.\d+)?$/.test(arg.trim()))
    ) {
      return { limit: arg };
    }
    if (typeof arg === "string") {
      return { status: arg };
    }
  }
  if (isListTables) {
    if (
      typeof arg === "boolean" ||
      (typeof arg === "string" &&
        ["true", "false"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { excludeSystemTables: arg };
    }
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        arg.trim() !== "" &&
        /^-?\d+$/.test(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim(),
        ))
    ) {
      return { limit: arg };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  if (isListViews) {
    if (
      typeof arg === "boolean" ||
      (typeof arg === "string" &&
        ["true", "false"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { excludeSystemViews: arg };
    }
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        arg.trim() !== "" &&
        /^-?\d+$/.test(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim(),
        ))
    ) {
      return { limit: arg };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  if (isListVirtualTables) {
    if (Array.isArray(arg)) {
      const arr = arg as unknown[];
      if (arr.length === 0) return {};
      if (arr.length === 1) {
        if (typeof arr[0] === "object" && arr[0] !== null && !Array.isArray(arr[0])) {
          return arr[0] as Record<string, unknown>;
        }
        return typeof arr[0] === "string" &&
          ["main", "temp"].includes(
            arr[0].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
          )
          ? { schema: arr[0] }
          : { pattern: arr[0] };
      }
      const s0 = typeof arr[0] === "string" ? arr[0].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";
      const s1 = typeof arr[1] === "string" ? arr[1].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";
      const isSchemaFirst =
        typeof arr[0] === "string" &&
        typeof arr[1] === "string" &&
        (((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
          (!arr[0].includes("%") && !arr[0].includes("*") && (arr[1].includes("%") || arr[1].includes("*"))) ||
          (!s0.includes(".") && s1.includes(".")));
      return isSchemaFirst
        ? { schema: arr[0], pattern: arr[1] }
        : { pattern: arr[0], ...(typeof arr[1] === "object" && arr[1] !== null ? (arr[1] as Record<string, unknown>) : { schema: arr[1] }) };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  if (
    Array.isArray(arg) &&
    (methodName === "virtualTableInfo" ||
      methodName === "vtableInfo" ||
      scopedKey === "admin.virtualTableInfo" ||
      scopedKey === "admin.vtableInfo")
  ) {
    const arr = (arg as unknown[]).filter((a) => a !== undefined && a !== null);
    if (arr.length === 0) return {};
    if (arr.length === 1) {
      return typeof arr[0] === "object" && arr[0] !== null && !Array.isArray(arr[0])
        ? (arr[0] as Record<string, unknown>)
        : { tableName: arr[0] };
    }
    const s0 = typeof arr[0] === "string" ? arr[0].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";
    const s1 = typeof arr[1] === "string" ? arr[1].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";
    const isSchemaFirst =
      typeof arr[0] === "string" &&
      typeof arr[1] === "string" &&
      (((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
        (!s0.includes(".") && s1.includes(".")));
    if (typeof arr[0] === "object" && arr[0] !== null && !Array.isArray(arr[0]) && typeof arr[1] === "string") {
      return { ...(arr[0] as Record<string, unknown>), tableName: arr[1] };
    }
    if (typeof arr[1] === "object" && arr[1] !== null && !Array.isArray(arr[1])) {
      return s0 === "main" || s0 === "temp"
        ? { ...(arr[1] as Record<string, unknown>), schema: arr[0] }
        : { ...(arr[1] as Record<string, unknown>), tableName: arr[0] };
    }
    return isSchemaFirst
      ? { schema: arr[0], tableName: arr[1] }
      : { tableName: arr[0], schema: arr[1] };
  }
  if (
    Array.isArray(arg) &&
    (methodName === "dropVirtualTable" ||
      methodName === "dropVtable" ||
      scopedKey === "admin.dropVirtualTable" ||
      scopedKey === "admin.dropVtable")
  ) {
    const arr = (arg as unknown[]).filter((a) => a !== undefined && a !== null);
    if (arr.length === 0) return {};
    if (arr.length === 1) {
      return typeof arr[0] === "object" && arr[0] !== null && !Array.isArray(arr[0])
        ? (arr[0] as Record<string, unknown>)
        : { tableName: arr[0] };
    }
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
          v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
        ));
    const cleanS = (v: unknown): string =>
      typeof v === "string" ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";
    const isSchemaFirst = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));
    if (arr.length >= 3) {
      if (isBoolLike(arr[0]) && typeof arr[1] === "string" && typeof arr[2] === "string") {
        return isSchemaFirst(cleanS(arr[1]), cleanS(arr[2]))
          ? { ifExists: arr[0], schema: arr[1], tableName: arr[2] }
          : { ifExists: arr[0], tableName: arr[1], schema: arr[2] };
      }
      if (typeof arr[0] === "string" && isBoolLike(arr[1]) && typeof arr[2] === "string") {
        return isSchemaFirst(cleanS(arr[0]), cleanS(arr[2]))
          ? { schema: arr[0], ifExists: arr[1], tableName: arr[2] }
          : { tableName: arr[0], ifExists: arr[1], schema: arr[2] };
      }
      if (typeof arr[0] === "string" && typeof arr[1] === "string") {
        return isSchemaFirst(cleanS(arr[0]), cleanS(arr[1]))
          ? { schema: arr[0], tableName: arr[1], ifExists: arr[2] }
          : { tableName: arr[0], schema: arr[1], ifExists: arr[2] };
      }
    }
    if (isBoolLike(arr[0]) && typeof arr[1] === "string") {
      return { ifExists: arr[0], tableName: arr[1] };
    }
    if (typeof arr[0] === "string" && isBoolLike(arr[1])) {
      return { tableName: arr[0], ifExists: arr[1] };
    }
    if (typeof arr[0] === "string" && typeof arr[1] === "string") {
      return isSchemaFirst(cleanS(arr[0]), cleanS(arr[1]))
        ? { schema: arr[0], tableName: arr[1] }
        : { tableName: arr[0], schema: arr[1] };
    }
    if (typeof arr[1] === "object" && arr[1] !== null && !Array.isArray(arr[1])) {
      return { tableName: arr[0], ...(arr[1] as Record<string, unknown>) };
    }
    return { tableName: arr[0], ifExists: arr[1] };
  }
  if (
    (methodName === "trim" ||
      scopedKey === "text.trim" ||
      methodName === "textTrim" ||
      scopedKey === "text.textTrim" ||
      methodName === "upper" ||
      scopedKey === "text.upper" ||
      methodName === "uppercase" ||
      scopedKey === "text.uppercase" ||
      methodName === "toUpperCase" ||
      scopedKey === "text.toUpperCase" ||
      methodName === "lower" ||
      scopedKey === "text.lower" ||
      methodName === "lowercase" ||
      scopedKey === "text.lowercase" ||
      methodName === "toLowerCase" ||
      scopedKey === "text.toLowerCase") &&
    typeof arg === "string"
  ) {
    const splitUnquotedDotsSingle = (s: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let quoteChar: string | null = null;
      for (const ch of s) {
        if (quoteChar !== null) {
          current += ch;
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            quoteChar = null;
          }
        } else if (
          ch === '"' ||
          ch === "'" ||
          ch === "`" ||
          ch === "["
        ) {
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
    };
    const trimmedArg = arg.trim();
    let dotParts = splitUnquotedDotsSingle(trimmedArg);
    if (
      dotParts.length === 1 &&
      trimmedArg.includes(".") &&
      ((trimmedArg.startsWith('"') && trimmedArg.endsWith('"')) ||
        (trimmedArg.startsWith("'") && trimmedArg.endsWith("'")) ||
        (trimmedArg.startsWith("`") && trimmedArg.endsWith("`")) ||
        (trimmedArg.startsWith("[") && trimmedArg.endsWith("]")))
    ) {
      dotParts = splitUnquotedDotsSingle(trimmedArg.slice(1, -1).trim());
    }
    const firstClean = (dotParts[0] ?? "")
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
    if (
      (dotParts.length === 2 &&
        !["main", "temp"].includes(firstClean)) ||
      dotParts.length >= 3
    ) {
      const singleRes: Record<string, unknown> = { column: arg };
      applyMethodAliasDefaults(methodName, singleRes);
      return singleRes;
    }
  }
  if (
    Array.isArray(arg) &&
    (methodName === "statsSummary" ||
      scopedKey === "stats.statsSummary" ||
      methodName === "summary" ||
      scopedKey === "stats.summary" ||
      methodName === "describe" ||
      scopedKey === "stats.describe" ||
      methodName === "statsCorrelation" ||
      scopedKey === "stats.statsCorrelation" ||
      methodName === "correlation" ||
      scopedKey === "stats.correlation" ||
      methodName === "correlate" ||
      scopedKey === "stats.correlate" ||
      methodName === "corr" ||
      scopedKey === "stats.corr" ||
      methodName === "statsRegression" ||
      scopedKey === "stats.statsRegression" ||
      methodName === "regression" ||
      scopedKey === "stats.regression" ||
      methodName === "regress" ||
      scopedKey === "stats.regress" ||
      methodName === "statsHypothesis" ||
      scopedKey === "stats.statsHypothesis" ||
      methodName === "hypothesis" ||
      scopedKey === "stats.hypothesis" ||
      methodName === "concat" ||
      scopedKey === "text.concat" ||
      methodName === "textConcat" ||
      scopedKey === "text.textConcat")
  ) {
    return { columns: arg };
  }
  if (
    Array.isArray(arg) &&
    (methodName === "windowRowNumber" ||
      scopedKey === "stats.windowRowNumber" ||
      methodName === "rowNumber" ||
      scopedKey === "stats.rowNumber" ||
      methodName === "statsWindowRowNumber" ||
      scopedKey === "stats.statsWindowRowNumber" ||
      methodName === "windowRank" ||
      scopedKey === "stats.windowRank" ||
      methodName === "rank" ||
      scopedKey === "stats.rank" ||
      methodName === "denseRank" ||
      scopedKey === "stats.denseRank" ||
      methodName === "windowDenseRank" ||
      scopedKey === "stats.windowDenseRank" ||
      methodName === "percentRank" ||
      scopedKey === "stats.percentRank" ||
      methodName === "windowPercentRank" ||
      scopedKey === "stats.windowPercentRank" ||
      methodName === "cumeDist" ||
      scopedKey === "stats.cumeDist" ||
      methodName === "windowCumeDist" ||
      scopedKey === "stats.windowCumeDist")
  ) {
    return { orderBy: arg };
  }
  if (
    typeof arg === "string" &&
    (methodName === "statsCorrelation" ||
      scopedKey === "stats.statsCorrelation" ||
      methodName === "correlation" ||
      scopedKey === "stats.correlation" ||
      methodName === "correlate" ||
      scopedKey === "stats.correlate" ||
      methodName === "corr" ||
      scopedKey === "stats.corr" ||
      methodName === "statsRegression" ||
      scopedKey === "stats.statsRegression" ||
      methodName === "regression" ||
      scopedKey === "stats.regression" ||
      methodName === "regress" ||
      scopedKey === "stats.regress" ||
      methodName === "statsHypothesis" ||
      scopedKey === "stats.statsHypothesis" ||
      methodName === "hypothesis" ||
      scopedKey === "stats.hypothesis") &&
    ((arg.trim().startsWith("[") && arg.trim().endsWith("]")) ||
      arg.includes(","))
  ) {
    return { columns: arg };
  }
  return undefined;
}
