import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isAdminAnalyzeMethod,
  normalizeAdminAnalyzeArgs,
} from "./backup-analyze-helpers.js";
import {
  isAdminIndexStatsMethod,
  normalizeAdminIndexStatsArgs,
} from "./index-stats-helpers.js";
import {
  isAdminPragmaOptimizeMethod,
  normalizeAdminPragmaOptimizeArgs,
} from "./pragma-optimize-helpers.js";
import {
  isAdminPragmaSettingsMethod,
  normalizeAdminPragmaSettingsArgs,
} from "./pragma-settings-helpers.js";
import { assertNoReindexPositionalOptionsConflict } from "./reindex-wal-helpers.js";

export function normalizeAdminIndexStats(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  if (isAdminIndexStatsMethod(methodName, scopedKey)) {
    return normalizeAdminIndexStatsArgs(state.args);
  }
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "indexHitRate" ||
    methodName === "hitRate" ||
    scopedKey === "performance.indexHitRate" ||
    scopedKey === "performance.hitRate"
  ) {
    if (args.length >= 2 && isRecord(args[0]) && !isRecord(args[args.length - 1])) {
      args = [...args.slice(1), args[0]];
    }
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      val === 1 ||
      val === 0 ||
      val === 1n ||
      val === 0n ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
        ));
    const stringArgs = args.filter(
      (a): a is string => typeof a === "string" && !isBoolLike(a),
    );
    const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
    const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
    const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
    const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
    const objArg = args.find((a) => isRecord(a));
    const objHasSchema =
      isRecord(objArg) &&
      ["schema", "database", "db", "alias"].some((k) => k in objArg);
    const objHasTable =
      isRecord(objArg) &&
      ["table", "tableName", "table_name", "target", "name", "tbl"].some(
        (k) => k in objArg,
      );
    const singleStrIsSchema =
      stringArgs.length === 1 &&
      cleanStr0 !== "" &&
      ((str0IsSchema && !(objHasSchema && !objHasTable)) ||
        (objHasTable && !objHasSchema));
    const firstStrIsSchema =
      stringArgs.length >= 2 &&
      cleanStr0 !== "" &&
      ((str0IsSchema && !str1IsSchema) ||
        (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

    const dynamicMapping: string[] = [];
    const defaultRest = ["table", "excludeSystemIndexes", "schema"];
    for (const arg of args) {
      if (arg === undefined || arg === null) {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      } else if (isBoolLike(arg) && !dynamicMapping.includes("excludeSystemIndexes")) {
        dynamicMapping.push("excludeSystemIndexes");
      } else if (typeof arg === "string") {
        if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (firstStrIsSchema) {
          dynamicMapping.push(!dynamicMapping.includes("schema") ? "schema" : "table");
        } else {
          dynamicMapping.push(!dynamicMapping.includes("table") ? "table" : "schema");
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) effectiveParamMapping = dynamicMapping;
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeAdminDbstatAndReindex(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (methodName === "dbstat" || scopedKey === "admin.dbstat") {
    const dynamicMapping: string[] = [];
    const boolKeys = ["summarize", "excludeSystemTables"];
    const defaultRest = [
      "table",
      "summarize",
      "limit",
      "excludeSystemTables",
      "schema",
    ];
    const stripQuotes = (s: string): string =>
      s
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim();
    const isBoolStr = (s: string): boolean =>
      ["true", "false"].includes(stripQuotes(s).toLowerCase());
    const isNumStr = (s: string): boolean =>
      stripQuotes(s) !== "" && !isBoolStr(s) && /^-?\d+$/.test(stripQuotes(s));
    const isBinaryBoolVal = (val: unknown): boolean =>
      val === 0 ||
      val === 1 ||
      val === 0n ||
      val === 1n ||
      (typeof val === "string" && ["0", "1"].includes(stripQuotes(val)));
    const numericLikeArgs = args.filter(
      (a) =>
        typeof a === "number" ||
        typeof a === "bigint" ||
        (typeof a === "string" && isNumStr(a)),
    );
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
    const stringArgs = args.filter(
      (a): a is string =>
        typeof a === "string" && !isBoolStr(a) && !isNumStr(a),
    );
    const cleanStr0 =
      stringArgs[0] !== undefined ? cleanSchemaStr(stringArgs[0]) : "";
    const cleanStr1 =
      stringArgs[1] !== undefined ? cleanSchemaStr(stringArgs[1]) : "";
    const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
    const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
    const trailingOpts =
      args.length >= 2 && isRecord(args[args.length - 1])
        ? args[args.length - 1]
        : undefined;
    const optsHasSchema =
      isRecord(trailingOpts) &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const optsHasTarget =
      isRecord(trailingOpts) &&
      ("table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "target" in trailingOpts ||
        "name" in trailingOpts ||
        "tbl" in trailingOpts);
    const firstStrIsSchema =
      stringArgs.length >= 2 &&
      ((str0IsSchema && !str1IsSchema) ||
        (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));
    const singleStrIsSchema =
      stringArgs.length === 1 &&
      ((str0IsSchema && !(optsHasSchema && !optsHasTarget)) ||
        (optsHasTarget && !optsHasSchema));
    for (const arg of args) {
      if (
        typeof arg === "boolean" ||
        (typeof arg === "string" && isBoolStr(arg)) ||
        (isBinaryBoolVal(arg) &&
          (dynamicMapping.includes("limit") ||
            (!dynamicMapping.includes("summarize") &&
              numericLikeArgs.length >= 2)))
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        }
      } else if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && isNumStr(arg))) &&
        !dynamicMapping.includes("limit")
      ) {
        dynamicMapping.push("limit");
      } else if (typeof arg === "string") {
        if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (firstStrIsSchema) {
          if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          }
        } else {
          if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          } else if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          }
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeAdminAnalyzeAndPragma(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    (methodName === "reindex" || scopedKey === "admin.reindex") &&
    args.length >= 2 &&
    typeof args[1] === "string"
  ) {
    if (isRecord(args[0])) {
      args = [...args.slice(1), args[0]];
    } else if (args[0] === undefined || args[0] === null) {
      const cleanSecond = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (!["main", "temp"].includes(cleanSecond)) {
        effectiveParamMapping = ["schema", "target"];
      }
    }
  }
  if (
    (methodName === "reindex" || scopedKey === "admin.reindex") &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const arg0IsKnownSchema = ["main", "temp"].includes(
      cleanArg0.toLowerCase(),
    );
    if (typeof args[1] === "string") {
      const cleanArg1 = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const arg1IsKnownSchema = ["main", "temp"].includes(
        cleanArg1.toLowerCase(),
      );
      if (
        (arg0IsKnownSchema && !arg1IsKnownSchema) ||
        (!arg1IsKnownSchema && !cleanArg0.includes(".") && cleanArg1.includes("."))
      ) {
        effectiveParamMapping = ["schema", "target"];
      }
    } else if (isRecord(args[1])) {
      if (arg0IsKnownSchema) {
        effectiveParamMapping = ["schema", "target"];
      }
    }
    assertNoReindexPositionalOptionsConflict(args, effectiveParamMapping);
  }
  if (isAdminAnalyzeMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminAnalyzeArgs(args);
  }
  if (
    (methodName === "pragmaTableInfo" ||
      methodName === "tableInfo" ||
      scopedKey === "admin.pragmaTableInfo" ||
      scopedKey === "admin.tableInfo") &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const arg0IsKnownSchema = ["main", "temp"].includes(
      cleanArg0.toLowerCase(),
    );
    if (typeof args[1] === "string") {
      const cleanArg1 = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const arg1IsKnownSchema = ["main", "temp"].includes(
        cleanArg1.toLowerCase(),
      );
      if (
        (arg0IsKnownSchema && !arg1IsKnownSchema) ||
        (!arg1IsKnownSchema && !cleanArg0.includes(".") && cleanArg1.includes("."))
      ) {
        effectiveParamMapping = ["schema", "table"];
      }
    } else if (isRecord(args[1])) {
      const hasSchemaKey =
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1];
      const hasTableKey =
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "target" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1];
      if (!hasSchemaKey && (arg0IsKnownSchema || hasTableKey)) {
        effectiveParamMapping = ["schema", "table"];
      }
    }
  }
  if (isAdminPragmaOptimizeMethod(methodName, scopedKey)) {
    return normalizeAdminPragmaOptimizeArgs(args);
  }
  if (isAdminPragmaSettingsMethod(methodName, scopedKey)) {
    return normalizeAdminPragmaSettingsArgs(args);
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
