/**
 * db-mcp - Text Sentiment Positional Normalization
 *
 * Normalizes positional arguments for text.sentiment / textSentiment.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  applyConditionPolymorphism,
  isSetOrMap,
} from "../../primitives.js";

export function normalizeTextSentiment(
  args: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  _preserveFilter?: boolean,
): Record<string, unknown> | undefined {
  if (
    methodName === "sentiment" ||
    scopedKey === "text.sentiment" ||
    methodName === "textSentiment" ||
    scopedKey === "text.textSentiment" ||
    methodName === "analyzeSentiment" ||
    scopedKey === "text.analyzeSentiment"
  ) {
    const stripSentQuotes = (s: string): string =>
      s
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim();
    const isSentIdentPart = (p: string): boolean => {
      const trimmed = p.trim();
      if (trimmed === "") return false;
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) return true;
      return (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      );
    };
    const splitSentDots = (s: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (s[i + 1] === inQuote) {
              current += s[i + 1] ?? "";
              i++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const isQualifiedTableCol = (s: string): boolean => {
      const trimmed = s.trim();
      if (!trimmed.includes(".")) return false;
      let parts = splitSentDots(trimmed);
      if (parts.length === 1 && stripSentQuotes(trimmed) !== trimmed) {
        parts = splitSentDots(stripSentQuotes(trimmed));
      }
      if (parts.length === 2) {
        const p0 = parts[0] ?? "";
        const p1 = parts[1] ?? "";
        return (
          isSentIdentPart(p0) &&
          isSentIdentPart(p1) &&
          !["main", "temp"].includes(stripSentQuotes(p0).toLowerCase())
        );
      }
      if (parts.length >= 3) {
        return parts.every((p) => isSentIdentPart(p));
      }
      return false;
    };
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      !isQualifiedTableCol(args[0]) &&
      (typeof args[1] === "boolean" ||
        args[1] === 1 ||
        args[1] === 0 ||
        args[1] === 1n ||
        args[1] === 0n ||
        (typeof args[1] === "string" &&
          /^(?:true|false|1|0|yes|no|on|off)$/i.test(stripSentQuotes(args[1])) &&
          (args.length === 2 || /\s/.test(args[0].trim()))))
    ) {
      const result: Record<string, unknown> = {
        text: args[0],
        returnWords: args[1],
      };
      if (args.length >= 3 && isRecord(args[2])) {
        for (const [k, v] of Object.entries(args[2])) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (camelKey !== "text" && camelKey !== "returnWords") {
            result[camelKey] = v;
          }
        }
      }
      return result;
    }
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !isSetOrMap(args[1]) &&
      !("text" in args[1])
    ) {
      const isWhereCond =
        ("column" in args[1] || "field" in args[1] || "col" in args[1]) &&
        ("operator" in args[1] || "op" in args[1]);
      const hasTableOpt =
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1];
      const hasSchemaOpt =
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1];
      const hasColumnOpt =
        !isWhereCond &&
        ("column" in args[1] ||
          "columnName" in args[1] ||
          "column_name" in args[1] ||
          "col" in args[1] ||
          "field" in args[1]);
      const hasReturnWordsOpt =
        "returnWords" in args[1] ||
        "return_words" in args[1] ||
        "words" in args[1] ||
        "includeWords" in args[1] ||
        "include_words" in args[1] ||
        "matchedWords" in args[1] ||
        "matched_words" in args[1];
      const hasTableModeOnlyOpt =
        hasSchemaOpt ||
        "limit" in args[1] ||
        "maxResults" in args[1] ||
        "max_results" in args[1] ||
        "maxRows" in args[1] ||
        "max_rows" in args[1] ||
        "topK" in args[1] ||
        "top_k" in args[1] ||
        "offset" in args[1] ||
        "skip" in args[1] ||
        "conditions" in args[1] ||
        "condition" in args[1] ||
        "filter" in args[1] ||
        "where" in args[1] ||
        "whereClause" in args[1] ||
        "where_clause" in args[1];
      if (hasTableOpt && !hasSchemaOpt) {
        const result: Record<string, unknown> = {
          schema: args[0],
        };
        for (const [k, v] of Object.entries(args[1])) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (camelKey !== "schema") {
            result[camelKey] = v;
          }
        }
        applyConditionPolymorphism(result);
        return result;
      }
      if (
        hasColumnOpt ||
        ((hasTableModeOnlyOpt || hasReturnWordsOpt) &&
          isQualifiedTableCol(args[0])) ||
        (hasTableModeOnlyOpt && args[0].includes("."))
      ) {
        const result: Record<string, unknown> = {
          table: args[0],
        };
        for (const [k, v] of Object.entries(args[1])) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (camelKey !== "table") {
            result[camelKey] = v;
          }
        }
        applyConditionPolymorphism(result);
        return result;
      }
    }
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      (typeof args[1] === "string" || isQualifiedTableCol(args[0]))
    ) {
      const cleanSchemaStr = (s: string): string =>
        s
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
      const isSchemaIdentifier = (s: string): boolean => {
        const cleaned = cleanSchemaStr(s);
        return (
          cleaned !== "" &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned) &&
          !/^(?:true|false)$/i.test(cleaned)
        );
      };
      const isWhereStr = (v: unknown): boolean =>
        typeof v === "string" &&
        !/[;]|--|\/\*/.test(v) &&
        ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
          (v.trim().startsWith("[") && v.trim().endsWith("]")) ||
          /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
      const isQualifiedSingleArgTableCol =
        isQualifiedTableCol(args[0]) &&
        (typeof args[1] !== "string" ||
          isWhereStr(args[1]) ||
          /^(?:true|false|yes|no|on|off|-?\d+)$/i.test(stripSentQuotes(args[1])));
      const isSwappedSchema =
        typeof args[1] === "string" &&
        ((["main", "temp"].includes(cleanSchemaStr(args[1])) &&
          !["main", "temp"].includes(cleanSchemaStr(args[0]))) ||
          (!isSchemaIdentifier(args[0]) && isSchemaIdentifier(args[1])));
      const hasLeadingSchema =
        !isQualifiedSingleArgTableCol &&
        args.length >= 3 &&
        typeof args[1] === "string" &&
        (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
        typeof args[2] === "string" &&
        !/^(?:true|false|yes|no|on|off|-?\d+)$/i.test(stripSentQuotes(args[2])) &&
        !isWhereStr(args[2]);
      const hasSchemaTableOptionsOnly =
        !isQualifiedSingleArgTableCol &&
        !hasLeadingSchema &&
        args.length === 3 &&
        typeof args[1] === "string" &&
        (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
        isRecord(args[2]) &&
        !isSetOrMap(args[2]) &&
        !("text" in args[2]) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2]);
      const result: Record<string, unknown> = isQualifiedSingleArgTableCol
        ? {
            table: args[0],
          }
        : hasLeadingSchema
          ? {
              schema: isSwappedSchema ? args[1] : args[0],
              table: isSwappedSchema ? args[0] : args[1],
              column: args[2],
            }
          : hasSchemaTableOptionsOnly
            ? {
                schema: isSwappedSchema ? args[1] : args[0],
                table: isSwappedSchema ? args[0] : args[1],
              }
            : {
                table: args[0],
                column: args[1],
              };
      const startIdx = isQualifiedSingleArgTableCol
        ? 1
        : hasLeadingSchema
          ? 3
          : 2;
      const sentimentOptionKeys = new Set([
        "returnWords",
        "words",
        "includeWords",
        "matchedWords",
        "limit",
        "maxResults",
        "maxRows",
        "topK",
        "offset",
        "skip",
        "conditions",
        "condition",
        "filter",
        "where",
        "whereClause",
        "schema",
        "database",
        "db",
        "alias",
        ...(hasSchemaTableOptionsOnly
          ? ["column", "columnName", "col", "field"]
          : []),
      ]);
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (
          (typeof arg === "boolean" ||
            arg === 1n ||
            arg === 0n ||
            (typeof arg === "string" &&
              /^(?:true|false|yes|no|on|off)$/i.test(stripSentQuotes(arg)))) &&
          result["returnWords"] === undefined
        ) {
          result["returnWords"] = arg;
        } else if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && /^-?\d+$/.test(stripSentQuotes(arg)))
        ) {
          if (result["limit"] === undefined) {
            result["limit"] = arg;
          } else if (result["offset"] === undefined) {
            result["offset"] = arg;
          }
        } else if (
          (Array.isArray(arg) || isSetOrMap(arg) || typeof arg === "string") &&
          result["conditions"] === undefined
        ) {
          result["conditions"] = arg;
        } else if (isRecord(arg)) {
          const isWhereCond =
            ("column" in arg || "field" in arg || "col" in arg) &&
            ("operator" in arg || "op" in arg);
          const argKeys = Object.keys(arg);
          const isOptionsObj =
            !isWhereCond &&
            i === args.length - 1 &&
            (argKeys.length === 0 ||
              argKeys.every((k) =>
                sentimentOptionKeys.has(
                  k.replace(/_([a-z])/g, (_, letter: string) =>
                    letter.toUpperCase(),
                  ),
                ),
              ));
          if (isOptionsObj) {
            const options: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(arg)) {
              const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
                letter.toUpperCase(),
              );
              options[camelKey] = v;
            }
            applyConditionPolymorphism(options);
            delete options["table"];
            if (!hasSchemaTableOptionsOnly) {
              delete options["column"];
            }
            Object.assign(result, options);
          } else if (result["conditions"] === undefined) {
            result["conditions"] = arg;
          }
        }
      }
      applyConditionPolymorphism(result);
      return result;
    }
  }
  return undefined;
}
