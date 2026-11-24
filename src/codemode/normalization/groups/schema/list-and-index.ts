import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export { normalizeSchemaCreateIndex } from "./create-index.js";

const REST_LIST_TABLE_KEYS = ["search", "excludeSystemTables", "limit", "offset", "schema"];

function pushFallbackKey(dynamicMapping: string[], candidates: readonly string[]): void {
  const fallback = candidates.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) dynamicMapping.push(fallback);
}

function isPlainStrNotBoolOrNum(a: unknown): a is string {
  if (typeof a !== "string") return false;
  const cleaned = a.trim().replace(/^["'`]|["'`]$/g, "").trim();
  if (["true", "false"].includes(cleaned.toLowerCase())) return false;
  return !/^-?\d+$/.test(cleaned);
}

function classifyListTablesStringArg(
  arg: string,
  posArgs: unknown[],
  idx: number,
  trailingOpts: Record<string, unknown> | undefined,
  hasSchemaKey: boolean,
  hasSearchKey: boolean,
  dynamicMapping: string[],
): void {
  const cleaned = arg.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase();
  const nextStrArg = posArgs.slice(idx + 1).find(isPlainStrNotBoolOrNum);
  const thisHasMulti = arg.includes("%") || arg.includes("*");
  const nextHasMulti =
    nextStrArg !== undefined && (nextStrArg.includes("%") || nextStrArg.includes("*"));
  const thisHasAny = thisHasMulti || arg.includes("_");
  const nextHasAny = nextStrArg !== undefined && (nextHasMulti || nextStrArg.includes("_"));
  const preferSchema =
    cleaned === "main" || cleaned === "temp" ||
    (!thisHasMulti && nextHasMulti) ||
    (!thisHasAny && nextHasAny) ||
    (trailingOpts !== undefined && !hasSchemaKey && hasSearchKey);
  if (preferSchema && !dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
    return;
  }
  if (!dynamicMapping.includes("search")) {
    dynamicMapping.push("search");
    return;
  }
  if (!dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
    return;
  }
  pushFallbackKey(dynamicMapping, REST_LIST_TABLE_KEYS);
}

function resolveListTablesMapping(args: unknown[]): string[] | undefined {
  const lastArg = args[args.length - 1];
  const trailingOpts = args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
  const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
  const hasSchemaKey =
    trailingOpts !== undefined &&
    ("schema" in trailingOpts || "database" in trailingOpts || "db" in trailingOpts || "alias" in trailingOpts);
  const hasSearchKey =
    trailingOpts !== undefined &&
    ("search" in trailingOpts || "pattern" in trailingOpts || "filter" in trailingOpts ||
      "like" in trailingOpts || "query" in trailingOpts || "name" in trailingOpts ||
      "table" in trailingOpts || "tableName" in trailingOpts || "tbl" in trailingOpts);
  const dynamicMapping: string[] = [];
  for (let i = 0; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined) {
      pushFallbackKey(dynamicMapping, REST_LIST_TABLE_KEYS);
      continue;
    }
    const isBoolLike =
      typeof arg === "boolean" ||
      (typeof arg === "string" &&
        ["true", "false"].includes(arg.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase()));
    const isNumLike =
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        arg.trim() !== "" &&
        /^-?\d+$/.test(arg.trim().replace(/^["'`]|["'`]$/g, "").trim()));
    if (isBoolLike && !dynamicMapping.includes("excludeSystemTables")) {
      dynamicMapping.push("excludeSystemTables");
    } else if (isNumLike && !dynamicMapping.includes("limit")) {
      dynamicMapping.push("limit");
    } else if (isNumLike && !dynamicMapping.includes("offset")) {
      dynamicMapping.push("offset");
    } else if ((arg === 0 || arg === 1 || arg === 0n || arg === 1n) && !dynamicMapping.includes("excludeSystemTables")) {
      dynamicMapping.push("excludeSystemTables");
    } else if (typeof arg === "string") {
      classifyListTablesStringArg(
        arg, posArgs, i, trailingOpts, hasSchemaKey, hasSearchKey, dynamicMapping,
      );
    } else {
      pushFallbackKey(dynamicMapping, REST_LIST_TABLE_KEYS);
    }
  }
  return dynamicMapping.length > 0 ? dynamicMapping : undefined;
}

const isBoolLikeIndexArg = (val: unknown): boolean =>
  typeof val === "boolean" || val === 1 || val === 0 || val === 1n || val === 0n ||
  (typeof val === "string" &&
    ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
      val.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
    ));

function assignIndexOrTriggerStringArg(
  dynamicMapping: string[],
  singleStrIsSchema: boolean,
  firstStrIsSchema: boolean,
): void {
  if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
    return;
  }
  if (firstStrIsSchema) {
    if (!dynamicMapping.includes("schema")) {
      dynamicMapping.push("schema");
    } else if (!dynamicMapping.includes("table")) {
      dynamicMapping.push("table");
    }
    return;
  }
  if (!dynamicMapping.includes("table")) {
    dynamicMapping.push("table");
  } else if (!dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
  }
}

function resolveIndexesOrTriggersMapping(
  args: unknown[],
  excludeKey: string,
): string[] | undefined {
  if (args.length === 1 && isBoolLikeIndexArg(args[0])) {
    return [excludeKey, "table", "schema"];
  }
  if (args.length < 2) return undefined;
  const stripQuotes = (s: string): string => s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
  const stringArgs = args.filter((a): a is string => typeof a === "string" && !isBoolLikeIndexArg(a));
  const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
  const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
  const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
  const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
  const objArg = args.find((a) => isRecord(a));
  const objHasTableOnly =
    objArg !== undefined &&
    isRecord(objArg) &&
    !("schema" in objArg || "database" in objArg || "db" in objArg || "alias" in objArg) &&
    ("table" in objArg || "tableName" in objArg || "table_name" in objArg ||
      "target" in objArg || "name" in objArg || "tbl" in objArg);
  const singleStrIsSchema = stringArgs.length === 1 && (str0IsSchema || objHasTableOnly);
  const firstStrIsSchema =
    stringArgs.length >= 2 &&
    ((str0IsSchema && !str1IsSchema) || (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

  const dynamicMapping: string[] = [];
  const defaultRest = ["table", excludeKey, "schema"];
  for (const arg of args) {
    if (arg === undefined || arg === null) {
      pushFallbackKey(dynamicMapping, defaultRest);
    } else if (isBoolLikeIndexArg(arg) && !dynamicMapping.includes(excludeKey)) {
      dynamicMapping.push(excludeKey);
    } else if (typeof arg === "string") {
      assignIndexOrTriggerStringArg(dynamicMapping, singleStrIsSchema, firstStrIsSchema);
    } else {
      pushFallbackKey(dynamicMapping, defaultRest);
    }
  }
  return dynamicMapping.length > 0 ? dynamicMapping : undefined;
}

export function normalizeSchemaListTablesIndexesTriggers(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  isListTables: boolean,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (isListTables) {
    effectiveParamMapping = resolveListTablesMapping(args) ?? effectiveParamMapping;
  }
  const isGetIndexes =
    methodName === "getIndexes" || methodName === "listIndexes" ||
    scopedKey === "schema.getIndexes" || scopedKey === "schema.indexes" ||
    scopedKey === "schema.listIndexes" || scopedKey === "core.getIndexes" ||
    scopedKey === "core.listIndexes";
  const isListTriggers =
    methodName === "listTriggers" || methodName === "triggers" ||
    scopedKey === "schema.listTriggers" || scopedKey === "schema.triggers" ||
    scopedKey === "core.listTriggers";
  if (isGetIndexes || isListTriggers) {
    const excludeKey = isGetIndexes ? "excludeSystemIndexes" : "excludeSystemTriggers";
    effectiveParamMapping = resolveIndexesOrTriggersMapping(args, excludeKey) ?? effectiveParamMapping;
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

