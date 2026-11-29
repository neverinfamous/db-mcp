import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { SpatialiteTransformOutputSchema } from "../../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { requireSpatialiteLoaded } from "./loader.js";
import { rowStringOrNull } from "../../../../utils/row-accessors.js";
import {
  GeometryTransformCodeModeValidationSchema,
  GeometryTransformSchema,
  GeometryTransformValidationSchema,
  VALID_OPERATIONS,
} from "./schemas.js";
import {
  BINARY_TRANSFORM_OPS,
  buildTransformSqlAndParams,
  handleNullTransformResult,
  prepareGeometryInput,
} from "./transform-helpers.js";

function resolveTransformOperationAndInputs(
  input: ReturnType<typeof GeometryTransformValidationSchema.parse>,
  isCodeMode: boolean,
): {
  normalizedOp: string;
  g1: ReturnType<typeof prepareGeometryInput>;
  g2: ReturnType<typeof prepareGeometryInput> | undefined;
  effectiveDistance: number;
  simplifyDist: number;
} {
  const sridWasExplicit = input.srid !== undefined;
  const distanceWasExplicit = input.distance !== undefined;
  const effectiveSrid = input.srid ?? 4326;
  const effectiveDistance = input.distance ?? 0.001;
  const rawOp = (
    isCodeMode
      ? input.operation.trim().replace(/^["'`[]|["'`\]]$/g, "").trim()
      : input.operation.trim()
  ).toLowerCase();
  const normalizedOp = isCodeMode
    ? rawOp.replace(/^st[_-]/, "")
    : rawOp.replace(/^st_/, "");

  if (!VALID_OPERATIONS.some((operation) => operation === normalizedOp)) {
    throw new ValidationError(
      `Invalid operation: '${input.operation.substring(0, 50)}'. Must be one of: ${VALID_OPERATIONS.join(", ")}`,
      "VALIDATION_ERROR",
    );
  }

  const isBinary = BINARY_TRANSFORM_OPS.includes(normalizedOp);
  if (isBinary && !input.geometry2) {
    throw new ValidationError(
      `Operation '${normalizedOp}' requires 'geometry2'`,
      "VALIDATION_ERROR",
    );
  }

  const g1 = prepareGeometryInput(
    input.geometry1,
    effectiveSrid,
    sridWasExplicit,
    isCodeMode,
  );
  const g2 =
    input.geometry2 !== undefined
      ? prepareGeometryInput(
          input.geometry2,
          effectiveSrid,
          sridWasExplicit,
          isCodeMode,
        )
      : undefined;

  if (!sridWasExplicit && isBinary && g2 !== undefined) {
    if (g1.hasEmbeddedSrid && !g2.hasEmbeddedSrid) {
      g2.sridParam = g1.sridParam;
    } else if (g2.hasEmbeddedSrid && !g1.hasEmbeddedSrid) {
      g1.sridParam = g2.sridParam;
    }
  }
  if (isBinary && g2 !== undefined && g1.sridParam !== g2.sridParam) {
    throw new ValidationError(
      `SRID mismatch between geometry1 (${g1.sridParam}) and geometry2 (${g2.sridParam}). Binary spatial operations require matching SRIDs.`,
      "VALIDATION_ERROR",
    );
  }

  const simplifyDist =
    !distanceWasExplicit && input.simplifyTolerance !== undefined
      ? input.simplifyTolerance
      : effectiveDistance;

  return { normalizedOp, g1, g2, effectiveDistance, simplifyDist };
}

async function handleGeometryTransform(
  adapter: NativeSqliteAdapter,
  params: unknown,
  _context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const queryParams: unknown[] = [];
  try {
    const isCodeMode = _context.isCodeMode === true;
    const input = isCodeMode
      ? GeometryTransformCodeModeValidationSchema.parse(params)
      : GeometryTransformValidationSchema.parse(params);
    requireSpatialiteLoaded(adapter);

    const { normalizedOp, g1, g2, effectiveDistance, simplifyDist } =
      resolveTransformOperationAndInputs(input, isCodeMode);

    const { query, bufferTolerance } = buildTransformSqlAndParams({
      normalizedOp,
      g1,
      g2,
      effectiveDistance,
      simplifyDist,
      simplifyTolerance: input.simplifyTolerance,
      queryParams,
    });

    const result = await adapter.executeReadQuery(query, queryParams);
    const wktResult = rowStringOrNull(result.rows?.[0], "result");

    if (wktResult === null || wktResult === undefined) {
      return await handleNullTransformResult(adapter, {
        normalizedOp,
        g1,
        g2,
        rawGeometry1: input.geometry1,
        rawGeometry2: input.geometry2,
        effectiveDistance,
        bufferTolerance,
        simplifyDist,
      });
    }

    return {
      success: true,
      operation: normalizedOp,
      result: wktResult,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (params: unknown, _context: RequestContext) =>
      handleGeometryTransform(adapter, params, _context),
  };
}
