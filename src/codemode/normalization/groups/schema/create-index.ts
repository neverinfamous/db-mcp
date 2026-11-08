import type { PositionalNormalizationState } from "../../types.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";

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
      /[(),]|\s+(?:ASC|DESC|COLLATE)\b/i.test(s.trim()) || isJsonArrayStr(s);
    const isColumnsArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      isSetOrMap(v) ||
      (typeof v === "string" && isColumnListOrExpr(v));
    const isIndexLike = (s: string): boolean => {
      const base =
        stripOuterQuotes(s)
          .split(".")
          .pop()
          ?.replace(/^["'`[]|["'`\]]$/g, "")
          .trim() ?? "";
      return /^(?:idx|ix|uq|uniq|unique|index|fk|pk)[_-]|[_-](?:idx|ix|uq|uniq|unique|index)$/i.test(
        base,
      );
    };
    const isBoolStr = (s: string): boolean =>
      ["true", "false", "1", "0"].includes(stripOuterQuotes(s).toLowerCase());
    const isBoolArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" && isBoolStr(v));
    const isKnownSchemaStr = (s: string): boolean =>
      ["main", "temp"].includes(stripOuterQuotes(s).toLowerCase());
    const isWhereLikeStr = (s: string): boolean =>
      /[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\b|^where\b/i.test(
        s.trim(),
      );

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
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasTableKey =
      trailingOpts !== undefined &&
      ("table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "tbl" in trailingOpts);
    const hasIndexKey =
      trailingOpts !== undefined &&
      ("indexName" in trailingOpts ||
        "index_name" in trailingOpts ||
        "index" in trailingOpts ||
        "name" in trailingOpts);
    const hasColumnsKey =
      trailingOpts !== undefined &&
      ("columns" in trailingOpts ||
        "cols" in trailingOpts ||
        "col" in trailingOpts ||
        "column" in trailingOpts);

    let baseMapping: string[];
    if (trailingOpts !== undefined && posArgs.length === 1) {
      if (isColumnsArg(posArgs[0]) && !hasColumnsKey) {
        baseMapping = ["columns"];
      } else if (
        typeof posArgs[0] === "string" &&
        !hasSchemaKey &&
        ((hasTableKey && hasIndexKey) || isKnownSchemaStr(posArgs[0]))
      ) {
        baseMapping = ["schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        !hasIndexKey &&
        (hasTableKey || isIndexLike(posArgs[0]))
      ) {
        baseMapping = ["indexName"];
      } else {
        baseMapping = !hasTableKey ? ["table"] : ["columns"];
      }
    } else if (trailingOpts !== undefined && posArgs.length === 2) {
      if (isColumnsArg(posArgs[0])) {
        baseMapping =
          typeof posArgs[1] === "string" &&
          !hasIndexKey &&
          (hasTableKey || isIndexLike(posArgs[1]))
            ? ["columns", "indexName"]
            : ["columns", "table"];
      } else if (isColumnsArg(posArgs[1])) {
        baseMapping =
          typeof posArgs[0] === "string" &&
          !hasIndexKey &&
          (hasTableKey || isIndexLike(posArgs[0]))
            ? ["indexName", "columns"]
            : ["table", "columns"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        hasColumnsKey
      ) {
        if (!hasSchemaKey && hasIndexKey) {
          baseMapping =
            isKnownSchemaStr(posArgs[1]) && !isKnownSchemaStr(posArgs[0])
              ? ["table", "schema"]
              : ["schema", "table"];
        } else if (!hasSchemaKey && hasTableKey) {
          baseMapping =
            isKnownSchemaStr(posArgs[1]) && !isKnownSchemaStr(posArgs[0])
              ? ["indexName", "schema"]
              : ["schema", "indexName"];
        } else {
          baseMapping =
            isIndexLike(posArgs[0]) && !isIndexLike(posArgs[1])
              ? ["indexName", "table"]
              : ["table", "indexName"];
        }
      } else {
        baseMapping =
          typeof posArgs[0] === "string" &&
          typeof posArgs[1] === "string" &&
          isIndexLike(posArgs[0]) &&
          !isIndexLike(posArgs[1])
            ? ["indexName", "columns"]
            : ["table", "columns"];
      }
    } else if (
      trailingOpts !== undefined &&
      posArgs.length === 3 &&
      hasColumnsKey &&
      !hasSchemaKey &&
      typeof posArgs[0] === "string" &&
      typeof posArgs[1] === "string" &&
      typeof posArgs[2] === "string"
    ) {
      baseMapping =
        isIndexLike(posArgs[1]) && !isIndexLike(posArgs[2])
          ? ["schema", "indexName", "table"]
          : ["schema", "table", "indexName"];
    } else if (
      posArgs.length >= 4 &&
      typeof posArgs[0] === "string" &&
      typeof posArgs[1] === "string" &&
      typeof posArgs[2] === "string" &&
      (isColumnsArg(posArgs[3]) ||
        (typeof posArgs[3] === "string" &&
          !isBoolStr(posArgs[3]) &&
          !isKnownSchemaStr(posArgs[3]) &&
          !isWhereLikeStr(posArgs[3]) &&
          (isColumnListOrExpr(posArgs[3]) ||
            (isKnownSchemaStr(posArgs[0]) &&
              (isIndexLike(posArgs[1]) || isIndexLike(posArgs[2]))))))
    ) {
      baseMapping =
        isIndexLike(posArgs[2]) && !isIndexLike(posArgs[1])
          ? ["schema", "table", "indexName", "columns"]
          : ["schema", "indexName", "table", "columns"];
    } else if (
      posArgs.length >= 4 &&
      typeof posArgs[0] === "string" &&
      typeof posArgs[1] === "string" &&
      isColumnsArg(posArgs[2]) &&
      typeof posArgs[3] === "string" &&
      !isBoolStr(posArgs[3]) &&
      !isKnownSchemaStr(posArgs[3]) &&
      !isWhereLikeStr(posArgs[3]) &&
      !isIndexLike(posArgs[0])
    ) {
      baseMapping =
        isIndexLike(posArgs[1]) && !isIndexLike(posArgs[3])
          ? ["schema", "indexName", "columns", "table"]
          : ["schema", "table", "columns", "indexName"];
    } else if (
      posArgs.length >= 4 &&
      typeof posArgs[0] === "string" &&
      isColumnsArg(posArgs[1]) &&
      typeof posArgs[2] === "string" &&
      typeof posArgs[3] === "string" &&
      !isBoolStr(posArgs[3]) &&
      !isKnownSchemaStr(posArgs[3]) &&
      !isWhereLikeStr(posArgs[3]) &&
      !isIndexLike(posArgs[0])
    ) {
      baseMapping =
        isIndexLike(posArgs[2]) && !isIndexLike(posArgs[3])
          ? ["schema", "columns", "indexName", "table"]
          : ["schema", "columns", "table", "indexName"];
    } else if (
      posArgs.length >= 3 &&
      isColumnsArg(posArgs[0]) &&
      typeof posArgs[1] === "string" &&
      typeof posArgs[2] === "string"
    ) {
      baseMapping =
        isIndexLike(posArgs[1]) && !isIndexLike(posArgs[2])
          ? ["columns", "indexName", "table"]
          : ["columns", "table", "indexName"];
    } else if (
      posArgs.length >= 3 &&
      typeof posArgs[0] === "string" &&
      isColumnsArg(posArgs[1]) &&
      typeof posArgs[2] === "string"
    ) {
      baseMapping =
        isIndexLike(posArgs[0]) && !isIndexLike(posArgs[2])
          ? ["indexName", "columns", "table"]
          : ["table", "columns", "indexName"];
    } else {
      const isTableIndexCols =
        posArgs.length >= 3 &&
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isIndexLike(posArgs[0]) &&
        isIndexLike(posArgs[1]) &&
        (isColumnsArg(posArgs[2]) ||
          (typeof posArgs[2] === "string" &&
            !isBoolStr(posArgs[2]) &&
            !isIndexLike(posArgs[2])));
      const isIndexFirst =
        !isTableIndexCols &&
        posArgs.length >= 3 &&
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        (isColumnsArg(posArgs[2]) ||
          (typeof posArgs[2] === "string" &&
            ((isIndexLike(posArgs[0]) && !isIndexLike(posArgs[2])) ||
              (isColumnListOrExpr(posArgs[2]) && !isColumnListOrExpr(posArgs[0])))));
      baseMapping = isTableIndexCols
        ? ["table", "indexName", "columns"]
        : isIndexFirst
          ? ["indexName", "table", "columns"]
          : ["table", "columns", "indexName"];
    }
    if (posArgs.length > baseMapping.length) {
      const dynamicMapping = [...baseMapping];
      const boolKeys = ["unique", "ifNotExists"];
      for (let i = baseMapping.length; i < posArgs.length; i++) {
        const arg = posArgs[i];
        const cleanStr =
          typeof arg === "string" ? stripOuterQuotes(arg).toLowerCase() : "";
        if (isBoolArg(arg)) {
          const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
          if (nextBool !== undefined) {
            dynamicMapping.push(nextBool);
          }
        } else if (
          typeof arg === "string" &&
          ["main", "temp"].includes(cleanStr) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (typeof arg === "string" && !dynamicMapping.includes("condition")) {
          dynamicMapping.push("condition");
        } else if (typeof arg === "string" && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else {
          const restKeys = ["unique", "ifNotExists", "condition", "schema"];
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    } else {
      effectiveParamMapping = baseMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
