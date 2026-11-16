/**
 * db-mcp - Text FTS Create and Search Positional Normalization
 *
 * Normalizes positional arguments for ftsCreate, FTS shared schema/table pre-pass, and ftsSearch.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

const FTS_TABLE_KEYS = ["table", "tableName", "table_name", "ftsTable", "fts_table", "name", "tbl"];
const FTS_SCHEMA_KEYS = ["schema", "database", "db", "alias"];
const FTS_QUERY_KEYS = ["query", "search", "searchTerm", "search_term", "term", "q", "text", "match"];
const FTS_COL_KEYS = ["columns", "cols", "column", "col", "field", "columnNames", "column_names"];
const FTS_SOURCE_KEYS = ["sourceTable", "source_table", "contentTable", "content_table", "source", "content"];
const hasAnyKey = (obj: Record<string, unknown>, keys: readonly string[]): boolean =>
  keys.some((k) => k in obj);
const toCamelRecord = (
  obj: Record<string, unknown>,
  extra?: Record<string, unknown>,
): Record<string, unknown> => {
  const result: Record<string, unknown> = { ...(extra ?? {}) };
  for (const [k, v] of Object.entries(obj)) {
    const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (result[camelKey] === undefined) {
      result[camelKey] = v;
    }
  }
  return result;
};

const POSITIONAL_FTS_SEARCH_PAYLOADS = new WeakSet();

/** Mark positional multi-arg `ftsSearch` objects so only unlabelled calls swap schema/query. */
export function markPositionalFtsSearchPayload(obj: object): void {
  POSITIONAL_FTS_SEARCH_PAYLOADS.add(obj);
}

/** Check whether an object originated from positional `ftsSearch` mapping. */
export function isPositionalFtsSearchPayload(val: unknown): boolean {
  return typeof val === "object" && val !== null && POSITIONAL_FTS_SEARCH_PAYLOADS.has(val);
}

export function normalizeTextFtsCreateAndSearch(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "ftsCreate" ||
    scopedKey === "text.ftsCreate" ||
    methodName === "createFts" ||
    scopedKey === "text.createFts" ||
    methodName === "createFtsTable" ||
    scopedKey === "text.createFtsTable" ||
    methodName === "fts" ||
    scopedKey === "text.fts"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      hasAnyKey(args[1], FTS_TABLE_KEYS) &&
      !hasAnyKey(args[1], FTS_SCHEMA_KEYS)
    ) {
      return toCamelRecord(args[1], { schema: args[0] });
    }
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const stripFtsQuotes = (s: string): string =>
      s
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim();
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isFtsOptionKeyword = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:unicode61|ascii|porter|trigram|full|column|none|true|false|\d+(?:[\s,]+\d+)*)$/i.test(
        stripFtsQuotes(v),
      );
    const isSetOrArray = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]";
    const hasThirdSourceTableOpt =
      args.length === 3 &&
      isRecord(args[2]) &&
      !hasAnyKey(args[2], FTS_SCHEMA_KEYS) &&
      hasAnyKey(args[2], FTS_SOURCE_KEYS);
    const isSwappedSchema =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      ((["main", "temp"].includes(cleanSchemaStr(args[1])) &&
        !["main", "temp"].includes(cleanSchemaStr(args[0]))) ||
        (!isSchemaIdentifier(args[0]) && isSchemaIdentifier(args[1])));
    const hasLeadingSchema =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        hasThirdSourceTableOpt ||
        (args.length === 3 &&
          (isRecord(args[2]) ||
            isSetOrArray(args[2]) ||
            (typeof args[2] === "string" && args[2].includes(","))) &&
          ["main", "temp"].includes(cleanSchemaStr(args[1]))) ||
        (args.length >= 4 &&
          (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          typeof args[2] === "string" &&
          !isFtsOptionKeyword(args[2]) &&
          !args[2].includes(",") &&
          !/^\s*\[/.test(args[2]) &&
          ((isSetOrArray(args[3]) &&
            Array.from(args[3] as Iterable<unknown>).some(
              (item) =>
                typeof item === "string" && !/^\d+$/.test(item.trim()),
            )) ||
            (typeof args[3] === "string" && !isFtsOptionKeyword(args[3])) ||
            (isRecord(args[3]) && hasAnyKey(args[3], FTS_COL_KEYS)))));
    const schemaOffset = hasLeadingSchema ? 1 : 0;
    const secondArg = args[1 + schemaOffset];
    const thirdArg = args[2 + schemaOffset];
    const isThirdArgOptionOrObjWithoutCols =
      (isRecord(thirdArg) && !hasAnyKey(thirdArg, FTS_COL_KEYS)) ||
      typeof thirdArg === "boolean" ||
      typeof thirdArg === "number" ||
      typeof thirdArg === "bigint" ||
      isFtsOptionKeyword(thirdArg);
    const isStandalonePositional =
      args.length >= 2 + schemaOffset &&
      (isSetOrArray(secondArg) ||
        (hasLeadingSchema && isRecord(secondArg)) ||
        (typeof secondArg === "string" &&
          (args.length === 2 + schemaOffset ||
            secondArg.includes(",") ||
            /^\s*\[\s*["']/.test(secondArg) ||
            isThirdArgOptionOrObjWithoutCols)));
    const schemaTablePrefix = isSwappedSchema
      ? ["tableName", "schema"]
      : ["schema", "tableName"];
    const dynamicMapping: string[] = hasLeadingSchema
      ? isStandalonePositional
        ? [...schemaTablePrefix, "columns"]
        : [...schemaTablePrefix, "sourceTable", "columns"]
      : isStandalonePositional
        ? ["tableName", "columns"]
        : ["tableName", "sourceTable", "columns"];
    const startIdx = (isStandalonePositional ? 2 : 3) + schemaOffset;
    const restKeys = [
      "tokenizer",
      "createTriggers",
      "prefix",
      "detail",
      "columnsize",
    ];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (i === args.length - 1 && isRecord(arg)) {
        break;
      }
      const trimmedStr =
        typeof arg === "string" ? stripFtsQuotes(arg).toLowerCase() : "";
      if (
        (typeof arg === "boolean" ||
          /^(?:true|false|yes|no|on|off)$/i.test(trimmedStr)) &&
        !dynamicMapping.includes("createTriggers")
      ) {
        dynamicMapping.push("createTriggers");
      } else if (
        typeof arg === "string" &&
        (trimmedStr === "full" ||
          trimmedStr === "column" ||
          trimmedStr === "none") &&
        !dynamicMapping.includes("detail")
      ) {
        dynamicMapping.push("detail");
      } else if (
        typeof arg === "string" &&
        /^(?:unicode61|ascii|porter|trigram)(?:\s|$)/i.test(trimmedStr) &&
        !dynamicMapping.includes("tokenizer")
      ) {
        dynamicMapping.push("tokenizer");
      } else if (
        typeof arg === "string" &&
        /^\d+(?:[\s,]+\d+)*$/.test(trimmedStr)
      ) {
        if (
          (trimmedStr === "0" ||
            (trimmedStr === "1" && dynamicMapping.includes("prefix"))) &&
          !dynamicMapping.includes("columnsize")
        ) {
          dynamicMapping.push("columnsize");
        } else if (!dynamicMapping.includes("prefix")) {
          dynamicMapping.push("prefix");
        } else if (!dynamicMapping.includes("columnsize")) {
          dynamicMapping.push("columnsize");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "number" || typeof arg === "bigint") {
        if (
          (arg === 0 ||
            arg === 0n ||
            ((arg === 1 || arg === 1n) && dynamicMapping.includes("prefix"))) &&
          !dynamicMapping.includes("columnsize")
        ) {
          dynamicMapping.push("columnsize");
        } else if (!dynamicMapping.includes("prefix")) {
          dynamicMapping.push("prefix");
        } else if (!dynamicMapping.includes("columnsize")) {
          dynamicMapping.push("columnsize");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (isSetOrArray(arg) && !dynamicMapping.includes("prefix")) {
        dynamicMapping.push("prefix");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("tokenizer")
      ) {
        dynamicMapping.push("tokenizer");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }
  const isFtsRebuild =
    methodName === "ftsRebuild" ||
    scopedKey === "text.ftsRebuild" ||
    methodName === "rebuildFts" ||
    scopedKey === "text.rebuildFts" ||
    (groupName === "text" && methodName === "rebuild") ||
    scopedKey === "text.rebuild";
  const isFtsSearch =
    methodName === "ftsSearch" ||
    scopedKey === "text.ftsSearch" ||
    methodName === "searchFts" ||
    scopedKey === "text.searchFts";
  const isSharedFtsOp =
    isFtsRebuild ||
    isFtsSearch ||
    methodName === "ftsMatchInfo" ||
    scopedKey === "text.ftsMatchInfo" ||
    methodName === "matchInfo" ||
    scopedKey === "text.matchInfo" ||
    methodName === "ftsMatch" ||
    scopedKey === "text.ftsMatch" ||
    methodName === "ftsHeadline" ||
    scopedKey === "text.ftsHeadline" ||
    methodName === "headline" ||
    scopedKey === "text.headline" ||
    methodName === "ftsHighlight" ||
    scopedKey === "text.ftsHighlight" ||
    (groupName === "text" && methodName === "highlight") ||
    scopedKey === "text.highlight";

  if (isSharedFtsOp) {
    if (
      args.length >= 2 &&
      (args[0] === undefined || args[0] === null) &&
      typeof args[1] === "string"
    ) {
      args = args.slice(1);
    }
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      hasAnyKey(args[1], FTS_TABLE_KEYS) &&
      !hasAnyKey(args[1], FTS_SCHEMA_KEYS)
    ) {
      return toCamelRecord(args[1], { schema: args[0] });
    }
    if (
      isFtsRebuild &&
      args.length === 2 &&
      isRecord(args[0]) &&
      typeof args[1] === "string"
    ) {
      const hasTable = hasAnyKey(args[0], FTS_TABLE_KEYS);
      return toCamelRecord(
        args[0],
        hasTable && !hasAnyKey(args[0], FTS_SCHEMA_KEYS)
          ? { schema: args[1] }
          : { table: args[1] },
      );
    }
    if (
      !isFtsRebuild &&
      args.length >= 2 &&
      isRecord(args[0]) &&
      typeof args[1] === "string"
    ) {
      if (
        args.length === 2 &&
        hasAnyKey(args[0], FTS_TABLE_KEYS) &&
        !hasAnyKey(args[0], FTS_QUERY_KEYS)
      ) {
        return toCamelRecord(args[0], { query: args[1] });
      }
      if (
        args.length === 2 &&
        hasAnyKey(args[0], FTS_QUERY_KEYS) &&
        !hasAnyKey(args[0], FTS_TABLE_KEYS)
      ) {
        return toCamelRecord(args[0], { table: args[1] });
      }
      if (
        args.length === 3 &&
        typeof args[2] === "string" &&
        !hasAnyKey(args[0], FTS_TABLE_KEYS)
      ) {
        return toCamelRecord(args[0], { table: args[1], query: args[2] });
      }
    }
  }
  if (isFtsSearch) {
    if (args.length >= 3) {
      const firstStr = typeof args[0] === "string" ? args[0].trim() : "";
      const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
      const thirdStr = typeof args[2] === "string" ? args[2].trim() : "";
      const cleanFirst = firstStr
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
      const cleanSecond = secondStr
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
      const thirdIsQueryOptionsObj =
        args.length === 3 &&
        isRecord(args[2]) &&
        hasAnyKey(args[2], FTS_QUERY_KEYS) &&
        !hasAnyKey(args[2], FTS_SCHEMA_KEYS);
      if (
        firstStr.length > 0 &&
        secondStr.length > 0 &&
        thirdIsQueryOptionsObj
      ) {
        effectiveParamMapping =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst)
            ? ["table", "schema"]
            : ["schema", "table"];
      } else {
        const fourthArg = args[3];
        const fourthStr =
          typeof fourthArg === "string" ? fourthArg.trim() : "";
        const unquotedFourth = fourthStr
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim();
        const isFourthColumnsArg =
          args.length >= 4 &&
          (Array.isArray(fourthArg) ||
            fourthArg instanceof Set ||
            Object.prototype.toString.call(fourthArg) === "[object Set]" ||
            (typeof fourthArg === "string" &&
              fourthStr.length > 0 &&
              !/^(?:true|false|yes|no|on|off)$/i.test(unquotedFourth) &&
              !/^[+-]?\d+$/.test(unquotedFourth) &&
              !/^eyJ[A-Za-z0-9+/=_-]+$/.test(fourthStr)));
        const isFourthOptionsWithCol =
          args.length === 4 &&
          isRecord(fourthArg) &&
          !hasAnyKey(fourthArg, FTS_SCHEMA_KEYS) &&
          hasAnyKey(fourthArg, FTS_COL_KEYS);
        const isSwappedKnownSchema =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst);
        const hasLeadingSchema =
          (["main", "temp"].includes(cleanFirst) ||
            isSwappedKnownSchema ||
            isFourthColumnsArg ||
            isFourthOptionsWithCol) &&
          firstStr.length > 0 &&
          secondStr.length > 0 &&
          thirdStr.length > 0;
        const dynamicMapping: string[] = hasLeadingSchema
          ? isSwappedKnownSchema
            ? ["table", "schema", "query"]
            : ["schema", "table", "query"]
          : ["table", "query"];
        const startIndex = hasLeadingSchema ? 3 : 2;
        const boolKeys = ["highlight", "includeFacets", "includeRowData"];
        const restKeys = [
          "columns",
          "limit",
          "offset",
          "highlight",
          "includeFacets",
          "includeRowData",
          "cursor",
        ];
        for (let i = startIndex; i < args.length; i++) {
          const arg = args[i];
          if (i === args.length - 1 && isRecord(arg)) {
            break;
          }
          const trimmedStr = typeof arg === "string" ? arg.trim() : "";
          const unquotedStr = trimmedStr
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim();
          const isBoolStr =
            typeof arg === "string" &&
            /^(?:true|false|yes|no|on|off)$/i.test(unquotedStr);
          const isNumericStr =
            typeof arg === "string" && /^[+-]?\d+$/.test(unquotedStr);
          const isSetOrArrayArg =
            Array.isArray(arg) ||
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]";

          if (isSetOrArrayArg && !dynamicMapping.includes("columns")) {
            dynamicMapping.push("columns");
          } else if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            isNumericStr
          ) {
            if (!dynamicMapping.includes("limit")) {
              dynamicMapping.push("limit");
            } else if (!dynamicMapping.includes("offset")) {
              dynamicMapping.push("offset");
            } else if (
              arg === 0 ||
              arg === 1 ||
              arg === 0n ||
              arg === 1n ||
              unquotedStr === "0" ||
              unquotedStr === "1"
            ) {
              const nextBool = boolKeys.find(
                (k) => !dynamicMapping.includes(k),
              );
              if (nextBool !== undefined) {
                dynamicMapping.push(nextBool);
              }
            } else {
              const fallback = restKeys.find(
                (k) => !dynamicMapping.includes(k),
              );
              if (fallback !== undefined) dynamicMapping.push(fallback);
            }
          } else if (typeof arg === "boolean" || isBoolStr) {
            const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
            if (nextBool !== undefined) {
              dynamicMapping.push(nextBool);
            }
          } else if (typeof arg === "string") {
            if (
              i === startIndex &&
              !dynamicMapping.includes("columns") &&
              !/^eyJ[A-Za-z0-9+/=_-]+$/.test(trimmedStr)
            ) {
              dynamicMapping.push("columns");
            } else if (!dynamicMapping.includes("cursor")) {
              dynamicMapping.push("cursor");
            } else if (!dynamicMapping.includes("columns")) {
              dynamicMapping.push("columns");
            }
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        }
        effectiveParamMapping = dynamicMapping;
        if (!hasLeadingSchema && typeof args[2] === "string") {
          markPositionalFtsSearchPayload(state.result);
        }
      }
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
