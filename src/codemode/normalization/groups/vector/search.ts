/**
 * db-mcp - Vector Search Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeVectorSearch(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    (groupName === "vector" &&
      (methodName === "search" ||
        methodName === "find" ||
        methodName === "query")) ||
    scopedKey === "vector.search" ||
    scopedKey === "vector.find" ||
    scopedKey === "vector.query" ||
    methodName === "vectorSearch" ||
    scopedKey === "vector.vectorSearch"
  ) {
    const isVectorArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      ArrayBuffer.isView(v) ||
      v instanceof ArrayBuffer ||
      Object.prototype.toString.call(v) === "[object ArrayBuffer]" ||
      (typeof v === "string" &&
        (/^\[[\s\d.,eE+-]*\]$/.test(v.trim()) ||
          (v.includes(",") && /^[\s\d.,eE+-]+$/.test(v))));
    const isSqliteSchemaName = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    const hasTrailingVectorColOption = (sliceArgs: unknown[]): boolean =>
      sliceArgs.some(
        (a) =>
          isRecord(a) &&
          ("vectorColumn" in a ||
            "vector_column" in a ||
            "vectorCol" in a ||
            "vecCol" in a ||
            "vec_col" in a ||
            "embeddingColumn" in a ||
            "embedding_column" in a ||
            "embeddingCol" in a ||
            "embedding_col" in a ||
            "vecColumn" in a ||
            "vec_column" in a ||
            "column" in a ||
            "col" in a),
      );

    const hasLeadingSchema =
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isVectorArg(args[1]) &&
      !isSqliteSchemaName(args[1]) &&
      ((args.length >= 3 && isSqliteSchemaName(args[0])) ||
        (args.length >= 4 &&
          isVectorArg(args[2]) &&
          hasTrailingVectorColOption(args.slice(3))) ||
        (args.length >= 4 &&
          typeof args[2] === "string" &&
          !isVectorArg(args[2]) &&
          isVectorArg(args[3])));
    const hasSwappedSchema =
      !hasLeadingSchema &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      !isSqliteSchemaName(args[0]) &&
      !isVectorArg(args[0]) &&
      isSqliteSchemaName(args[1]);
    const searchArgs = hasLeadingSchema
      ? args.slice(1)
      : hasSwappedSchema
        ? [args[0], ...args.slice(2)]
        : args;
    const isStrList = (v: unknown): boolean => {
      const arr = Array.isArray(v)
        ? v
        : v instanceof Set ||
            Object.prototype.toString.call(v) === "[object Set]"
          ? Array.from(v as Iterable<unknown>)
          : undefined;
      return (
        arr !== undefined &&
        arr.length > 0 &&
        arr.every((x) => typeof x === "string")
      );
    };
    const isWhereLikeString = (s: string): boolean => {
      const t = s.trim();
      return (
        (t.startsWith("[") && t.endsWith("]")) ||
        (t.startsWith("{") && t.endsWith("}")) ||
        /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(t)
      );
    };
    const buildSearchTailMapping = (
      prefix: string[],
      tailArgs: unknown[],
    ): string[] => {
      const mapping = [...prefix];
      const defaultOrder = [
        "conditions",
        "whereClause",
        "minSimilarity",
        "maxDistance",
        "returnColumns",
        "includeVector",
        "limit",
        "metric",
      ];
      const unquoteTailStr = (s: string): string =>
        s.trim().replace(/^["'`]|["'`]$/g, "").trim();
      const isPosIntArg = (v: unknown): boolean => {
        const isInt =
          typeof v === "bigint" ||
          (typeof v === "number" && Number.isInteger(v)) ||
          (typeof v === "string" && /^[+-]?\d+$/.test(unquoteTailStr(v)));
        if (!isInt) return false;
        const n =
          typeof v === "number"
            ? v
            : typeof v === "bigint"
              ? Number(v)
              : Number(unquoteTailStr(v));
        return n >= 1;
      };
      const hasPositiveIntTailArg = tailArgs.some(isPosIntArg);
      for (let idx = 0; idx < tailArgs.length; idx++) {
        const arg = tailArgs[idx];
        if (typeof arg === "boolean") {
          if (!mapping.includes("includeVector")) {
            mapping.push("includeVector");
            continue;
          }
        } else if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            unquoteTailStr(arg) !== "" &&
            /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(
              unquoteTailStr(arg),
            ))
        ) {
          const numVal =
            typeof arg === "number"
              ? arg
              : typeof arg === "bigint"
                ? Number(arg)
                : Number(unquoteTailStr(arg));
          const isIntLiteral =
            typeof arg === "bigint" ||
            (typeof arg === "number" && Number.isInteger(arg)) ||
            (typeof arg === "string" && /^[+-]?\d+$/.test(unquoteTailStr(arg)));
          const shouldLeaveLimitForLaterInt =
            mapping.includes("minSimilarity") &&
            !mapping.includes("maxDistance") &&
            tailArgs.slice(idx + 1).some(isPosIntArg);
          if (
            isIntLiteral &&
            !shouldLeaveLimitForLaterInt &&
            (numVal >= 1 || (!hasPositiveIntTailArg && tailArgs.length === 1)) &&
            !mapping.includes("limit")
          ) {
            mapping.push("limit");
            continue;
          }
          if (!mapping.includes("minSimilarity")) {
            mapping.push("minSimilarity");
            continue;
          }
          if (!mapping.includes("maxDistance")) {
            mapping.push("maxDistance");
            continue;
          }
          if (!Number.isNaN(numVal) && !mapping.includes("limit")) {
            mapping.push("limit");
            continue;
          }
        } else if (isStrList(arg)) {
          if (!mapping.includes("returnColumns")) {
            mapping.push("returnColumns");
            continue;
          }
        } else if (
          Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]"
        ) {
          if (!mapping.includes("conditions")) {
            mapping.push("conditions");
            continue;
          }
        } else if (typeof arg === "string") {
          const trimmed = arg.trim();
          const unquotedLower = unquoteTailStr(trimmed).toLowerCase();
          if (
            (unquotedLower === "true" ||
              unquotedLower === "false" ||
              unquotedLower === "yes" ||
              unquotedLower === "no" ||
              unquotedLower === "on" ||
              unquotedLower === "off") &&
            !mapping.includes("includeVector")
          ) {
            mapping.push("includeVector");
            continue;
          }
          if (isWhereLikeString(trimmed)) {
            if (!mapping.includes("conditions")) {
              mapping.push("conditions");
              continue;
            }
            if (!mapping.includes("whereClause")) {
              mapping.push("whereClause");
              continue;
            }
          }
          if (
            (trimmed.includes(",") ||
              trimmed === "*" ||
              trimmed.endsWith(".*")) &&
            !mapping.includes("returnColumns")
          ) {
            mapping.push("returnColumns");
            continue;
          }
          if (!mapping.includes("metric")) {
            mapping.push("metric");
            continue;
          }
          if (!mapping.includes("conditions")) {
            mapping.push("conditions");
            continue;
          }
        } else if (isRecord(arg)) {
          if (!mapping.includes("conditions")) {
            mapping.push("conditions");
            continue;
          }
        }
        const fallback = defaultOrder.find((k) => !mapping.includes(k));
        if (fallback !== undefined) {
          mapping.push(fallback);
        }
      }
      for (const k of defaultOrder) {
        if (!mapping.includes(k)) {
          mapping.push(k);
        }
      }
      return mapping;
    };

    if (searchArgs.length >= 2 && isVectorArg(searchArgs[1])) {
      effectiveParamMapping = buildSearchTailMapping(
        ["table", "queryVector"],
        searchArgs.slice(2),
      );
    } else if (searchArgs.length >= 3 && typeof searchArgs[1] === "string") {
      effectiveParamMapping = buildSearchTailMapping(
        ["table", "vectorColumn", "queryVector"],
        searchArgs.slice(3),
      );
    } else if (
      searchArgs.length === 2 &&
      typeof searchArgs[0] === "string" &&
      isRecord(searchArgs[1])
    ) {
      effectiveParamMapping = ["table"];
    }
    if (hasLeadingSchema && effectiveParamMapping.length > 0) {
      effectiveParamMapping = ["schema", ...effectiveParamMapping];
    } else if (hasSwappedSchema && effectiveParamMapping.length > 0) {
      effectiveParamMapping = [
        effectiveParamMapping[0] ?? "table",
        "schema",
        ...effectiveParamMapping.slice(1),
      ];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
