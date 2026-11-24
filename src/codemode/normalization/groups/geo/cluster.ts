/**
 * db-mcp - Geo Cluster Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import { toGeoRecordOrNull } from "./distance.js";
import {
  hasGeoCoordColInRecord,
  isGeoCoordTupleArg,
  isGeoNonNumericColStr,
  isGeoNumericLikeStr,
  isGeoSqlCondStr,
  stripGeoToken,
  toGeoCoordPairArr,
  unwrapGeoSingleCol,
} from "./geo-shared-helpers.js";

const isLatColHint = (val: unknown): boolean => {
  const u = unwrapGeoSingleCol(val, true);
  return (
    typeof u === "string" &&
    /^(?:lat|latitude|lat_col|lat_column|latitude_col|latitude_column|y)$/i.test(
      stripGeoToken(u),
    )
  );
};

const isLonColHint = (val: unknown): boolean => {
  const u = unwrapGeoSingleCol(val, true);
  return (
    typeof u === "string" &&
    /^(?:lon|lng|long|longitude|lon_col|lon_column|longitude_col|longitude_column|x)$/i.test(
      stripGeoToken(u),
    )
  );
};

const isSqlCondHint = (val: unknown): boolean => {
  const u = unwrapGeoSingleCol(val, true);
  return typeof u === "string" && isGeoSqlCondStr(u);
};

const isScalarOrCondArg = (v: unknown): boolean => {
  const u = unwrapGeoSingleCol(v, true);
  return (
    typeof u === "number" ||
    typeof u === "bigint" ||
    (typeof u === "string" &&
      (isGeoNumericLikeStr(u) || isGeoSqlCondStr(u))) ||
    Array.isArray(v) ||
    isSetOrMap(v) ||
    isRecord(v)
  );
};

const hasClusterLeadingSchema = (
  args: readonly unknown[],
  hasOmittedTable: boolean,
  hasLeadingSchemaWithOmittedTable: boolean,
  unquotedArg0: string,
  unquotedArg1: string,
): boolean =>
  !hasOmittedTable &&
  !hasLeadingSchemaWithOmittedTable &&
  args.length >= 2 &&
  typeof args[0] === "string" &&
  typeof args[1] === "string" &&
  (((/^(?:main|temp)$/i.test(unquotedArg0) ||
    /^(?:main|temp)$/i.test(unquotedArg1)) &&
    (Array.isArray(args[2]) ||
      typeof args[3] === "string" ||
      isGeoNonNumericColStr(args[3], true) ||
      toGeoRecordOrNull(args[2]) !== null ||
      (isGeoNonNumericColStr(args[2], true) &&
        toGeoRecordOrNull(args[3]) !== null))) ||
    isGeoCoordTupleArg(args[2]) ||
    hasGeoCoordColInRecord(args[2], args[1]) ||
    (isGeoNonNumericColStr(args[2], true) &&
      isGeoNonNumericColStr(args[3], true) &&
      !isSqlCondHint(args[3]) &&
      !(
        args.length === 4 &&
        isLatColHint(args[1]) &&
        isLonColHint(args[2])
      )));

const resolveClusterBaseMapping = (
  args: readonly unknown[],
): { baseCluster: string[]; shouldApply: boolean } => {
  const unquotedArg0 = stripGeoToken(args[0]);
  const unquotedArg1 = stripGeoToken(args[1]);
  const hasOmittedTable =
    args.length >= 2 &&
    typeof args[0] === "string" &&
    args[0].includes(".") &&
    !/^(?:main|temp)\.[^.]+$/i.test(unquotedArg0) &&
    isGeoNonNumericColStr(args[1], true) &&
    (args.length === 2 || isScalarOrCondArg(args[2]));
  const hasLeadingSchemaWithOmittedTable =
    !hasOmittedTable &&
    args.length >= 3 &&
    typeof args[0] === "string" &&
    !unquotedArg0.includes(".") &&
    typeof args[1] === "string" &&
    args[1].includes(".") &&
    !(
      unquotedArg0 !== "" &&
      unquotedArg1.toLowerCase().startsWith(`${unquotedArg0.toLowerCase()}.`)
    ) &&
    isGeoNonNumericColStr(args[2], true) &&
    (args.length === 3 || isScalarOrCondArg(args[3]));
  const hasLeadingSchema = hasClusterLeadingSchema(
    args,
    hasOmittedTable,
    hasLeadingSchemaWithOmittedTable,
    unquotedArg0,
    unquotedArg1,
  );
  const coordIdx = hasOmittedTable
    ? 0
    : hasLeadingSchemaWithOmittedTable
      ? 1
      : hasLeadingSchema
        ? 2
        : 1;
  const coordArr = toGeoCoordPairArr(args[coordIdx]);
  const hasCoordTuple =
    !hasOmittedTable &&
    !hasLeadingSchemaWithOmittedTable &&
    coordArr !== null &&
    coordArr.length === 2 &&
    typeof coordArr[0] === "string" &&
    typeof coordArr[1] === "string";
  const baseCluster = [
    ...(hasOmittedTable
      ? []
      : hasLeadingSchemaWithOmittedTable
        ? ["schema"]
        : hasLeadingSchema
          ? ["schema", "table"]
          : ["table"]),
    ...(hasCoordTuple ? ["coordColumns"] : ["latColumn", "lonColumn"]),
  ];
  const shouldApply =
    hasOmittedTable ||
    hasLeadingSchemaWithOmittedTable ||
    hasLeadingSchema ||
    hasCoordTuple;
  return { baseCluster, shouldApply };
};

const hasTrailingGridSizeOnly = (lastArg: unknown): boolean => {
  const lastRec = toGeoRecordOrNull(lastArg);
  return (
    lastRec !== null &&
    ("gridSize" in lastRec ||
      "grid_size" in lastRec ||
      "cellSize" in lastRec ||
      "cell_size" in lastRec ||
      "grid" in lastRec ||
      "size" in lastRec ||
      "resolution" in lastRec ||
      "step" in lastRec ||
      "degree" in lastRec ||
      "degrees" in lastRec) &&
    !(
      "limit" in lastRec ||
      "maxResults" in lastRec ||
      "max_results" in lastRec ||
      "maxRows" in lastRec ||
      "max_rows" in lastRec ||
      "topK" in lastRec ||
      "top_k" in lastRec ||
      "max" in lastRec ||
      "maxClusters" in lastRec ||
      "max_clusters" in lastRec
    )
  );
};

const CLUSTER_REST_KEYS = ["gridSize", "limit", "conditions"] as const;

const pushClusterNumericKey = (
  dynamicMapping: string[],
  trailingHasGridSize: boolean,
): void => {
  if (!dynamicMapping.includes("gridSize") && !trailingHasGridSize) {
    dynamicMapping.push("gridSize");
  } else if (!dynamicMapping.includes("limit")) {
    dynamicMapping.push("limit");
  } else if (!dynamicMapping.includes("gridSize")) {
    dynamicMapping.push("gridSize");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  }
};

const appendClusterTrailingMapping = (
  args: readonly unknown[],
  baseCluster: readonly string[],
): string[] => {
  const trailingHasGridSize = hasTrailingGridSizeOnly(args[args.length - 1]);
  const dynamicMapping = [...baseCluster];
  for (let i = baseCluster.length; i < args.length; i++) {
    const arg = args[i];
    const effectiveScalar = unwrapGeoSingleCol(arg, true);
    if (
      typeof effectiveScalar === "number" ||
      typeof effectiveScalar === "bigint" ||
      (typeof effectiveScalar === "string" &&
        isGeoNumericLikeStr(effectiveScalar))
    ) {
      pushClusterNumericKey(dynamicMapping, trailingHasGridSize);
    } else if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetOrMap(arg) ||
        (typeof arg === "string" && isGeoSqlCondStr(arg))) &&
      !dynamicMapping.includes("conditions")
    ) {
      dynamicMapping.push("conditions");
    } else {
      const fallback = CLUSTER_REST_KEYS.find(
        (k) => !dynamicMapping.includes(k),
      );
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  }
  return dynamicMapping;
};

export function normalizeGeoCluster(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "cluster" ||
    scopedKey === "geo.cluster" ||
    methodName === "geoCluster" ||
    scopedKey === "geo.geoCluster"
  ) {
    const { baseCluster, shouldApply } = resolveClusterBaseMapping(args);
    if (shouldApply) {
      effectiveParamMapping = baseCluster;
    }
    if (args.length > baseCluster.length) {
      effectiveParamMapping = appendClusterTrailingMapping(args, baseCluster);
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
