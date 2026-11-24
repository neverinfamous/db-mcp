/**
 * db-mcp - Geo SpatiaLite Transform, Index, and Analyze Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import { stripGeoToken } from "./geo-shared-helpers.js";
export { normalizeGeoSpatialiteAnalyze } from "./spatialite-analyze.js";

const isGeoJsonRecord = (v: unknown): boolean =>
  isRecord(v) &&
  !Array.isArray(v) &&
  ("coordinates" in v ||
    "geometries" in v ||
    "features" in v ||
    ("type" in v &&
      typeof v["type"] === "string" &&
      /^(point|linestring|polygon|multipoint|multilinestring|multipolygon|geometrycollection|feature|featurecollection)$/i.test(
        v["type"].trim(),
      )));

const normalizeTransformOp = (v: unknown): string =>
  typeof v === "string"
    ? stripGeoToken(v)
        .toLowerCase()
        .replace(/^st[_-]/, "")
    : "";

const isNonIntegerDecimalArg = (v: unknown): boolean => {
  if (typeof v === "number") return Number.isFinite(v) && !Number.isInteger(v);
  if (typeof v === "string") {
    const trimmed = v
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (!/^[-+]?(?:\d+\.\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(trimmed)) {
      return false;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) && !Number.isInteger(num);
  }
  return false;
};

const KNOWN_TRANSFORM_OPS = [
  "buffer",
  "intersection",
  "union",
  "difference",
  "centroid",
  "envelope",
  "simplify",
];

const resolveTransformMappingFromOps = (
  args: readonly unknown[],
  effectiveParamMapping: string[],
): string[] => {
  const normOp0 = normalizeTransformOp(args[0]);
  const normOp1 = normalizeTransformOp(args[1]);
  const normOp2 = normalizeTransformOp(args[2]);
  const lastArg = args.length >= 2 ? args[args.length - 1] : undefined;
  const normOpLastObj =
    isRecord(lastArg) && !isGeoJsonRecord(lastArg)
      ? normalizeTransformOp(
          lastArg["operation"] ??
            lastArg["op"] ??
            lastArg["type"] ??
            lastArg["action"] ??
            lastArg["mode"],
        )
      : "";
  const fourthArgIsSimplifyTolerance =
    args.length === 4 &&
    (normOp0 === "buffer" || normOp1 === "buffer") &&
    isNonIntegerDecimalArg(args[3]);
  if (
    !KNOWN_TRANSFORM_OPS.includes(normOp0) &&
    KNOWN_TRANSFORM_OPS.includes(normOp1)
  ) {
    if (["intersection", "union", "difference"].includes(normOp1)) {
      return ["geometry1", "operation", "geometry2", "srid"];
    }
    if (["centroid", "envelope"].includes(normOp1)) {
      return ["geometry1", "operation", "srid"];
    }
    if (fourthArgIsSimplifyTolerance) {
      return ["geometry1", "operation", "distance", "simplifyTolerance"];
    }
    return ["geometry1", "operation", "distance", "srid", "simplifyTolerance"];
  }
  if (
    !KNOWN_TRANSFORM_OPS.includes(normOp0) &&
    !KNOWN_TRANSFORM_OPS.includes(normOp1) &&
    ["intersection", "union", "difference"].includes(normOp2)
  ) {
    return ["geometry1", "geometry2", "operation", "srid"];
  }
  if (
    !KNOWN_TRANSFORM_OPS.includes(normOp0) &&
    KNOWN_TRANSFORM_OPS.includes(normOpLastObj)
  ) {
    return args.length >= 3 &&
      ["intersection", "union", "difference"].includes(normOpLastObj)
      ? ["geometry1", "geometry2", "operation", "srid"]
      : ["geometry1", "distance", "srid", "simplifyTolerance"];
  }
  if (["intersection", "union", "difference"].includes(normOp0)) {
    return ["operation", "geometry1", "geometry2", "srid"];
  }
  if (["centroid", "envelope"].includes(normOp0)) {
    return ["operation", "geometry1", "srid"];
  }
  if (fourthArgIsSimplifyTolerance) {
    return ["operation", "geometry1", "distance", "simplifyTolerance"];
  }
  return effectiveParamMapping;
};

const normalizeSpatialiteTransformArgs = (
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  let args = initialArgs;
  if (
    args.length >= 2 &&
    isRecord(args[0]) &&
    !Array.isArray(args[0]) &&
    !isGeoJsonRecord(args[0])
  ) {
    args = [...args.slice(1), args[0]];
  } else if (
    args.length >= 2 &&
    (args[0] === null ||
      args[0] === undefined ||
      (typeof args[0] === "string" && args[0].trim() === "")) &&
    args[1] !== null &&
    args[1] !== undefined
  ) {
    args = args.slice(1);
  }
  return {
    args,
    effectiveParamMapping: resolveTransformMappingFromOps(
      args,
      effectiveParamMapping,
    ),
  };
};

const isSpatialiteIndexAction = (v: unknown): boolean =>
  typeof v === "string" &&
  ["create", "drop", "check"].includes(stripGeoToken(v).toLowerCase());

const isSpatialiteSchemaPrefix = (v: unknown): boolean =>
  typeof v === "string" &&
  ["main", "temp"].includes(stripGeoToken(v).toLowerCase());

const canonicalizeSpatialiteIndexArgs = (initialArgs: unknown[]): unknown[] => {
  let args = initialArgs;
  if (args.length >= 2 && isRecord(args[0]) && !Array.isArray(args[0])) {
    args = [...args.slice(1), args[0]];
  } else if (
    args.length >= 2 &&
    (args[0] === null ||
      args[0] === undefined ||
      (typeof args[0] === "string" && args[0].trim() === "")) &&
    typeof args[1] === "string" &&
    args[1].trim() !== ""
  ) {
    args = args.slice(1);
  }
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    isSpatialiteSchemaPrefix(args[0]) &&
    isSpatialiteIndexAction(args[1]) &&
    typeof args[2] === "string" &&
    !isSpatialiteIndexAction(args[2])
  ) {
    return [
      args[1],
      `${stripGeoToken(args[0])}.${args[2].trim()}`,
      ...args.slice(3),
    ];
  }
  if (
    args.length >= 3 &&
    isSpatialiteIndexAction(args[0]) &&
    typeof args[1] === "string" &&
    isSpatialiteSchemaPrefix(args[1]) &&
    typeof args[2] === "string" &&
    !isSpatialiteIndexAction(args[2])
  ) {
    return [
      args[0],
      `${stripGeoToken(args[1])}.${args[2].trim()}`,
      ...args.slice(3),
    ];
  }
  if (
    args.length >= 2 &&
    typeof args[0] === "string" &&
    isSpatialiteSchemaPrefix(args[0]) &&
    typeof args[1] === "string" &&
    !isSpatialiteIndexAction(args[1]) &&
    (args.length >= 3 ||
      !["geom", "geometry", "wkt", "point", "location", "the_geom", "shape"].includes(
        args[1].trim().toLowerCase(),
      ))
  ) {
    return [`${stripGeoToken(args[0])}.${args[1].trim()}`, ...args.slice(2)];
  }
  if (
    args.length >= 2 &&
    typeof args[0] === "string" &&
    !isSpatialiteIndexAction(args[0]) &&
    !isSpatialiteSchemaPrefix(args[0]) &&
    typeof args[1] === "string" &&
    isSpatialiteSchemaPrefix(args[1])
  ) {
    return [`${stripGeoToken(args[1])}.${args[0].trim()}`, ...args.slice(2)];
  }
  return args;
};

const normalizeSpatialiteIndexArgs = (
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const args = canonicalizeSpatialiteIndexArgs(initialArgs);
  if (
    args.length >= 2 &&
    isSpatialiteIndexAction(args[0]) &&
    ((typeof args[1] === "string" && !isSpatialiteIndexAction(args[1])) ||
      isRecord(args[1]))
  ) {
    return {
      args,
      effectiveParamMapping: ["action", "tableName", "geometryColumn", "schema"],
    };
  }
  if (args.length >= 2 && isSpatialiteIndexAction(args[1])) {
    return {
      args,
      effectiveParamMapping: ["tableName", "action", "geometryColumn", "schema"],
    };
  }
  if (args.length >= 4 && typeof args[3] === "string") {
    return {
      args,
      effectiveParamMapping: ["tableName", "geometryColumn", "action", "schema"],
    };
  }
  return { args, effectiveParamMapping };
};

export function normalizeGeoSpatialiteTransformAndIndex(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "spatialiteTransform" ||
    scopedKey === "geo.spatialiteTransform" ||
    methodName === "transform" ||
    scopedKey === "geo.transform"
  ) {
    const resolved = normalizeSpatialiteTransformArgs(
      args,
      effectiveParamMapping,
    );
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  if (
    methodName === "spatialiteIndex" ||
    scopedKey === "geo.spatialiteIndex" ||
    (groupName === "geo" && methodName === "index")
  ) {
    const resolved = normalizeSpatialiteIndexArgs(args, effectiveParamMapping);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
