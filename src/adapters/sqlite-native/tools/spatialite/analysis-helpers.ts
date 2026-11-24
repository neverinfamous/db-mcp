/**
 * SpatiaLite Analysis Helper Functions
 */

import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseSpatialIdentifier,
  resolveFallbackRowIdExpr,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import { hasShadowedRowid } from "./fallback-rowid.js";

function validateExplicitSchema(rawSchemaVal: unknown): void {
  if (typeof rawSchemaVal !== "string") return;
  const trimmedSchema = rawSchemaVal.trim();
  if (trimmedSchema === "") {
    throw new ValidationError(
      "Invalid identifier: schema cannot be empty.",
      "VALIDATION_ERROR",
    );
  }
  const schemaClean = unquoteIdentifier(trimmedSchema).trim();
  if (schemaClean === "") {
    throw new ValidationError(
      "Invalid identifier: schema cannot be empty.",
      "VALIDATION_ERROR",
    );
  }
  const parsed = parseSpatialIdentifier(trimmedSchema);
  if (parsed.schema !== undefined || parsed.unquoted.includes(".")) {
    throw new ValidationError(
      `Invalid schema identifier "${trimmedSchema.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }
}

function qualifyAnalysisTableWithSchema(
  rawTbl: string,
  rawSchemaVal: unknown,
): string {
  if (typeof rawSchemaVal !== "string") return rawTbl;
  const schemaClean = unquoteIdentifier(rawSchemaVal.trim()).trim();
  const tblTrimmed = rawTbl.trim();
  const parsedRef = parseTableReference(tblTrimmed);
  if (parsedRef.schema === undefined || parsedRef.schema === "") {
    const tblUnquoted = unquoteIdentifier(tblTrimmed);
    const quotedTbl =
      tblUnquoted.includes(".") || tblUnquoted.startsWith(".")
        ? `"${tblUnquoted.replace(/"/g, '""')}"`
        : tblTrimmed;
    return `${schemaClean}.${quotedTbl}`;
  }
  if (parsedRef.schema.toLowerCase() !== schemaClean.toLowerCase()) {
    const tblUnquoted = unquoteIdentifier(tblTrimmed);
    return `${schemaClean}."${tblUnquoted.replace(/"/g, '""')}"`;
  }
  return rawTbl;
}

export function applyAnalysisSchemaQualification(
  aliased: Record<string, unknown>,
): {
  rawGeometryColumnProvided: boolean;
  rawTargetGeometryColumnProvided: boolean;
} {
  const rawSchema = aliased["schema"];
  validateExplicitSchema(rawSchema);
  validateExplicitSchema(aliased["sourceSchema"]);
  validateExplicitSchema(aliased["targetSchema"]);
  const srcSchema = aliased["sourceSchema"] ?? rawSchema;
  const tgtSchema = aliased["targetSchema"] ?? rawSchema;
  if (typeof aliased["sourceTable"] === "string") {
    aliased["sourceTable"] = qualifyAnalysisTableWithSchema(
      aliased["sourceTable"],
      srcSchema,
    );
  }
  if (
    typeof aliased["targetTable"] === "string" &&
    aliased["targetTable"].trim() !== ""
  ) {
    aliased["targetTable"] = qualifyAnalysisTableWithSchema(
      aliased["targetTable"],
      tgtSchema,
    );
  }
  Reflect.deleteProperty(aliased, "schema");
  Reflect.deleteProperty(aliased, "sourceSchema");
  Reflect.deleteProperty(aliased, "targetSchema");
  return {
    rawGeometryColumnProvided:
      typeof aliased["geometryColumn"] === "string" &&
      aliased["geometryColumn"].trim() !== "",
    rawTargetGeometryColumnProvided:
      typeof aliased["targetGeometryColumn"] === "string" &&
      aliased["targetGeometryColumn"].trim() !== "",
  };
}

export async function reconcileUnqualifiedTempKey(
  adapter: NativeSqliteAdapter,
  srcTableInfo: ResolvedSpatialTable,
  tgtTableInfo: ResolvedSpatialTable | undefined,
  effectiveTgtTable: ResolvedSpatialTable,
): Promise<void> {
  if (
    tgtTableInfo === undefined ||
    srcTableInfo.pragmaTable.toLowerCase() !==
      effectiveTgtTable.pragmaTable.toLowerCase() ||
    Boolean(srcTableInfo.hasExplicitSchema) ===
      Boolean(effectiveTgtTable.hasExplicitSchema)
  ) {
    return;
  }
  const unqualifiedInfo = srcTableInfo.hasExplicitSchema
    ? effectiveTgtTable
    : srcTableInfo;
  try {
    const tempCheck = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
      [unqualifiedInfo.pragmaTable],
    );
    const hasTempMatch =
      Array.isArray(tempCheck.rows) &&
      tempCheck.rows.some(
        (r) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === unqualifiedInfo.pragmaTable.toLowerCase(),
      );
    if (hasTempMatch) {
      unqualifiedInfo.pragmaSchema = "temp";
      unqualifiedInfo.canonicalKey = `temp.${unqualifiedInfo.pragmaTable.toLowerCase()}`;
    }
  } catch {
    // Ignore temp catalog check failure
  }
}

export interface AnalysisQuerySpec {
  analysisType: string;
  srcTable: string;
  tgtTable: string;
  geomCol: string;
  tgtGeomCol: string;
  sameTable: boolean;
  excludeSelf: boolean;
  includeGeometry: boolean;
  limit: number;
}

export function buildSpatialAnalysisQuery(
  spec: AnalysisQuerySpec,
  srcIdExprFn: (alias: string) => string,
  tgtIdExprFn: (alias: string) => string,
): string {
  const {
    analysisType,
    srcTable,
    tgtTable,
    geomCol,
    tgtGeomCol,
    sameTable,
    excludeSelf,
    includeGeometry,
    limit,
  } = spec;
  switch (analysisType) {
    case "spatial_extent":
      return `SELECT
              MbrMinX(Extent(${geomCol})) as min_x,
              MbrMinY(Extent(${geomCol})) as min_y,
              MbrMaxX(Extent(${geomCol})) as max_x,
              MbrMaxY(Extent(${geomCol})) as max_y,
              COUNT(MbrMinX(${geomCol})) as feature_count
            FROM ${srcTable}`;

    case "nearest_neighbor": {
      const sId = srcIdExprFn("s");
      const tId = tgtIdExprFn("t");
      const selfFilter = sameTable && excludeSelf ? `WHERE ${sId} != ${tId}` : "";
      const geomColumns = includeGeometry
        ? `, AsText(s.${geomCol}) as source_geom, AsText(t.${tgtGeomCol}) as target_geom`
        : "";
      const baseFilter = `ST_Distance(s.${geomCol}, t.${tgtGeomCol}) IS NOT NULL`;
      const combinedFilter = selfFilter
        ? `${selfFilter} AND ${baseFilter}`
        : `WHERE ${baseFilter}`;
      return `SELECT
              ${sId} as source_id, ${tId} as target_id,
              ST_Distance(s.${geomCol}, t.${tgtGeomCol}) as distance${geomColumns}
            FROM ${srcTable} s, ${tgtTable} t
            ${combinedFilter}
            ORDER BY distance, source_id, target_id LIMIT ${limit}`;
    }

    case "point_in_polygon": {
      const sId = srcIdExprFn("s");
      const tId = tgtIdExprFn("t");
      const geomCols = includeGeometry
        ? `, AsText(s.${geomCol}) as source_geom, AsText(t.${tgtGeomCol}) as target_geom`
        : "";
      return `SELECT
              ${sId} as source_id, ${tId} as target_id${geomCols}
            FROM ${srcTable} s, ${tgtTable} t
            WHERE ST_Within(s.${geomCol}, t.${tgtGeomCol}) = 1
            ORDER BY source_id, target_id LIMIT ${limit}`;
    }

    case "distance_matrix": {
      const aId = srcIdExprFn("a");
      const bId = tgtIdExprFn("b");
      const dmFilter = sameTable && excludeSelf ? `WHERE ${aId} != ${bId}` : "";
      const geomCols = includeGeometry
        ? `, AsText(a.${geomCol}) as source_geom, AsText(b.${tgtGeomCol}) as target_geom`
        : "";
      const baseDmFilter = `ST_Distance(a.${geomCol}, b.${tgtGeomCol}) IS NOT NULL`;
      const combinedDmFilter = dmFilter
        ? `${dmFilter} AND ${baseDmFilter}`
        : `WHERE ${baseDmFilter}`;
      return `SELECT ${aId} as id1, ${bId} as id2,
              ST_Distance(a.${geomCol}, b.${tgtGeomCol}) as distance${geomCols}
            FROM ${srcTable} a, ${tgtTable} b
            ${combinedDmFilter}
            ORDER BY distance, id1, id2 LIMIT ${limit}`;
    }

    default:
      return "SELECT 1";
  }
}

export async function resolveInitialAnalysisIdFns(
  adapter: NativeSqliteAdapter,
  analysisType: string,
  srcTableInfo: ResolvedSpatialTable,
  effectiveTgtTable: ResolvedSpatialTable,
  geomColName: string,
  effectiveTgtGeomColName: string,
  sameTable: boolean,
): Promise<{
  srcIdFn: (alias: string) => string;
  tgtIdFn: (alias: string) => string;
  usedFallbackId: boolean;
}> {
  let srcIdFn: (alias: string) => string = (a) => `${a}.rowid`;
  let tgtIdFn: (alias: string) => string = (a) => `${a}.rowid`;
  let usedFallbackId = false;

  if (analysisType === "spatial_extent") {
    return { srcIdFn, tgtIdFn, usedFallbackId };
  }

  const srcShadowed = await hasShadowedRowid(adapter, srcTableInfo);
  const tgtShadowed = sameTable
    ? srcShadowed
    : await hasShadowedRowid(adapter, effectiveTgtTable);
  if (srcShadowed) {
    srcIdFn = (
      await resolveFallbackRowIdExpr(adapter, srcTableInfo, geomColName, false, true)
    ).exprForAlias;
    usedFallbackId = true;
  }
  if (sameTable) {
    tgtIdFn = srcIdFn;
  } else if (tgtShadowed) {
    tgtIdFn = (
      await resolveFallbackRowIdExpr(
        adapter,
        effectiveTgtTable,
        effectiveTgtGeomColName,
        false,
        true,
      )
    ).exprForAlias;
    usedFallbackId = true;
  }
  return { srcIdFn, tgtIdFn, usedFallbackId };
}

async function retryAnalysisQueryWithoutRowid(
  adapter: NativeSqliteAdapter,
  spec: AnalysisQuerySpec,
  srcTableInfo: ResolvedSpatialTable,
  effectiveTgtTable: ResolvedSpatialTable,
  geomColName: string,
  tgtGeomColName: string,
  queryParams: unknown[],
  err: unknown,
): Promise<{
  result: { rows?: Record<string, unknown>[] };
  srcIdFn: (a: string) => string;
  tgtIdFn: (a: string) => string;
}> {
  const msg = err instanceof Error ? err.message : String(err);
  const rowidErrMatch = /\b(?:([stab])\.)?rowid\b/i.exec(msg);
  if (!rowidErrMatch) {
    throw err;
  }
  const failedAlias = rowidErrMatch[1]?.toLowerCase();
  const srcAllowRowid =
    !spec.sameTable && (failedAlias === "t" || failedAlias === "b");
  const tgtAllowRowid =
    !spec.sameTable && (failedAlias === "s" || failedAlias === "a");
  const srcFallback = await resolveFallbackRowIdExpr(
    adapter,
    srcTableInfo,
    geomColName,
    srcAllowRowid,
  );
  const tgtFallback = spec.sameTable
    ? srcFallback
    : await resolveFallbackRowIdExpr(
        adapter,
        effectiveTgtTable,
        tgtGeomColName,
        tgtAllowRowid,
      );
  spec.sameTable = srcTableInfo.canonicalKey === effectiveTgtTable.canonicalKey;
  if (
    spec.sameTable &&
    tgtGeomColName.toLowerCase() !== geomColName.toLowerCase()
  ) {
    await resolveFallbackRowIdExpr(adapter, effectiveTgtTable, tgtGeomColName);
  }
  const srcIdFn = srcFallback.exprForAlias;
  const tgtIdFn = tgtFallback.exprForAlias;
  const result = await adapter.executeReadQuery(
    buildSpatialAnalysisQuery(spec, srcIdFn, tgtIdFn),
    queryParams,
  );
  return { result, srcIdFn, tgtIdFn };
}

export async function executeSpatialAnalysisWithFallback(
  adapter: NativeSqliteAdapter,
  spec: AnalysisQuerySpec,
  srcTableInfo: ResolvedSpatialTable,
  effectiveTgtTable: ResolvedSpatialTable,
  geomColName: string,
  tgtGeomColName: string,
  queryParams: unknown[],
): Promise<{ rows?: Record<string, unknown>[] }> {
  const initialIds = await resolveInitialAnalysisIdFns(
    adapter,
    spec.analysisType,
    srcTableInfo,
    effectiveTgtTable,
    geomColName,
    tgtGeomColName,
    spec.sameTable,
  );
  let { srcIdFn, tgtIdFn, usedFallbackId } = initialIds;

  let result;
  try {
    result = await adapter.executeReadQuery(
      buildSpatialAnalysisQuery(spec, srcIdFn, tgtIdFn),
      queryParams,
    );
  } catch (err: unknown) {
    const retried = await retryAnalysisQueryWithoutRowid(
      adapter,
      spec,
      srcTableInfo,
      effectiveTgtTable,
      geomColName,
      tgtGeomColName,
      queryParams,
      err,
    );
    result = retried.result;
    srcIdFn = retried.srcIdFn;
    tgtIdFn = retried.tgtIdFn;
    usedFallbackId = true;
  }

  if (
    usedFallbackId &&
    spec.limit > 0 &&
    ((result.rows?.length ?? 0) === 0 ||
      result.rows?.some(
        (r) =>
          r["source_id"] === null ||
          r["target_id"] === null ||
          r["id1"] === null ||
          r["id2"] === null,
      ))
  ) {
    const coalesceSrc = (a: string): string =>
      `COALESCE(${srcIdFn(a)}, AsText(${a}.${spec.geomCol}))`;
    const coalesceTgt = (a: string): string =>
      `COALESCE(${tgtIdFn(a)}, AsText(${a}.${spec.tgtGeomCol}))`;
    result = await adapter.executeReadQuery(
      buildSpatialAnalysisQuery(spec, coalesceSrc, coalesceTgt),
      queryParams,
    );
    if ((result.rows?.length ?? 0) === 0 && spec.sameTable && spec.excludeSelf) {
      result = await adapter.executeReadQuery(
        buildSpatialAnalysisQuery(
          spec,
          (a: string) => `AsText(${a}.${spec.geomCol})`,
          (a: string) => `AsText(${a}.${spec.tgtGeomCol})`,
        ),
        queryParams,
      );
    }
  }
  return result;
}

export function formatSpatialAnalysisError(error: unknown): ErrorResponse {
  const formatted = formatHandlerError(error);
  if (
    formatted.code === "COLUMN_NOT_FOUND" &&
    typeof formatted.error === "string"
  ) {
    const aliasMatch =
      /^Column '[stab]\.([^']+)' not found$/i.exec(formatted.error) ??
      /no such column:\s*[stab]\.([^\s'"]+)/i.exec(formatted.error);
    if (aliasMatch?.[1] !== undefined) {
      const cleanCol = aliasMatch[1];
      formatted.error = `Column '${cleanCol}' not found`;
      formatted.details = {
        ...(formatted.details ?? {}),
        resourceType: "column",
        resourceName: cleanCol,
      };
    }
  }
  return formatted;
}
