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
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import {
  SpatialiteAnalyzeOutputSchema,
} from "../../../sqlite/schemas/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  resolveSpatialColumn,
  resolveSpatialTable,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import { ensureSpatialite } from "./loader.js";
import {
  SpatialAnalysisSchema,
  VALID_ANALYSIS_TYPES,
} from "./schemas.js";

/**
 * Inspect `pragma_table_info` for a `WITHOUT ROWID` table or `VIEW` to validate geometry column
 * existence and build a row identifier expression (`s."id"`, `json_array(...)`, or `AsText(...)`).
 */
async function resolveFallbackRowIdExpr(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  expectedGeomCol: string,
  allowRowidProbe = false,
): Promise<{ exprForAlias: (a: string) => string }> {
  const pragmaRes = await adapter.executeReadQuery(
    "SELECT name, pk FROM pragma_table_info(?, ?)",
    [tableInfo.pragmaTable, tableInfo.pragmaSchema],
  );
  let rows = pragmaRes.rows ?? [];
  if (
    rows.length === 0 &&
    !tableInfo.hasExplicitSchema &&
    tableInfo.pragmaSchema === "main"
  ) {
    try {
      const tempPragmaRes = await adapter.executeReadQuery(
        "SELECT name, pk FROM pragma_table_info(?, 'temp')",
        [tableInfo.pragmaTable],
      );
      if ((tempPragmaRes.rows?.length ?? 0) > 0) {
        rows = tempPragmaRes.rows ?? [];
        tableInfo.pragmaSchema = "temp";
        tableInfo.canonicalKey = `temp.${tableInfo.pragmaTable.toLowerCase()}`;
      }
    } catch {
      // Ignore temp fallback failure
    }
  }

  const colNames: string[] = [];
  const pkCols: { name: string; pk: number }[] = [];

  for (const r of rows) {
    const cName = typeof r["name"] === "string" ? r["name"] : "";
    const pkVal = typeof r["pk"] === "number" ? r["pk"] : Number(r["pk"] ?? 0);
    if (cName !== "") {
      colNames.push(cName);
      if (pkVal > 0) {
        pkCols.push({ name: cName, pk: pkVal });
      }
    }
  }

  if (
    colNames.length > 0 &&
    !colNames.some((c) => c.toLowerCase() === expectedGeomCol.toLowerCase())
  ) {
    throw new ResourceNotFoundError(
      `Column '${expectedGeomCol}' not found`,
      "COLUMN_NOT_FOUND",
      {
        resourceType: "column",
        resourceName: expectedGeomCol,
        suggestion:
          "Column not found. Use sqlite_describe_table to see available columns.",
      },
    );
  }

  pkCols.sort((x, y) => x.pk - y.pk);

  if (pkCols.length === 1 && pkCols[0] !== undefined) {
    const quotedPk = quoteSingleIdentifier(pkCols[0].name);
    return {
      exprForAlias: (a: string) => `${a}.${quotedPk}`,
    };
  }
  if (pkCols.length > 1) {
    return {
      exprForAlias: (a: string) =>
        `json_array(${pkCols.map((p) => `${a}.${quoteSingleIdentifier(p.name)}`).join(", ")})`,
    };
  }

  const idCol = colNames.find(
    (c) => c.toLowerCase() === "id" || c.toLowerCase() === "rowid",
  );
  if (idCol !== undefined) {
    const quotedId = quoteSingleIdentifier(idCol);
    return {
      exprForAlias: (a: string) => `${a}.${quotedId}`,
    };
  }

  if (allowRowidProbe) {
    try {
      await adapter.executeReadQuery(
        `SELECT rowid FROM ${tableInfo.sqlExpr} LIMIT 0`,
      );
      return {
        exprForAlias: (a: string) => `${a}.rowid`,
      };
    } catch {
      // Table or view does not support .rowid pseudocolumn
    }
  }

  const nonGeomCols = colNames.filter(
    (c) => c.toLowerCase() !== expectedGeomCol.toLowerCase(),
  );
  if (nonGeomCols.length === 1 && nonGeomCols[0] !== undefined) {
    const quotedCol = quoteSingleIdentifier(nonGeomCols[0]);
    return {
      exprForAlias: (a: string) => `${a}.${quotedCol}`,
    };
  }
  const keyCol = nonGeomCols.find((c) =>
    /(?:^|_)(?:id|key|code|uuid|name|label)$/i.test(c),
  );
  if (keyCol !== undefined) {
    const quotedKey = quoteSingleIdentifier(keyCol);
    return {
      exprForAlias: (a: string) => `${a}.${quotedKey}`,
    };
  }
  if (nonGeomCols.length > 1) {
    return {
      exprForAlias: (a: string) =>
        `json_array(${nonGeomCols.map((c) => `${a}.${quoteSingleIdentifier(c)}`).join(", ")})`,
    };
  }

  const quotedGeom = quoteSingleIdentifier(expectedGeomCol);
  return {
    exprForAlias: (a: string) => `AsText(${a}.${quotedGeom})`,
  };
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const aliased = resolveAliases(params, {
          type: "analysisType",
          analysis: "analysisType",
          table: "sourceTable",
          tableName: "sourceTable",
          source: "sourceTable",
          target: "targetTable",
          geomColumn: "geometryColumn",
          column: "geometryColumn",
          sourceGeometryColumn: "geometryColumn",
          sourceColumn: "geometryColumn",
          targetGeomColumn: "targetGeometryColumn",
          targetColumn: "targetGeometryColumn",
          maxRows: "limit",
        });
        const input = SpatialAnalysisSchema.parse(aliased);

        ensureSpatialite(adapter);

        const analysisType = input.analysisType.trim().toLowerCase();

        // Handler-level enum validation (schema uses z.string() to avoid SDK raw MCP errors)
        if (
          !VALID_ANALYSIS_TYPES.some((type) => type === analysisType)
        ) {
          return {
            success: false,
            error: `Invalid analysisType: '${input.analysisType.substring(0, 50)}'. Must be one of: ${VALID_ANALYSIS_TYPES.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        let srcTableInfo: ResolvedSpatialTable;
        let tgtTableInfo: ResolvedSpatialTable | undefined;
        let geomColInfo: { sqlIdent: string; colName: string };
        let tgtGeomColInfo: { sqlIdent: string; colName: string } | undefined;

        try {
          srcTableInfo = await resolveSpatialTable(adapter, input.sourceTable);
          if (input.targetTable !== undefined && input.targetTable !== "") {
            tgtTableInfo = await resolveSpatialTable(adapter, input.targetTable);
          }
          geomColInfo = resolveSpatialColumn(
            input.geometryColumn,
            srcTableInfo.pragmaTable,
            input.sourceTable,
          );
          if (
            input.targetGeometryColumn !== undefined &&
            input.targetGeometryColumn !== ""
          ) {
            tgtGeomColInfo = resolveSpatialColumn(
              input.targetGeometryColumn,
              (tgtTableInfo ?? srcTableInfo).pragmaTable,
              input.targetTable ?? input.sourceTable,
            );
          }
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
        const geomCol = geomColInfo.sqlIdent;
        const tgtGeomCol = effectiveTgtGeom.sqlIdent;
        const srcTable = srcTableInfo.sqlExpr;
        const tgtTable = effectiveTgtTable.sqlExpr;

        if (
          tgtTableInfo !== undefined &&
          srcTableInfo.pragmaTable.toLowerCase() ===
            effectiveTgtTable.pragmaTable.toLowerCase() &&
          Boolean(srcTableInfo.hasExplicitSchema) !==
            Boolean(effectiveTgtTable.hasExplicitSchema)
        ) {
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
                  r["name"].toLowerCase() ===
                    unqualifiedInfo.pragmaTable.toLowerCase(),
              );
            if (hasTempMatch) {
              unqualifiedInfo.pragmaSchema = "temp";
              unqualifiedInfo.canonicalKey = `temp.${unqualifiedInfo.pragmaTable.toLowerCase()}`;
            }
          } catch {
            // Ignore temp catalog check failure
          }
        }

        let sameTable =
          srcTableInfo.canonicalKey === effectiveTgtTable.canonicalKey;

        const buildQuery = (
          srcIdExprFn: (alias: string) => string,
          tgtIdExprFn: (alias: string) => string,
        ): string => {
          switch (analysisType) {
            case "spatial_extent": {
              return `SELECT
              MbrMinX(Extent(${geomCol})) as min_x,
              MbrMinY(Extent(${geomCol})) as min_y,
              MbrMaxX(Extent(${geomCol})) as max_x,
              MbrMaxY(Extent(${geomCol})) as max_y,
              COUNT(MbrMinX(${geomCol})) as feature_count
            FROM ${srcTable}`;
            }

            case "nearest_neighbor": {
              const sId = srcIdExprFn("s");
              const tId = tgtIdExprFn("t");
              const selfFilter =
                sameTable && input.excludeSelf ? `WHERE ${sId} != ${tId}` : "";
              const geomColumns = input.includeGeometry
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
            ORDER BY distance, source_id, target_id LIMIT ${input.limit}`;
            }

            case "point_in_polygon": {
              const sId = srcIdExprFn("s");
              const tId = tgtIdExprFn("t");
              const geomCols = input.includeGeometry
                ? `, AsText(s.${geomCol}) as source_geom, AsText(t.${tgtGeomCol}) as target_geom`
                : "";
              return `SELECT
              ${sId} as source_id, ${tId} as target_id${geomCols}
            FROM ${srcTable} s, ${tgtTable} t
            WHERE ST_Within(s.${geomCol}, t.${tgtGeomCol}) = 1
            ORDER BY source_id, target_id LIMIT ${input.limit}`;
            }

            case "distance_matrix": {
              const aId = srcIdExprFn("a");
              const bId = tgtIdExprFn("b");
              const dmFilter =
                sameTable && input.excludeSelf ? `WHERE ${aId} != ${bId}` : "";
              const geomCols = input.includeGeometry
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
            ORDER BY distance, id1, id2 LIMIT ${input.limit}`;
            }

            default:
              return "SELECT 1";
          }
        };

        const query = buildQuery(
          (a) => `${a}.rowid`,
          (a) => `${a}.rowid`,
        );

        let result;
        try {
          result = await adapter.executeReadQuery(query, queryParams);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          // Fallback when source or target is a WITHOUT ROWID table or VIEW (no .rowid pseudocolumn)
          const rowidErrMatch = /\b(?:([stab])\.)?rowid\b/i.exec(msg);
          if (rowidErrMatch) {
            const failedAlias = rowidErrMatch[1]?.toLowerCase();
            const srcAllowRowid =
              !sameTable && (failedAlias === "t" || failedAlias === "b");
            const tgtAllowRowid =
              !sameTable && (failedAlias === "s" || failedAlias === "a");
            const srcFallback = await resolveFallbackRowIdExpr(
              adapter,
              srcTableInfo,
              geomColInfo.colName,
              srcAllowRowid,
            );
            const tgtFallback = sameTable
              ? srcFallback
              : await resolveFallbackRowIdExpr(
                  adapter,
                  effectiveTgtTable,
                  effectiveTgtGeom.colName,
                  tgtAllowRowid,
                );
            sameTable =
              srcTableInfo.canonicalKey === effectiveTgtTable.canonicalKey;
            if (
              sameTable &&
              effectiveTgtGeom.colName.toLowerCase() !==
                geomColInfo.colName.toLowerCase()
            ) {
              await resolveFallbackRowIdExpr(
                adapter,
                effectiveTgtTable,
                effectiveTgtGeom.colName,
              );
            }
            const fallbackQuery = buildQuery(
              srcFallback.exprForAlias,
              tgtFallback.exprForAlias,
            );
            result = await adapter.executeReadQuery(fallbackQuery, queryParams);
          } else {
            throw err;
          }
        }

        return {
          success: true,
          analysisType,
          rowCount: result.rows?.length ?? 0,
          results: result.rows,
        };
      } catch (error: unknown) {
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
    },
  };
}
