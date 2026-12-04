import type { PositionalNormalizationState } from "../../types.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";

const stripOuterQuotes = (s: string): string =>
  s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();

const isJsonArrayStr = (s: string): boolean => {
  const t = s.trim();
  if (!t.startsWith("[") || !t.endsWith("]")) return false;
  try {
    return Array.isArray(JSON.parse(t));
  } catch {
    return false;
  }
};

const isColumnListOrExpr = (s: string): boolean =>
  /[(),]|\s(?:ASC|DESC|COLLATE)\b/i.test(s.trim()) || isJsonArrayStr(s);

const isColumnsArg = (v: unknown): boolean =>
  Array.isArray(v) || isSetOrMap(v) || (typeof v === "string" && isColumnListOrExpr(v));

const isIndexLike = (s: string): boolean => {
  const base =
    stripOuterQuotes(s).split(".").pop()?.replace(/^["'`[]|["'`\]]$/g, "").trim() ?? "";
  return (
    /^(?:idx|ix|uq|uniq|unique|index|fk|pk)[_-]/i.test(base) ||
    /[_-](?:idx|ix|uq|uniq|unique|index)$/i.test(base)
  );
};

const isBoolStr = (s: string): boolean =>
  ["true", "false", "1", "0"].includes(stripOuterQuotes(s).toLowerCase());

const isBoolArg = (v: unknown): boolean =>
  typeof v === "boolean" || v === 1 || v === 0 || v === 1n || v === 0n ||
  (typeof v === "string" && isBoolStr(v));

const isKnownSchemaStr = (s: string): boolean =>
  ["main", "temp"].includes(stripOuterQuotes(s).toLowerCase());

const isWhereLikeStr = (s: string): boolean =>
  /[=<>!]|\s(?:is|in|like|glob|between|and|or|not)\b|^where\b/i.test(s.trim());

interface TrailingOptionFlags {
  hasSchemaKey: boolean;
  hasTableKey: boolean;
  hasIndexKey: boolean;
  hasColumnsKey: boolean;
}

function getTrailingOptionFlags(opts: Record<string, unknown> | undefined): TrailingOptionFlags {
  if (opts === undefined) {
    return { hasSchemaKey: false, hasTableKey: false, hasIndexKey: false, hasColumnsKey: false };
  }
  return {
    hasSchemaKey: "schema" in opts || "database" in opts || "db" in opts || "alias" in opts,
    hasTableKey: "table" in opts || "tableName" in opts || "table_name" in opts || "tbl" in opts,
    hasIndexKey: "indexName" in opts || "index_name" in opts || "index" in opts || "name" in opts,
    hasColumnsKey: "columns" in opts || "cols" in opts || "col" in opts || "column" in opts,
  };
}

function resolveTwoArgTrailingMapping(
  posArgs: unknown[],
  flags: TrailingOptionFlags,
): string[] {
  if (isColumnsArg(posArgs[0])) {
    return typeof posArgs[1] === "string" &&
      !flags.hasIndexKey &&
      (flags.hasTableKey || isIndexLike(posArgs[1]))
      ? ["columns", "indexName"]
      : ["columns", "table"];
  }
  if (isColumnsArg(posArgs[1])) {
    return typeof posArgs[0] === "string" &&
      !flags.hasIndexKey &&
      (flags.hasTableKey || isIndexLike(posArgs[0]))
      ? ["indexName", "columns"]
      : ["table", "columns"];
  }
  if (typeof posArgs[0] === "string" && typeof posArgs[1] === "string" && flags.hasColumnsKey) {
    if (!flags.hasSchemaKey && flags.hasIndexKey) {
      return isKnownSchemaStr(posArgs[1]) && !isKnownSchemaStr(posArgs[0])
        ? ["table", "schema"]
        : ["schema", "table"];
    }
    if (!flags.hasSchemaKey && flags.hasTableKey) {
      return isKnownSchemaStr(posArgs[1]) && !isKnownSchemaStr(posArgs[0])
        ? ["indexName", "schema"]
        : ["schema", "indexName"];
    }
    return isIndexLike(posArgs[0]) && !isIndexLike(posArgs[1])
      ? ["indexName", "table"]
      : ["table", "indexName"];
  }
  return typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    isIndexLike(posArgs[0]) &&
    !isIndexLike(posArgs[1])
    ? ["indexName", "columns"]
    : ["table", "columns"];
}

function resolveFourPlusCreateIndexMapping(posArgs: unknown[]): string[] | undefined {
  if (posArgs.length < 4 || typeof posArgs[0] !== "string") return undefined;
  const p3Str =
    typeof posArgs[3] === "string" &&
    !isBoolStr(posArgs[3]) &&
    !isKnownSchemaStr(posArgs[3]) &&
    !isWhereLikeStr(posArgs[3]);
  if (
    typeof posArgs[1] === "string" &&
    typeof posArgs[2] === "string" &&
    (isColumnsArg(posArgs[3]) ||
      (p3Str &&
        typeof posArgs[3] === "string" &&
        (isColumnListOrExpr(posArgs[3]) ||
          (isKnownSchemaStr(posArgs[0]) && (isIndexLike(posArgs[1]) || isIndexLike(posArgs[2]))))))
  ) {
    return isIndexLike(posArgs[2]) && !isIndexLike(posArgs[1])
      ? ["schema", "table", "indexName", "columns"]
      : ["schema", "indexName", "table", "columns"];
  }
  if (typeof posArgs[1] === "string" && isColumnsArg(posArgs[2]) && p3Str && !isIndexLike(posArgs[0])) {
    return isIndexLike(posArgs[1]) && typeof posArgs[3] === "string" && !isIndexLike(posArgs[3])
      ? ["schema", "indexName", "columns", "table"]
      : ["schema", "table", "columns", "indexName"];
  }
  if (isColumnsArg(posArgs[1]) && typeof posArgs[2] === "string" && p3Str && !isIndexLike(posArgs[0])) {
    return isIndexLike(posArgs[2]) && typeof posArgs[3] === "string" && !isIndexLike(posArgs[3])
      ? ["schema", "columns", "indexName", "table"]
      : ["schema", "columns", "table", "indexName"];
  }
  return undefined;
}

function resolveCreateIndexBaseMapping(
  posArgs: unknown[],
  trailingOpts: Record<string, unknown> | undefined,
  flags: TrailingOptionFlags,
): string[] {
  if (trailingOpts !== undefined && posArgs.length === 1) {
    if (isColumnsArg(posArgs[0]) && !flags.hasColumnsKey) return ["columns"];
    if (
      typeof posArgs[0] === "string" &&
      !flags.hasSchemaKey &&
      ((flags.hasTableKey && flags.hasIndexKey) || isKnownSchemaStr(posArgs[0]))
    ) {
      return ["schema"];
    }
    if (
      typeof posArgs[0] === "string" &&
      !flags.hasIndexKey &&
      (flags.hasTableKey || isIndexLike(posArgs[0]))
    ) {
      return ["indexName"];
    }
    return !flags.hasTableKey ? ["table"] : ["columns"];
  }
  if (trailingOpts !== undefined && posArgs.length === 2) {
    return resolveTwoArgTrailingMapping(posArgs, flags);
  }
  if (
    trailingOpts !== undefined &&
    posArgs.length === 3 &&
    flags.hasColumnsKey &&
    !flags.hasSchemaKey &&
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    typeof posArgs[2] === "string"
  ) {
    return isIndexLike(posArgs[1]) && !isIndexLike(posArgs[2])
      ? ["schema", "indexName", "table"]
      : ["schema", "table", "indexName"];
  }
  const fourPlus = resolveFourPlusCreateIndexMapping(posArgs);
  if (fourPlus !== undefined) return fourPlus;
  if (posArgs.length >= 3 && isColumnsArg(posArgs[0]) && typeof posArgs[1] === "string" && typeof posArgs[2] === "string") {
    return isIndexLike(posArgs[1]) && !isIndexLike(posArgs[2])
      ? ["columns", "indexName", "table"]
      : ["columns", "table", "indexName"];
  }
  if (posArgs.length >= 3 && typeof posArgs[0] === "string" && isColumnsArg(posArgs[1]) && typeof posArgs[2] === "string") {
    return isIndexLike(posArgs[0]) && !isIndexLike(posArgs[2])
      ? ["indexName", "columns", "table"]
      : ["table", "columns", "indexName"];
  }
  const isTableIndexCols =
    posArgs.length >= 3 &&
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    !isIndexLike(posArgs[0]) &&
    isIndexLike(posArgs[1]) &&
    (isColumnsArg(posArgs[2]) ||
      (typeof posArgs[2] === "string" && !isBoolStr(posArgs[2]) && !isIndexLike(posArgs[2])));
  const isIndexFirst =
    !isTableIndexCols &&
    posArgs.length >= 3 &&
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    (isColumnsArg(posArgs[2]) ||
      (typeof posArgs[2] === "string" &&
        ((isIndexLike(posArgs[0]) && !isIndexLike(posArgs[2])) ||
          (isColumnListOrExpr(posArgs[2]) && !isColumnListOrExpr(posArgs[0])))));
  if (isTableIndexCols) return ["table", "indexName", "columns"];
  return isIndexFirst ? ["indexName", "table", "columns"] : ["table", "columns", "indexName"];
}

function appendCreateIndexExtraArgs(posArgs: unknown[], baseMapping: string[]): string[] {
  const dynamicMapping = [...baseMapping];
  const boolKeys = ["unique", "ifNotExists"];
  const restKeys = ["unique", "ifNotExists", "condition", "schema"];
  for (let i = baseMapping.length; i < posArgs.length; i++) {
    const arg = posArgs[i];
    const cleanStr = typeof arg === "string" ? stripOuterQuotes(arg).toLowerCase() : "";
    if (isBoolArg(arg)) {
      const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
      if (nextBool !== undefined) dynamicMapping.push(nextBool);
      continue;
    }
    if (
      typeof arg === "string" &&
      (cleanStr === "main" || cleanStr === "temp") &&
      !dynamicMapping.includes("schema")
    ) {
      dynamicMapping.push("schema");
      continue;
    }
    if (typeof arg === "string" && !dynamicMapping.includes("condition")) {
      dynamicMapping.push("condition");
      continue;
    }
    if (typeof arg === "string" && !dynamicMapping.includes("schema")) {
      dynamicMapping.push("schema");
      continue;
    }
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
  return dynamicMapping;
}

export function normalizeSchemaCreateIndex(
  state: PositionalNormalizationState,
  _methodName: string,
  _scopedKey: string | undefined,
  _groupName: string | undefined,
  isCreateIndex: boolean,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (isCreateIndex) {
    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 &&
      isRecord(lastArg) &&
      !Array.isArray(lastArg) &&
      !ArrayBuffer.isView(lastArg) &&
      !isBinaryOrDateValue(lastArg)
        ? lastArg
        : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const flags = getTrailingOptionFlags(trailingOpts);
    const baseMapping = resolveCreateIndexBaseMapping(posArgs, trailingOpts, flags);
    effectiveParamMapping =
      posArgs.length > baseMapping.length
        ? appendCreateIndexExtraArgs(posArgs, baseMapping)
        : baseMapping;
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
