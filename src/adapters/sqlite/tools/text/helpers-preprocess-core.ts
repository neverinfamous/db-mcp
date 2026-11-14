/**
 * Text Tool Preprocessing Core
 *
 * Valid enum constants, parameter alias maps, and shared parameter normalization
 * for SQLite text tools.
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeParams } from "../../../../codemode/normalization/index.js";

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

export const REGEX_PARAM_ALIASES: Record<string, string> = {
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
export const SPLIT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  delim: "delimiter", sep: "delimiter", separator: "delimiter", splitBy: "delimiter",
  maxParts: "maxSplits", trimParts: "trim",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const CONCAT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnNames: "columns", cols: "columns", fields: "columns",
  column: "columns", columnName: "columns", col: "columns", field: "columns",
  sep: "separator", delim: "separator", delimiter: "separator",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const REPLACE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  searchPattern: "search", find: "search", from: "search", oldText: "search",
  replaceWith: "replacement", replace: "replacement", with: "replacement", newText: "replacement", to: "replacement", value: "replacement",
  version: "expectedVersion",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const TRIM_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  side: "mode", direction: "mode", trimMode: "mode", type: "mode",
  chars: "characters", char: "characters", trimChars: "characters",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const CASE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  caseMode: "mode", case: "mode", type: "mode", operation: "mode", action: "mode", format: "mode", to: "mode", direction: "mode",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const SUBSTRING_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  startIndex: "start", startPos: "start", position: "start", pos: "start", from: "start", index: "start",
  len: "length", count: "length", size: "length", numChars: "length",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const FUZZY_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  query: "search", searchTerm: "search", term: "search", pattern: "search", text: "search", value: "search",
  distance: "maxDistance", maxDist: "maxDistance", editDistance: "maxDistance", threshold: "maxDistance",
  tokenized: "tokenize", splitWords: "tokenize",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const PHONETIC_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  query: "search", searchTerm: "search", term: "search", pattern: "search", text: "search", value: "search",
  algo: "algorithm", method: "algorithm", phoneticAlgorithm: "algorithm", type: "algorithm", mode: "algorithm",
  includeRow: "includeRowData", returnRowData: "includeRowData", fullRow: "includeRowData",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const NORMALIZE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  form: "mode", normalization: "mode", type: "mode", operation: "mode", action: "mode", format: "mode",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const VALIDATE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  type: "pattern", validationType: "pattern", format: "pattern", mode: "pattern", rule: "pattern", validator: "pattern",
  regex: "customPattern", regexp: "customPattern", customRegex: "customPattern", expr: "customPattern", expression: "customPattern",
  flags: "customFlags", regexFlags: "customFlags",
  maxInvalidRows: "maxInvalid", maxErrors: "maxInvalid",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const SENTIMENT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  words: "returnWords", includeWords: "returnWords", matchedWords: "returnWords",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};

const EMPTY_STRING_FALLBACK_CANONICALS = new Set([
  "table", "column", "columns", "search", "pattern", "mode", "algorithm",
  "customPattern", "schema", "maxDistance", "maxSplits", "tokenize",
  "includeRowData", "limit", "offset", "customFlags", "maxInvalid",
]);

function splitUnquotedByChar(input: string, sep: "." | ","): string[] {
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
    } else if (ch === sep) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

export function splitUnquotedDots(ref: string): string[] {
  return splitUnquotedByChar(ref, ".");
}

export function splitUnquotedCommas(input: string): string[] {
  return splitUnquotedByChar(input, ",");
}

function isSetInstance(val: unknown): val is Iterable<unknown> {
  return val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";
}

function unwrapSingleStringEntry(
  normalized: Record<string, unknown>,
  key: string,
  aliasKeyToDelete?: string,
): void {
  const raw = normalized[key];
  if (raw === undefined) return;
  const arr = isSetInstance(raw) ? Array.from(raw) : Array.isArray(raw) ? raw : undefined;
  if (arr?.length === 1 && (typeof arr[0] === "string" || arr[0] instanceof RegExp || Object.prototype.toString.call(arr[0]) === "[object RegExp]")) {
    normalized[key] = arr[0];
  }
  if (
    aliasKeyToDelete !== undefined &&
    typeof normalized[key] === "string" &&
    normalized[aliasKeyToDelete] !== undefined &&
    typeof normalized[aliasKeyToDelete] !== "string"
  ) {
    Reflect.deleteProperty(normalized, aliasKeyToDelete);
  }
}

function expandConditionEntries(record: Record<string, unknown>): Record<string, unknown>[] {
  return Object.entries(record).map(([column, value]) => {
    const normalizedVal = isSetInstance(value) ? Array.from(value) : value;
    return {
      column,
      operator: normalizedVal === null ? "IS" : Array.isArray(normalizedVal) ? "IN" : "=",
      value: normalizedVal,
    };
  });
}

export function unwrapTextTupleOrMapParams(
  params: unknown,
  methodName: string,
): unknown {
  const isMapVal = (v: unknown): v is Map<unknown, unknown> =>
    v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";
  if (isMapVal(params)) return Object.fromEntries(params.entries());
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetInstance(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params)) {
    const tblKey = ["table", "tableName", "table_name", "ftsTable", "fts_table", "tbl", ...(methodName === "sentiment" ? ["text"] : [])].find((k) => k in params);
    if (tblKey !== undefined) {
      const tblVal = params[tblKey];
      const rest = Object.fromEntries(Object.entries(params).filter(([k]) => k !== tblKey));
      const hasRest = Object.keys(rest).length > 0;
      const arr = Array.isArray(tblVal) ? tblVal : isSetInstance(tblVal) ? Array.from(tblVal) : undefined;
      if (arr !== undefined && (arr.length > 1 || (!hasRest && tblKey !== "text"))) {
        tupleArr = arr;
        if (hasRest) extraProps = rest;
      } else if (isMapVal(tblVal)) {
        const mapObj = Object.fromEntries(tblVal.entries()) as Record<string, unknown>;
        return hasRest ? { ...mapObj, ...rest } : mapObj;
      }
    }
  }
  if (tupleArr === undefined) return params;
  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;
  if (tupleArr.length === 0) return mergeExtra({});
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapVal(single)) return mergeExtra(Object.fromEntries(single.entries()));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapTextTupleOrMapParams(single, methodName));
    }
    if (isRecord(single)) return mergeExtra(single);
    return mergeExtra(
      methodName === "sentiment" ? { text: single } : methodName === "ftsCreate" ? { tableName: single } : { table: single },
    );
  }
  return mergeExtra(
    normalizeParams(
      methodName,
      extraProps !== undefined && !isRecord(tupleArr[tupleArr.length - 1])
        ? [...tupleArr, extraProps]
        : tupleArr,
      "text",
    ),
  );
}

export function preprocessTextToolParams(
  params: unknown,
  aliasMap: Record<string, string>,
): unknown {
  if (
    params !== null &&
    (params instanceof Map ||
      Object.prototype.toString.call(params) === "[object Map]")
  ) {
    params = Object.fromEntries(params as Iterable<[unknown, unknown]>);
  }
  if (!isRecord(params)) return params;
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    normalized[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
  }
  const effectiveAliases: Record<string, string> = {
    database: "schema", db: "schema", alias: "schema",
    ...(aliasMap !== CONCAT_PARAM_ALIASES
      ? { columns: "column", columnNames: "column", cols: "column", fields: "column" }
      : {}),
    ...aliasMap,
  };
  for (const [alias, canonical] of Object.entries(effectiveAliases)) {
    const cur = normalized[canonical];
    const isReplaceSearch = canonical === "search" && aliasMap === REPLACE_PARAM_ALIASES;
    const isCurEmpty =
      cur === undefined ||
      (cur === null && normalized[alias] !== null) ||
      (Array.isArray(cur) && cur.length === 0 && canonical === "columns") ||
      (typeof cur === "string" &&
        (isReplaceSearch ? cur.length === 0 : cur.trim() === "") &&
        EMPTY_STRING_FALLBACK_CANONICALS.has(canonical));
    const aliasVal = normalized[alias];
    const isAliasEmptyStr =
      typeof aliasVal === "string" &&
      (canonical === "replacement" || canonical === "separator" || canonical === "characters"
        ? false
        : canonical === "delimiter" || isReplaceSearch
          ? aliasVal.length === 0
          : aliasVal.trim() === "");
    if (isCurEmpty && aliasVal !== undefined && aliasVal !== null && !isAliasEmptyStr) {
      normalized[canonical] = aliasVal;
    }
  }

  unwrapSingleStringEntry(normalized, "table", "tableName");
  if (aliasMap !== CONCAT_PARAM_ALIASES) {
    unwrapSingleStringEntry(normalized, "column", "columnName");
  }
  for (const k of ["schema", "mode", "algorithm", "pattern", "customPattern", "customFlags", "flags", "search", "text"]) {
    unwrapSingleStringEntry(normalized, k);
  }

  for (const regexKey of ["pattern", "customPattern"] as const) {
    const rawRegex = normalized[regexKey];
    if (
      rawRegex !== null &&
      typeof rawRegex === "object" &&
      (rawRegex instanceof RegExp ||
        Object.prototype.toString.call(rawRegex) === "[object RegExp]" ||
        ("source" in rawRegex && typeof rawRegex.source === "string" && "flags" in rawRegex && typeof rawRegex.flags === "string"))
    ) {
      const source = String(Reflect.get(rawRegex, "source"));
      const rxFlags = String(Reflect.get(rawRegex, "flags"));
      const isEmptyFlagField = (k: string): boolean =>
        normalized[k] === undefined || normalized[k] === null || (typeof normalized[k] === "string" && normalized[k].trim() === "");
      if (regexKey === "pattern" && aliasMap["flags"] === "customFlags") {
        if (isEmptyFlagField("customPattern")) normalized["customPattern"] = source;
        normalized["pattern"] = "custom";
        if (rxFlags !== "" && isEmptyFlagField("customFlags")) normalized["customFlags"] = rxFlags;
      } else {
        normalized[regexKey] = source;
        const flagsKey = regexKey === "customPattern" ? "customFlags" : "flags";
        if (rxFlags !== "" && isEmptyFlagField(flagsKey)) normalized[flagsKey] = rxFlags;
      }
    }
  }

  if ((normalized["table"] === undefined || normalized["table"] === null) && aliasMap !== SENTIMENT_PARAM_ALIASES) {
    let candidateColRef: string | undefined;
    if (typeof normalized["column"] === "string" && normalized["column"].trim() !== "") {
      candidateColRef = normalized["column"].trim();
    } else if (normalized["columns"] !== undefined) {
      const rawCols = normalized["columns"];
      if (Array.isArray(rawCols) && typeof rawCols[0] === "string") {
        candidateColRef = rawCols[0].trim();
      } else if (isSetInstance(rawCols)) {
        const arr = Array.from(rawCols);
        if (typeof arr[0] === "string") candidateColRef = arr[0].trim();
      } else if (typeof rawCols === "string" && rawCols.trim() !== "") {
        const trimmedCols = rawCols.trim();
        if (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) {
          try {
            const parsedCols = JSON.parse(trimmedCols) as unknown;
            if (Array.isArray(parsedCols) && typeof parsedCols[0] === "string") candidateColRef = parsedCols[0].trim();
          } catch { /* ignore */ }
        }
        if (candidateColRef === undefined) {
          const commaParts = splitUnquotedCommas(trimmedCols);
          if (commaParts[0]) candidateColRef = commaParts[0];
        }
      }
    }
    if (candidateColRef?.includes(".")) {
      let dotParts = splitUnquotedDots(candidateColRef);
      const wasOuterQuotedCol = dotParts.length === 1 && unquoteIdentifier(candidateColRef) !== candidateColRef;
      if (wasOuterQuotedCol) dotParts = splitUnquotedDots(unquoteIdentifier(candidateColRef));
      if (dotParts.length === 2 && dotParts[0] && dotParts[1]) {
        normalized["table"] = dotParts[0];
        if (wasOuterQuotedCol && typeof normalized["column"] === "string") normalized["column"] = dotParts[1];
      } else if (dotParts.length >= 3 && dotParts.every((p) => p !== "")) {
        normalized["table"] = dotParts.slice(0, -1).join(".");
        if ((wasOuterQuotedCol || dotParts.length >= 4) && typeof normalized["column"] === "string") {
          normalized["column"] = dotParts[dotParts.length - 1];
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
    if (tblDotParts.length === 1 && unquoteIdentifier(rawTableStr) !== rawTableStr) {
      tblDotParts = splitUnquotedDots(unquoteIdentifier(rawTableStr)).filter((p) => p !== "");
    }
    if (tblDotParts.length === 2 && tblDotParts[0] && tblDotParts[1] && !["main", "temp"].includes(unquoteIdentifier(tblDotParts[0]).toLowerCase())) {
      normalized["table"] = tblDotParts[0];
      normalized["column"] = tblDotParts[1];
    } else if (tblDotParts.length >= 3 && tblDotParts.every((p) => p !== "")) {
      normalized["table"] = tblDotParts.slice(0, -1).join(".");
      normalized["column"] = tblDotParts[tblDotParts.length - 1];
    }
  }

  if (typeof normalized["schema"] === "string" && typeof normalized["table"] === "string" && normalized["table"].trim() !== "") {
    const rawSchemaTrimmed = normalized["schema"].trim();
    const rawTableTrimmed = normalized["table"].trim();
    const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
    const rawTable = unquoteIdentifier(rawTableTrimmed);
    if (rawSchemaTrimmed === "" || rawSchema.trim() === "") {
      if (!/^""\s*\./.test(rawTableTrimmed)) {
        normalized["table"] = `"".${rawTableTrimmed}`;
      }
    } else {
      const parsed = parseTableReference(rawTableTrimmed);
      if (parsed.schema === undefined) {
        const isSimple = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
        normalized["table"] = isSimple
          ? `${rawSchema}.${rawTable}`
          : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
      } else if (parsed.schema === "" || parsed.schema.toLowerCase() !== rawSchema.toLowerCase()) {
        normalized["table"] = `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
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
    const wc = normalized["whereClause"];
    if (Array.isArray(wc) || isRecord(wc) || isSetInstance(wc) || wc instanceof Map || Object.prototype.toString.call(wc) === "[object Map]") {
      normalized["conditions"] = wc;
      delete normalized["whereClause"];
    } else if (typeof wc === "string" && normalized["conditions"] === undefined) {
      const trimmedWhere = wc.trim();
      if ((trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) || (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            normalized["conditions"] = parsed;
            delete normalized["whereClause"];
          }
        } catch { /* leave as SQL whereClause */ }
      }
    }
  }

  if (isSetInstance(normalized["conditions"])) {
    normalized["conditions"] = Array.from(normalized["conditions"]);
  }
  if (normalized["conditions"] instanceof Map || Object.prototype.toString.call(normalized["conditions"]) === "[object Map]") {
    normalized["conditions"] = Object.fromEntries(normalized["conditions"] as Iterable<[unknown, unknown]>);
  }

  if (isRecord(normalized["conditions"])) {
    const cond = normalized["conditions"];
    normalized["conditions"] =
      ("column" in cond || "field" in cond || "col" in cond) && ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
        ? [cond]
        : expandConditionEntries(cond);
  }

  if (Array.isArray(normalized["conditions"])) {
    normalized["conditions"] = normalized["conditions"].flatMap((item: unknown) => {
      if (!isRecord(item)) return [item];
      const hasExplicitCondField =
        "column" in item || "field" in item || "col" in item || "operator" in item || "op" in item || "value" in item || "val" in item;
      if (!hasExplicitCondField && Object.keys(item).length > 0) return expandConditionEntries(item);
      const copy: Record<string, unknown> = { ...item };
      if (copy["column"] === undefined) copy["column"] = copy["field"] ?? copy["col"];
      if (copy["operator"] === undefined && copy["op"] !== undefined) copy["operator"] = copy["op"];
      if (copy["value"] === undefined && copy["val"] !== undefined) copy["value"] = copy["val"];
      return [copy];
    });
  }

  return normalized;
}
