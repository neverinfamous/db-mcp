/**
 * Geospatial Table & Coordinate Pair Inference Helpers
 *
 * Extracted companion module for `geo-table-preprocess.ts` to keep functions
 * shallow, modular, and under line-length limits.
 */

import { unquoteIdentifier } from "../../../utils/identifiers.js";
import { isUnsetOrBlank } from "./core/convenience-preprocess.js";
import { applySchemaToTable } from "./core/upsert-and-batch-coercion.js";
import {
  assignIfUnset,
  splitQualifiedColumn,
  splitQuotedCommaColumns,
  unwrapCleanArrayOrSet,
  unwrapSingleCleanString,
} from "./geo-coercion-helpers.js";

export interface InferGeoTableOptions {
  skipDirectColAliases?: boolean;
  allowTableColShift?: boolean;
}

const resolveStringColumnAliases = (
  safe: Record<string, unknown>,
  aliases: readonly string[],
  canonicalKey: string,
): boolean => {
  for (const k of aliases) {
    if (!(k in safe)) continue;
    const rawVal = safe[k];
    if (rawVal === null || rawVal === undefined) {
      Reflect.deleteProperty(safe, k);
      continue;
    }
    const unwrapped = unwrapSingleCleanString(rawVal);
    if (typeof unwrapped === "symbol") {
      return false;
    }
    if (typeof unwrapped === "string") {
      Reflect.deleteProperty(safe, k);
      if (isUnsetOrBlank(safe[canonicalKey])) {
        safe[canonicalKey] = unwrapped;
      }
    }
  }
  return true;
};

const parseCoordTupleValue = (rawCoords: unknown): [string, string] | null => {
  let resolved = rawCoords;
  if (typeof resolved === "string") {
    const trimmedCoords = resolved.trim();
    if (trimmedCoords.startsWith("[") && trimmedCoords.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmedCoords);
        if (Array.isArray(parsed)) resolved = parsed;
      } catch {
        return null;
      }
    } else if (trimmedCoords.includes(",")) {
      resolved = splitQuotedCommaColumns(trimmedCoords);
    } else {
      return null;
    }
  }
  if (
    Array.isArray(resolved) &&
    resolved.length === 2 &&
    typeof resolved[0] === "string" &&
    typeof resolved[1] === "string"
  ) {
    return [resolved[0], resolved[1]];
  }
  return null;
};

const cleanOptionalLonColumn = (safe: Record<string, unknown>): boolean => {
  if (!("lonColumn" in safe)) {
    return true;
  }
  if (safe["lonColumn"] === null || safe["lonColumn"] === undefined) {
    Reflect.deleteProperty(safe, "lonColumn");
    return true;
  }
  const unwrappedLon = unwrapSingleCleanString(safe["lonColumn"]);
  if (typeof unwrappedLon === "symbol") {
    return false;
  }
  safe["lonColumn"] = unwrappedLon;
  return true;
};

const normalizeLatColumnSlot = (
  safe: Record<string, unknown>,
): { ok: boolean; isMultiTuple: boolean } => {
  if (!("latColumn" in safe)) {
    return { ok: true, isMultiTuple: false };
  }
  const rawLat = safe["latColumn"];
  if (rawLat === null || rawLat === undefined) {
    Reflect.deleteProperty(safe, "latColumn");
    return { ok: true, isMultiTuple: false };
  }
  if (typeof rawLat !== "object") {
    return { ok: true, isMultiTuple: false };
  }
  const latArr = unwrapCleanArrayOrSet(rawLat);
  if (typeof latArr === "symbol" || latArr === undefined) {
    return { ok: false, isMultiTuple: false };
  }
  if (latArr.length === 1 && typeof latArr[0] === "string") {
    safe["latColumn"] = latArr[0];
    return { ok: true, isMultiTuple: false };
  }
  if (
    latArr.length === 2 &&
    typeof latArr[0] === "string" &&
    typeof latArr[1] === "string"
  ) {
    safe["latColumn"] = latArr;
    return { ok: true, isMultiTuple: true };
  }
  return { ok: false, isMultiTuple: false };
};

const extractCoordPairRawInput = (
  safe: Record<string, unknown>,
  latIsMultiTuple: boolean,
): { ok: boolean; rawCoords?: unknown; coordsFromLatColumn: boolean } => {
  if ("coordColumns" in safe) {
    const rawCoords = safe["coordColumns"];
    Reflect.deleteProperty(safe, "coordColumns");
    if (rawCoords === null || rawCoords === undefined) {
      return { ok: true, coordsFromLatColumn: false };
    }
    if (typeof rawCoords === "object") {
      const coordsArr = unwrapCleanArrayOrSet(rawCoords);
      if (typeof coordsArr === "symbol" || coordsArr === undefined) {
        return { ok: false, coordsFromLatColumn: false };
      }
      return { ok: true, rawCoords: coordsArr, coordsFromLatColumn: false };
    }
    return { ok: true, rawCoords, coordsFromLatColumn: false };
  }

  if (
    latIsMultiTuple ||
    (typeof safe["latColumn"] === "string" &&
      isUnsetOrBlank(safe["lonColumn"]) &&
      ((safe["latColumn"].trim().startsWith("[") &&
        safe["latColumn"].trim().endsWith("]")) ||
        (safe["latColumn"].includes(",") &&
          splitQuotedCommaColumns(safe["latColumn"].trim()).length === 2)))
  ) {
    return {
      ok: true,
      rawCoords: safe["latColumn"],
      coordsFromLatColumn: true,
    };
  }
  return { ok: true, coordsFromLatColumn: false };
};

const resolveCoordPairs = (
  safe: Record<string, unknown>,
  skipDirectColAliases = false,
): boolean => {
  if (
    !skipDirectColAliases &&
    (!resolveStringColumnAliases(safe, ["lat", "latitude"], "latColumn") ||
      !resolveStringColumnAliases(safe, ["lon", "lng", "longitude"], "lonColumn"))
  ) {
    return false;
  }
  if (!cleanOptionalLonColumn(safe)) {
    return false;
  }
  const latStatus = normalizeLatColumnSlot(safe);
  if (!latStatus.ok) {
    return false;
  }
  const coordInput = extractCoordPairRawInput(safe, latStatus.isMultiTuple);
  if (!coordInput.ok) {
    return false;
  }
  if (coordInput.rawCoords !== undefined) {
    const pair = parseCoordTupleValue(coordInput.rawCoords);
    if (pair === null) {
      return false;
    }
    if (coordInput.coordsFromLatColumn) {
      safe["latColumn"] = pair[0];
    } else {
      assignIfUnset(safe, "latColumn", pair[0]);
    }
    assignIfUnset(safe, "lonColumn", pair[1]);
  }
  return true;
};

const unwrapTableTupleSlot = (safe: Record<string, unknown>): boolean => {
  if (!("table" in safe)) {
    return true;
  }
  const rawTable = safe["table"];
  if (rawTable === null || rawTable === undefined) {
    Reflect.deleteProperty(safe, "table");
    return true;
  }
  if (typeof rawTable !== "object") {
    return true;
  }
  const tableArr = unwrapCleanArrayOrSet(rawTable);
  if (typeof tableArr === "symbol" || tableArr === undefined) {
    return false;
  }
  if (tableArr.length === 1 && typeof tableArr[0] === "string") {
    safe["table"] = tableArr[0];
    return true;
  }
  if (
    tableArr.length === 2 &&
    typeof tableArr[0] === "string" &&
    typeof tableArr[1] === "string" &&
    isUnsetOrBlank(safe["schema"])
  ) {
    safe["schema"] = tableArr[0];
    safe["table"] = tableArr[1];
    return true;
  }
  return false;
};

const cleanOptionalSchemaSlot = (safe: Record<string, unknown>): boolean => {
  if (!("schema" in safe)) {
    return true;
  }
  if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
    return true;
  }
  const unwrappedSchema = unwrapSingleCleanString(safe["schema"]);
  if (
    typeof unwrappedSchema === "symbol" ||
    typeof unwrappedSchema !== "string"
  ) {
    return false;
  }
  safe["schema"] = unwrappedSchema;
  return true;
};

const inferTableFromQualifiedCoords = (safe: Record<string, unknown>): void => {
  if (typeof safe["latColumn"] === "string") {
    const splitLat = splitQualifiedColumn(safe["latColumn"]);
    if (splitLat !== null) {
      safe["table"] = splitLat.derivedTable;
      safe["latColumn"] = splitLat.derivedCol;
    }
  }
  if (
    (safe["table"] === undefined ||
      (typeof safe["table"] === "string" && safe["table"].trim() === "")) &&
    typeof safe["lonColumn"] === "string"
  ) {
    const splitLon = splitQualifiedColumn(safe["lonColumn"]);
    if (splitLon !== null) {
      safe["table"] = splitLon.derivedTable;
      safe["lonColumn"] = splitLon.derivedCol;
    }
  }
};

const shiftQualifiedTableToMissingCoord = (
  safe: Record<string, unknown>,
): void => {
  if (typeof safe["table"] !== "string") {
    return;
  }
  const splitTbl = splitQualifiedColumn(safe["table"]);
  if (
    splitTbl === null ||
    /^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())
  ) {
    return;
  }
  if (typeof safe["latColumn"] === "string" && isUnsetOrBlank(safe["lonColumn"])) {
    safe["lonColumn"] = safe["latColumn"];
    safe["latColumn"] = splitTbl.derivedCol;
    safe["table"] = splitTbl.derivedTable;
  } else if (
    isUnsetOrBlank(safe["latColumn"]) &&
    typeof safe["lonColumn"] === "string"
  ) {
    safe["latColumn"] = splitTbl.derivedCol;
    safe["table"] = splitTbl.derivedTable;
  }
};

/** Resolve tuple/qualified table, schema, and coordinate columns in-place. */
export const inferAndFoldTableAndSchema = (
  safe: Record<string, unknown>,
  options?: InferGeoTableOptions,
): boolean => {
  if (!unwrapTableTupleSlot(safe) || !cleanOptionalSchemaSlot(safe)) {
    return false;
  }
  if (!resolveCoordPairs(safe, options?.skipDirectColAliases === true)) {
    return false;
  }

  if (
    safe["table"] === undefined ||
    (typeof safe["table"] === "string" && safe["table"].trim() === "")
  ) {
    inferTableFromQualifiedCoords(safe);
  } else if (options?.allowTableColShift !== false) {
    shiftQualifiedTableToMissingCoord(safe);
  }

  if (typeof safe["schema"] === "string") {
    if (typeof safe["table"] === "string" && safe["table"].trim() !== "") {
      applySchemaToTable(safe, options?.allowTableColShift !== false);
    }
    Reflect.deleteProperty(safe, "schema");
  }

  return true;
};
