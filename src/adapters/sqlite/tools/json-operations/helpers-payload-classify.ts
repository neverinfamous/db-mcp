/**
 * JSON Operations Payload Classification Helpers
 *
 * Classifies polymorphic `column` payload shapes for Code Mode positional
 * parameter shifting.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isMapValue, isSetValue } from "../json-helpers/helpers.js";

export type PathsTargetKey =
  | "path"
  | "paths"
  | "selectPaths"
  | "sets"
  | "value"
  | "mergeData"
  | "sampleSize"
  | "expectedVersion"
  | "outputFormat";

export interface RawColPayloadClassification {
  isRawColSetsPayload: boolean;
  isRawColCondArray: boolean;
  isRawColPathsLike: boolean;
  isRawColWhereCondition: boolean;
  isRawColFilterOrCondObj: boolean;
  isRawColWhereClauseStr: boolean;
  isRawColOutputFormatStr: boolean;
}

function isSetEntryRecord(e: unknown): boolean {
  return (
    isRecord(e) &&
    (typeof e["path"] === "string" || typeof e["jsonPath"] === "string") &&
    ("value" in e || "newValue" in e || "data" in e)
  );
}

function isSetsJsonString(
  rawCol: string,
  pathsTargetKey: PathsTargetKey,
): boolean {
  const trimmed = rawCol.trim();
  const isBracketed =
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"));
  if (!isBracketed) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.length > 0 && parsed.every(isSetEntryRecord);
    }
    if (!isRecord(parsed)) return false;
    if (isSetEntryRecord(parsed)) return true;
    const keys = Object.keys(parsed);
    return (
      pathsTargetKey === "sets" &&
      keys.length > 0 &&
      keys.every((k) => k.trim().startsWith("$"))
    );
  } catch {
    return false;
  }
}

function checkIsRawColSetsPayload(
  rawCol: unknown,
  pathsTargetKey: PathsTargetKey,
): boolean {
  if (Array.isArray(rawCol) || isSetValue(rawCol)) {
    const arr = Array.isArray(rawCol) ? rawCol : Array.from(rawCol);
    return arr.length > 0 && arr.every(isSetEntryRecord);
  }
  if (isMapValue(rawCol)) {
    const entries = Array.from(rawCol);
    return (
      pathsTargetKey === "sets" &&
      entries.length > 0 &&
      entries.every(([k]) => typeof k === "string" && k.trim().startsWith("$"))
    );
  }
  if (isRecord(rawCol)) {
    if (isSetEntryRecord(rawCol)) return true;
    const keys = Object.keys(rawCol);
    return (
      pathsTargetKey === "sets" &&
      keys.length > 0 &&
      keys.every((k) => k.trim().startsWith("$"))
    );
  }
  if (typeof rawCol === "string") {
    return isSetsJsonString(rawCol, pathsTargetKey);
  }
  return false;
}

function checkIsRawColCondArray(
  rawCol: unknown,
  isRawColSetsPayload: boolean,
): boolean {
  if (isRawColSetsPayload) return false;
  if (Array.isArray(rawCol) || isSetValue(rawCol)) {
    const arr = Array.isArray(rawCol) ? rawCol : Array.from(rawCol);
    return arr.length > 0 && arr.every((e) => isRecord(e));
  }
  if (typeof rawCol === "string" && rawCol.trim().startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(rawCol.trim());
      return (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        parsed.every((e) => isRecord(e))
      );
    } catch {
      return false;
    }
  }
  return false;
}

export function classifyRawColPayload(
  rawCol: unknown,
  pathsTargetKey: PathsTargetKey,
): RawColPayloadClassification {
  const isRawColSetsPayload = checkIsRawColSetsPayload(rawCol, pathsTargetKey);
  const isRawColCondArray = checkIsRawColCondArray(rawCol, isRawColSetsPayload);

  const isRawColPathsLike =
    !isRawColSetsPayload &&
    !isRawColCondArray &&
    (Array.isArray(rawCol) ||
      isSetValue(rawCol) ||
      (typeof rawCol === "string" &&
        (rawCol.trim().startsWith("[") || rawCol.includes(","))));

  const isRawColWhereCondition =
    !isRawColSetsPayload &&
    isRecord(rawCol) &&
    ("column" in rawCol || "field" in rawCol || "col" in rawCol) &&
    ("operator" in rawCol ||
      "op" in rawCol ||
      "value" in rawCol ||
      "val" in rawCol) &&
    !Object.keys(rawCol).some((k) => k.trim().startsWith("$"));

  const isRawColFilterOrCondObj =
    !isRawColSetsPayload &&
    (isRecord(rawCol) ||
      isMapValue(rawCol) ||
      (typeof rawCol === "string" &&
        rawCol.trim().startsWith("{") &&
        rawCol.trim().endsWith("}")));

  const isRawColWhereClauseStr =
    typeof rawCol === "string" &&
    !rawCol.trim().startsWith("$") &&
    !rawCol.trim().startsWith("[") &&
    !rawCol.trim().startsWith("{") &&
    /[=<>!]|--|\/\*|;|^\s*not\s+|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
      rawCol,
    );

  const isRawColOutputFormatStr =
    pathsTargetKey === "outputFormat" &&
    typeof rawCol === "string" &&
    /^(?:preserve|text|jsonb)$/i.test(
      rawCol
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim(),
    );

  return {
    isRawColSetsPayload,
    isRawColCondArray,
    isRawColPathsLike,
    isRawColWhereCondition,
    isRawColFilterOrCondObj,
    isRawColWhereClauseStr,
    isRawColOutputFormatStr,
  };
}
