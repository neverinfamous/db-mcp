/**
 * Text Tool Helpers
 *
 * Shared schemas and validation functions for text tools.
 */

/**
 * Valid enum values for handler-side validation.
 * These are validated inside the handler's try/catch to produce structured
 * errors instead of raw MCP -32602 frames from Zod enum rejection.
 */
export const VALID_TEXT_CASE_MODES = ["upper", "lower"] as const;
export const VALID_NORMALIZE_MODES = ["nfc", "nfd", "nfkc", "nfkd", "strip_accents", "accents"] as const;
export const VALID_VALIDATE_PATTERNS = ["email", "phone", "url", "uuid", "ipv4", "custom"] as const;
export const VALID_PHONETIC_ALGORITHMS = ["soundex", "metaphone"] as const;
export const VALID_TRIM_MODES = ["both", "left", "right"] as const;
export const VALID_SEARCH_TECHNIQUES = ["exact", "fuzzy", "phonetic"] as const;
export const VALID_HYBRID_METRICS = ["cosine", "euclidean", "dot"] as const;

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { parseTableReference, quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/identifiers.js";
import { buildWhereClause, getWhereClause, type WhereCondition } from "../../../../utils/where-clause.js";
import { isDbMcpError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeConvenienceConditions } from "../core/convenience.js";
import {
  validateTableExists,
  validateColumnExists as baseValidateColumnExists,
  validateColumnsExist as baseValidateColumnsExist,
} from "../column-validation.js";
import { isJsonbSupported } from "../../json-utils.js";

export { validateTableExists };

const ROWID_ALIASES = ["rowid", "_rowid_", "oid"] as const;
const REGEX_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  regex: "pattern", regexp: "pattern", expr: "pattern", expression: "pattern",
  regexFlags: "flags",
  group: "groupIndex", captureGroup: "groupIndex", index: "groupIndex",
  invert: "invertMatch", negate: "invertMatch", not: "invertMatch",
  includeRow: "includeRowData", returnRowData: "includeRowData", fullRow: "includeRowData",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const SPLIT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  delim: "delimiter", sep: "delimiter", separator: "delimiter",
  maxParts: "maxSplits",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const CONCAT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnNames: "columns", cols: "columns", fields: "columns",
  column: "columns", columnName: "columns", col: "columns", field: "columns",
  sep: "separator", delim: "separator", delimiter: "separator",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const REPLACE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  searchPattern: "search", find: "search", from: "search", oldText: "search",
  replaceWith: "replacement", replace: "replacement", with: "replacement", newText: "replacement", to: "replacement", value: "replacement",
  version: "expectedVersion",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const TRIM_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  side: "mode", direction: "mode", trimMode: "mode", type: "mode",
  chars: "characters", char: "characters", trimChars: "characters",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const CASE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  caseMode: "mode", case: "mode", type: "mode", operation: "mode", action: "mode", format: "mode", to: "mode", direction: "mode",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const SUBSTRING_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  startIndex: "start", startPos: "start", position: "start", pos: "start", from: "start", index: "start",
  len: "length", count: "length", size: "length", numChars: "length",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const FUZZY_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  query: "search", searchTerm: "search", term: "search", pattern: "search", text: "search", value: "search",
  distance: "maxDistance", maxDist: "maxDistance", editDistance: "maxDistance", threshold: "maxDistance",
  tokenized: "tokenize", splitWords: "tokenize",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const PHONETIC_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  query: "search", searchTerm: "search", term: "search", pattern: "search", text: "search", value: "search",
  algo: "algorithm", method: "algorithm", phoneticAlgorithm: "algorithm", type: "algorithm", mode: "algorithm",
  includeRow: "includeRowData", returnRowData: "includeRowData", fullRow: "includeRowData",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const NORMALIZE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  form: "mode", normalization: "mode", type: "mode", operation: "mode", action: "mode", format: "mode",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const VALIDATE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  type: "pattern", validationType: "pattern", format: "pattern", mode: "pattern", rule: "pattern", validator: "pattern",
  regex: "customPattern", regexp: "customPattern", customRegex: "customPattern", expr: "customPattern", expression: "customPattern",
  flags: "customFlags", regexFlags: "customFlags",
  maxInvalidRows: "maxInvalid", maxErrors: "maxInvalid",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
const SENTIMENT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  words: "returnWords", includeWords: "returnWords", matchedWords: "returnWords",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};

function splitUnquotedDots(ref: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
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
}

function splitUnquotedCommas(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (input[i + 1] === inQuote) {
          current += input[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ",") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

function preprocessTextToolParams(
  params: unknown,
  aliasMap: Record<string, string>,
): unknown {
  if (!isRecord(params)) return params;
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    normalized[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
  }
  const effectiveAliases: Record<string, string> = {
    database: "schema",
    db: "schema",
    alias: "schema",
    ...(aliasMap !== CONCAT_PARAM_ALIASES
      ? {
          columns: "column",
          columnNames: "column",
          cols: "column",
          fields: "column",
        }
      : {}),
    ...aliasMap,
  };
  for (const [alias, canonical] of Object.entries(effectiveAliases)) {
    const cur = normalized[canonical];
    if (
      (cur === undefined ||
        (cur === null && normalized[alias] !== null) ||
        (Array.isArray(cur) && cur.length === 0 && canonical === "columns") ||
        (typeof cur === "string" &&
          (canonical === "search" && aliasMap === REPLACE_PARAM_ALIASES
            ? cur.length === 0
            : cur.trim() === "") &&
          (canonical === "table" ||
            canonical === "column" ||
            canonical === "columns" ||
            canonical === "search" ||
            canonical === "pattern" ||
            canonical === "mode" ||
            canonical === "algorithm" ||
            canonical === "customPattern" ||
            canonical === "schema" ||
            canonical === "maxDistance" ||
            canonical === "maxSplits" ||
            canonical === "tokenize" ||
            canonical === "includeRowData" ||
            canonical === "limit" ||
            canonical === "offset" ||
            canonical === "customFlags" ||
            canonical === "maxInvalid"))) &&
      normalized[alias] !== undefined &&
      normalized[alias] !== null &&
      !(
        typeof normalized[alias] === "string" &&
        (canonical === "replacement" ||
        canonical === "separator" ||
        canonical === "characters"
          ? false
          : canonical === "delimiter" ||
              (canonical === "search" && aliasMap === REPLACE_PARAM_ALIASES)
            ? normalized[alias].length === 0
            : normalized[alias].trim() === "")
      )
    ) {
      normalized[canonical] = normalized[alias];
    }
  }

  if (normalized["table"] !== undefined) {
    const rawTbl = normalized["table"];
    if (
      rawTbl instanceof Set ||
      Object.prototype.toString.call(rawTbl) === "[object Set]"
    ) {
      const arr = Array.from(rawTbl as Iterable<unknown>);
      if (arr.length === 1 && typeof arr[0] === "string") {
        normalized["table"] = arr[0];
      }
    } else if (
      Array.isArray(rawTbl) &&
      rawTbl.length === 1 &&
      typeof rawTbl[0] === "string"
    ) {
      normalized["table"] = rawTbl[0];
    }
    if (
      typeof normalized["table"] === "string" &&
      normalized["tableName"] !== undefined &&
      typeof normalized["tableName"] !== "string"
    ) {
      delete normalized["tableName"];
    }
  }

  if (aliasMap !== CONCAT_PARAM_ALIASES && normalized["column"] !== undefined) {
    const rawCol = normalized["column"];
    if (
      rawCol instanceof Set ||
      Object.prototype.toString.call(rawCol) === "[object Set]"
    ) {
      const arr = Array.from(rawCol as Iterable<unknown>);
      if (arr.length === 1 && typeof arr[0] === "string") {
        normalized["column"] = arr[0];
      }
    } else if (
      Array.isArray(rawCol) &&
      rawCol.length === 1 &&
      typeof rawCol[0] === "string"
    ) {
      normalized["column"] = rawCol[0];
    }
    if (
      typeof normalized["column"] === "string" &&
      normalized["columnName"] !== undefined &&
      typeof normalized["columnName"] !== "string"
    ) {
      delete normalized["columnName"];
    }
  }

  for (const regexKey of ["pattern", "customPattern"] as const) {
    const rawRegex = normalized[regexKey];
    if (
      rawRegex !== null &&
      typeof rawRegex === "object" &&
      (rawRegex instanceof RegExp ||
        Object.prototype.toString.call(rawRegex) === "[object RegExp]" ||
        ("source" in rawRegex &&
          typeof rawRegex.source === "string" &&
          "flags" in rawRegex &&
          typeof rawRegex.flags === "string"))
    ) {
      const source = String(Reflect.get(rawRegex, "source"));
      const rxFlags = String(Reflect.get(rawRegex, "flags"));
      if (regexKey === "pattern" && aliasMap["flags"] === "customFlags") {
        if (
          normalized["customPattern"] === undefined ||
          normalized["customPattern"] === null ||
          (typeof normalized["customPattern"] === "string" &&
            normalized["customPattern"].trim() === "")
        ) {
          normalized["customPattern"] = source;
        }
        normalized["pattern"] = "custom";
        if (
          normalized["customFlags"] === undefined ||
          normalized["customFlags"] === null ||
          (typeof normalized["customFlags"] === "string" &&
            normalized["customFlags"].trim() === "")
        ) {
          if (rxFlags !== "") {
            normalized["customFlags"] = rxFlags;
          }
        }
      } else {
        normalized[regexKey] = source;
        const flagsKey = regexKey === "customPattern" ? "customFlags" : "flags";
        if (
          normalized[flagsKey] === undefined ||
          normalized[flagsKey] === null ||
          (typeof normalized[flagsKey] === "string" &&
            normalized[flagsKey].trim() === "")
        ) {
          if (rxFlags !== "") {
            normalized[flagsKey] = rxFlags;
          }
        }
      }
    }
  }

  if (
    (normalized["table"] === undefined || normalized["table"] === null) &&
    aliasMap !== SENTIMENT_PARAM_ALIASES
  ) {
    let candidateColRef: string | undefined;
    if (
      typeof normalized["column"] === "string" &&
      normalized["column"].trim() !== ""
    ) {
      candidateColRef = normalized["column"].trim();
    } else if (normalized["columns"] !== undefined) {
      const rawCols = normalized["columns"];
      if (Array.isArray(rawCols) && typeof rawCols[0] === "string") {
        candidateColRef = rawCols[0].trim();
      } else if (
        rawCols instanceof Set ||
        Object.prototype.toString.call(rawCols) === "[object Set]"
      ) {
        const arr = Array.from(rawCols as Iterable<unknown>);
        if (typeof arr[0] === "string") {
          candidateColRef = arr[0].trim();
        }
      } else if (typeof rawCols === "string" && rawCols.trim() !== "") {
        const trimmedCols = rawCols.trim();
        if (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) {
          try {
            const parsedCols = JSON.parse(trimmedCols) as unknown;
            if (Array.isArray(parsedCols) && typeof parsedCols[0] === "string") {
              candidateColRef = parsedCols[0].trim();
            }
          } catch {
            /* ignore */
          }
        }
        if (candidateColRef === undefined) {
          const commaParts = splitUnquotedCommas(trimmedCols);
          if (commaParts[0] !== undefined && commaParts[0] !== "") {
            candidateColRef = commaParts[0];
          }
        }
      }
    }
    if (candidateColRef?.includes(".")) {
      let dotParts = splitUnquotedDots(candidateColRef);
      const wasOuterQuotedCol =
        dotParts.length === 1 &&
        unquoteIdentifier(candidateColRef) !== candidateColRef;
      if (wasOuterQuotedCol) {
        dotParts = splitUnquotedDots(unquoteIdentifier(candidateColRef));
      }
      if (
        dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[0] !== "" &&
        dotParts[1] !== undefined &&
        dotParts[1] !== ""
      ) {
        normalized["table"] = dotParts[0];
        if (wasOuterQuotedCol && typeof normalized["column"] === "string") {
          normalized["column"] = dotParts[1];
        }
      } else if (
        dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[0] !== "" &&
        dotParts[1] !== undefined &&
        dotParts[1] !== "" &&
        dotParts[2] !== undefined &&
        dotParts[2] !== ""
      ) {
        normalized["table"] = `${dotParts[0]}.${dotParts[1]}`;
        if (wasOuterQuotedCol && typeof normalized["column"] === "string") {
          normalized["column"] = dotParts[2];
        }
      }
    }
  }

  if (
    (normalized["column"] === undefined || normalized["column"] === null) &&
    aliasMap !== CONCAT_PARAM_ALIASES &&
    aliasMap !== SENTIMENT_PARAM_ALIASES &&
    typeof normalized["table"] === "string" &&
    normalized["table"].includes(".")
  ) {
    const rawTableStr = normalized["table"].trim();
    let tblDotParts = splitUnquotedDots(rawTableStr).filter((p) => p !== "");
    if (
      tblDotParts.length === 1 &&
      unquoteIdentifier(rawTableStr) !== rawTableStr
    ) {
      tblDotParts = splitUnquotedDots(unquoteIdentifier(rawTableStr)).filter(
        (p) => p !== "",
      );
    }
    if (
      tblDotParts.length === 2 &&
      tblDotParts[0] !== undefined &&
      tblDotParts[1] !== undefined &&
      !["main", "temp"].includes(unquoteIdentifier(tblDotParts[0]).toLowerCase())
    ) {
      normalized["table"] = tblDotParts[0];
      normalized["column"] = tblDotParts[1];
    } else if (
      tblDotParts.length === 3 &&
      tblDotParts[0] !== undefined &&
      tblDotParts[1] !== undefined &&
      tblDotParts[2] !== undefined
    ) {
      normalized["table"] = `${tblDotParts[0]}.${tblDotParts[1]}`;
      normalized["column"] = tblDotParts[2];
    }
  }

  if (
    typeof normalized["schema"] === "string" &&
    typeof normalized["table"] === "string" &&
    normalized["table"].trim() !== ""
  ) {
    const rawSchemaTrimmed = normalized["schema"].trim();
    const rawTableTrimmed = normalized["table"].trim();
    if (rawSchemaTrimmed === "") {
      normalized["table"] = `"".${rawTableTrimmed}`;
    } else {
      const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
      const rawTable = unquoteIdentifier(rawTableTrimmed);
      if (rawSchema.trim() === "") {
        normalized["table"] = `"".${rawTableTrimmed}`;
      } else {
        const parsed = parseTableReference(rawTableTrimmed);
        if (parsed.schema === undefined) {
          const isSimple =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
          normalized["table"] = isSimple
            ? `${rawSchema}.${rawTable}`
            : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
        } else if (
          parsed.schema === "" ||
          parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
        ) {
          normalized["table"] = `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
        }
      }
    }
  }

  if (typeof normalized["conditions"] === "string") {
    const trimmed = normalized["conditions"].trim();
    if (trimmed !== "") {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed) || isRecord(parsed)) {
          normalized["conditions"] = parsed;
        } else {
          normalized["whereClause"] = normalized["conditions"];
          delete normalized["conditions"];
        }
      } catch {
        normalized["whereClause"] = normalized["conditions"];
        delete normalized["conditions"];
      }
    }
  } else if (normalized["whereClause"] !== undefined) {
    if (
      Array.isArray(normalized["whereClause"]) ||
      isRecord(normalized["whereClause"]) ||
      normalized["whereClause"] instanceof Set ||
      normalized["whereClause"] instanceof Map ||
      Object.prototype.toString.call(normalized["whereClause"]) ===
        "[object Set]" ||
      Object.prototype.toString.call(normalized["whereClause"]) ===
        "[object Map]"
    ) {
      normalized["conditions"] = normalized["whereClause"];
      delete normalized["whereClause"];
    } else if (
      typeof normalized["whereClause"] === "string" &&
      normalized["conditions"] === undefined
    ) {
      const trimmedWhere = normalized["whereClause"].trim();
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            normalized["conditions"] = parsed;
            delete normalized["whereClause"];
          }
        } catch {
          // Leave as SQL whereClause
        }
      }
    }
  }

  if (
    normalized["conditions"] instanceof Set ||
    Object.prototype.toString.call(normalized["conditions"]) === "[object Set]"
  ) {
    normalized["conditions"] = Array.from(
      normalized["conditions"] as Iterable<unknown>,
    );
  }
  if (
    normalized["conditions"] instanceof Map ||
    Object.prototype.toString.call(normalized["conditions"]) === "[object Map]"
  ) {
    normalized["conditions"] = Object.fromEntries(
      normalized["conditions"] as Iterable<[unknown, unknown]>,
    );
  }

  if (isRecord(normalized["conditions"])) {
    const cond = normalized["conditions"];
    if (
      ("column" in cond || "field" in cond || "col" in cond) &&
      ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
    ) {
      normalized["conditions"] = [cond];
    } else {
      normalized["conditions"] = Object.entries(cond).map(([column, value]) => {
        const normalizedVal =
          value instanceof Set ||
          Object.prototype.toString.call(value) === "[object Set]"
            ? Array.from(value as Iterable<unknown>)
            : value;
        return {
          column,
          operator:
            normalizedVal === null
              ? "IS"
              : Array.isArray(normalizedVal)
                ? "IN"
                : "=",
          value: normalizedVal,
        };
      });
    }
  }

  if (Array.isArray(normalized["conditions"])) {
    normalized["conditions"] = normalized["conditions"].flatMap(
      (item: unknown) => {
        if (!isRecord(item)) return [item];
        const hasExplicitCondField =
          "column" in item ||
          "field" in item ||
          "col" in item ||
          "operator" in item ||
          "op" in item ||
          "value" in item ||
          "val" in item;
        if (!hasExplicitCondField && Object.keys(item).length > 0) {
          return Object.entries(item).map(([column, value]) => {
            const normalizedVal =
              value instanceof Set ||
              Object.prototype.toString.call(value) === "[object Set]"
                ? Array.from(value as Iterable<unknown>)
                : value;
            return {
              column,
              operator:
                normalizedVal === null
                  ? "IS"
                  : Array.isArray(normalizedVal)
                    ? "IN"
                    : "=",
              value: normalizedVal,
            };
          });
        }
        const copy: Record<string, unknown> = { ...item };
        if (copy["column"] === undefined) {
          copy["column"] = copy["field"] ?? copy["col"];
        }
        if (copy["operator"] === undefined && copy["op"] !== undefined) {
          copy["operator"] = copy["op"];
        }
        if (copy["value"] === undefined && copy["val"] !== undefined) {
          copy["value"] = copy["val"];
        }
        return [copy];
      },
    );
  }

  return normalized;
}

/**
 * Preprocess parameters for regex tools (snake_case, aliases, conditions/whereClause polymorphism).
 */
export function preprocessRegexParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, REGEX_PARAM_ALIASES);
  if (
    isRecord(result) &&
    (result["pattern"] === undefined ||
      result["pattern"] === null ||
      (typeof result["pattern"] === "string" &&
        result["pattern"].trim() === "") ||
      typeof result["pattern"] === "number" ||
      typeof result["pattern"] === "bigint") &&
    typeof result["table"] === "string" &&
    result["column"] !== undefined &&
    result["column"] !== null
  ) {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    if (
      (dotParts.length === 2 || dotParts.length === 3) &&
      dotParts[0] &&
      dotParts[1]
    ) {
      if (
        (typeof result["pattern"] === "number" ||
          typeof result["pattern"] === "bigint") &&
        (result["groupIndex"] === undefined || result["groupIndex"] === null)
      ) {
        result["groupIndex"] = result["pattern"];
      }
      const shiftedPattern = result["column"];
      result["table"] =
        dotParts.length === 2
          ? dotParts[0]
          : `${dotParts[0]}.${dotParts[1]}`;
      result["column"] =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (
        typeof shiftedPattern === "object" &&
        (shiftedPattern instanceof RegExp ||
          Object.prototype.toString.call(shiftedPattern) ===
            "[object RegExp]" ||
          ("source" in shiftedPattern &&
            typeof shiftedPattern.source === "string" &&
            "flags" in shiftedPattern &&
            typeof shiftedPattern.flags === "string"))
      ) {
        result["pattern"] = String(Reflect.get(shiftedPattern, "source"));
        const rxFlags = String(Reflect.get(shiftedPattern, "flags"));
        if (
          rxFlags !== "" &&
          (result["flags"] === undefined ||
            result["flags"] === null ||
            (typeof result["flags"] === "string" &&
              result["flags"].trim() === ""))
        ) {
          result["flags"] = rxFlags;
        }
      } else {
        result["pattern"] = shiftedPattern;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_split.
 */
export function preprocessSplitParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, SPLIT_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    const isQualifiedTableCol =
      (dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        !["main", "temp"].includes(
          unquoteIdentifier(dotParts[0]).toLowerCase(),
        )) ||
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["delimiter"] === undefined || result["delimiter"] === null)
      ) {
        result["delimiter"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_concat.
 */
export function preprocessConcatParams(params: unknown): unknown {
  if (isRecord(params)) {
    const hasCols = [
      "columns",
      "columnNames",
      "column_names",
      "cols",
      "fields",
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
    ].some((k) => params[k] !== undefined && params[k] !== null);
    if (!hasCols) {
      const rawTbl =
        params["table"] ??
        params["tableName"] ??
        params["table_name"] ??
        params["name"];
      const isSetOrArr =
        Array.isArray(rawTbl) ||
        rawTbl instanceof Set ||
        Object.prototype.toString.call(rawTbl) === "[object Set]";
      const isCommaOrJsonListStr =
        typeof rawTbl === "string" &&
        (rawTbl.includes(",") ||
          (rawTbl.trim().startsWith("[") && rawTbl.trim().endsWith("]")));
      if (isSetOrArr || isCommaOrJsonListStr) {
        const clone: Record<string, unknown> = { ...params, columns: rawTbl };
        delete clone["table"];
        delete clone["tableName"];
        delete clone["table_name"];
        delete clone["name"];
        return preprocessTextToolParams(clone, CONCAT_PARAM_ALIASES);
      }
    }
  }
  return preprocessTextToolParams(params, CONCAT_PARAM_ALIASES);
}

/**
 * Preprocess parameters for sqlite_text_replace.
 */
export function preprocessReplaceParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, REPLACE_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    const isQualifiedTableCol =
      (dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        !["main", "temp"].includes(
          unquoteIdentifier(dotParts[0]).toLowerCase(),
        )) ||
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["search"] === undefined || result["search"] === null) &&
        result["replacement"] !== undefined &&
        result["replacement"] !== null
      ) {
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        typeof result["search"] === "string" &&
        (result["replacement"] === undefined || result["replacement"] === null)
      ) {
        result["replacement"] = result["search"];
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_trim.
 */
export function preprocessTrimParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, TRIM_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    if (result["column"] === undefined || result["column"] === null) {
      if (
        dotParts.length === 2 &&
        dotParts[0] &&
        dotParts[1] &&
        !["main", "temp"].includes(unquoteIdentifier(dotParts[0]).toLowerCase())
      ) {
        result["table"] = dotParts[0];
        result["column"] = dotParts[1];
      } else if (
        dotParts.length === 3 &&
        dotParts[0] &&
        dotParts[1] &&
        dotParts[2]
      ) {
        result["table"] = `${dotParts[0]}.${dotParts[1]}`;
        result["column"] = dotParts[2];
      }
    } else if (
      dotParts.length === 3 &&
      dotParts[0] &&
      dotParts[1] &&
      dotParts[2] &&
      typeof result["column"] === "string" &&
      /^['"`]?\s*(?:both|left|right|ltrim|rtrim|trim|start|end|leading|trailing|trim[\s_-]*(?:start|end|left|right)|all|sides)\s*['"`]?$/i.test(
        result["column"].trim(),
      ) &&
      (result["mode"] === undefined ||
        result["mode"] === null ||
        (typeof result["mode"] === "string" && result["mode"].trim() === ""))
    ) {
      result["mode"] = result["column"];
      result["table"] = `${dotParts[0]}.${dotParts[1]}`;
      result["column"] = dotParts[2];
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_case.
 */
export function preprocessCaseParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, CASE_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    const isQualifiedTableCol =
      (dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        !["main", "temp"].includes(
          unquoteIdentifier(dotParts[0]).toLowerCase(),
        )) ||
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["mode"] === undefined ||
          result["mode"] === null ||
          (typeof result["mode"] === "string" && result["mode"].trim() === ""))
      ) {
        result["mode"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_substring.
 */
export function preprocessSubstringParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, SUBSTRING_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    const isQualifiedTableCol =
      (dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        !["main", "temp"].includes(
          unquoteIdentifier(dotParts[0]).toLowerCase(),
        )) ||
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        (typeof result["column"] === "number" ||
          typeof result["column"] === "bigint" ||
          (typeof result["column"] === "string" &&
            result["column"].trim() !== "" &&
            !/^0[xbo]/i.test(result["column"].trim()) &&
            Number.isFinite(Number(result["column"].trim())))) &&
        (result["start"] === undefined || result["start"] === null)
      ) {
        result["start"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_fuzzy_match.
 */
export function preprocessFuzzyParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, FUZZY_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    const isQualifiedTableCol =
      (dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        !["main", "temp"].includes(
          unquoteIdentifier(dotParts[0]).toLowerCase(),
        )) ||
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["search"] === undefined || result["search"] === null)
      ) {
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        dotParts.length === 3 &&
        typeof result["column"] === "string" &&
        (typeof result["search"] === "number" ||
          typeof result["search"] === "bigint") &&
        (result["maxDistance"] === undefined || result["maxDistance"] === null)
      ) {
        result["maxDistance"] = result["search"];
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_phonetic_match.
 */
export function preprocessPhoneticParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, PHONETIC_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    const isQualifiedTableCol =
      (dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        !["main", "temp"].includes(
          unquoteIdentifier(dotParts[0]).toLowerCase(),
        )) ||
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["search"] === undefined || result["search"] === null)
      ) {
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        dotParts.length === 3 &&
        typeof result["column"] === "string" &&
        typeof result["search"] === "string" &&
        /^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i.test(
          result["search"].trim(),
        ) &&
        (result["algorithm"] === undefined || result["algorithm"] === null)
      ) {
        result["algorithm"] = result["search"];
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_normalize.
 */
export function preprocessNormalizeParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, NORMALIZE_PARAM_ALIASES);
  if (
    isRecord(result) &&
    (result["mode"] === undefined ||
      result["mode"] === null ||
      (typeof result["mode"] === "string" && result["mode"].trim() === "") ||
      typeof result["mode"] === "number" ||
      typeof result["mode"] === "bigint") &&
    typeof result["table"] === "string" &&
    typeof result["column"] === "string"
  ) {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    if (
      (dotParts.length === 2 || dotParts.length === 3) &&
      dotParts[0] &&
      dotParts[1]
    ) {
      if (
        (typeof result["mode"] === "number" ||
          typeof result["mode"] === "bigint") &&
        (result["limit"] === undefined || result["limit"] === null)
      ) {
        result["limit"] = result["mode"];
      }
      result["mode"] = result["column"];
      result["table"] =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      result["column"] =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_validate.
 */
export function preprocessValidateParams(params: unknown): unknown {
  const result = preprocessTextToolParams(params, VALIDATE_PARAM_ALIASES);
  if (
    isRecord(result) &&
    (result["pattern"] === undefined ||
      result["pattern"] === null ||
      (typeof result["pattern"] === "string" &&
        result["pattern"].trim() === "") ||
      typeof result["pattern"] === "number" ||
      typeof result["pattern"] === "bigint") &&
    (result["customPattern"] === undefined ||
      result["customPattern"] === null ||
      (typeof result["customPattern"] === "string" &&
        result["customPattern"].trim() === "")) &&
    typeof result["table"] === "string" &&
    result["column"] !== undefined &&
    result["column"] !== null
  ) {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    if (
      (dotParts.length === 2 || dotParts.length === 3) &&
      dotParts[0] &&
      dotParts[1]
    ) {
      if (
        (typeof result["pattern"] === "number" ||
          typeof result["pattern"] === "bigint") &&
        (result["limit"] === undefined || result["limit"] === null)
      ) {
        result["limit"] = result["pattern"];
      }
      const shiftedPattern = result["column"];
      result["table"] =
        dotParts.length === 2
          ? dotParts[0]
          : `${dotParts[0]}.${dotParts[1]}`;
      result["column"] =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (
        typeof shiftedPattern === "object" &&
        (shiftedPattern instanceof RegExp ||
          Object.prototype.toString.call(shiftedPattern) ===
            "[object RegExp]" ||
          ("source" in shiftedPattern &&
            typeof shiftedPattern.source === "string" &&
            "flags" in shiftedPattern &&
            typeof shiftedPattern.flags === "string"))
      ) {
        result["pattern"] = "custom";
        result["customPattern"] = String(
          Reflect.get(shiftedPattern, "source"),
        );
        const rxFlags = String(Reflect.get(shiftedPattern, "flags"));
        if (
          rxFlags !== "" &&
          (result["customFlags"] === undefined ||
            result["customFlags"] === null ||
            (typeof result["customFlags"] === "string" &&
              result["customFlags"].trim() === ""))
        ) {
          result["customFlags"] = rxFlags;
        }
      } else {
        result["pattern"] = shiftedPattern;
      }
    }
  }
  if (
    isRecord(result) &&
    (result["pattern"] === undefined ||
      result["pattern"] === null ||
      (typeof result["pattern"] === "string" &&
        result["pattern"].trim() === "")) &&
    typeof result["customPattern"] === "string" &&
    result["customPattern"] !== ""
  ) {
    result["pattern"] = "custom";
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_sentiment.
 */
export function preprocessSentimentParams(params: unknown): unknown {
  return preprocessTextToolParams(params, SENTIMENT_PARAM_ALIASES);
}

/**
 * Fetch lowercase column names for a resolved table using pragma_table_xinfo.
 */
export async function getTableColumnSet(
  adapter: SqliteAdapter,
  tableCheck: { schema: string; table: string },
): Promise<Set<string>> {
  const lowerTable = tableCheck.table.toLowerCase();
  const isTempSystemTable =
    lowerTable === "sqlite_temp_master" || lowerTable === "sqlite_temp_schema";
  const hasSchema = tableCheck.schema !== "" && !isTempSystemTable;
  const pragmaQuery = hasSchema
    ? "SELECT name FROM pragma_table_xinfo(?, ?)"
    : "SELECT name FROM pragma_table_xinfo(?)";
  const params: unknown[] = hasSchema
    ? [tableCheck.table, tableCheck.schema]
    : [tableCheck.table];
  const cols = new Set<string>();
  try {
    const res = await adapter.executeReadQuery(pragmaQuery, params);
    for (const r of res.rows ?? []) {
      if (typeof r["name"] === "string") {
        cols.add(r["name"].toLowerCase());
      }
    }
  } catch {
    // ignore
  }
  return cols;
}

/**
 * Format a resolved table reference, preserving explicit schema qualification
 * (e.g. main.table when shadowed by temp.table).
 */
export function formatRegexTable(
  rawTableInput: string,
  tableCheck: { schema: string; table: string },
): string {
  const parsedInput = parseTableReference(rawTableInput);
  const hasExplicitSchema =
    parsedInput.schema !== undefined &&
    parsedInput.schema !== "" &&
    (parsedInput.schema.toLowerCase() === tableCheck.schema.toLowerCase() ||
      (parsedInput.table.toLowerCase() === tableCheck.schema.toLowerCase() &&
        parsedInput.schema.toLowerCase() === tableCheck.table.toLowerCase()));
  const lowerTable = tableCheck.table.toLowerCase();
  const isTempSystemTable =
    lowerTable === "sqlite_temp_master" || lowerTable === "sqlite_temp_schema";
  if (
    tableCheck.schema &&
    !isTempSystemTable &&
    ((tableCheck.schema.toLowerCase() !== "main" &&
      tableCheck.schema.toLowerCase() !== "temp") ||
      hasExplicitSchema)
  ) {
    return `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`;
  }
  return quoteSingleIdentifier(tableCheck.table);
}

/**
 * Resolve a possibly table-qualified column reference against a resolved table name,
 * preserving literal dots in column names (including on dotted table names or columns
 * whose literal name starts with tableName + ".").
 */
export function resolveBareColumnName(
  colRef: string,
  resolvedTableName: string,
  existingColumns?: ReadonlySet<string>,
  resolvedSchema?: string,
): string {
  const rawUnquoted = unquoteIdentifier(colRef);
  if (existingColumns?.has(rawUnquoted.toLowerCase()) === true) {
    return rawUnquoted;
  }
  const effectiveSchema =
    resolvedSchema && resolvedSchema !== "" ? resolvedSchema : "main";
  const prefix = `${resolvedTableName.toLowerCase()}.`;
  const schemaTablePrefix = `${effectiveSchema.toLowerCase()}.${resolvedTableName.toLowerCase()}.`;

  if (
    rawUnquoted.toLowerCase().startsWith(prefix) &&
    rawUnquoted.length > prefix.length
  ) {
    return unquoteIdentifier(rawUnquoted.slice(prefix.length));
  }
  if (
    rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) &&
    rawUnquoted.length > schemaTablePrefix.length
  ) {
    return unquoteIdentifier(rawUnquoted.slice(schemaTablePrefix.length));
  }
  const colParsed = parseTableReference(colRef);
  if (colParsed.schema !== undefined && colParsed.schema !== "") {
    if (colParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()) {
      return colParsed.table;
    }
    if (
      resolvedSchema === undefined ||
      colParsed.schema.toLowerCase() === effectiveSchema.toLowerCase()
    ) {
      const innerUnquoted = unquoteIdentifier(colParsed.table);
      if (
        innerUnquoted.toLowerCase().startsWith(prefix) &&
        innerUnquoted.length > prefix.length
      ) {
        return unquoteIdentifier(innerUnquoted.slice(prefix.length));
      }
      const innerParsed = parseTableReference(colParsed.table);
      if (
        innerParsed.schema?.toLowerCase() === resolvedTableName.toLowerCase()
      ) {
        return innerParsed.table;
      }
    }
  }
  return rawUnquoted;
}

async function hasImplicitRowid(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolved: { schema: string; table: string },
  rowidCol: string,
): Promise<boolean> {
  const safeTable = formatRegexTable(rawTableInput, resolved);
  const lower = rowidCol.toLowerCase();
  const safeCol = (ROWID_ALIASES as readonly string[]).includes(lower)
    ? lower
    : quoteSingleIdentifier(rowidCol);
  try {
    await adapter.executeReadQuery(
      `SELECT ${safeCol} FROM ${safeTable} LIMIT 0`,
    );
    return true;
  } catch {
    return false;
  }
}

export async function validateColumnExists(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
): Promise<string> {
  try {
    return await baseValidateColumnExists(adapter, tableName, columnName);
  } catch (err: unknown) {
    const resolved = await validateTableExists(adapter, tableName);
    const bareCol = resolveBareColumnName(
      columnName,
      resolved.table,
      undefined,
      resolved.schema,
    );
    if (
      (ROWID_ALIASES as readonly string[]).includes(bareCol.toLowerCase()) &&
      (await hasImplicitRowid(adapter, tableName, resolved, bareCol))
    ) {
      return bareCol;
    }
    throw err;
  }
}

export async function validateColumnsExist(
  adapter: SqliteAdapter,
  tableName: string,
  columnNames: string[],
): Promise<string[]> {
  try {
    return await baseValidateColumnsExist(adapter, tableName, columnNames);
  } catch (err: unknown) {
    const resolved = await validateTableExists(adapter, tableName);
    const nonRowidCols: string[] = [];
    const nonRowidIndices: number[] = [];
    const finalCols = new Array<string>(columnNames.length).fill("");
    for (let i = 0; i < columnNames.length; i++) {
      const col = columnNames[i] ?? "";
      const bareCol = resolveBareColumnName(
        col,
        resolved.table,
        undefined,
        resolved.schema,
      );
      if (
        (ROWID_ALIASES as readonly string[]).includes(bareCol.toLowerCase()) &&
        (await hasImplicitRowid(adapter, tableName, resolved, bareCol))
      ) {
        finalCols[i] = bareCol;
        continue;
      }
      nonRowidCols.push(col);
      nonRowidIndices.push(i);
    }
    if (nonRowidCols.length === 0) return finalCols;
    if (nonRowidCols.length < columnNames.length) {
      const resolvedNonRowid = await baseValidateColumnsExist(
        adapter,
        tableName,
        nonRowidCols,
      );
      for (let j = 0; j < nonRowidIndices.length; j++) {
        const idx = nonRowidIndices[j];
        if (idx !== undefined) finalCols[idx] = resolvedNonRowid[j] ?? "";
      }
      return finalCols;
    }
    throw err;
  }
}

/**
 * Extract normalized rowid from a result row.
 */
export function extractRowId(
  row: Record<string, unknown>,
  fallbackIndex: number,
): number | string {
  const rawRowid =
    row["__mcp_internal_rowid_99__"] ??
    row["__mcp_rowid__"] ??
    row["__rowid"];
  if (typeof rawRowid === "number") {
    return rawRowid;
  }
  if (typeof rawRowid === "bigint") {
    return rawRowid > BigInt(Number.MAX_SAFE_INTEGER) ||
      rawRowid < BigInt(Number.MIN_SAFE_INTEGER)
      ? rawRowid.toString()
      : Number(rawRowid);
  }
  if (typeof rawRowid === "string") {
    return rawRowid;
  }
  return fallbackIndex;
}

/**
 * Build SELECT SQL with an unshadowed rowid or WITHOUT ROWID primary key fallback.
 */
export async function buildRegexSelectSql(
  adapter: SqliteAdapter,
  tableSql: string,
  tableCheck: { schema: string; table: string },
  selectCols: string,
): Promise<string> {
  const lowerTable = tableCheck.table.toLowerCase();
  const isTempSystemTable =
    lowerTable === "sqlite_temp_master" || lowerTable === "sqlite_temp_schema";
  const pragmaQuery =
    tableCheck.schema && !isTempSystemTable
      ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_xinfo(${quoteSingleIdentifier(tableCheck.table)})`
      : `PRAGMA table_xinfo(${quoteSingleIdentifier(tableCheck.table)})`;

  let tableRows: Record<string, unknown>[];
  try {
    const tableInfo = await adapter.executeReadQuery(pragmaQuery);
    tableRows = (tableInfo.rows ?? []).filter(
      (r) => Number(r["hidden"] ?? 0) !== 1,
    );
  } catch {
    tableRows = [];
  }

  const pkCols = tableRows
    .filter((r) => "pk" in r && Number(r["pk"]) > 0)
    .sort((a, b) => Number(a["pk"]) - Number(b["pk"]));
  const isSingleIntPk =
    pkCols.length === 1 &&
    typeof pkCols[0]?.["type"] === "string" &&
    pkCols[0]["type"].trim().toUpperCase() === "INTEGER";

  const userNonPkCols = new Set<string>();
  let hasUserMcpRowidCol = false;
  for (const r of tableRows) {
    if (typeof r["name"] === "string") {
      if (r["name"].toLowerCase() === "__mcp_rowid__") {
        hasUserMcpRowidCol = true;
      }
      const isIntPk = isSingleIntPk && Number(r["pk"]) === 1;
      if (!isIntPk) {
        userNonPkCols.add(r["name"].toLowerCase());
      }
    }
  }
  const outRowidAlias = hasUserMcpRowidCol
    ? "__mcp_internal_rowid_99__"
    : "__mcp_rowid__";

  const formatPkExpr = (): string => {
    const formatPkCol = (c: Record<string, unknown> | undefined): string => {
      const pkCol = quoteSingleIdentifier(
        typeof c?.["name"] === "string" ? c["name"] : "",
      );
      return `CASE WHEN typeof(${pkCol}) = 'blob' THEN quote(${pkCol}) WHEN typeof(${pkCol}) = 'integer' AND (${pkCol} > 9007199254740991 OR ${pkCol} < -9007199254740991) THEN CAST(${pkCol} AS TEXT) ELSE ${pkCol} END`;
    };
    return pkCols.length === 1
      ? formatPkCol(pkCols[0])
      : `json_array(${pkCols.map((c) => formatPkCol(c)).join(", ")})`;
  };

  let effectiveSelectCols = selectCols;
  if (selectCols.startsWith("*, ") && tableRows.length > 0) {
    const jsonbOk = isJsonbSupported();
    const expandedCols = tableRows
      .filter(
        (r): r is Record<string, unknown> & { name: string } =>
          typeof r["name"] === "string",
      )
      .map((r) => {
        const qCol = quoteSingleIdentifier(r.name);
        return jsonbOk
          ? `CASE WHEN typeof(${qCol}) = 'blob' AND COALESCE(json_valid(${qCol}, 8), 0) = 1 THEN json(${qCol}) WHEN typeof(${qCol}) = 'integer' AND (${qCol} > 9007199254740991 OR ${qCol} < -9007199254740991) THEN CAST(${qCol} AS TEXT) ELSE ${qCol} END AS ${qCol}`
          : `CASE WHEN typeof(${qCol}) = 'integer' AND (${qCol} > 9007199254740991 OR ${qCol} < -9007199254740991) THEN CAST(${qCol} AS TEXT) ELSE ${qCol} END AS ${qCol}`;
      });
    if (expandedCols.length > 0) {
      effectiveSelectCols = `${expandedCols.join(", ")}, ${selectCols.slice(3)}`;
    }
  }

  const unshadowedAlias = ROWID_ALIASES.find(
    (alias) => !userNonPkCols.has(alias),
  );
  if (unshadowedAlias === undefined) {
    if (pkCols.length > 0) {
      return `SELECT ${formatPkExpr()} as ${outRowidAlias}, ${effectiveSelectCols} FROM ${tableSql}`;
    }
    return `SELECT ${effectiveSelectCols} FROM ${tableSql}`;
  }
  const rowidAlias = unshadowedAlias;
  const rowidExpr = `CASE WHEN typeof(${rowidAlias}) = 'integer' AND (${rowidAlias} > 9007199254740991 OR ${rowidAlias} < -9007199254740991) THEN CAST(${rowidAlias} AS TEXT) ELSE ${rowidAlias} END`;

  try {
    await adapter.executeReadQuery(
      `SELECT ${rowidAlias} FROM ${tableSql} LIMIT 1`,
    );
    return `SELECT ${rowidExpr} as ${outRowidAlias}, ${effectiveSelectCols} FROM ${tableSql}`;
  } catch (err: unknown) {
    const isRowidError =
      (err instanceof Error &&
        (err.message.includes(`no such column: ${rowidAlias}`) ||
          err.message.includes(`Column '${rowidAlias}' not found`) ||
          err.message.includes("no such column: rowid") ||
          err.message.includes("Column 'rowid' not found"))) ||
      (isDbMcpError(err) &&
        err.code === "COLUMN_NOT_FOUND" &&
        err.details !== undefined &&
        err.details !== null &&
        "resourceName" in err.details &&
        (err.details["resourceName"] === rowidAlias ||
          err.details["resourceName"] === "rowid"));
    if (!isRowidError) {
      throw err;
    }

    if (pkCols.length > 0) {
      return `SELECT ${formatPkExpr()} as ${outRowidAlias}, ${effectiveSelectCols} FROM ${tableSql}`;
    }
    return `SELECT ${effectiveSelectCols} FROM ${tableSql}`;
  }
}

/**
 * Validate condition columns and build a combined WHERE clause for regex/text tools.
 */
export async function buildRegexWhereClause(
  adapter: SqliteAdapter,
  rawTableInput: string,
  _tableSql: string,
  resolvedTableName: string,
  input: {
    conditions?: WhereCondition[] | undefined;
    whereClause?: string | undefined;
  },
  existingColumns?: ReadonlySet<string>,
): Promise<{ whereSql: string; whereParams: unknown[] }> {
  const clauses: string[] = [];
  const whereParams: unknown[] = [];

  if (input.conditions && input.conditions.length > 0) {
    const nonExprCols = input.conditions
      .filter((c) => !c.isExpression)
      .map((c) => c.column);
    const resolvedColMap = new Map<string, string>();
    if (nonExprCols.length > 0) {
      const resolvedCols = await validateColumnsExist(
        adapter,
        rawTableInput,
        nonExprCols,
      );
      for (let i = 0; i < nonExprCols.length; i++) {
        const rawCol = nonExprCols[i];
        const resCol = resolvedCols[i];
        if (rawCol !== undefined && resCol !== undefined) {
          resolvedColMap.set(rawCol, resCol);
        }
      }
    }

    const preResolvedConditions = input.conditions.map((cond) => {
      if (cond.isExpression !== undefined && cond.isExpression) return cond;
      const resolvedCol = resolvedColMap.get(cond.column);
      if (
        resolvedCol !== undefined &&
        existingColumns?.has(resolvedCol.toLowerCase()) === true
      ) {
        return {
          ...cond,
          column: quoteSingleIdentifier(resolvedCol),
        };
      }
      const rawUnquoted = unquoteIdentifier(cond.column);
      if (existingColumns?.has(rawUnquoted.toLowerCase()) === true) {
        return {
          ...cond,
          column: quoteSingleIdentifier(rawUnquoted),
        };
      }
      return cond;
    });

    const normalizedConditions = normalizeConvenienceConditions(
      preResolvedConditions,
      resolvedTableName,
      resolvedColMap,
    );
    const { sql: condSql, params: condParams } =
      buildWhereClause(normalizedConditions);
    if (condSql !== "") {
      clauses.push(condSql);
      whereParams.push(...condParams);
    }
  }

  const rawWhere = getWhereClause(input);
  if (rawWhere && rawWhere.trim() !== "") {
    const { sql: rawSql } = buildWhereClause(undefined, rawWhere);
    if (rawSql !== "") {
      clauses.push(rawSql);
    }
  }

  const whereSql =
    clauses.length > 1
      ? clauses.map((c) => `(${c})`).join(" AND ")
      : (clauses[0] ?? "");
  return { whereSql, whereParams };
}

/**
 * Truncate a string without splitting a UTF-16 surrogate pair at the boundary.
 */
export function truncateSurrogateSafe(
  str: string,
  maxLen: number,
  suffix = "",
): string {
  if (str.length <= maxLen) return str;
  const lastCode = str.charCodeAt(maxLen - 1);
  const end =
    lastCode >= 0xd800 && lastCode <= 0xdbff ? maxLen - 1 : maxLen;
  return str.slice(0, end) + suffix;
}

export function sanitizeCleanRow(cleanRow: Record<string, unknown>): void {
  for (const k of Object.keys(cleanRow)) {
    const val = cleanRow[k];
    if (typeof val === "number" && Object.is(val, -0)) {
      cleanRow[k] = 0;
    } else if (typeof val === "string" && val.length > 500000) {
      cleanRow[k] = truncateSurrogateSafe(val, 500000);
    } else if (
      val instanceof Uint8Array ||
      (typeof Buffer !== "undefined" && Buffer.isBuffer(val))
    ) {
      cleanRow[k] = `[Blob: ${String(val.length)} bytes]`;
    }
  }
}

export function extractCellStringValues(
  rawRows: Record<string, unknown>[],
  colName: string,
): (string | null)[] {
  return rawRows.map((row) => {
    const colKey =
      Object.keys(row).find(
        (k) =>
          k !== "__mcp_regex_col__" &&
          k.toLowerCase() === colName.toLowerCase(),
      ) ?? colName;
    const rawValue =
      row["__mcp_regex_col__"] !== undefined
        ? row["__mcp_regex_col__"]
        : row[colKey];
    if (rawValue === null || rawValue === undefined) {
      return null;
    }
    if (typeof rawValue === "string") {
      return truncateSurrogateSafe(rawValue, 500000);
    }
    if (rawValue instanceof Uint8Array) {
      const slice =
        rawValue.length > 30000 ? rawValue.subarray(0, 30000) : rawValue;
      return new TextDecoder().decode(slice);
    }
    if (typeof rawValue === "object") {
      try {
        return JSON.stringify(
          rawValue,
          (_: string, v: unknown) =>
            typeof v === "bigint" ? v.toString() : v,
          2,
        );
      } catch {
        return "[unserializable]";
      }
    }
    return typeof rawValue === "number" || typeof rawValue === "boolean"
      ? String(rawValue)
      : typeof rawValue === "bigint"
        ? rawValue.toString()
        : "";
  });
}

/**
 * Sanitizes an FTS5 search query by:
 * 1. Stripping unbalanced double quotes or balancing them.
 * 2. Normalizing whitespace.
 * 3. Removing stray/invalid operators (AND, OR, NOT) that would crash FTS5.
 * 4. Escaping single quotes to prevent SQL injection.
 * Allows balanced double quotes for exact phrase matching.
 */
export function sanitizeFtsQuery(query: string, validColumns?: string[]): string {
  if (!query) return "";

  // 1. Remove null bytes and normalize whitespace
  let clean = query.replaceAll("\x00", " ").replace(/\s+/g, " ").trim();

  // 2. Balance double quotes for exact phrase matching
  clean = clean.replace(/""+/g, " ").replace(/\s+/g, " ").trim();
  const quoteCount = (clean.match(/"/g) ?? []).length;
  if (quoteCount % 2 !== 0) {
    // Unbalanced: either strip all or add one at the end. Stripping is safer for search.
    clean = clean.replace(/"/g, "");
  }

  // Collapse consecutive operators before extracting quoted literals
  clean = clean
    .replace(/\bAND\s+NOT\b/gi, "NOT")
    .replace(/(?:\s+(?:AND|OR|NOT)\b){2,}\s+/gi, " AND ");

  // Temporarily extract balanced double-quoted phrases into safe alphanumeric placeholders
  // so inner special characters, parentheses, colons, commas, and operators are preserved.
  const quotedLiterals: string[] = [];
  clean = clean.replace(
    /(^|[\s(:])?"([^"]+)"(?=[\s)*,:]|$)?/g,
    (
      match: string,
      pre: string | undefined,
      inner: string,
      offset: number,
      fullStr: string,
    ) => {
      const idx = quotedLiterals.length;
      quotedLiterals.push(`"${inner}"`);
      const leading = pre ?? " ";
      const nextChar = fullStr[offset + match.length];
      const trailing = nextChar === ":" ? "" : " ";
      return `${leading}__FTS_QUOTE_${String(idx)}__${trailing}`;
    },
  );
  clean = clean.replace(/\s+/g, " ").trim();

  const restoreQuotes = (str: string, stripOuterQuotes = false): string =>
    str.replace(/__FTS_QUOTE_(\d+)__/g, (_m: string, idxStr: string) => {
      const lit = quotedLiterals[Number(idxStr)] ?? "";
      return stripOuterQuotes ? lit.replace(/"/g, "") : lit;
    });

  // 2.5 Balance parentheses
  let depth = 0;
  let balanced = true;
  for (const char of clean) {
    if (char === "(") depth++;
    else if (char === ")") depth--;
    if (depth < 0) {
      balanced = false;
      break;
    }
  }
  if (depth !== 0) balanced = false;
  if (!balanced) {
    clean = clean.replace(/[()]/g, "").trim();
  }

  // 3-5. Iteratively clean empty parens, dangling/leading colons, invalid asterisks, and stray operators
  clean = clean.replace(/\bAND\s+NOT\b/gi, "NOT");
  let prev = "";
  while (clean !== prev) {
    prev = clean;
    // Strip empty parentheses
    clean = clean.replace(/\(\s*\)/g, " ").trim();

    // Strip dangling colons and leading colons to prevent FTS syntax errors
    clean = clean.replace(/(^|\s):+(?=\s|\)|$)/g, " ").trim();
    clean = clean.replace(/(^|[^a-zA-Z0-9_]):+/g, "$1").trim();
    clean = clean.replace(/:+(?=\s|\)|$)/g, "").trim();

    // Remove invalid asterisks (FTS5 only supports * at the end of a token for prefix search)
    clean = clean.replace(/(^|[\s(])\*+/g, "$1");
    clean = clean.replace(/([():])\*+/g, "$1");
    clean = clean.replace(/\*+/g, "*");
    clean = clean.replace(/\*(?=[^\s)])/g, "");

    // Remove stray or invalid operators at start/end of string or parentheses
    clean = clean.replace(/((?:^|\()\s*)(?:AND|OR|NOT)\b(?=\s|\)|$)/gi, "$1");
    clean = clean.replace(/(?:^|\s|\()(?:AND|OR|NOT)\b(\s*(?:\)|$))/gi, "$1");
    // Replace 2 or more consecutive operators with a single AND
    clean = clean.replace(/(?:\s+(?:AND|OR|NOT)\b){2,}\s+/gi, " AND ");
    clean = clean.replace(/\s+/g, " ").trim();
  }

  // 6. Prevent invalid column filters (e.g. http://... or badcol:(...))
  if (validColumns && validColumns.length > 0) {
    const colGroupRegex = /(^|\s|AND |OR |NOT |\()([^\s(),:]+):(?=\()/gi;
    clean = clean.replace(colGroupRegex, (_match: string, prefix: string, col: string) => {
      const candidateCol = restoreQuotes(col, true);
      const matchedCol = validColumns.find(
        (vc) => vc.toLowerCase() === candidateCol.toLowerCase(),
      );
      if (!matchedCol) {
        const qIdx = quotedLiterals.length;
        quotedLiterals.push(`"${candidateCol.replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__ AND `;
      }
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedCol)) {
        return `${prefix}${matchedCol}:`;
      }
      const qIdx = quotedLiterals.length;
      quotedLiterals.push(`"${matchedCol.replace(/"/g, '""')}"`);
      return `${prefix}__FTS_QUOTE_${String(qIdx)}__:`;
    });
    const colFilterRegex = /(^|\s|AND |OR |NOT |\()([^\s(),:]+):([^\s(),]+)/gi;
    clean = clean.replace(colFilterRegex, (_match: string, prefix: string, col: string, val: string) => {
      const candidateCol = restoreQuotes(col, true);
      const matchedCol = validColumns.find(
        (vc) => vc.toLowerCase() === candidateCol.toLowerCase(),
      );
      if (!matchedCol) {
        // Not a valid column, so it's not a column filter. Escape the colon by wrapping the whole thing in quotes
        const qIdx = quotedLiterals.length;
        const fullLiteral = `${candidateCol}:${restoreQuotes(val, true)}`;
        quotedLiterals.push(`"${fullLiteral.replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__`;
      }
      let safeVal = val;
      if (val.includes(":")) {
        const vIdx = quotedLiterals.length;
        quotedLiterals.push(`"${restoreQuotes(val, true).replace(/"/g, '""')}"`);
        safeVal = `__FTS_QUOTE_${String(vIdx)}__`;
      }
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedCol)) {
        return `${prefix}${matchedCol}:${safeVal}`;
      }
      const qIdx = quotedLiterals.length;
      quotedLiterals.push(`"${matchedCol.replace(/"/g, '""')}"`);
      return `${prefix}__FTS_QUOTE_${String(qIdx)}__:${safeVal}`;
    });
  } else {
    clean = clean.replace(
      /(^|\s|AND |OR |NOT |\()([^\s(),:]+):(?=\()/gi,
      (match: string, prefix: string, col: string) => {
        if (!/^__FTS_QUOTE_\d+__$/.test(col) && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col)) {
          return match;
        }
        const qIdx = quotedLiterals.length;
        quotedLiterals.push(`"${restoreQuotes(col, true).replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__ AND `;
      },
    );
    clean = clean.replace(
      /(^|\s|AND |OR |NOT |\()([^\s(),:]+):([^\s(),]+)/gi,
      (match: string, prefix: string, col: string, val: string) => {
        if (
          !/^__FTS_QUOTE_\d+__$/.test(col) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col) &&
          !val.includes(":")
        ) {
          return match;
        }
        const qIdx = quotedLiterals.length;
        const fullLiteral = `${restoreQuotes(col, true)}:${restoreQuotes(val, true)}`;
        quotedLiterals.push(`"${fullLiteral.replace(/"/g, '""')}"`);
        return `${prefix}__FTS_QUOTE_${String(qIdx)}__`;
      },
    );
  }

  // 7. Prevent FTS5 syntax errors from bare commas.
  // A comma is only valid syntax when used as the distance parameter in NEAR(..., N).
  clean = clean.replace(/,(?!\s*\d+\s*\))/g, " ");

  // 7.5. Ensure parenthesized groups have explicit boolean operators when adjacent to terms/groups.
  // In FTS5's grammar, parenthesized expressions `( ... )` are `expr` (not `phrase`), so adjacent
  // tokens before `(` or after `)` without an explicit operator cause FTS5 syntax errors.
  clean = clean.replace(
    /\)\s*(?![)\s]|(?:AND|OR|NOT)\b(?=\s|\(|$)|$)/g,
    ") AND ",
  );
  clean = clean.replace(
    /(^|[\s(:])([^\s(:]+)\s*(?=\()/g,
    (_match: string, prefix: string, token: string) => {
      if (/^(?:AND|OR|NOT)$/.test(token)) {
        return `${prefix}${token} `;
      }
      if (token === "NEAR") {
        return `${prefix}NEAR`;
      }
      return `${prefix}${token} AND `;
    },
  );

  // 8. Wrap words containing special chars in double quotes if not already quoted.
  // This prevents FTS5 syntax errors (e.g. from dangling single quotes).
  // Also wrap reserved operators (AND/OR/NOT) if used as search terms (e.g. title:AND or AND*)
  clean = clean.replace(
    /(^|[\s(:])(?!")([^\s":(),]+?)(?!")(\*?)(?=[\s),]|$)/g,
    (match: string, prefix: string, word: string, ast: string) => {
      if (/^__FTS_QUOTE_\d+__$/.test(word)) {
        return match;
      }
      const isOperator = /^(AND|OR|NOT)$/i.test(word);

      // If it's a bare operator (not a column filter, no asterisk), leave it as an operator
      if (isOperator && prefix !== ":" && ast === "") {
        return match;
      }

      // Wrap if it contains non-alphanumerics (excluding FTS syntax chars like (),) OR if it's an operator used as a search term
      if (/[^a-zA-Z0-9_(),]/.test(word) || isOperator) {
        return `${prefix}"${word}"${ast}`;
      }

      return match;
    },
  );

  // 9. Restore double-quoted literals and normalize spacing around parens/asterisks
  clean = restoreQuotes(clean, false);
  clean = clean.replace(/"\s+\*/g, '"*');
  clean = clean.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");

  return clean.replace(/\s+/g, " ").trim();
}

export function buildAttachedCandidateTable(
  schemaCandidate: string,
  tableCandidate: string,
): string {
  const sTrimmed = schemaCandidate.trim();
  const tTrimmed = tableCandidate.trim();
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sTrimmed) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tTrimmed);
  return isSimple
    ? `${sTrimmed}.${tTrimmed}`
    : `${quoteSingleIdentifier(sTrimmed)}.${quoteSingleIdentifier(tTrimmed)}`;
}

export interface ShiftedSearchFallback {
  candidate: string;
  field:
    | "maxDistance"
    | "tokenize"
    | "limit"
    | "includeRowData"
    | "algorithm";
  secondNumber?: number | undefined;
  thirdNumber?: number | undefined;
}

function isPrimitiveSearchCandidate(
  v: unknown,
): v is string | number | bigint | boolean {
  return (
    typeof v === "string" ||
    typeof v === "number" ||
    typeof v === "bigint" ||
    typeof v === "boolean"
  );
}

export function extractShiftedSearchFallback(
  params: unknown,
  toolKind: "fuzzy" | "phonetic",
): ShiftedSearchFallback | undefined {
  if (!isRecord(params)) return undefined;
  const hasWhere =
    params["conditions"] !== undefined ||
    params["whereClause"] !== undefined ||
    params["where"] !== undefined ||
    params["filter"] !== undefined ||
    params["condition"] !== undefined;
  if (hasWhere) return undefined;
  const keys = Object.keys(params);
  const parseNumOpt = (v: unknown): number | undefined => {
    if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
    if (typeof v === "bigint") return Number(v);
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v.trim());
      return Number.isFinite(n) ? n : undefined;
    }
    return undefined;
  };
  if (toolKind === "fuzzy") {
    const rawDist = params["maxDistance"];
    const rawTok = params["tokenize"];
    const distIdx = keys.indexOf("maxDistance");
    const tokIdx = keys.indexOf("tokenize");
    if (
      isPrimitiveSearchCandidate(rawTok) &&
      params["limit"] === undefined &&
      params["offset"] === undefined &&
      (distIdx === -1 || (tokIdx !== -1 && tokIdx < distIdx))
    ) {
      return {
        candidate: String(rawTok),
        field: "tokenize",
      };
    }
    if (isPrimitiveSearchCandidate(rawDist)) {
      const parsedLim = parseNumOpt(params["limit"]);
      const parsedOff = parseNumOpt(params["offset"]);
      return {
        candidate: String(rawDist),
        field: "maxDistance",
        ...(parsedLim !== undefined ? { secondNumber: parsedLim } : {}),
        ...(parsedOff !== undefined ? { thirdNumber: parsedOff } : {}),
      };
    }
  } else {
    const rawLim = params["limit"];
    const rawInc = params["includeRowData"];
    const rawAlgo =
      params["algorithm"] ??
      params["algo"] ??
      params["method"] ??
      params["phoneticAlgorithm"] ??
      params["type"] ??
      params["mode"];
    const limIdx = keys.indexOf("limit");
    const incIdx = keys.indexOf("includeRowData");
    const algoIdx = keys.findIndex((k) =>
      [
        "algorithm",
        "algo",
        "method",
        "phoneticAlgorithm",
        "type",
        "mode",
      ].includes(k),
    );
    const candidates: {
      idx: number;
      fb: ShiftedSearchFallback;
    }[] = [];
    if (limIdx !== -1 && isPrimitiveSearchCandidate(rawLim)) {
      const parsedOff = parseNumOpt(params["offset"]);
      candidates.push({
        idx: limIdx,
        fb: {
          candidate: String(rawLim),
          field: "limit",
          ...(parsedOff !== undefined && parsedOff >= 1
            ? { secondNumber: parsedOff }
            : {}),
        },
      });
    }
    if (
      incIdx !== -1 &&
      isPrimitiveSearchCandidate(rawInc) &&
      params["offset"] === undefined
    ) {
      candidates.push({
        idx: incIdx,
        fb: {
          candidate: String(rawInc),
          field: "includeRowData",
        },
      });
    }
    if (algoIdx !== -1 && typeof rawAlgo === "string") {
      const cleanedAlgo = rawAlgo
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase();
      if (
        VALID_PHONETIC_ALGORITHMS.includes(
          cleanedAlgo as (typeof VALID_PHONETIC_ALGORITHMS)[number],
        )
      ) {
        candidates.push({
          idx: algoIdx,
          fb: {
            candidate: rawAlgo,
            field: "algorithm",
          },
        });
      }
    }
    candidates.sort((a, b) => a.idx - b.idx);
    return candidates[0]?.fb;
  }
  return undefined;
}

export async function resolveSearchTableExists(
  adapter: SqliteAdapter,
  input: {
    table: string;
    column: string;
    search: string;
    maxDistance?: number | undefined;
    tokenize?: boolean | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
    includeRowData?: boolean | undefined;
    algorithm?: string | undefined;
    conditions?: unknown;
    whereClause?: string | undefined;
  },
  shiftedFallback?: ShiftedSearchFallback,
): Promise<{ schema: string; table: string }> {
  const applyShiftedFourArg = (resolvedTable: string): void => {
    input.table = resolvedTable;
    input.column = input.search;
    if (input.whereClause !== undefined && input.conditions === undefined) {
      input.search = input.whereClause;
      delete input.whereClause;
      if (
        input.algorithm !== undefined &&
        !VALID_PHONETIC_ALGORITHMS.includes(
          input.algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
        )
      ) {
        input.algorithm = "soundex";
      }
      return;
    }
    if (shiftedFallback !== undefined) {
      input.search = shiftedFallback.candidate;
      if (shiftedFallback.field === "maxDistance") {
        input.maxDistance = shiftedFallback.secondNumber ?? 3;
        input.limit = shiftedFallback.thirdNumber ?? 10;
        delete input.offset;
      } else if (shiftedFallback.field === "tokenize") {
        input.tokenize = true;
      } else if (shiftedFallback.field === "limit") {
        input.limit = shiftedFallback.secondNumber ?? 100;
        delete input.offset;
      } else if (shiftedFallback.field === "includeRowData") {
        input.includeRowData = false;
      } else {
        input.algorithm = "soundex";
      }
      if (
        input.algorithm !== undefined &&
        !VALID_PHONETIC_ALGORITHMS.includes(
          input.algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
        )
      ) {
        input.algorithm = "soundex";
      }
    }
  };
  const canShiftFourArg =
    (input.whereClause !== undefined && input.conditions === undefined) ||
    shiftedFallback !== undefined;

  try {
    const tableCheck = await validateTableExists(adapter, input.table);
    if (
      parseTableReference(input.table).schema === undefined &&
      canShiftFourArg
    ) {
      const existingCols = await getTableColumnSet(adapter, tableCheck);
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      if (!existingCols.has(cleanColSchema.toLowerCase())) {
        try {
          const dbListCol = await adapter.executeReadQuery(
            "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
            [cleanColSchema],
          );
          if ((dbListCol.rows ?? []).length > 0) {
            const swappedTable = buildAttachedCandidateTable(
              cleanColSchema,
              input.table,
            );
            const swappedCheck = await validateTableExists(
              adapter,
              swappedTable,
            );
            applyShiftedFourArg(swappedTable);
            return swappedCheck;
          }
        } catch {
          // Keep original tableCheck
        }
      }
    }
    return tableCheck;
  } catch (err: unknown) {
    const parsedTbl = parseTableReference(input.table);
    if (parsedTbl.schema === undefined) {
      if (input.column.includes(".")) {
        try {
          const parsedCol = parseTableReference(input.column);
          if (parsedCol.schema !== undefined && parsedCol.table !== "") {
            const candidateTable = buildAttachedCandidateTable(
              input.table,
              parsedCol.schema,
            );
            const tableCheck = await validateTableExists(
              adapter,
              candidateTable,
            );
            input.table = candidateTable;
            input.column = parsedCol.table;
            return tableCheck;
          }
        } catch {
          // Fall through
        }
      }
      if (canShiftFourArg) {
        const parsedCol = input.column.includes(".")
          ? parseTableReference(input.column)
          : undefined;
        const effectiveCol =
          parsedCol?.schema !== undefined &&
          parsedCol.table !== "" &&
          parsedCol.schema.toLowerCase() ===
            unquoteIdentifier(input.table.trim()).toLowerCase()
            ? parsedCol.table
            : input.column;
        try {
          const candidateTable = buildAttachedCandidateTable(
            input.table,
            effectiveCol,
          );
          const tableCheck = await validateTableExists(adapter, candidateTable);
          const resolvedRef = tableCheck.table.includes(".")
            ? tableCheck.schema !== "" &&
              !["main", "temp"].includes(tableCheck.schema.toLowerCase())
              ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
              : quoteSingleIdentifier(tableCheck.table)
            : candidateTable;
          applyShiftedFourArg(resolvedRef);
          return tableCheck;
        } catch {
          try {
            const cleanColSchema = unquoteIdentifier(effectiveCol.trim());
            const dbListCol = await adapter.executeReadQuery(
              "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
              [cleanColSchema],
            );
            if ((dbListCol.rows ?? []).length > 0) {
              const swappedTable = buildAttachedCandidateTable(
                cleanColSchema,
                input.table,
              );
              const tableCheck = await validateTableExists(
                adapter,
                swappedTable,
              );
              applyShiftedFourArg(swappedTable);
              return tableCheck;
            }
          } catch {
            // Fall through
          }
        }
      }
    } else if (parsedTbl.schema !== "") {
      try {
        const dbList = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [parsedTbl.table],
        );
        if ((dbList.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(
            parsedTbl.table,
            parsedTbl.schema,
          );
          const tableCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          return tableCheck;
        }
      } catch {
        // Fall through
      }
      try {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        const dbListCol = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanColSchema],
        );
        if ((dbListCol.rows ?? []).length > 0) {
          const candidateTable = buildAttachedCandidateTable(
            cleanColSchema,
            parsedTbl.schema,
          );
          const tableCheck = await validateTableExists(adapter, candidateTable);
          input.table = candidateTable;
          input.column = parsedTbl.table;
          return tableCheck;
        }
      } catch {
        // Fall through
      }
    }
    throw err;
  }
}

export async function resolvePhoneticAlgorithm(
  adapter: SqliteAdapter,
  input: {
    table: string;
    column: string;
    search: string;
    algorithm: string;
  },
): Promise<string> {
  const algorithm = input.algorithm
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim()
    .toLowerCase();
  if (
    !VALID_PHONETIC_ALGORITHMS.includes(
      algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
    ) &&
    parseTableReference(input.table).schema === undefined
  ) {
    const parsedCol = input.column.includes(".")
      ? parseTableReference(input.column)
      : undefined;
    const effectiveCol =
      parsedCol?.schema !== undefined &&
      parsedCol.table !== "" &&
      parsedCol.schema.toLowerCase() ===
        unquoteIdentifier(input.table.trim()).toLowerCase()
        ? parsedCol.table
        : input.column;
    try {
      const candidateTable = buildAttachedCandidateTable(
        input.table,
        effectiveCol,
      );
      const tableCheck = await validateTableExists(adapter, candidateTable);
      input.table = tableCheck.table.includes(".")
        ? tableCheck.schema !== "" &&
          !["main", "temp"].includes(tableCheck.schema.toLowerCase())
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table)
        : candidateTable;
      input.column = input.search;
      input.search = input.algorithm;
      input.algorithm = "soundex";
      return "soundex";
    } catch {
      try {
        const cleanColSchema = unquoteIdentifier(effectiveCol.trim());
        const dbListCol = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanColSchema],
        );
        if ((dbListCol.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(
            cleanColSchema,
            input.table,
          );
          await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          input.column = input.search;
          input.search = input.algorithm;
          input.algorithm = "soundex";
          return "soundex";
        }
      } catch {
        // Keep original algorithm so ValidationError is thrown
      }
    }
  }
  return algorithm;
}

export async function resolveTextValidateTableExists(
  adapter: SqliteAdapter,
  input: {
    table: string;
    column: string;
    pattern?: string | undefined;
    flags?: string | undefined;
    delimiter?: string | undefined;
    whereClause?: string | undefined;
    trim?: boolean | undefined;
    limit?: number | undefined;
  },
): Promise<{ schema: string; table: string }> {
  try {
    return await validateTableExists(adapter, input.table);
  } catch (err: unknown) {
    let parsedTbl = parseTableReference(input.table);
    if (
      parsedTbl.schema === undefined &&
      input.table.includes(".") &&
      unquoteIdentifier(input.table.trim()) !== input.table.trim()
    ) {
      parsedTbl = parseTableReference(unquoteIdentifier(input.table.trim()));
    }
    if (parsedTbl.schema === undefined && input.column.includes(".")) {
      try {
        let parsedCol = parseTableReference(input.column);
        if (
          parsedCol.schema === undefined &&
          unquoteIdentifier(input.column.trim()) !== input.column.trim()
        ) {
          parsedCol = parseTableReference(
            unquoteIdentifier(input.column.trim()),
          );
        }
        if (parsedCol.schema !== undefined && parsedCol.table !== "") {
          const candidateTable = buildAttachedCandidateTable(
            input.table,
            parsedCol.schema,
          );
          const tableCheck = await validateTableExists(adapter, candidateTable);
          input.table = candidateTable;
          input.column = parsedCol.table;
          return tableCheck;
        }
      } catch {
        // Fall through
      }
    } else if (
      parsedTbl.schema === undefined &&
      typeof input.pattern === "string" &&
      input.flags !== undefined
    ) {
      try {
        const candidateTable = buildAttachedCandidateTable(
          input.table,
          input.column,
        );
        const tableCheck = await validateTableExists(adapter, candidateTable);
        await validateColumnExists(adapter, candidateTable, input.pattern);
        const shiftedPattern = input.flags;
        input.table = candidateTable;
        input.column = input.pattern;
        input.pattern = shiftedPattern;
        delete input.flags;
        return tableCheck;
      } catch {
        // Fall through
      }
    } else if (
      parsedTbl.schema === undefined &&
      typeof input.delimiter === "string"
    ) {
      try {
        const candidateTable = buildAttachedCandidateTable(
          input.table,
          input.column,
        );
        const tableCheck = await validateTableExists(adapter, candidateTable);
        await validateColumnExists(adapter, candidateTable, input.delimiter);
        const shiftedCol = input.delimiter;
        if (typeof input.whereClause === "string") {
          input.delimiter = input.whereClause;
          delete input.whereClause;
        } else if (input.trim === true) {
          input.delimiter = "true";
          input.trim = false;
        } else if (input.limit !== undefined && input.limit !== 100) {
          input.delimiter = String(input.limit);
          input.limit = 100;
        }
        input.table = candidateTable;
        input.column = shiftedCol;
        return tableCheck;
      } catch {
        // Fall through
      }
    } else if (parsedTbl.schema !== undefined && parsedTbl.schema !== "") {
      try {
        const dbList = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [parsedTbl.table],
        );
        if ((dbList.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(
            parsedTbl.table,
            parsedTbl.schema,
          );
          const tableCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          return tableCheck;
        }
      } catch {
        // Fall through
      }
      try {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        const dbListCol = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanColSchema],
        );
        if ((dbListCol.rows ?? []).length > 0) {
          const candidateTable = buildAttachedCandidateTable(
            cleanColSchema,
            parsedTbl.schema,
          );
          const tableCheck = await validateTableExists(adapter, candidateTable);
          input.table = candidateTable;
          input.column = parsedTbl.table;
          return tableCheck;
        }
      } catch {
        // Fall through
      }
      if (typeof input.pattern === "string" && input.flags === undefined) {
        const cleanedFlags = input.pattern
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim();
        if (
          /^[gimsuy]+$/.test(cleanedFlags) ||
          ("includeRowData" in input && cleanedFlags !== "")
        ) {
          try {
            const tableCheck = await validateTableExists(
              adapter,
              parsedTbl.schema,
            );
            await validateColumnExists(
              adapter,
              parsedTbl.schema,
              parsedTbl.table,
            );
            input.flags = cleanedFlags;
            input.pattern = input.column;
            input.table = parsedTbl.schema;
            input.column = parsedTbl.table;
            return tableCheck;
          } catch {
            // Fall through
          }
        }
      }
    }
    throw err;
  }
}
