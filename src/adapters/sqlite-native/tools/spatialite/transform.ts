import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { SpatialiteTransformOutputSchema } from "../../../sqlite/schemas/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { ensureSpatialite } from "./loader.js";
import {
  normalizeWktImplicit3d,
  sanitizeGeoJsonGeometry,
} from "./import-helpers.js";
import { rowStringOrNull } from "../../../../utils/row-accessors.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { coerceSingleString } from "./schema-coercers.js";
import { GeometryTransformSchema, VALID_OPERATIONS } from "./schemas.js";

interface PreparedGeometryInput {
  sqlExpr: string;
  parseExpr: string;
  textParam: string;
  sridParam: number;
  hasEmbeddedSrid: boolean;
}

function prepareGeometryInput(
  rawGeom: string,
  defaultSrid: number,
  sridWasExplicit: boolean,
): PreparedGeometryInput {
  const trimmed = rawGeom.trim();
  if (trimmed.startsWith("{")) {
    let geoJsonStr = trimmed;
    try {
      const parsed: unknown = JSON.parse(trimmed);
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
          sanitizeGeoJsonGeometry(parsed["geometry"]),
        );
      } else if (
        isRecord(parsed) &&
        parsedType === "featurecollection" &&
        Array.isArray(parsed["features"]) &&
        parsed["features"].length > 0
      ) {
        const geometries: Record<string, unknown>[] = [];
        for (const feat of parsed["features"]) {
          if (isRecord(feat) && isRecord(feat["geometry"])) {
            geometries.push(sanitizeGeoJsonGeometry(feat["geometry"]));
          } else if (isRecord(feat) && feat["geometry"] === null) {
            continue;
          } else {
            geometries.length = 0;
            break;
          }
        }
        if (geometries.length === 1) {
          geoJsonStr = JSON.stringify(geometries[0]);
        } else if (geometries.length > 1) {
          geoJsonStr = JSON.stringify(
            sanitizeGeoJsonGeometry({
              type: "GeometryCollection",
              geometries,
            }),
          );
        }
      } else if (isRecord(parsed)) {
        geoJsonStr = JSON.stringify(sanitizeGeoJsonGeometry(parsed));
      }
    } catch {
      // Let SpatiaLite GeomFromGeoJSON reject invalid JSON
    }
    return {
      sqlExpr: "SetSRID(GeomFromGeoJSON(?), CAST(? AS INTEGER))",
      parseExpr: "GeomFromGeoJSON(?)",
      textParam: geoJsonStr,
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

/**
 * Geometry transformation operations
 */
export function createGeometryTransformTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_spatialite_transform",
    description:
      "Perform geometry operations: buffer, intersection, union, difference, centroid, envelope, simplify.",
    group: "geo",
    inputSchema: GeometryTransformSchema,
    outputSchema: SpatialiteTransformOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("SpatiaLite Transform"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        let rawParams: unknown = params;
        if (
          rawParams instanceof Set ||
          Object.prototype.toString.call(rawParams) === "[object Set]"
        ) {
          const setArr = Array.from(rawParams as Iterable<unknown>);
          if (setArr.length === 1) rawParams = setArr[0];
        } else if (Array.isArray(rawParams) && rawParams.length === 1) {
          rawParams = rawParams[0];
        }
        const aliased = resolveAliases(rawParams, {
          op: "operation",
          type: "operation",
          action: "operation",
          mode: "operation",
          geometry: "geometry1",
          geom: "geometry1",
          geom1: "geometry1",
          wkt: "geometry1",
          wkt1: "geometry1",
          geojson: "geometry1",
          geojson1: "geometry1",
          geom2: "geometry2",
          wkt2: "geometry2",
          geojson2: "geometry2",
          other: "geometry2",
          target: "geometry2",
          otherGeometry: "geometry2",
          targetGeometry: "geometry2",
          radius: "distance",
          width: "distance",
          tolerance: "distance",
          epsg: "srid",
          crs: "srid",
          srs: "srid",
          simplify: "simplifyTolerance",
        });
        if (isRecord(aliased) && aliased["operation"] !== undefined) {
          const unwrappedOp = coerceSingleString(aliased["operation"]);
          if (typeof unwrappedOp === "string") {
            aliased["operation"] = unwrappedOp;
          }
        }
        if (
          isRecord(aliased) &&
          aliased["simplifyTolerance"] === undefined &&
          aliased["distance"] !== undefined &&
          isRecord(rawParams) &&
          rawParams["tolerance"] !== undefined &&
          (rawParams["distance"] !== undefined ||
            rawParams["radius"] !== undefined ||
            rawParams["width"] !== undefined)
        ) {
          aliased["simplifyTolerance"] = rawParams["tolerance"];
        }
        const rawSridVal = isRecord(aliased)
          ? coerceSingleString(aliased["srid"])
          : undefined;
        const sridWasExplicit =
          rawSridVal !== undefined &&
          rawSridVal !== null &&
          !(typeof rawSridVal === "string" && rawSridVal.trim() === "");
        const rawDistVal = isRecord(aliased)
          ? coerceSingleString(aliased["distance"])
          : undefined;
        const distanceWasExplicit =
          rawDistVal !== undefined &&
          rawDistVal !== null &&
          !(typeof rawDistVal === "string" && rawDistVal.trim() === "");
        const input = GeometryTransformSchema.parse(aliased);
        const effectiveSrid = input.srid ?? 4326;
        const effectiveDistance = input.distance ?? 0.001;

        ensureSpatialite(adapter);

        const rawOp = input.operation
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const normalizedOp = rawOp.replace(/^st[_-]/, "");

        // Handler-level enum validation (schema uses z.string() to avoid SDK raw MCP errors)
        if (
          !VALID_OPERATIONS.some((operation) => operation === normalizedOp)
        ) {
          throw new ValidationError(
            `Invalid operation: '${input.operation.substring(0, 50)}'. Must be one of: ${VALID_OPERATIONS.join(", ")}`,
            "VALIDATION_ERROR"
          );
        }

        const binaryOps = ["intersection", "union", "difference"];
        if (binaryOps.includes(normalizedOp) && !input.geometry2) {
          throw new ValidationError(
            `Operation '${normalizedOp}' requires 'geometry2'`,
            "VALIDATION_ERROR"
          );
        }

        const g1 = prepareGeometryInput(
          input.geometry1,
          effectiveSrid,
          sridWasExplicit,
        );
        const g2 =
          input.geometry2 !== undefined
            ? prepareGeometryInput(
                input.geometry2,
                effectiveSrid,
                sridWasExplicit,
              )
            : undefined;

        if (
          !sridWasExplicit &&
          binaryOps.includes(normalizedOp) &&
          g2 !== undefined
        ) {
          if (g1.hasEmbeddedSrid && !g2.hasEmbeddedSrid) {
            g2.sridParam = g1.sridParam;
          } else if (g2.hasEmbeddedSrid && !g1.hasEmbeddedSrid) {
            g1.sridParam = g2.sridParam;
          }
        }

        if (
          binaryOps.includes(normalizedOp) &&
          g2 !== undefined &&
          g1.sridParam !== g2.sridParam
        ) {
          throw new ValidationError(
            `SRID mismatch between geometry1 (${g1.sridParam}) and geometry2 (${g2.sridParam}). Binary spatial operations require matching SRIDs.`,
            "VALIDATION_ERROR",
          );
        }

        // M-1b: Use parameterized queries for WKT geometry strings (CWE-89 remediation)
        let query: string;
        let bufferTolerance = 0;
        const simplifyDist =
          !distanceWasExplicit && input.simplifyTolerance !== undefined
            ? input.simplifyTolerance
            : effectiveDistance;

        switch (normalizedOp) {
          case "buffer": {
            if (effectiveDistance > 1e6 || effectiveDistance < -1e6) {
              throw new ValidationError(
                `Invalid distance: '${effectiveDistance}'. Buffer distance must be between -1e6 and 1e6.`,
                "VALIDATION_ERROR"
              );
            }
            const bufferGeom = `Buffer(${g1.sqlExpr}, ?)`;
            // Auto-simplify buffer output with adaptive tolerance based on buffer distance
            // Tolerance scales with distance (1% of buffer distance) for effective vertex reduction
            // Use simplifyTolerance: 0 to disable, or specify custom tolerance
            const defaultTolerance = Math.abs(effectiveDistance) * 0.01;
            const tolerance = input.simplifyTolerance ?? defaultTolerance;
            bufferTolerance = tolerance;

            if (tolerance < 0 || tolerance > 1e6) {
              throw new ValidationError(
                `Invalid simplifyTolerance: '${tolerance}'. Simplify tolerance must be between 0 and 1e6.`,
                "VALIDATION_ERROR"
              );
            }

            const finalGeom =
              tolerance > 0
                ? `Simplify(${bufferGeom}, ?)`
                : bufferGeom;
            query = `SELECT AsText(${finalGeom}) as result`;
            queryParams.push(g1.textParam, g1.sridParam, effectiveDistance);
            if (tolerance > 0) {
              queryParams.push(tolerance);
            }
            break;
          }

          case "intersection": {
            const g2Prepared = g2 ?? g1;
            const intersectionGeom = `Intersection(${g1.sqlExpr}, ${g2Prepared.sqlExpr})`;
            query = `SELECT AsText(${intersectionGeom}) as result`;
            queryParams.push(
              g1.textParam,
              g1.sridParam,
              g2Prepared.textParam,
              g2Prepared.sridParam,
            );
            break;
          }

          case "union": {
            const g2Prepared = g2 ?? g1;
            const unionGeom = `GUnion(${g1.sqlExpr}, ${g2Prepared.sqlExpr})`;
            query = `SELECT AsText(${unionGeom}) as result`;
            queryParams.push(
              g1.textParam,
              g1.sridParam,
              g2Prepared.textParam,
              g2Prepared.sridParam,
            );
            break;
          }

          case "difference": {
            const g2Prepared = g2 ?? g1;
            const differenceGeom = `Difference(${g1.sqlExpr}, ${g2Prepared.sqlExpr})`;
            query = `SELECT AsText(${differenceGeom}) as result`;
            queryParams.push(
              g1.textParam,
              g1.sridParam,
              g2Prepared.textParam,
              g2Prepared.sridParam,
            );
            break;
          }

          case "centroid": {
            const centroidGeom = `Centroid(${g1.sqlExpr})`;
            query = `SELECT AsText(${centroidGeom}) as result`;
            queryParams.push(g1.textParam, g1.sridParam);
            break;
          }

          case "envelope": {
            const envelopeGeom = `Envelope(${g1.sqlExpr})`;
            query = `SELECT AsText(${envelopeGeom}) as result`;
            queryParams.push(g1.textParam, g1.sridParam);
            break;
          }

          case "simplify": {
            if (simplifyDist < 0 || simplifyDist > 1e6) {
              throw new ValidationError(
                `Invalid distance: '${simplifyDist}'. Simplify tolerance must be between 0 and 1e6.`,
                "VALIDATION_ERROR"
              );
            }
            const simplifyGeom = `Simplify(${g1.sqlExpr}, ?)`;
            query = `SELECT AsText(${simplifyGeom}) as result`;
            queryParams.push(g1.textParam, g1.sridParam, simplifyDist);
            break;
          }

          default:
            // Unreachable — handler-level validation above catches invalid values
            query = "SELECT 1";
        }

        const result = await adapter.executeReadQuery(query, queryParams);
        const wktResult = rowStringOrNull(result.rows?.[0], "result");

        // Check for null result which can mean invalid geometry OR empty spatial result (e.g., disjoint intersection)
        if (wktResult === null || wktResult === undefined) {
          const g2Prepared = g2 ?? g1;
          // Verify if the input geometries were actually invalid (parse failure or topological error)
          const validityQuery = binaryOps.includes(normalizedOp)
            ? `SELECT ${g1.parseExpr} IS NULL as g1_invalid, ${g2Prepared.parseExpr} IS NULL as g2_invalid, ST_IsValid(${g1.parseExpr}) = 0 as g1_topo_invalid, ST_IsValid(${g2Prepared.parseExpr}) = 0 as g2_topo_invalid, ST_IsValidReason(${g1.parseExpr}) as g1_reason, ST_IsValidReason(${g2Prepared.parseExpr}) as g2_reason`
            : `SELECT ${g1.parseExpr} IS NULL as g1_invalid, ST_IsValid(${g1.parseExpr}) = 0 as g1_topo_invalid, ST_IsValidReason(${g1.parseExpr}) as g1_reason`;
          const validityParams = binaryOps.includes(normalizedOp)
            ? [
                g1.textParam,
                g2Prepared.textParam,
                g1.textParam,
                g2Prepared.textParam,
                g1.textParam,
                g2Prepared.textParam,
              ]
            : [g1.textParam, g1.textParam, g1.textParam];

          const validityCheck = await adapter.executeReadQuery(validityQuery, validityParams);
          const validityRow = validityCheck.rows?.[0];
          const g1Invalid = validityRow?.["g1_invalid"] === 1;
          const g2Invalid = binaryOps.includes(normalizedOp) && validityRow?.["g2_invalid"] === 1;

          if (g1Invalid || g2Invalid) {
            const g1Trunc = input.geometry1.length > 50 ? input.geometry1.substring(0, 50) + "..." : input.geometry1;
            const errorMsg = binaryOps.includes(normalizedOp)
              ? `Invalid geometry: Could not parse '${g1Trunc}' or '${input.geometry2 && input.geometry2.length > 50 ? input.geometry2.substring(0, 50) + "..." : input.geometry2}' as WKT`
              : `Invalid geometry: '${g1Trunc}' could not be parsed as WKT`;

            throw new ValidationError(
              errorMsg,
              "VALIDATION_ERROR"
            );
          }

          const g1TopoInvalid = validityRow?.["g1_topo_invalid"] === 1;
          const g2TopoInvalid = binaryOps.includes(normalizedOp) && validityRow?.["g2_topo_invalid"] === 1;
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

          // If Simplify collapsed a valid polygon ring to NULL due to a large tolerance,
          // fall back to SimplifyPreserveTopology so valid polygons are not lost.
          if (normalizedOp === "simplify") {
            const fallbackRes = await adapter.executeReadQuery(
              `SELECT AsText(SimplifyPreserveTopology(${g1.sqlExpr}, ?)) as result`,
              [g1.textParam, g1.sridParam, simplifyDist],
            );
            const fallbackWkt = rowStringOrNull(fallbackRes.rows?.[0], "result");
            if (fallbackWkt !== null && fallbackWkt !== undefined) {
              return {
                success: true,
                operation: normalizedOp,
                result: fallbackWkt,
              };
            }
          } else if (normalizedOp === "buffer" && bufferTolerance > 0) {
            const fallbackRes = await adapter.executeReadQuery(
              `SELECT AsText(SimplifyPreserveTopology(Buffer(${g1.sqlExpr}, ?), ?)) as result`,
              [g1.textParam, g1.sridParam, effectiveDistance, bufferTolerance],
            );
            const fallbackWkt = rowStringOrNull(fallbackRes.rows?.[0], "result");
            if (fallbackWkt !== null && fallbackWkt !== undefined) {
              return {
                success: true,
                operation: normalizedOp,
                result: fallbackWkt,
              };
            }
          }

          // If geometries are valid but result is null, it's a valid empty result (e.g., disjoint intersection, negative buffer shrinking to nothing)
          return {
            success: true,
            operation: normalizedOp,
          };
        }

        return {
          success: true,
          operation: normalizedOp,
          result: wktResult,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
