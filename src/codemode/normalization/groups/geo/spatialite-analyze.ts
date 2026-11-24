/**
 * db-mcp - Geo SpatiaLite Analyze Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import { stripGeoToken } from "./geo-shared-helpers.js";

const cleanAnalysisToken = (v: unknown): string =>
  typeof v === "string"
    ? stripGeoToken(v).toLowerCase().replace(/[\s-]+/g, "_")
    : "";

const isValidAnalysisToken = (s: string): boolean =>
  s === "nearest_neighbor" ||
  s === "point_in_polygon" ||
  s === "distance_matrix" ||
  s === "spatial_extent";

const quoteTblWithSchema = (schemaPrefix: string, rawTbl: string): string => {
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

const unquoteAnalyzeArg = (s: string): string =>
  s
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim();

const isIntegerLikeAnalyzeArg = (v: unknown): boolean =>
  typeof v === "number" ||
  typeof v === "bigint" ||
  (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(unquoteAnalyzeArg(v)));

const isStrictBoolAnalyzeArg = (v: unknown): boolean =>
  typeof v === "boolean" ||
  (typeof v === "string" && /^(?:true|false)$/i.test(unquoteAnalyzeArg(v)));

const isZeroOrOneAnalyzeArg = (v: unknown): boolean =>
  v === 0 ||
  v === 1 ||
  v === 0n ||
  v === 1n ||
  (typeof v === "string" && /^(?:0|1)$/.test(unquoteAnalyzeArg(v)));

const resolveAnalyzeTrailingObjectMapping = (
  args: unknown[],
): { args: unknown[]; mapping: string[] } | undefined => {
  const lastArg = args.length >= 2 ? args[args.length - 1] : undefined;
  if (!isRecord(lastArg) || Array.isArray(lastArg)) {
    return undefined;
  }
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
  const clean0 = cleanAnalysisToken(args[0]);
  const clean1 = cleanAnalysisToken(args[1]);
  if (args.length === 2 && typeof args[0] === "string") {
    if (!isValidAnalysisToken(clean0)) {
      return {
        args,
        mapping:
          hasOptSource || clean0 === "main" || clean0 === "temp"
            ? ["schema"]
            : ["sourceTable"],
      };
    }
    return undefined;
  }
  if (
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string"
  ) {
    if (isValidAnalysisToken(clean0) && hasOptSource) {
      return { args, mapping: ["analysisType", "schema"] };
    }
    if (isValidAnalysisToken(clean1) && hasOptSource) {
      return {
        args: [args[1], args[0], args[2]],
        mapping: ["analysisType", "schema"],
      };
    }
    if (
      !isValidAnalysisToken(clean0) &&
      !isValidAnalysisToken(clean1) &&
      hasOptAnalysis
    ) {
      const mapping =
        clean0 === "main" || clean0 === "temp" || hasOptTarget
          ? ["schema", "sourceTable"]
          : clean1 === "main" || clean1 === "temp" || hasOptSource
            ? ["sourceTable", "schema"]
            : ["sourceTable", "targetTable"];
      return { args, mapping };
    }
  }
  return undefined;
};

const canonicalizeAnalyzeLeadingArgs = (args: unknown[]): unknown[] => {
  const clean0 = cleanAnalysisToken(args[0]);
  const clean1 = cleanAnalysisToken(args[1]);
  const clean2 = cleanAnalysisToken(args[2]);
  if (
    args.length >= 3 &&
    (clean0 === "main" || clean0 === "temp") &&
    isValidAnalysisToken(clean1) &&
    typeof args[2] === "string"
  ) {
    return [args[1], quoteTblWithSchema(clean0, args[2]), ...args.slice(3)];
  }
  if (
    args.length >= 3 &&
    isValidAnalysisToken(clean0) &&
    (clean1 === "main" || clean1 === "temp") &&
    typeof args[2] === "string"
  ) {
    return [args[0], quoteTblWithSchema(clean1, args[2]), ...args.slice(3)];
  }
  if (
    args.length >= 3 &&
    (clean0 === "main" || clean0 === "temp") &&
    typeof args[1] === "string" &&
    isValidAnalysisToken(clean2)
  ) {
    return [args[2], quoteTblWithSchema(clean0, args[1]), ...args.slice(3)];
  }
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    (clean1 === "main" || clean1 === "temp") &&
    isValidAnalysisToken(clean2)
  ) {
    return [args[2], quoteTblWithSchema(clean1, args[0]), ...args.slice(3)];
  }
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isValidAnalysisToken(clean0) &&
    !isValidAnalysisToken(clean1) &&
    isValidAnalysisToken(clean2)
  ) {
    return [args[2], args[0], args[1], ...args.slice(3)];
  }
  if (
    args.length >= 2 &&
    !isValidAnalysisToken(clean0) &&
    isValidAnalysisToken(clean1) &&
    typeof args[0] === "string"
  ) {
    return [args[1], args[0], ...args.slice(2)];
  }
  return args;
};

const pushAnalyzeFallback = (
  dynamicMapping: string[],
  stringKeys: readonly string[],
  boolKeys: readonly string[],
): void => {
  const allRest = [...stringKeys, "limit", ...boolKeys];
  const fallback = allRest.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) dynamicMapping.push(fallback);
};

const buildAnalyzeDynamicMapping = (args: readonly unknown[]): string[] => {
  const analysisArg = cleanAnalysisToken(args[0]);
  const isExtent = analysisArg === "spatial_extent";
  const isPip = analysisArg === "point_in_polygon";
  const nonOptArgs =
    args.length >= 2 &&
    isRecord(args[args.length - 1]) &&
    !Array.isArray(args[args.length - 1])
      ? args.slice(2, -1)
      : args.slice(2);
  const extraStringArgCount = nonOptArgs.filter(
    (a) =>
      typeof a === "string" &&
      !isIntegerLikeAnalyzeArg(a) &&
      !isStrictBoolAnalyzeArg(a),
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
      isIntegerLikeAnalyzeArg(arg) &&
      !dynamicMapping.includes("limit") &&
      (!hasBoolMapped || !isZeroOrOneAnalyzeArg(arg))
    ) {
      dynamicMapping.push("limit");
    } else if (
      isStrictBoolAnalyzeArg(arg) ||
      (isZeroOrOneAnalyzeArg(arg) &&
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
        pushAnalyzeFallback(dynamicMapping, stringKeys, boolKeys);
      }
    } else {
      pushAnalyzeFallback(dynamicMapping, stringKeys, boolKeys);
    }
  }
  return dynamicMapping;
};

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
    if (args.length >= 2 && isRecord(args[0]) && !Array.isArray(args[0])) {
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
    const trailingResolved = resolveAnalyzeTrailingObjectMapping(args);
    if (trailingResolved !== undefined) {
      state.args = trailingResolved.args;
      state.effectiveParamMapping = trailingResolved.mapping;
      return undefined;
    }
    args = canonicalizeAnalyzeLeadingArgs(args);
    effectiveParamMapping = buildAnalyzeDynamicMapping(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
