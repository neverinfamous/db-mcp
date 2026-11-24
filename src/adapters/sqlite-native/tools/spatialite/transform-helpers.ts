/**
 * SpatiaLite Geometry Transform Helpers
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import { rowStringOrNull } from "../../../../utils/row-accessors.js";
import { isRecord } from "../../../../utils/type-guards.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  hasForbiddenJsonKeys,
  normalizeWktImplicit3d,
  sanitizeGeoJsonGeometry,
} from "./import-helpers.js";

export interface PreparedGeometryInput {
  sqlExpr: string;
  parseExpr: string;
  textParam: string;
  sridParam: number;
  hasEmbeddedSrid: boolean;
}

function buildFeatureCollectionGeoJson(
  features: unknown[],
  fallbackStr: string,
  isCodeMode: boolean,
): string {
  const geometries: Record<string, unknown>[] = [];
  for (const feat of features) {
    if (isRecord(feat) && isRecord(feat["geometry"])) {
      geometries.push(sanitizeGeoJsonGeometry(feat["geometry"], isCodeMode));
    } else if (isRecord(feat) && feat["geometry"] === null) {
      continue;
    } else {
      geometries.length = 0;
      break;
    }
  }
  if (geometries.length === 1) {
    return JSON.stringify(geometries[0]);
  }
  if (geometries.length > 1) {
    return JSON.stringify(
      sanitizeGeoJsonGeometry(
        { type: "GeometryCollection", geometries },
        isCodeMode,
      ),
    );
  }
  return fallbackStr;
}

function normalizeGeoJsonInputString(
  trimmed: string,
  isCodeMode: boolean,
): string {
  let geoJsonStr = trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (hasForbiddenJsonKeys(parsed)) {
      throw new ValidationError(
        "Invalid GeoJSON: Unsafe property key detected",
        "VALIDATION_ERROR",
      );
    }
    const parsedType =
      isRecord(parsed) && typeof parsed["type"] === "string"
        ? parsed["type"].trim().toLowerCase()
        : "";
    if (
      isRecord(parsed) &&
      parsedType === "feature" &&
      isRecord(parsed["geometry"])
    ) {
      geoJsonStr = JSON.stringify(
        sanitizeGeoJsonGeometry(parsed["geometry"], isCodeMode),
      );
    } else if (
      isRecord(parsed) &&
      parsedType === "featurecollection" &&
      Array.isArray(parsed["features"]) &&
      parsed["features"].length > 0
    ) {
      geoJsonStr = buildFeatureCollectionGeoJson(
        parsed["features"],
        geoJsonStr,
        isCodeMode,
      );
    } else if (isRecord(parsed)) {
      geoJsonStr = JSON.stringify(sanitizeGeoJsonGeometry(parsed, isCodeMode));
    }
  } catch (err: unknown) {
    if (err instanceof ValidationError) {
      throw err;
    }
  }
  return geoJsonStr;
}

export function prepareGeometryInput(
  rawGeom: string,
  defaultSrid: number,
  sridWasExplicit: boolean,
  isCodeMode: boolean,
): PreparedGeometryInput {
  const trimmed = rawGeom.trim();
  if (trimmed.startsWith("{")) {
    return {
      sqlExpr: "SetSRID(GeomFromGeoJSON(?), CAST(? AS INTEGER))",
      parseExpr: "GeomFromGeoJSON(?)",
      textParam: normalizeGeoJsonInputString(trimmed, isCodeMode),
      sridParam: defaultSrid,
      hasEmbeddedSrid: false,
    };
  }

  const ewktMatch = /^SRID\s*=\s*(-?\d+)\s*;\s*([\s\S]+)$/i.exec(trimmed);
  if (ewktMatch !== null) {
    const embeddedSrid = Number(ewktMatch[1]);
    if (
      !Number.isInteger(embeddedSrid) ||
      embeddedSrid < -1 ||
      embeddedSrid > 9999999
    ) {
      throw new ValidationError(
        `Invalid EWKT SRID: '${ewktMatch[1]}'. SRID must be an integer between -1 and 9999999.`,
        "VALIDATION_ERROR",
      );
    }
    const wktBody = normalizeWktImplicit3d((ewktMatch[2] ?? "").trim());
    const effectiveSrid = !sridWasExplicit ? embeddedSrid : defaultSrid;
    return {
      sqlExpr: "GeomFromText(?, CAST(? AS INTEGER))",
      parseExpr: "GeomFromText(?)",
      textParam: wktBody,
      sridParam: effectiveSrid,
      hasEmbeddedSrid: true,
    };
  }

  return {
    sqlExpr: "GeomFromText(?, CAST(? AS INTEGER))",
    parseExpr: "GeomFromText(?)",
    textParam: normalizeWktImplicit3d(rawGeom),
    sridParam: defaultSrid,
    hasEmbeddedSrid: false,
  };
}

export const BINARY_TRANSFORM_OPS = ["intersection", "union", "difference"];

function buildBufferTransformSql(
  g1: PreparedGeometryInput,
  effectiveDistance: number,
  simplifyTolerance: number | undefined,
  queryParams: unknown[],
): { query: string; bufferTolerance: number } {
  if (effectiveDistance > 1e6 || effectiveDistance < -1e6) {
    throw new ValidationError(
      `Invalid distance: '${effectiveDistance}'. Buffer distance must be between -1e6 and 1e6.`,
      "VALIDATION_ERROR",
    );
  }
  const bufferGeom = `Buffer(${g1.sqlExpr}, ?)`;
  const tolerance = simplifyTolerance ?? Math.abs(effectiveDistance) * 0.01;
  if (tolerance < 0 || tolerance > 1e6) {
    throw new ValidationError(
      `Invalid simplifyTolerance: '${tolerance}'. Simplify tolerance must be between 0 and 1e6.`,
      "VALIDATION_ERROR",
    );
  }
  const finalGeom = tolerance > 0 ? `Simplify(${bufferGeom}, ?)` : bufferGeom;
  queryParams.push(g1.textParam, g1.sridParam, effectiveDistance);
  if (tolerance > 0) {
    queryParams.push(tolerance);
  }
  return { query: `SELECT AsText(${finalGeom}) as result`, bufferTolerance: tolerance };
}

export function buildTransformSqlAndParams(opts: {
  normalizedOp: string;
  g1: PreparedGeometryInput;
  g2: PreparedGeometryInput | undefined;
  effectiveDistance: number;
  simplifyDist: number;
  simplifyTolerance: number | undefined;
  queryParams: unknown[];
}): { query: string; bufferTolerance: number } {
  const {
    normalizedOp,
    g1,
    g2,
    effectiveDistance,
    simplifyDist,
    simplifyTolerance,
    queryParams,
  } = opts;
  const bufferTolerance = 0;

  switch (normalizedOp) {
    case "buffer":
      return buildBufferTransformSql(
        g1,
        effectiveDistance,
        simplifyTolerance,
        queryParams,
      );

    case "intersection":
    case "union":
    case "difference": {
      const g2Prepared = g2 ?? g1;
      const sqlFn =
        normalizedOp === "intersection"
          ? "Intersection"
          : normalizedOp === "union"
            ? "GUnion"
            : "Difference";
      queryParams.push(
        g1.textParam,
        g1.sridParam,
        g2Prepared.textParam,
        g2Prepared.sridParam,
      );
      return {
        query: `SELECT AsText(${sqlFn}(${g1.sqlExpr}, ${g2Prepared.sqlExpr})) as result`,
        bufferTolerance,
      };
    }

    case "centroid":
    case "envelope": {
      const sqlFn = normalizedOp === "centroid" ? "Centroid" : "Envelope";
      queryParams.push(g1.textParam, g1.sridParam);
      return {
        query: `SELECT AsText(${sqlFn}(${g1.sqlExpr})) as result`,
        bufferTolerance,
      };
    }

    case "simplify": {
      if (simplifyDist < 0 || simplifyDist > 1e6) {
        throw new ValidationError(
          `Invalid distance: '${simplifyDist}'. Simplify tolerance must be between 0 and 1e6.`,
          "VALIDATION_ERROR",
        );
      }
      queryParams.push(g1.textParam, g1.sridParam, simplifyDist);
      return {
        query: `SELECT AsText(Simplify(${g1.sqlExpr}, ?)) as result`,
        bufferTolerance,
      };
    }

    default:
      return { query: "SELECT 1", bufferTolerance };
  }
}

function assertTransformGeometryValidity(
  validityRow: Record<string, unknown> | undefined,
  isBinary: boolean,
  rawGeometry1: string,
  rawGeometry2: string | undefined,
): void {
  if (
    validityRow?.["g1_invalid"] === 1 ||
    (isBinary && validityRow?.["g2_invalid"] === 1)
  ) {
    const g1Trunc =
      rawGeometry1.length > 50 ? `${rawGeometry1.substring(0, 50)}...` : rawGeometry1;
    const g1Format = rawGeometry1.trim().startsWith("{") ? "GeoJSON" : "WKT";
    const g2Raw = rawGeometry2 ?? "";
    const g2Trunc = g2Raw.length > 50 ? `${g2Raw.substring(0, 50)}...` : g2Raw;
    const g2Format = g2Raw.trim().startsWith("{") ? "GeoJSON" : "WKT";
    const binFormat = g1Format === g2Format ? g1Format : "WKT or GeoJSON";
    const errorMsg = isBinary
      ? `Invalid geometry: Could not parse '${g1Trunc}' or '${g2Trunc}' as ${binFormat}`
      : `Invalid geometry: '${g1Trunc}' could not be parsed as ${g1Format}`;
    throw new ValidationError(errorMsg, "VALIDATION_ERROR");
  }

  const g1TopoInvalid = validityRow?.["g1_topo_invalid"] === 1;
  const g2TopoInvalid = isBinary && validityRow?.["g2_topo_invalid"] === 1;
  if (g1TopoInvalid || g2TopoInvalid) {
    const reason =
      rowStringOrNull(
        validityRow,
        g1TopoInvalid ? "g1_reason" : "g2_reason",
      ) ?? "Topologically invalid geometry";
    throw new ValidationError(
      `Invalid geometry topology: ${reason}`,
      "VALIDATION_ERROR",
    );
  }
}

export async function handleNullTransformResult(
  adapter: NativeSqliteAdapter,
  opts: {
    normalizedOp: string;
    g1: PreparedGeometryInput;
    g2: PreparedGeometryInput | undefined;
    rawGeometry1: string;
    rawGeometry2: string | undefined;
    effectiveDistance: number;
    bufferTolerance: number;
    simplifyDist: number;
  },
): Promise<{ success: true; operation: string; result?: string }> {
  const {
    normalizedOp,
    g1,
    g2,
    rawGeometry1,
    rawGeometry2,
    effectiveDistance,
    bufferTolerance,
    simplifyDist,
  } = opts;
  const isBinary = BINARY_TRANSFORM_OPS.includes(normalizedOp);
  const g2Prepared = g2 ?? g1;

  const validityQuery = isBinary
    ? `SELECT ${g1.parseExpr} IS NULL as g1_invalid, ${g2Prepared.parseExpr} IS NULL as g2_invalid, ST_IsValid(${g1.parseExpr}) = 0 as g1_topo_invalid, ST_IsValid(${g2Prepared.parseExpr}) = 0 as g2_topo_invalid, ST_IsValidReason(${g1.parseExpr}) as g1_reason, ST_IsValidReason(${g2Prepared.parseExpr}) as g2_reason`
    : `SELECT ${g1.parseExpr} IS NULL as g1_invalid, ST_IsValid(${g1.parseExpr}) = 0 as g1_topo_invalid, ST_IsValidReason(${g1.parseExpr}) as g1_reason`;
  const validityParams = isBinary
    ? [
        g1.textParam,
        g2Prepared.textParam,
        g1.textParam,
        g2Prepared.textParam,
        g1.textParam,
        g2Prepared.textParam,
      ]
    : [g1.textParam, g1.textParam, g1.textParam];

  const validityCheck = await adapter.executeReadQuery(
    validityQuery,
    validityParams,
  );
  assertTransformGeometryValidity(
    validityCheck.rows?.[0],
    isBinary,
    rawGeometry1,
    rawGeometry2,
  );

  if (normalizedOp === "simplify") {
    const fallbackRes = await adapter.executeReadQuery(
      `SELECT AsText(SimplifyPreserveTopology(${g1.sqlExpr}, ?)) as result`,
      [g1.textParam, g1.sridParam, simplifyDist],
    );
    const fallbackWkt = rowStringOrNull(fallbackRes.rows?.[0], "result");
    if (fallbackWkt !== null && fallbackWkt !== undefined) {
      return { success: true, operation: normalizedOp, result: fallbackWkt };
    }
  } else if (normalizedOp === "buffer" && bufferTolerance > 0) {
    const fallbackRes = await adapter.executeReadQuery(
      `SELECT AsText(SimplifyPreserveTopology(Buffer(${g1.sqlExpr}, ?), ?)) as result`,
      [g1.textParam, g1.sridParam, effectiveDistance, bufferTolerance],
    );
    const fallbackWkt = rowStringOrNull(fallbackRes.rows?.[0], "result");
    if (fallbackWkt !== null && fallbackWkt !== undefined) {
      return { success: true, operation: normalizedOp, result: fallbackWkt };
    }
  }

  return { success: true, operation: normalizedOp };
}
