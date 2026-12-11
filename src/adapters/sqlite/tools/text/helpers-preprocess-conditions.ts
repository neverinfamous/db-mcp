/**
 * Text Tool Parameter Normalization Sub-Helpers
 *
 * Runtime collection guards, RegExp/dotted-reference extraction,
 * and conditions/whereClause normalization for text tool preprocessors.
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";

import {
  isMapInstance,
  isOneOf,
  isSetInstance,
  mapToRecord,
  splitUnquotedByChar,
} from "./helpers-preprocess-utils.js";

export {
  isMapInstance,
  isOneOf,
  isSetInstance,
  mapToRecord,
  splitUnquotedByChar,
};

export function unwrapSingleStringEntry(
  normalized: Record<string, unknown>,
  key: string,
  aliasKeyToDelete?: string,
): void {
  const raw = normalized[key];
  if (raw === undefined) return;
  const arr = isSetInstance(raw)
    ? Array.from(raw)
    : Array.isArray(raw)
      ? raw
      : undefined;
  if (
    arr?.length === 1 &&
    (typeof arr[0] === "string" ||
      arr[0] instanceof RegExp ||
      Object.prototype.toString.call(arr[0]) === "[object RegExp]")
  ) {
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

export function expandConditionEntries(
  record: Record<string, unknown>,
): Record<string, unknown>[] {
  return Object.entries(record).map(([column, value]) => {
    const normalizedVal = isSetInstance(value) ? Array.from(value) : value;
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

export function normalizeRegexInputs(
  normalized: Record<string, unknown>,
  aliasMap: Record<string, string>,
): void {
  const isEmptyFlagField = (k: string): boolean =>
    normalized[k] === undefined ||
    normalized[k] === null ||
    (typeof normalized[k] === "string" && normalized[k].trim() === "");

  for (const regexKey of ["pattern", "customPattern"] as const) {
    const rawRegex = normalized[regexKey];
    const isRegexObj =
      rawRegex !== null &&
      typeof rawRegex === "object" &&
      (rawRegex instanceof RegExp ||
        Object.prototype.toString.call(rawRegex) === "[object RegExp]" ||
        ("source" in rawRegex &&
          typeof rawRegex.source === "string" &&
          "flags" in rawRegex &&
          typeof rawRegex.flags === "string"));
    if (!isRegexObj) continue;

    const source = String(Reflect.get(rawRegex, "source"));
    const rxFlags = String(Reflect.get(rawRegex, "flags"));
    if (regexKey === "pattern" && aliasMap["flags"] === "customFlags") {
      if (isEmptyFlagField("customPattern")) {
        normalized["customPattern"] = source;
      }
      normalized["pattern"] = "custom";
      if (rxFlags !== "" && isEmptyFlagField("customFlags")) {
        normalized["customFlags"] = rxFlags;
      }
    } else {
      normalized[regexKey] = source;
      const flagsKey = regexKey === "customPattern" ? "customFlags" : "flags";
      if (rxFlags !== "" && isEmptyFlagField(flagsKey)) {
        normalized[flagsKey] = rxFlags;
      }
    }
  }
}

function extractCandidateColRefFromCols(rawCols: unknown): string | undefined {
  if (Array.isArray(rawCols) && typeof rawCols[0] === "string") {
    return rawCols[0].trim();
  }
  if (isSetInstance(rawCols)) {
    const arr = Array.from(rawCols);
    return typeof arr[0] === "string" ? arr[0].trim() : undefined;
  }
  if (typeof rawCols !== "string" || rawCols.trim() === "") {
    return undefined;
  }
  const trimmedCols = rawCols.trim();
  if (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) {
    try {
      const parsedCols: unknown = JSON.parse(trimmedCols);
      if (Array.isArray(parsedCols) && typeof parsedCols[0] === "string") {
        return parsedCols[0].trim();
      }
    } catch {
      /* ignore */
    }
  }
  const commaParts = splitUnquotedByChar(trimmedCols, ",");
  return commaParts[0] ? commaParts[0] : undefined;
}

export function inferTableAndColumnFromDottedRefs(
  normalized: Record<string, unknown>,
  skipDottedColToTable: boolean,
  skipDottedTableToCol: boolean,
): void {
  if (
    (normalized["table"] === undefined || normalized["table"] === null) &&
    !skipDottedColToTable
  ) {
    let candidateColRef: string | undefined;
    if (
      typeof normalized["column"] === "string" &&
      normalized["column"].trim() !== ""
    ) {
      candidateColRef = normalized["column"].trim();
    } else if (normalized["columns"] !== undefined) {
      candidateColRef = extractCandidateColRefFromCols(normalized["columns"]);
    }
    if (candidateColRef?.includes(".")) {
      let dotParts = splitUnquotedByChar(candidateColRef, ".");
      const wasOuterQuotedCol =
        dotParts.length === 1 &&
        unquoteIdentifier(candidateColRef) !== candidateColRef;
      if (wasOuterQuotedCol) {
        dotParts = splitUnquotedByChar(unquoteIdentifier(candidateColRef), ".");
      }
      if (dotParts.length === 2 && dotParts[0] && dotParts[1]) {
        normalized["table"] = dotParts[0];
        if (wasOuterQuotedCol && typeof normalized["column"] === "string") {
          normalized["column"] = dotParts[1];
        }
      } else if (dotParts.length >= 3 && dotParts.every((p) => p !== "")) {
        normalized["table"] = dotParts.slice(0, -1).join(".");
        if (
          (wasOuterQuotedCol || dotParts.length >= 4) &&
          typeof normalized["column"] === "string"
        ) {
          normalized["column"] = dotParts[dotParts.length - 1];
        }
      }
    }
  }

  if (
    (normalized["column"] === undefined || normalized["column"] === null) &&
    !skipDottedTableToCol &&
    typeof normalized["table"] === "string" &&
    normalized["table"].includes(".")
  ) {
    const rawTableStr = normalized["table"].trim();
    let tblDotParts = splitUnquotedByChar(rawTableStr, ".").filter(
      (p) => p !== "",
    );
    if (
      tblDotParts.length === 1 &&
      unquoteIdentifier(rawTableStr) !== rawTableStr
    ) {
      tblDotParts = splitUnquotedByChar(
        unquoteIdentifier(rawTableStr),
        ".",
      ).filter((p) => p !== "");
    }
    if (
      tblDotParts.length === 2 &&
      tblDotParts[0] &&
      tblDotParts[1] &&
      !["main", "temp"].includes(unquoteIdentifier(tblDotParts[0]).toLowerCase())
    ) {
      normalized["table"] = tblDotParts[0];
      normalized["column"] = tblDotParts[1];
    } else if (tblDotParts.length >= 3 && tblDotParts.every((p) => p !== "")) {
      normalized["table"] = tblDotParts.slice(0, -1).join(".");
      normalized["column"] = tblDotParts[tblDotParts.length - 1];
    }
  }
}

export function applyExplicitSchemaToTable(
  normalized: Record<string, unknown>,
): void {
  if (
    typeof normalized["schema"] !== "string" ||
    typeof normalized["table"] !== "string" ||
    normalized["table"].trim() === ""
  ) {
    return;
  }
  const rawSchemaTrimmed = normalized["schema"].trim();
  const rawTableTrimmed = normalized["table"].trim();
  const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
  const rawTable = unquoteIdentifier(rawTableTrimmed);
  if (rawSchemaTrimmed === "" || rawSchema.trim() === "") {
    if (!/^""\s*\./.test(rawTableTrimmed)) {
      normalized["table"] = `"".${rawTableTrimmed}`;
    }
    return;
  }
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

function parseJsonConditionString(
  rawStr: string,
): Record<string, unknown> | unknown[] | undefined {
  const trimmed = rawStr.trim();
  if (trimmed === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed) || isRecord(parsed)) {
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

function coerceWhereClauseToConditions(
  normalized: Record<string, unknown>,
): void {
  if (typeof normalized["conditions"] === "string") {
    const trimmed = normalized["conditions"].trim();
    if (trimmed === "") return;
    const parsed = parseJsonConditionString(trimmed);
    if (parsed !== undefined) {
      normalized["conditions"] = parsed;
    } else {
      normalized["whereClause"] = normalized["conditions"];
      normalized["conditions"] = undefined;
    }
    return;
  }
  if (normalized["whereClause"] === undefined) return;
  const wc = normalized["whereClause"];
  if (
    Array.isArray(wc) ||
    isRecord(wc) ||
    isSetInstance(wc) ||
    isMapInstance(wc)
  ) {
    normalized["conditions"] = wc;
    normalized["whereClause"] = undefined;
    return;
  }
  if (typeof wc !== "string" || normalized["conditions"] !== undefined) {
    return;
  }
  const trimmedWhere = wc.trim();
  if (
    (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
    (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
  ) {
    const parsed = parseJsonConditionString(trimmedWhere);
    if (parsed !== undefined) {
      normalized["conditions"] = parsed;
      normalized["whereClause"] = undefined;
    }
  }
}

function normalizeConditionArrayItem(item: unknown): unknown[] {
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
    return expandConditionEntries(item);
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
}

export function normalizeConditionsAndWhereClause(
  normalized: Record<string, unknown>,
): void {
  coerceWhereClauseToConditions(normalized);

  if (isSetInstance(normalized["conditions"])) {
    normalized["conditions"] = Array.from(normalized["conditions"]);
  }
  if (isMapInstance(normalized["conditions"])) {
    normalized["conditions"] = mapToRecord(normalized["conditions"]);
  }
  if (isRecord(normalized["conditions"])) {
    const cond = normalized["conditions"];
    normalized["conditions"] =
      ("column" in cond || "field" in cond || "col" in cond) &&
      ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
        ? [cond]
        : expandConditionEntries(cond);
  }
  if (Array.isArray(normalized["conditions"])) {
    normalized["conditions"] = normalized["conditions"].flatMap(
      normalizeConditionArrayItem,
    );
  }
}

export function resolveQualifiedTableColumnSplit(
  result: Record<string, unknown>,
): { resolvedTable: string; resolvedCol: string } | undefined {
  if (typeof result["table"] !== "string") {
    return undefined;
  }
  const rawTblTrimmed = result["table"].trim();
  let dotParts = splitUnquotedByChar(rawTblTrimmed, ".").filter(
    (p) => p !== "",
  );
  if (
    dotParts.length === 1 &&
    unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
  ) {
    dotParts = splitUnquotedByChar(
      unquoteIdentifier(rawTblTrimmed),
      ".",
    ).filter((p) => p !== "");
  }
  const explicitSchema =
    typeof result["schema"] === "string"
      ? unquoteIdentifier(result["schema"].trim()).toLowerCase()
      : "";
  const isQualifiedTableCol =
    (dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[1] !== undefined &&
      !["main", "temp"].includes(unquoteIdentifier(dotParts[0]).toLowerCase()) &&
      (explicitSchema === "" ||
        unquoteIdentifier(dotParts[0]).toLowerCase() !== explicitSchema)) ||
    (dotParts.length >= 3 && dotParts.every((p) => p !== ""));
  if (!isQualifiedTableCol || !dotParts[0] || !dotParts[1]) {
    return undefined;
  }
  return {
    resolvedTable:
      dotParts.length === 2 ? dotParts[0] : dotParts.slice(0, -1).join("."),
    resolvedCol:
      dotParts.length === 2 ? dotParts[1] : (dotParts[dotParts.length - 1] ?? ""),
  };
}
