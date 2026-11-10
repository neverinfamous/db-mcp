/**
 * db-mcp - Text FTS Create and Search Positional Normalization
 *
 * Normalizes positional arguments for ftsCreate, FTS shared schema/table pre-pass, and ftsSearch.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextFtsCreateAndSearch(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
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
      ("tableName" in args[1] ||
        "table_name" in args[1] ||
        "ftsTable" in args[1] ||
        "fts_table" in args[1] ||
        "table" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      const result: Record<string, unknown> = {
        schema: args[0],
      };
      for (const [k, v] of Object.entries(args[1])) {
        const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        result[camelKey] = v;
      }
      return result;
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
      !(
        "schema" in args[2] ||
        "database" in args[2] ||
        "db" in args[2] ||
        "alias" in args[2]
      ) &&
      ("sourceTable" in args[2] ||
        "source_table" in args[2] ||
        "contentTable" in args[2] ||
        "content_table" in args[2] ||
        "source" in args[2] ||
        "content" in args[2]);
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
            (isRecord(args[3]) &&
              ("columns" in args[3] ||
                "cols" in args[3] ||
                "columnNames" in args[3] ||
                "column_names" in args[3] ||
                "column" in args[3] ||
                "col" in args[3] ||
                "field" in args[3])))));
    const schemaOffset = hasLeadingSchema ? 1 : 0;
    const secondArg = args[1 + schemaOffset];
    const thirdArg = args[2 + schemaOffset];
    const isThirdArgOptionOrObjWithoutCols =
      (isRecord(thirdArg) &&
        !(
          "columns" in thirdArg ||
          "cols" in thirdArg ||
          "columnNames" in thirdArg ||
          "column_names" in thirdArg ||
          "column" in thirdArg ||
          "col" in thirdArg ||
          "field" in thirdArg
        )) ||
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
  if (
    methodName === "ftsRebuild" ||
    scopedKey === "text.ftsRebuild" ||
    methodName === "rebuildFts" ||
    scopedKey === "text.rebuildFts" ||
    (groupName === "text" && methodName === "rebuild") ||
    scopedKey === "text.rebuild" ||
    methodName === "ftsSearch" ||
    scopedKey === "text.ftsSearch" ||
    methodName === "searchFts" ||
    scopedKey === "text.searchFts" ||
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
    scopedKey === "text.highlight"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "ftsTable" in args[1] ||
        "fts_table" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      const result: Record<string, unknown> = {
        schema: args[0],
      };
      for (const [k, v] of Object.entries(args[1])) {
        const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        result[camelKey] = v;
      }
      return result;
    }
  }
  if (
    methodName === "ftsSearch" ||
    scopedKey === "text.ftsSearch" ||
    methodName === "searchFts" ||
    scopedKey === "text.searchFts"
  ) {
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
        ("query" in args[2] ||
          "search" in args[2] ||
          "searchTerm" in args[2] ||
          "search_term" in args[2] ||
          "term" in args[2] ||
          "q" in args[2] ||
          "text" in args[2] ||
          "match" in args[2]) &&
        !(
          "schema" in args[2] ||
          "database" in args[2] ||
          "db" in args[2] ||
          "alias" in args[2]
        );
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
        const isFourthColumnsArg =
          args.length >= 4 &&
          (Array.isArray(fourthArg) ||
            fourthArg instanceof Set ||
            Object.prototype.toString.call(fourthArg) === "[object Set]" ||
            (typeof fourthArg === "string" &&
              fourthStr.length > 0 &&
              !/^(?:true|false)$/i.test(fourthStr) &&
              !/^[+-]?\d+$/.test(fourthStr) &&
              !/^eyJ[A-Za-z0-9+/=_-]+$/.test(fourthStr)));
        const isFourthOptionsWithCol =
          args.length === 4 &&
          isRecord(fourthArg) &&
          !(
            "schema" in fourthArg ||
            "database" in fourthArg ||
            "db" in fourthArg ||
            "alias" in fourthArg
          ) &&
          ("columns" in fourthArg ||
            "cols" in fourthArg ||
            "column" in fourthArg ||
            "col" in fourthArg ||
            "field" in fourthArg ||
            "columnNames" in fourthArg ||
            "column_names" in fourthArg);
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
            typeof arg === "string" && /^(?:true|false)$/i.test(unquotedStr);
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
      }
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
