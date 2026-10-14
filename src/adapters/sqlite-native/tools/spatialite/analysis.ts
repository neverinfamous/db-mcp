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
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  SpatialiteAnalyzeOutputSchema,
} from "../../../sqlite/schemas/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { ensureSpatialite } from "./loader.js";
import {
  SpatialAnalysisSchema,
  VALID_ANALYSIS_TYPES,
} from "./schemas.js";

const IDENT_SEGMENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

interface ParsedSpatialIdentifier {
  unquoted: string;
  wasSingleQuoted: boolean;
  schema?: string;
  name: string;
}

/**
 * Validate a table or column identifier, supporting standard identifiers,
 * outer-quoted identifiers, schema-qualified tables, and dotted names (`dot.table`, `.lead_table`, `my.geom`).
 */
function parseSpatialIdentifier(raw: string): ParsedSpatialIdentifier {
  if (typeof raw !== "string") {
    throw new ValidationError("Invalid identifier", "VALIDATION_ERROR");
  }
  const trimmed = raw.trim();
  if (trimmed === "" || raw.includes("\x00") || trimmed.length > 255) {
    throw new ValidationError(
      `Invalid identifier "${raw.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }

  const parsedRef = parseTableReference(trimmed);
  const unquotedWhole = unquoteIdentifier(trimmed);
  const wasOuterQuoted =
    parsedRef.schema === undefined && unquotedWhole !== trimmed;

  if (wasOuterQuoted) {
    if (unquotedWhole.trim() === "" || unquotedWhole.length > 255) {
      throw new ValidationError(
        `Invalid identifier "${raw.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    const checkStr = unquotedWhole.startsWith(".")
      ? unquotedWhole.slice(1)
      : unquotedWhole;
    const parts = checkStr.split(".");
    if (
      parts.length === 0 ||
      parts.some((p) => !IDENT_SEGMENT_RE.test(p))
    ) {
      throw new ValidationError(
        `Invalid identifier "${unquotedWhole.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return {
      unquoted: unquotedWhole,
      wasSingleQuoted: true,
      name: unquotedWhole,
    };
  }

  if (trimmed.startsWith(".")) {
    const rest = trimmed.slice(1);
    if (!IDENT_SEGMENT_RE.test(rest)) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return {
      unquoted: trimmed,
      wasSingleQuoted: true,
      name: trimmed,
    };
  }

  if (parsedRef.schema !== undefined) {
    if (
      !IDENT_SEGMENT_RE.test(parsedRef.schema) ||
      !IDENT_SEGMENT_RE.test(parsedRef.table)
    ) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return {
      unquoted: `${parsedRef.schema}.${parsedRef.table}`,
      wasSingleQuoted: false,
      schema: parsedRef.schema,
      name: parsedRef.table,
    };
  }

  if (!IDENT_SEGMENT_RE.test(unquotedWhole)) {
    throw new ValidationError(
      `Invalid identifier "${trimmed.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }

  return {
    unquoted: unquotedWhole,
    wasSingleQuoted: false,
    name: unquotedWhole,
  };
}

interface ResolvedSpatialTable {
  sqlExpr: string;
  canonicalKey: string;
  pragmaSchema: string;
  pragmaTable: string;
}

/**
 * Resolve table identifier into safe SQL expression and canonical comparison key.
 * Only executes a catalog lookup when an unquoted dot is present (e.g. `main.places` vs `dot.places`).
 */
async function resolveSpatialTable(
  adapter: NativeSqliteAdapter,
  rawTable: string,
): Promise<ResolvedSpatialTable> {
  const parsed = parseSpatialIdentifier(rawTable);
  if (parsed.schema === undefined || parsed.wasSingleQuoted) {
    return {
      sqlExpr: quoteSingleIdentifier(parsed.unquoted),
      canonicalKey: `main.${parsed.unquoted.toLowerCase()}`,
      pragmaSchema: "main",
      pragmaTable: parsed.unquoted,
    };
  }

  // Unquoted `prefix.name`: check if a literal table/view `prefix.name` exists in temp or main
  const literalName = parsed.unquoted;
  const prefixLower = parsed.schema.toLowerCase();
  if (prefixLower !== "main" && prefixLower !== "temp") {
    try {
      const tempCheck = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
        [literalName],
      );
      if ((tempCheck.rows?.length ?? 0) > 0) {
        return {
          sqlExpr: `"temp".${quoteSingleIdentifier(literalName)}`,
          canonicalKey: `temp.${literalName.toLowerCase()}`,
          pragmaSchema: "temp",
          pragmaTable: literalName,
        };
      }
      const mainCheck = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
        [literalName],
      );
      if ((mainCheck.rows?.length ?? 0) > 0) {
        return {
          sqlExpr: quoteSingleIdentifier(literalName),
          canonicalKey: `main.${literalName.toLowerCase()}`,
          pragmaSchema: "main",
          pragmaTable: literalName,
        };
      }
    } catch {
      // Fall through to schema.table interpretation
    }
  }

  const sqlExpr =
    prefixLower === "main"
      ? quoteSingleIdentifier(parsed.name)
      : `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.name)}`;
  return {
    sqlExpr,
    canonicalKey: `${prefixLower}.${parsed.name.toLowerCase()}`,
    pragmaSchema: parsed.schema,
    pragmaTable: parsed.name,
  };
}

/**
 * Resolve column identifier into safe quoted SQL identifier and unquoted column name.
 */
function resolveSpatialColumn(
  rawColumn: string,
  tableNameForQualifier?: string,
): { sqlIdent: string; colName: string } {
  const parsed = parseSpatialIdentifier(rawColumn);
  if (
    parsed.schema !== undefined &&
    !parsed.wasSingleQuoted &&
    parsed.schema.toLowerCase() === tableNameForQualifier?.toLowerCase()
  ) {
    return {
      sqlIdent: quoteSingleIdentifier(parsed.name),
      colName: parsed.name,
    };
  }
  return {
    sqlIdent: quoteSingleIdentifier(parsed.unquoted),
    colName: parsed.unquoted,
  };
}

/**
 * Inspect `pragma_table_info` for a `WITHOUT ROWID` table or `VIEW` to validate geometry column
 * existence and build a row identifier expression (`s."id"`, `json_array(...)`, or `AsText(...)`).
 */
async function resolveFallbackRowIdExpr(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  expectedGeomCol: string,
): Promise<{ exprForAlias: (a: string) => string }> {
  const pragmaRes = await adapter.executeReadQuery(
    "SELECT name, pk FROM pragma_table_info(?, ?)",
    [tableInfo.pragmaTable, tableInfo.pragmaSchema],
  );
  const rows = pragmaRes.rows ?? [];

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
          );
          if (
            input.targetGeometryColumn !== undefined &&
            input.targetGeometryColumn !== ""
          ) {
            tgtGeomColInfo = resolveSpatialColumn(
              input.targetGeometryColumn,
              (tgtTableInfo ?? srcTableInfo).pragmaTable,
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
        const sameTable =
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
          if (/\b(?:[stab]\.)?rowid\b/i.test(msg)) {
            const srcFallback = await resolveFallbackRowIdExpr(
              adapter,
              srcTableInfo,
              geomColInfo.colName,
            );
            const tgtFallback = sameTable
              ? srcFallback
              : await resolveFallbackRowIdExpr(
                  adapter,
                  effectiveTgtTable,
                  effectiveTgtGeom.colName,
                );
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
