import type { PositionalNormalizationState } from "../../types.js";
import { isMapLikeValue, isSetLikeValue, isSetOrMap, mapToRecord } from "../../primitives.js";
import {
  hasAnyDirtyContainerInValue,
  hasDirtyObjectContainer,
  isDirtyMapContainer,
  isRecord,
} from "../../../../utils/type-guards.js";
import { resolveDropPositionalMapping } from "./drop-index-trigger-table.js";

const cleanIdStr = (v: unknown): string =>
  typeof v === "string" ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";

const cleanUnquotedLower = (v: string): string =>
  v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase();

const isBoolStr01 = (v: string): boolean =>
  ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(cleanUnquotedLower(v));

const hasAnyKey = (
  rec: Record<string, unknown> | undefined,
  keys: readonly string[],
): boolean => rec !== undefined && keys.some((k) => k in rec);

const SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const VIEW_KEYS = [
  "viewName", "view_name", "view", "name", "tableName", "table_name", "table", "tbl",
] as const;
const REST_LIST_VIEWS_KEYS = ["pattern", "excludeSystemViews", "limit", "offset", "schema"];

function isViewStrNotBoolOrNum(a: unknown): a is string {
  if (typeof a !== "string") return false;
  const cleaned = cleanUnquotedLower(a);
  return cleaned !== "true" && cleaned !== "false" && !/^-?\d+$/.test(cleaned);
}

function assignListViewsStringArg(
  arg: string,
  posArgs: unknown[],
  idx: number,
  trailingOpts: Record<string, unknown> | undefined,
  hasSchemaKey: boolean,
  hasPatternKey: boolean,
  dynamicMapping: string[],
): void {
  const cleaned = cleanIdStr(arg);
  const nextStrArg = posArgs.slice(idx + 1).find(isViewStrNotBoolOrNum);
  const thisHasMulti = arg.includes("%") || arg.includes("*");
  const nextHasMulti =
    nextStrArg !== undefined && (nextStrArg.includes("%") || nextStrArg.includes("*"));
  const thisHasAny = thisHasMulti || arg.includes("_");
  const nextHasAny = nextStrArg !== undefined && (nextHasMulti || nextStrArg.includes("_"));
  const preferSchema =
    cleaned === "main" || cleaned === "temp" ||
    (!thisHasMulti && nextHasMulti) ||
    (!thisHasAny && nextHasAny) ||
    (trailingOpts !== undefined && !hasSchemaKey && hasPatternKey);
  if (preferSchema && !dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
    return;
  }
  if (!dynamicMapping.includes("pattern")) {
    dynamicMapping.push("pattern");
    return;
  }
  if (!dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
    return;
  }
  const fallback = REST_LIST_VIEWS_KEYS.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) dynamicMapping.push(fallback);
}

function resolveListViewsMapping(args: unknown[]): string[] | undefined {
  const lastArg = args[args.length - 1];
  const trailingOpts = args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
  const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
  const hasSchemaKey = hasAnyKey(trailingOpts, SCHEMA_KEYS);
  const hasPatternKey = hasAnyKey(trailingOpts, [
    "pattern", "filter", "like", "query", "search", ...VIEW_KEYS, "where", "whereClause",
  ]);
  const dynamicMapping: string[] = [];
  for (let i = 0; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined) {
      const fallback = REST_LIST_VIEWS_KEYS.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
      continue;
    }
    const isBoolLike =
      typeof arg === "boolean" ||
      (typeof arg === "string" && ["true", "false"].includes(cleanUnquotedLower(arg)));
    const isNumLike =
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" && arg.trim() !== "" && /^-?\d+$/.test(cleanUnquotedLower(arg)));
    if (isBoolLike && !dynamicMapping.includes("excludeSystemViews")) {
      dynamicMapping.push("excludeSystemViews");
    } else if (isNumLike && !dynamicMapping.includes("limit")) {
      dynamicMapping.push("limit");
    } else if (isNumLike && !dynamicMapping.includes("offset")) {
      dynamicMapping.push("offset");
    } else if (typeof arg === "string") {
      assignListViewsStringArg(
        arg, posArgs, i, trailingOpts, hasSchemaKey, hasPatternKey, dynamicMapping,
      );
    } else {
      const fallback = REST_LIST_VIEWS_KEYS.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  }
  return dynamicMapping.length > 0 ? dynamicMapping : undefined;
}

const looksLikeViewQuery = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:\s*(?:--[^\n]*\n|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/))*\s*(?:SELECT|WITH|VALUES)\b/i.test(v);

const isBuiltinSchemaName = (v: unknown): boolean => ["main", "temp"].includes(cleanIdStr(v));

function resolveCreateViewMapping(
  args: unknown[],
  currentMapping: string[],
): string[] {
  const lastArg = args[args.length - 1];
  const trailingOpts = args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
  const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
  const hasSchemaKey = hasAnyKey(trailingOpts, SCHEMA_KEYS);
  const hasViewKey = hasAnyKey(trailingOpts, VIEW_KEYS);
  const hasQueryKey = hasAnyKey(trailingOpts, ["selectQuery", "select_query", "query", "sql", "select"]);

  if (posArgs.length === 1 && typeof posArgs[0] === "string" && trailingOpts !== undefined && !hasSchemaKey && hasViewKey) {
    return ["schema"];
  }
  if (
    posArgs.length === 2 &&
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    !looksLikeViewQuery(posArgs[1]) &&
    trailingOpts !== undefined &&
    hasQueryKey
  ) {
    return isBuiltinSchemaName(posArgs[1]) && !isBuiltinSchemaName(posArgs[0])
      ? ["viewName", "schema"]
      : ["schema", "viewName"];
  }
  const hasThreeNonQueryStrings =
    posArgs.length >= 3 &&
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    typeof posArgs[2] === "string" &&
    !looksLikeViewQuery(posArgs[1]) &&
    looksLikeViewQuery(posArgs[2]);
  const isViewThenSchema =
    hasThreeNonQueryStrings && isBuiltinSchemaName(posArgs[1]) && !isBuiltinSchemaName(posArgs[0]);
  const isSchemaFirst = hasThreeNonQueryStrings && !isViewThenSchema;
  const boolKeys = ["replace", "ifNotExists", "temporary"];
  const dynamicMapping: string[] = isViewThenSchema
    ? ["viewName", "schema", "selectQuery"]
    : isSchemaFirst
      ? ["schema", "viewName", "selectQuery"]
      : ["viewName", "selectQuery"];
  const startIdx = hasThreeNonQueryStrings ? 3 : 2;
  let boolIdx = 0;
  for (let i = startIdx; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (typeof arg === "string" && !isBoolStr01(arg) && !dynamicMapping.includes("schema")) {
      dynamicMapping.push("schema");
    } else if (boolIdx < boolKeys.length) {
      dynamicMapping.push(boolKeys[boolIdx] ?? "replace");
      boolIdx++;
    } else if (!dynamicMapping.includes("schema")) {
      dynamicMapping.push("schema");
    }
  }
  return hasThreeNonQueryStrings || posArgs.length > 2 ? dynamicMapping : currentMapping;
}

function normalizeCreateTableColSpec(args: unknown[], colsArgIdx: number): void {
  const rawColsCandidate = args[colsArgIdx];
  if (
    rawColsCandidate === undefined ||
    rawColsCandidate === null ||
    typeof rawColsCandidate !== "object" ||
    Array.isArray(rawColsCandidate) ||
    isSetLikeValue(rawColsCandidate)
  ) {
    return;
  }
  if (
    isDirtyMapContainer(rawColsCandidate) ||
    (isRecord(rawColsCandidate) &&
      (hasDirtyObjectContainer(rawColsCandidate) ||
        hasAnyDirtyContainerInValue(rawColsCandidate)))
  ) {
    return;
  }
  const colRec = isMapLikeValue(rawColsCandidate)
    ? mapToRecord(rawColsCandidate)
    : isRecord(rawColsCandidate)
      ? rawColsCandidate
      : undefined;
  if (colRec === undefined) return;
  const isTrailingTableOpts = hasAnyKey(colRec, [
    "columns", "table", "tableName", "tbl", ...SCHEMA_KEYS,
  ]);
  if (isTrailingTableOpts || Object.keys(colRec).length === 0) return;
  const hasColName = ["name", "col", "column", "columnName", "column_name"].some(
    (k) => typeof colRec[k] === "string",
  );
  const hasColType = ["type", "dataType", "columnType", "data_type", "column_type"].some(
    (k) => typeof colRec[k] === "string",
  );
  args[colsArgIdx] =
    hasColName && hasColType
      ? [colRec]
      : Object.entries(colRec).map(([cName, cSpec]) =>
          isRecord(cSpec) ? { name: cName, ...cSpec } : { name: cName, type: cSpec },
        );
}

function resolveCreateTableMapping(
  args: unknown[],
  currentMapping: string[],
): string[] {
  const isTwoStringsBeforeCols =
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    (Array.isArray(args[2]) || isRecord(args[2]) || isSetOrMap(args[2]));
  const cleanFirst = cleanIdStr(args[0]);
  const cleanSecond = cleanIdStr(args[1]);
  const isTableThenSchema =
    isTwoStringsBeforeCols &&
    (cleanSecond === "main" || cleanSecond === "temp") &&
    cleanFirst !== "main" &&
    cleanFirst !== "temp";
  const colsArgIdx = isTwoStringsBeforeCols ? 2 : 1;
  normalizeCreateTableColSpec(args, colsArgIdx);
  const boolKeys = ["ifNotExists", "strict", "withoutRowid", "temporary"];
  const dynamicMapping: string[] = isTwoStringsBeforeCols
    ? isTableThenSchema
      ? ["table", "schema", "columns"]
      : ["schema", "table", "columns"]
    : ["table", "columns"];
  const startIdx = isTwoStringsBeforeCols ? 3 : 2;
  let boolIdx = 0;
  for (let i = startIdx; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg === "string" && !isBoolStr01(arg) && !dynamicMapping.includes("schema")) {
      dynamicMapping.push("schema");
    } else if (boolIdx < boolKeys.length) {
      dynamicMapping.push(boolKeys[boolIdx] ?? "ifNotExists");
      boolIdx++;
    } else if (!dynamicMapping.includes("schema")) {
      dynamicMapping.push("schema");
    }
  }
  return isTwoStringsBeforeCols || args.length > 2 ? dynamicMapping : currentMapping;
}

export function normalizeSchemaViewsAndCreateTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  isListViews: boolean,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (isListViews) {
    effectiveParamMapping = resolveListViewsMapping(args) ?? effectiveParamMapping;
  }
  if (methodName === "createView" || scopedKey === "schema.createView") {
    effectiveParamMapping = resolveCreateViewMapping(args, effectiveParamMapping);
  }
  if (
    (methodName === "createTable" || methodName === "create" ||
      scopedKey === "schema.createTable" || scopedKey === "schema.create" ||
      scopedKey === "core.createTable" || scopedKey === "core.create") &&
    groupName !== "vector" && scopedKey !== "vector.createTable" &&
    groupName !== "geo" && scopedKey !== "geo.createTable"
  ) {
    effectiveParamMapping = resolveCreateTableMapping(args, effectiveParamMapping);
  }
  if (methodName === "dropView" || scopedKey === "schema.dropView") {
    effectiveParamMapping = resolveDropPositionalMapping(args, effectiveParamMapping, {
      targetKey: "viewName",
      targetOptKeys: VIEW_KEYS,
      singleSchemaMapping: ["schema", "viewName", "ifExists"],
    });
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
