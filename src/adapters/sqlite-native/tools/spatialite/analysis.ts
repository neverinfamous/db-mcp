/**
 * SpatiaLite Analysis & Import Tool Implementations
 *
 * Spatial analysis, geometry transforms, and data import tools.
 * - sqlite_spatialite_analyze
 * - sqlite_spatialite_transform
 * - sqlite_spatialite_import
 */

import type {
  RequestContext,
  ToolDefinition,
} from "../../../../types/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  SpatialiteAnalyzeOutputSchema,
} from "../../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  resolveSpatialAnalysisTargets,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import { deriveAnalysisTablesFromColumns } from "./fallback-rowid.js";
import { requireSpatialiteLoaded } from "./loader.js";
import {
  SpatialAnalysisCodeModeValidationSchema,
  SpatialAnalysisPreDeriveCodeModeSchema,
  SpatialAnalysisPreDeriveSchema,
  SpatialAnalysisSchema,
  SpatialAnalysisValidationSchema,
  VALID_ANALYSIS_TYPES,
} from "./schemas.js";
import {
  applyAnalysisSchemaQualification,
  executeSpatialAnalysisWithFallback,
  formatSpatialAnalysisError,
  reconcileUnqualifiedTempKey,
} from "./analysis-helpers.js";

async function resolveValidatedAnalysisRun(
  adapter: NativeSqliteAdapter,
  input: ReturnType<typeof SpatialAnalysisValidationSchema.parse>,
  analysisType: string,
  rawGeometryColumnProvided: boolean,
  rawTargetGeometryColumnProvided: boolean,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  let srcTableInfo: ResolvedSpatialTable;
  let tgtTableInfo: ResolvedSpatialTable | undefined;
  let geomColInfo: { sqlIdent: string; colName: string };
  let tgtGeomColInfo: { sqlIdent: string; colName: string } | undefined;

  try {
    ({ srcTableInfo, tgtTableInfo, geomColInfo, tgtGeomColInfo } =
      await resolveSpatialAnalysisTargets(
        adapter,
        input,
        analysisType,
        rawGeometryColumnProvided,
        rawTargetGeometryColumnProvided,
        isCodeMode,
      ));
  } catch (e) {
    return {
      success: false,
      error: e instanceof Error ? e.message : "Invalid identifier",
      code: "VALIDATION_ERROR",
      category: "validation" as const,
      recoverable: false,
    };
  }

  if (analysisType === "point_in_polygon" && !tgtTableInfo) {
    return {
      success: false,
      error:
        "Missing required parameter 'targetTable' for point in polygon analysis",
      code: "VALIDATION_ERROR",
      category: "validation" as const,
      recoverable: false,
    };
  }

  const effectiveTgtTable = tgtTableInfo ?? srcTableInfo;
  const effectiveTgtGeom = tgtGeomColInfo ?? geomColInfo;
  await reconcileUnqualifiedTempKey(
    adapter,
    srcTableInfo,
    tgtTableInfo,
    effectiveTgtTable,
  );

  const result = await executeSpatialAnalysisWithFallback(
    adapter,
    {
      analysisType,
      srcTable: srcTableInfo.sqlExpr,
      tgtTable: effectiveTgtTable.sqlExpr,
      geomCol: geomColInfo.sqlIdent,
      tgtGeomCol: effectiveTgtGeom.sqlIdent,
      sameTable: srcTableInfo.canonicalKey === effectiveTgtTable.canonicalKey,
      excludeSelf: input.excludeSelf,
      includeGeometry: input.includeGeometry,
      limit: input.limit,
    },
    srcTableInfo,
    effectiveTgtTable,
    geomColInfo.colName,
    effectiveTgtGeom.colName,
    [],
  );

  return {
    success: true,
    analysisType,
    rowCount: result.rows?.length ?? 0,
    results: result.rows,
  };
}

async function handleSpatialAnalysis(
  adapter: NativeSqliteAdapter,
  params: unknown,
  _context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = _context.isCodeMode === true;
    const prepared = isCodeMode
      ? SpatialAnalysisPreDeriveCodeModeSchema.parse(params)
      : SpatialAnalysisPreDeriveSchema.parse(params);
    const aliased: Record<string, unknown> = { ...prepared };
    if (isCodeMode) {
      await deriveAnalysisTablesFromColumns(aliased, adapter);
    }
    const { rawGeometryColumnProvided, rawTargetGeometryColumnProvided } =
      applyAnalysisSchemaQualification(aliased);
    const input = isCodeMode
      ? SpatialAnalysisCodeModeValidationSchema.parse(aliased)
      : SpatialAnalysisValidationSchema.parse(aliased);

    requireSpatialiteLoaded(adapter);

    const analysisType = isCodeMode
      ? unquoteIdentifier(input.analysisType.trim())
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_")
      : input.analysisType.trim().toLowerCase();

    if (!VALID_ANALYSIS_TYPES.some((type) => type === analysisType)) {
      return {
        success: false,
        error: `Invalid analysisType: '${input.analysisType.substring(0, 50)}'. Must be one of: ${VALID_ANALYSIS_TYPES.join(", ")}`,
        code: "VALIDATION_ERROR",
        category: "validation" as const,
        recoverable: false,
      };
    }

    return await resolveValidatedAnalysisRun(
      adapter,
      input,
      analysisType,
      rawGeometryColumnProvided,
      rawTargetGeometryColumnProvided,
      isCodeMode,
    );
  } catch (error: unknown) {
    return formatSpatialAnalysisError(error);
  }
}

/**
 * Spatial analysis
 */
export function createSpatialAnalysisTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_analyze",
    description:
      "Perform spatial analysis: nearest neighbor, point in polygon, distance matrix, spatial_extent. For point_in_polygon, sourceTable should contain POINTs and targetTable should contain POLYGONs.",
    group: "geo",
    inputSchema: SpatialAnalysisSchema,
    outputSchema: SpatialiteAnalyzeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("SpatiaLite Analyze"),
    handler: (params: unknown, _context: RequestContext) =>
      handleSpatialAnalysis(adapter, params, _context),
  };
}
