/**
 * db-mcp - Geo SpatiaLite CreateTable and Import Positional Normalizers
 */

import type { PositionalNormalizationState } from "../../types.js";
import {
  isGeoMapLike,
  isGeoSetLike,
  stripGeoToken,
} from "./geo-shared-helpers.js";
import {
  canonicalizeCreateTableArgs,
  isAddColsObject,
  isAddColsString,
  isCreateTableNumericString,
  VALID_GEOM_DIMS,
  VALID_GEOM_TYPES,
} from "./spatialite-table-helpers.js";
export { normalizeGeoSpatialiteImport } from "./spatialite-import.js";

const CREATE_TABLE_REST_KEYS = [
  "geometryColumn",
  "geometryType",
  "srid",
  "dimension",
  "additionalColumns",
] as const;

const pushCreateTableFallback = (dynamicMapping: string[]): void => {
  const fallback = CREATE_TABLE_REST_KEYS.find(
    (k) => !dynamicMapping.includes(k),
  );
  if (fallback !== undefined) dynamicMapping.push(fallback);
};

const pushCreateTableStringKey = (
  arg: string,
  nextArg: unknown,
  dynamicMapping: string[],
): void => {
  const upper = stripGeoToken(arg).toUpperCase();
  const nextIsGeomType =
    typeof nextArg === "string" &&
    VALID_GEOM_TYPES.has(stripGeoToken(nextArg).toUpperCase());
  if (
    VALID_GEOM_TYPES.has(upper) &&
    !dynamicMapping.includes("geometryType") &&
    (dynamicMapping.includes("geometryColumn") || !nextIsGeomType)
  ) {
    dynamicMapping.push("geometryType");
  } else if (
    !dynamicMapping.includes("geometryColumn") &&
    (nextIsGeomType ||
      (!dynamicMapping.includes("geometryType") &&
        !dynamicMapping.includes("srid") &&
        !dynamicMapping.includes("dimension")))
  ) {
    dynamicMapping.push("geometryColumn");
  } else if (
    !dynamicMapping.includes("geometryType") &&
    !dynamicMapping.includes("srid") &&
    !dynamicMapping.includes("dimension")
  ) {
    dynamicMapping.push("geometryType");
  } else if (
    !dynamicMapping.includes("geometryColumn") &&
    !/^[0-9]+d$/i.test(upper)
  ) {
    dynamicMapping.push("geometryColumn");
  } else if (!dynamicMapping.includes("dimension")) {
    dynamicMapping.push("dimension");
  } else {
    pushCreateTableFallback(dynamicMapping);
  }
};

const buildCreateTableMapping = (args: readonly unknown[]): string[] => {
  const dynamicMapping: string[] = ["tableName"];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (
      (Array.isArray(arg) ||
        isGeoSetLike(arg) ||
        isGeoMapLike(arg) ||
        isAddColsObject(arg, dynamicMapping.includes("geometryType")) ||
        (typeof arg === "string" && isAddColsString(arg))) &&
      !dynamicMapping.includes("additionalColumns")
    ) {
      dynamicMapping.push("additionalColumns");
    } else if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" && isCreateTableNumericString(arg.trim()))) &&
      !dynamicMapping.includes("srid")
    ) {
      dynamicMapping.push("srid");
    } else if (
      typeof arg === "string" &&
      VALID_GEOM_DIMS.has(stripGeoToken(arg).toUpperCase()) &&
      !dynamicMapping.includes("dimension")
    ) {
      dynamicMapping.push("dimension");
    } else if (typeof arg === "string") {
      pushCreateTableStringKey(arg, args[i + 1], dynamicMapping);
    } else {
      pushCreateTableFallback(dynamicMapping);
    }
  }
  return dynamicMapping;
};

export function normalizeGeoSpatialiteCreateTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "spatialiteCreateTable" ||
    scopedKey === "geo.spatialiteCreateTable" ||
    (groupName === "geo" && methodName === "createTable")
  ) {
    args = canonicalizeCreateTableArgs(args);
    effectiveParamMapping = buildCreateTableMapping(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
