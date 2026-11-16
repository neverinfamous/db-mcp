/**
 * db-mcp - Text FTS Match Info and Headline Positional Normalization
 *
 * Normalizes positional arguments for ftsMatchInfo and ftsHeadline.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

const FTS_SCHEMA_KEYS = ["schema", "database", "db", "alias"];
const FTS_QUERY_KEYS = ["query", "search", "searchTerm", "search_term", "term", "q", "text", "match"];
const FTS_STOP_SEL_KEYS = ["stopSel", "stop_sel", "stopMarker", "endSel", "closeTag", "stopTag"];
const FTS_COL_KEYS = [
  "column", "columns", "col", "cols", "field", "fields",
  "columnName", "column_name", "columnNames", "column_names",
];
const hasAnyKey = (obj: Record<string, unknown>, keys: readonly string[]): boolean =>
  keys.some((k) => k in obj);
const isOptionsObjOrMap = (v: unknown): boolean =>
  isRecord(v) || v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";
const POSITIONAL_FTS_MH_PAYLOADS = new WeakSet();
export const markPositionalFtsMatchOrHeadlinePayload = (obj: object): void => {
  POSITIONAL_FTS_MH_PAYLOADS.add(obj);
};
export const isPositionalFtsMatchOrHeadlinePayload = (val: unknown): boolean =>
  typeof val === "object" && val !== null && POSITIONAL_FTS_MH_PAYLOADS.has(val);

export function normalizeTextFtsMatchAndHeadline(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "ftsMatchInfo" ||
    scopedKey === "text.ftsMatchInfo" ||
    methodName === "matchInfo" ||
    scopedKey === "text.matchInfo" ||
    methodName === "ftsMatch" ||
    scopedKey === "text.ftsMatch"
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
      const cleanThird = thirdStr.replace(/^["'`]|["'`]$/g, "").trim();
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
        const isThirdWeightOrBoolOrNum =
          thirdStr.startsWith("[") ||
          (thirdStr.includes(",") && /^[+-]?\d/.test(thirdStr)) ||
          /^(?:true|false|yes|no|on|off)$/i.test(cleanThird) ||
          /^[+-]?\d+$/.test(cleanThird);
        const fourthArg = args[3];
        const isFirstSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanFirst);
        const isSecondSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
          cleanSecond,
        );
        const isAttachedFourPlusArgs =
          args.length >= 4 &&
          (isFirstSimpleIdent || isSecondSimpleIdent) &&
          !isThirdWeightOrBoolOrNum &&
          (!(args.length === 4 && isRecord(fourthArg)) ||
            !hasAnyKey(fourthArg, FTS_SCHEMA_KEYS));
        const isSwappedKnownSchema =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst);
        const fourthTrimmed =
          typeof fourthArg === "string" ? fourthArg.trim() : "";
        const unquotedFourth = fourthTrimmed
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim();
        const isFourthFormatOrPlainStr =
          typeof fourthArg === "string" &&
          fourthTrimmed.length > 0 &&
          !fourthTrimmed.startsWith("[") &&
          !(fourthTrimmed.includes(",") && /^[+-]?\d/.test(fourthTrimmed)) &&
          !/^(?:true|false|yes|no|on|off)$/i.test(unquotedFourth) &&
          !/^[+-]?\d+$/.test(unquotedFourth);
        const hasLeadingSchema =
          (["main", "temp"].includes(cleanFirst) ||
            isSwappedKnownSchema ||
            isAttachedFourPlusArgs) &&
          secondStr.length > 0 &&
          thirdStr.length > 0 &&
          (["main", "temp"].includes(cleanFirst) ||
            isSwappedKnownSchema ||
            isFourthFormatOrPlainStr ||
            !/^(?:bm25|rank|summary|raw)$/i.test(cleanThird));
        const dynamicMapping: string[] = hasLeadingSchema
          ? isSwappedKnownSchema ||
            (!isFirstSimpleIdent && isSecondSimpleIdent)
            ? ["table", "schema", "query"]
            : ["schema", "table", "query"]
          : ["table", "query"];
        const startIndex = hasLeadingSchema ? 3 : 2;
        const restKeys = [
          "format",
          "bm25Weights",
          "limit",
          "offset",
          "includeRowData",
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
          const isWeightLikeStr =
            typeof arg === "string" &&
            (trimmedStr.startsWith("[") ||
              (trimmedStr.includes(",") && /^[+-]?\d/.test(trimmedStr)));
          const isBoolStr =
            typeof arg === "string" &&
            /^(?:true|false|yes|no|on|off)$/i.test(unquotedStr);
          const isNumericStr =
            typeof arg === "string" && /^[+-]?\d+$/.test(unquotedStr);
          const isTypedNumericArray =
            arg !== null &&
            typeof arg === "object" &&
            (ArrayBuffer.isView(arg) ||
              /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
                Object.prototype.toString.call(arg),
              ));
          let collectionItems: unknown[] | undefined;
          if (Array.isArray(arg)) {
            collectionItems = arg;
          } else if (
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]"
          ) {
            collectionItems = Array.from(arg as Iterable<unknown>);
          } else if (
            typeof arg === "string" &&
            trimmedStr.startsWith("[") &&
            trimmedStr.endsWith("]")
          ) {
            try {
              const parsed: unknown = JSON.parse(trimmedStr);
              if (Array.isArray(parsed)) {
                collectionItems = parsed;
              }
            } catch {
              // ignore non-JSON bracket strings
            }
          }
          const isStringColumnCollection =
            collectionItems !== undefined &&
            collectionItems.length > 0 &&
            collectionItems.every(
              (item) =>
                typeof item === "string" &&
                item.trim() !== "" &&
                Number.isNaN(Number(item.trim())),
            );

          if (
            isStringColumnCollection &&
            !dynamicMapping.includes("columns")
          ) {
            dynamicMapping.push("columns");
          } else if (
            (Array.isArray(arg) ||
              isTypedNumericArray ||
              arg instanceof Set ||
              Object.prototype.toString.call(arg) === "[object Set]" ||
              isWeightLikeStr) &&
            !dynamicMapping.includes("bm25Weights")
          ) {
            dynamicMapping.push("bm25Weights");
          } else if (
            (typeof arg === "boolean" || isBoolStr) &&
            !dynamicMapping.includes("includeRowData")
          ) {
            dynamicMapping.push("includeRowData");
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
              (arg === 0 ||
                arg === 1 ||
                arg === 0n ||
                arg === 1n ||
                unquotedStr === "0" ||
                unquotedStr === "1") &&
              !dynamicMapping.includes("includeRowData")
            ) {
              dynamicMapping.push("includeRowData");
            } else {
              const fallback = restKeys.find(
                (k) => !dynamicMapping.includes(k),
              );
              if (fallback !== undefined) dynamicMapping.push(fallback);
            }
          } else if (
            typeof arg === "string" &&
            !dynamicMapping.includes("format")
          ) {
            dynamicMapping.push("format");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        }
        effectiveParamMapping = dynamicMapping;
        if (!isOptionsObjOrMap(args[2])) markPositionalFtsMatchOrHeadlinePayload(state.result);
      }
    }
  }
  if (
    methodName === "ftsHeadline" ||
    scopedKey === "text.ftsHeadline" ||
    methodName === "headline" ||
    scopedKey === "text.headline" ||
    methodName === "ftsHighlight" ||
    scopedKey === "text.ftsHighlight" ||
    (groupName === "text" && methodName === "highlight") ||
    scopedKey === "text.highlight"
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
        const fifthArg = args[4];
        const fifthStr = typeof fifthArg === "string" ? fifthArg.trim() : "";
        const sixthArg = args[5];
        const sixthStr = typeof sixthArg === "string" ? sixthArg.trim() : "";
        const isHeadlineMarker = (
          s: string,
          nextS?: string,
          afterNextS?: string,
        ): boolean =>
          (s === "*"
            ? nextS === "*" && afterNextS !== "*"
            : /^<[^>]+>$|^[*_~`>|<={}[\]()]+$/.test(s)) ||
          (/^\[[^\]]+\]$/.test(s) &&
            nextS !== undefined &&
            /^\[\/?[^\]]*\]$/.test(nextS));
        const isJsonArrayString = (s: string): boolean => {
          if (!s.startsWith("[") || !s.endsWith("]")) return false;
          try {
            const parsed: unknown = JSON.parse(s);
            return Array.isArray(parsed);
          } catch {
            return false;
          }
        };
        const isFourthColumnsArg =
          args.length >= 4 &&
          (Array.isArray(fourthArg) ||
            fourthArg instanceof Set ||
            Object.prototype.toString.call(fourthArg) === "[object Set]" ||
            (typeof fourthArg === "string" &&
              isJsonArrayString(fourthStr) &&
              !isHeadlineMarker(
                thirdStr,
                fourthStr,
                typeof fifthArg === "string" ? fifthStr : undefined,
              ) &&
              !isHeadlineMarker(
                fourthStr,
                typeof fifthArg === "string" ? fifthStr : undefined,
                typeof sixthArg === "string" ? sixthStr : undefined,
              )));
        const isFourthOptionsWithCol =
          args.length === 4 &&
          !isHeadlineMarker(thirdStr) &&
          isRecord(fourthArg) &&
          !hasAnyKey(fourthArg, FTS_SCHEMA_KEYS) &&
          !hasAnyKey(fourthArg, FTS_STOP_SEL_KEYS) &&
          hasAnyKey(fourthArg, FTS_COL_KEYS);
        const cleanSixth = sixthStr.replace(/^["'`]+|["'`]+$/g, "").trim();
        const hasFourTrailingStrings =
          args.length >= 6 &&
          typeof fourthArg === "string" &&
          typeof fifthArg === "string" &&
          typeof sixthArg === "string" &&
          !isHeadlineMarker(fourthStr, fifthStr) &&
          !/^(?:true|false|yes|no|on|off)$/i.test(cleanSixth) &&
          !/^[+-]?\d+$/.test(cleanSixth);
        const hasShiftedMarkers =
          args.length >= 5 &&
          typeof fourthArg === "string" &&
          typeof fifthArg === "string" &&
          !isHeadlineMarker(thirdStr, fourthStr, fifthStr) &&
          !isHeadlineMarker(
            fourthStr,
            fifthStr,
            typeof sixthArg === "string" ? sixthStr : undefined,
          ) &&
          isHeadlineMarker(
            fifthStr,
            typeof sixthArg === "string" ? sixthStr : undefined,
          );
        const isFirstSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanFirst);
        const isSecondSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
          cleanSecond,
        );
        const isSwappedKnownSchema =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst);
        const hasLeadingSchema =
          (["main", "temp"].includes(cleanFirst) ||
            isSwappedKnownSchema ||
            ((isFirstSimpleIdent || isSecondSimpleIdent) &&
              (isFourthColumnsArg ||
                isFourthOptionsWithCol ||
                hasFourTrailingStrings ||
                hasShiftedMarkers))) &&
          secondStr.length > 0 &&
          thirdStr.length > 0;
        const dynamicMapping: string[] = hasLeadingSchema
          ? isSwappedKnownSchema ||
            (!isFirstSimpleIdent && isSecondSimpleIdent)
            ? ["table", "schema", "query"]
            : ["schema", "table", "query"]
          : ["table", "query"];
        const startIndex = hasLeadingSchema ? 3 : 2;
        const restKeys = [
          "column",
          "startSel",
          "stopSel",
          "snippetWords",
          "limit",
          "offset",
          "includeRowData",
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

          if (
            (typeof arg === "boolean" || isBoolStr) &&
            !dynamicMapping.includes("includeRowData")
          ) {
            dynamicMapping.push("includeRowData");
          } else if (
            isSetOrArrayArg &&
            !dynamicMapping.includes("column") &&
            !dynamicMapping.includes("columns")
          ) {
            dynamicMapping.push("columns");
          } else if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            isNumericStr
          ) {
            if (
              dynamicMapping.includes("stopSel") &&
              !dynamicMapping.includes("snippetWords")
            ) {
              dynamicMapping.push("snippetWords");
            } else if (!dynamicMapping.includes("limit")) {
              dynamicMapping.push("limit");
            } else if (!dynamicMapping.includes("offset")) {
              dynamicMapping.push("offset");
            } else if (
              (arg === 0 ||
                arg === 1 ||
                arg === 0n ||
                arg === 1n ||
                unquotedStr === "0" ||
                unquotedStr === "1") &&
              !dynamicMapping.includes("includeRowData")
            ) {
              dynamicMapping.push("includeRowData");
            } else if (!dynamicMapping.includes("snippetWords")) {
              dynamicMapping.push("snippetWords");
            } else {
              const fallback = restKeys.find(
                (k) => !dynamicMapping.includes(k),
              );
              if (fallback !== undefined) dynamicMapping.push(fallback);
            }
          } else if (typeof arg === "string") {
            const nextArg = args[i + 1];
            const nextTrimmed =
              typeof nextArg === "string" ? nextArg.trim() : undefined;
            const afterNextArg = args[i + 2];
            const afterNextTrimmed =
              typeof afterNextArg === "string"
                ? afterNextArg.trim()
                : undefined;
            const isMarkerLike = isHeadlineMarker(
              trimmedStr,
              nextTrimmed,
              afterNextTrimmed,
            );
            if (
              !dynamicMapping.includes("column") &&
              !dynamicMapping.includes("columns") &&
              !dynamicMapping.includes("startSel") &&
              !isMarkerLike
            ) {
              dynamicMapping.push("column");
            } else if (!dynamicMapping.includes("startSel")) {
              dynamicMapping.push("startSel");
            } else if (!dynamicMapping.includes("stopSel")) {
              dynamicMapping.push("stopSel");
            } else {
              const fallback = restKeys.find(
                (k) => !dynamicMapping.includes(k),
              );
              if (fallback !== undefined) dynamicMapping.push(fallback);
            }
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        }
        effectiveParamMapping = dynamicMapping;
        if (!isOptionsObjOrMap(args[2])) markPositionalFtsMatchOrHeadlinePayload(state.result);
      }
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
