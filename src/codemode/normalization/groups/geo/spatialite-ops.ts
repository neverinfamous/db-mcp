/**
 * db-mcp - Geo SpatiaLite Transform, Index, and Analyze Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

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
    const normalizeTransformOp = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
            .replace(/^st[_-]/, "")
        : "";
    const knownTransformOps = [
      "buffer", "intersection", "union", "difference", "centroid", "envelope", "simplify",
    ];
    const normOp0 = normalizeTransformOp(args[0]);
    const normOp1 = normalizeTransformOp(args[1]);
    const normOp2 = normalizeTransformOp(args[2]);
    const isNonIntegerDecimalArg = (v: unknown): boolean => {
      if (typeof v === "number") return Number.isFinite(v) && !Number.isInteger(v);
      if (typeof v === "string") {
        const trimmed = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        if (!/^[-+]?(?:\d+\.\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(trimmed)) return false;
        const num = Number(trimmed);
        return Number.isFinite(num) && !Number.isInteger(num);
      }
      return false;
    };
    const lastArg = args.length >= 2 ? args[args.length - 1] : undefined;
    const isLastArgGeoJson = isGeoJsonRecord(lastArg);
    const normOpLastObj =
      isRecord(lastArg) && !isLastArgGeoJson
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
      !knownTransformOps.includes(normOp0) &&
      knownTransformOps.includes(normOp1)
    ) {
      if (["intersection", "union", "difference"].includes(normOp1)) {
        effectiveParamMapping = ["geometry1", "operation", "geometry2", "srid"];
      } else if (["centroid", "envelope"].includes(normOp1)) {
        effectiveParamMapping = ["geometry1", "operation", "srid"];
      } else if (fourthArgIsSimplifyTolerance) {
        effectiveParamMapping = ["geometry1", "operation", "distance", "simplifyTolerance"];
      } else {
        effectiveParamMapping = ["geometry1", "operation", "distance", "srid", "simplifyTolerance"];
      }
    } else if (
      !knownTransformOps.includes(normOp0) &&
      !knownTransformOps.includes(normOp1) &&
      ["intersection", "union", "difference"].includes(normOp2)
    ) {
      effectiveParamMapping = ["geometry1", "geometry2", "operation", "srid"];
    } else if (
      !knownTransformOps.includes(normOp0) &&
      knownTransformOps.includes(normOpLastObj)
    ) {
      effectiveParamMapping =
        args.length >= 3 && ["intersection", "union", "difference"].includes(normOpLastObj)
          ? ["geometry1", "geometry2", "operation", "srid"]
          : ["geometry1", "distance", "srid", "simplifyTolerance"];
    } else if (["intersection", "union", "difference"].includes(normOp0)) {
      effectiveParamMapping = ["operation", "geometry1", "geometry2", "srid"];
    } else if (["centroid", "envelope"].includes(normOp0)) {
      effectiveParamMapping = ["operation", "geometry1", "srid"];
    } else if (fourthArgIsSimplifyTolerance) {
      effectiveParamMapping = ["operation", "geometry1", "distance", "simplifyTolerance"];
    }
  }

  if (
    methodName === "spatialiteIndex" ||
    scopedKey === "geo.spatialiteIndex" ||
    (groupName === "geo" && methodName === "index")
  ) {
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
    const isIndexAction = (v: unknown): boolean =>
      typeof v === "string" &&
      ["create", "drop", "check"].includes(
        v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
      );
    const cleanSchemaPrefix = (v: string): string =>
      v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isSchemaPrefix = (v: unknown): boolean =>
      typeof v === "string" &&
      ["main", "temp"].includes(cleanSchemaPrefix(v).toLowerCase());
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      isSchemaPrefix(args[0]) &&
      isIndexAction(args[1]) &&
      typeof args[2] === "string" &&
      !isIndexAction(args[2])
    ) {
      args = [args[1], `${cleanSchemaPrefix(args[0])}.${args[2].trim()}`, ...args.slice(3)];
    } else if (
      args.length >= 3 &&
      isIndexAction(args[0]) &&
      typeof args[1] === "string" &&
      isSchemaPrefix(args[1]) &&
      typeof args[2] === "string" &&
      !isIndexAction(args[2])
    ) {
      args = [args[0], `${cleanSchemaPrefix(args[1])}.${args[2].trim()}`, ...args.slice(3)];
    } else if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      isSchemaPrefix(args[0]) &&
      typeof args[1] === "string" &&
      !isIndexAction(args[1]) &&
      (args.length >= 3 ||
        !["geom", "geometry", "wkt", "point", "location", "the_geom", "shape"].includes(
          args[1].trim().toLowerCase(),
        ))
    ) {
      args = [`${cleanSchemaPrefix(args[0])}.${args[1].trim()}`, ...args.slice(2)];
    } else if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      !isIndexAction(args[0]) &&
      !isSchemaPrefix(args[0]) &&
      typeof args[1] === "string" &&
      isSchemaPrefix(args[1])
    ) {
      args = [`${cleanSchemaPrefix(args[1])}.${args[0].trim()}`, ...args.slice(2)];
    }
    if (
      args.length >= 2 &&
      isIndexAction(args[0]) &&
      ((typeof args[1] === "string" && !isIndexAction(args[1])) ||
        isRecord(args[1]))
    ) {
      effectiveParamMapping = ["action", "tableName", "geometryColumn", "schema"];
    } else if (args.length >= 2 && isIndexAction(args[1])) {
      effectiveParamMapping = ["tableName", "action", "geometryColumn", "schema"];
    } else if (args.length >= 4 && typeof args[3] === "string") {
      effectiveParamMapping = ["tableName", "geometryColumn", "action", "schema"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeGeoSpatialiteAnalyze(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "spatialiteAnalyze" ||
    scopedKey === "geo.spatialiteAnalyze" ||
    (groupName === "geo" && methodName === "analyze")
  ) {
    if (
      args.length >= 2 &&
      isRecord(args[0]) &&
      !Array.isArray(args[0])
    ) {
      args = [...args.slice(1), args[0]];
      state.args = args;
    } else if (
      args.length >= 2 &&
      (args[0] === null ||
        args[0] === undefined ||
        (typeof args[0] === "string" && args[0].trim() === "")) &&
      typeof args[1] === "string" &&
      args[1].trim() !== ""
    ) {
      args = args.slice(1);
      state.args = args;
    }
    const cleanAnalysisToken = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, "_")
        : "";
    const isValidAnalysisToken = (s: string): boolean =>
      s === "nearest_neighbor" ||
      s === "point_in_polygon" ||
      s === "distance_matrix" ||
      s === "spatial_extent";
    const clean0 = cleanAnalysisToken(args[0]);
    const clean1 = cleanAnalysisToken(args[1]);
    const clean2 = cleanAnalysisToken(args[2]);
    const lastArg = args.length >= 2 ? args[args.length - 1] : undefined;
    if (isRecord(lastArg) && !Array.isArray(lastArg)) {
      const hasOptAnalysis =
        "analysisType" in lastArg ||
        "analysis_type" in lastArg ||
        "type" in lastArg ||
        "analysis" in lastArg;
      const hasOptSource =
        "sourceTable" in lastArg ||
        "source_table" in lastArg ||
        "table" in lastArg ||
        "tableName" in lastArg ||
        "table_name" in lastArg ||
        "source" in lastArg ||
        "tbl" in lastArg;
      const hasOptTarget =
        "targetTable" in lastArg ||
        "target_table" in lastArg ||
        "target" in lastArg;
      if (args.length === 2 && typeof args[0] === "string") {
        if (!isValidAnalysisToken(clean0)) {
          state.effectiveParamMapping =
            hasOptSource || clean0 === "main" || clean0 === "temp"
              ? ["schema"]
              : ["sourceTable"];
          return undefined;
        }
      } else if (
        args.length === 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string"
      ) {
        if (isValidAnalysisToken(clean0) && hasOptSource) {
          state.effectiveParamMapping = ["analysisType", "schema"];
          return undefined;
        }
        if (isValidAnalysisToken(clean1) && hasOptSource) {
          state.args = [args[1], args[0], args[2]];
          state.effectiveParamMapping = ["analysisType", "schema"];
          return undefined;
        }
        if (
          !isValidAnalysisToken(clean0) &&
          !isValidAnalysisToken(clean1) &&
          hasOptAnalysis
        ) {
          state.effectiveParamMapping =
            clean0 === "main" || clean0 === "temp" || hasOptTarget
              ? ["schema", "sourceTable"]
              : clean1 === "main" || clean1 === "temp" || hasOptSource
                ? ["sourceTable", "schema"]
                : ["sourceTable", "targetTable"];
          return undefined;
        }
      }
    }
    const quoteTblWithSchema = (
      schemaPrefix: string,
      rawTbl: string,
    ): string => {
      const t = rawTbl.trim();
      const quoted =
        t.startsWith(".") ||
        (t.includes(".") &&
          !/^["'`[].*["'`\]]$/.test(t) &&
          !/^(?:main|temp)\./i.test(t))
          ? `"${t.replace(/"/g, '""')}"`
          : t;
      return `${schemaPrefix}.${quoted}`;
    };
    if (
      args.length >= 3 &&
      (clean0 === "main" || clean0 === "temp") &&
      isValidAnalysisToken(clean1) &&
      typeof args[2] === "string"
    ) {
      args = [args[1], quoteTblWithSchema(clean0, args[2]), ...args.slice(3)];
    } else if (
      args.length >= 3 &&
      isValidAnalysisToken(clean0) &&
      (clean1 === "main" || clean1 === "temp") &&
      typeof args[2] === "string"
    ) {
      args = [args[0], quoteTblWithSchema(clean1, args[2]), ...args.slice(3)];
    } else if (
      args.length >= 3 &&
      (clean0 === "main" || clean0 === "temp") &&
      typeof args[1] === "string" &&
      isValidAnalysisToken(clean2)
    ) {
      args = [args[2], quoteTblWithSchema(clean0, args[1]), ...args.slice(3)];
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      (clean1 === "main" || clean1 === "temp") &&
      isValidAnalysisToken(clean2)
    ) {
      args = [args[2], quoteTblWithSchema(clean1, args[0]), ...args.slice(3)];
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isValidAnalysisToken(clean0) &&
      !isValidAnalysisToken(clean1) &&
      isValidAnalysisToken(clean2)
    ) {
      args = [args[2], args[0], args[1], ...args.slice(3)];
    } else if (
      args.length >= 2 &&
      !isValidAnalysisToken(clean0) &&
      isValidAnalysisToken(clean1) &&
      typeof args[0] === "string"
    ) {
      args = [args[1], args[0], ...args.slice(2)];
    }
    const analysisArg = cleanAnalysisToken(args[0]);
    const isExtent = analysisArg === "spatial_extent";
    const isPip = analysisArg === "point_in_polygon";
    const unquoteArg = (s: string): string =>
      s.trim().replace(/^["'`]|["'`]$/g, "").trim();
    const isIntegerLikeArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(unquoteArg(v)));
    const isStrictBoolLiteralArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" && /^(?:true|false)$/i.test(unquoteArg(v)));
    const isZeroOrOneBoolArg = (v: unknown): boolean =>
      v === 0 ||
      v === 1 ||
      v === 0n ||
      v === 1n ||
      (typeof v === "string" && /^(?:0|1)$/.test(unquoteArg(v)));
    const nonOptArgs =
      args.length >= 2 &&
      isRecord(args[args.length - 1]) &&
      !Array.isArray(args[args.length - 1])
        ? args.slice(2, -1)
        : args.slice(2);
    const extraStringArgCount = nonOptArgs.filter(
      (a) =>
        typeof a === "string" &&
        !isIntegerLikeArg(a) &&
        !isStrictBoolLiteralArg(a),
    ).length;
    const hasLeadingSchemaPositional = !isExtent && extraStringArgCount >= 4;
    const dynamicMapping: string[] = hasLeadingSchemaPositional
      ? ["analysisType", "schema"]
      : ["analysisType", "sourceTable"];
    const stringKeys = isExtent
      ? ["geometryColumn", "targetGeometryColumn"]
      : hasLeadingSchemaPositional
        ? [
            "sourceTable",
            "targetTable",
            "geometryColumn",
            "targetGeometryColumn",
          ]
        : ["targetTable", "geometryColumn", "targetGeometryColumn"];
    const boolKeys =
      isPip || isExtent
        ? ["includeGeometry", "excludeSelf"]
        : ["excludeSelf", "includeGeometry"];
    for (let i = 2; i < args.length; i++) {
      const arg = args[i];
      const hasBoolMapped = dynamicMapping.some((k) => boolKeys.includes(k));
      if (
        isIntegerLikeArg(arg) &&
        !dynamicMapping.includes("limit") &&
        (!hasBoolMapped || !isZeroOrOneBoolArg(arg))
      ) {
        dynamicMapping.push("limit");
      } else if (
        isStrictBoolLiteralArg(arg) ||
        (isZeroOrOneBoolArg(arg) &&
          (dynamicMapping.includes("limit") || hasBoolMapped))
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        }
      } else if (typeof arg === "string" || arg === undefined || arg === null) {
        const nextStr = stringKeys.find((k) => !dynamicMapping.includes(k));
        if (nextStr !== undefined) {
          dynamicMapping.push(nextStr);
        } else {
          const allRest = [...stringKeys, "limit", ...boolKeys];
          const fallback = allRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const allRest = [...stringKeys, "limit", ...boolKeys];
        const fallback = allRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
