/**
 * SpatiaLite Table & Column Identifier Resolution Helpers
 *
 * Supports standard identifiers, outer-quoted identifiers, schema-qualified
 * tables (`main.places`, `temp.places`), and dotted names (`dot.table`, `.lead_table`, `my.geom`).
 */

import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  existsInTempOrMainCatalog,
  parseSpatialIdentifier,
  resolveSpatialColumn,
  type ParsedSpatialIdentifier,
  type ResolvedSpatialTable,
} from "./identifiers-helpers.js";

export {
  parseSpatialIdentifier,
  resolveSpatialColumn,
  type ParsedSpatialIdentifier,
  type ResolvedSpatialTable,
} from "./identifiers-helpers.js";

/**
 * Resolve table identifier into safe SQL expression and canonical comparison key.
 * Only executes a catalog lookup when an unquoted dot is present (e.g. `main.places` vs `dot.places`).
 */
export async function resolveSpatialTable(
  adapter: NativeSqliteAdapter,
  rawTable: string,
): Promise<ResolvedSpatialTable> {
  const parsed: ParsedSpatialIdentifier = parseSpatialIdentifier(rawTable);
  if (parsed.schema === undefined || parsed.wasSingleQuoted) {
    if (parsed.wasSingleQuoted) {
      const schemaPrefixMatch = /^(main|temp)\.(.+)$/i.exec(parsed.unquoted);
      if (
        schemaPrefixMatch?.[1] !== undefined &&
        schemaPrefixMatch[2] !== undefined
      ) {
        const schemaCandidate = schemaPrefixMatch[1];
        const tableCandidate = schemaPrefixMatch[2];
        const existingLoc = await existsInTempOrMainCatalog(
          adapter,
          parsed.unquoted,
        );
        if (existingLoc === null) {
          return {
            sqlExpr: `${quoteSingleIdentifier(schemaCandidate)}.${quoteSingleIdentifier(tableCandidate)}`,
            canonicalKey: `${schemaCandidate.toLowerCase()}.${tableCandidate.toLowerCase()}`,
            pragmaSchema: schemaCandidate,
            pragmaTable: tableCandidate,
            hasExplicitSchema: true,
          };
        }
      }
    }
    return {
      sqlExpr: quoteSingleIdentifier(parsed.unquoted),
      canonicalKey: `main.${parsed.unquoted.toLowerCase()}`,
      pragmaSchema: "main",
      pragmaTable: parsed.unquoted,
      hasExplicitSchema: false,
    };
  }

  // Unquoted `prefix.name`: check if a literal table/view `prefix.name` exists in temp or main
  const literalName = parsed.unquoted;
  const prefixLower = parsed.schema.toLowerCase();
  if (prefixLower !== "main" && prefixLower !== "temp") {
    const existingLoc = await existsInTempOrMainCatalog(adapter, literalName);
    if (existingLoc === "temp") {
      return {
        sqlExpr: `"temp".${quoteSingleIdentifier(literalName)}`,
        canonicalKey: `temp.${literalName.toLowerCase()}`,
        pragmaSchema: "temp",
        pragmaTable: literalName,
        hasExplicitSchema: false,
      };
    }
    if (existingLoc === "main") {
      return {
        sqlExpr: quoteSingleIdentifier(literalName),
        canonicalKey: `main.${literalName.toLowerCase()}`,
        pragmaSchema: "main",
        pragmaTable: literalName,
        hasExplicitSchema: false,
      };
    }
  }

  return {
    sqlExpr: `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.name)}`,
    canonicalKey: `${prefixLower}.${parsed.name.toLowerCase()}`,
    pragmaSchema: parsed.schema,
    pragmaTable: parsed.name,
    hasExplicitSchema: true,
  };
}

export interface AutoDetectGeometryColumnsParams {
  adapter: NativeSqliteAdapter;
  srcTableInfo: ResolvedSpatialTable;
  tgtTableInfo: ResolvedSpatialTable | undefined;
  geomColInfo: { sqlIdent: string; colName: string };
  tgtGeomColInfo: { sqlIdent: string; colName: string } | undefined;
  sourceTableRaw: string;
  targetTableRaw: string | undefined;
  effectiveGeomProvided: boolean;
  effectiveTgtGeomProvided: boolean;
  getTableColumns: (
    adapter: NativeSqliteAdapter,
    table: string,
    schema: string,
  ) => Promise<string[]>;
}

/**
 * Look up a single registered geometry column in `geometry_columns` when
 * the fallback column does not exist on the physical table.
 */
export async function detectRegisteredGeometryColumn(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  fallbackColumn: string,
  getTableColumns: (
    adapter: NativeSqliteAdapter,
    table: string,
    schema: string,
  ) => Promise<string[]>,
): Promise<string | undefined> {
  const cols = await getTableColumns(
    adapter,
    tableInfo.pragmaTable,
    tableInfo.pragmaSchema,
  );
  const allCols =
    cols.length > 0 || tableInfo.hasExplicitSchema === true
      ? cols
      : await getTableColumns(adapter, tableInfo.pragmaTable, "temp");
  if (allCols.length === 0 || allCols.includes(fallbackColumn.toLowerCase())) {
    return undefined;
  }
  const schemaLower = tableInfo.pragmaSchema.toLowerCase();
  const metaTable =
    tableInfo.hasExplicitSchema === true &&
    schemaLower !== "main" &&
    schemaLower !== "temp"
      ? `${quoteSingleIdentifier(tableInfo.pragmaSchema)}.geometry_columns`
      : "geometry_columns";
  try {
    const res = await adapter.executeReadQuery(
      `SELECT f_geometry_column FROM ${metaTable} WHERE LOWER(f_table_name) = LOWER(?)`,
      [tableInfo.pragmaTable],
    );
    const registered = (res.rows ?? [])
      .map((row) =>
        typeof row["f_geometry_column"] === "string"
          ? row["f_geometry_column"].trim()
          : "",
      )
      .filter((col) => col !== "" && allCols.includes(col.toLowerCase()));
    if (registered.length === 1) {
      return registered[0];
    }
  } catch {
    // Ignore when geometry_columns metadata table is unavailable
  }
  return undefined;
}

/**
 * Resolve omitted `geometryColumn` / `targetGeometryColumn` via `geometry_columns`
 * so custom-named spatial columns (e.g. `shape`) work when `"geom"` is absent.
 */
export async function resolveAutoDetectedGeometryColumns(
  params: AutoDetectGeometryColumnsParams,
): Promise<{
  geomColInfo: { sqlIdent: string; colName: string };
  tgtGeomColInfo: { sqlIdent: string; colName: string } | undefined;
}> {
  let { geomColInfo, tgtGeomColInfo } = params;
  if (!params.effectiveGeomProvided) {
    const detected = await detectRegisteredGeometryColumn(
      params.adapter,
      params.srcTableInfo,
      geomColInfo.colName,
      params.getTableColumns,
    );
    if (detected !== undefined) {
      const colExpr = detected.includes(".")
        ? quoteSingleIdentifier(detected)
        : detected;
      geomColInfo = resolveSpatialColumn(
        colExpr,
        params.srcTableInfo.pragmaTable,
        params.sourceTableRaw,
      );
    }
  }
  if (
    params.tgtTableInfo !== undefined &&
    tgtGeomColInfo === undefined &&
    !params.effectiveTgtGeomProvided
  ) {
    const detectedTgt = await detectRegisteredGeometryColumn(
      params.adapter,
      params.tgtTableInfo,
      geomColInfo.colName,
      params.getTableColumns,
    );
    if (detectedTgt !== undefined) {
      const colExpr = detectedTgt.includes(".")
        ? quoteSingleIdentifier(detectedTgt)
        : detectedTgt;
      tgtGeomColInfo = resolveSpatialColumn(
        colExpr,
        params.tgtTableInfo.pragmaTable,
        params.targetTableRaw ?? params.sourceTableRaw,
      );
    }
  }
  return { geomColInfo, tgtGeomColInfo };
}

export {
  getSpatialTableColumnNames,
  resolveFallbackRowIdExpr,
  resolveSpatialAnalysisTargets,
  trySplitTableAndColumnShorthand,
} from "./fallback-rowid.js";
