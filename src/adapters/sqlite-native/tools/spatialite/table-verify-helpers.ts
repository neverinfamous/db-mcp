/**
 * SpatiaLite Table Verification Helpers
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  rowString,
  rowNumber,
  rowNumberOrNull,
} from "../../../../utils/row-accessors.js";
import { normalizeSpatialColumnName } from "./table-helpers.js";

export interface SpatialTableVerificationParams {
  tableName: string;
  geometryColumn: string;
  geometryType: string;
  dimension: string;
  srid: number;
  additionalColumns: { name: string; type: string }[];
}

const GEOMETRY_TYPE_MAP: Record<number, string> = {
  0: "GEOMETRY",
  1: "POINT",
  2: "LINESTRING",
  3: "POLYGON",
  4: "MULTIPOINT",
  5: "MULTILINESTRING",
  6: "MULTIPOLYGON",
  7: "GEOMETRYCOLLECTION",
};

function decodeGeometryDimension(typeInt: number): string {
  if (typeInt >= 1000 && typeInt < 2000) return "XYZ";
  if (typeInt >= 2000 && typeInt < 3000) return "XYM";
  if (typeInt >= 3000 && typeInt < 4000) return "XYZM";
  return "XY";
}

function normalizeDimToken(dim: string): string {
  if (dim === "2D") return "XY";
  if (dim === "3D") return "XYZ";
  return dim;
}

async function verifyRequestedColumnsExist(
  adapter: NativeSqliteAdapter,
  tableName: string,
  additionalColumns: { name: string; type: string }[],
): Promise<Record<string, unknown> | ErrorResponse | null> {
  if (additionalColumns.length === 0) {
    return null;
  }
  const allColsCheck = await adapter.executeReadQuery(
    `SELECT name FROM pragma_table_info(?, 'main')`,
    [tableName],
  );
  const existingColNames = new Set(
    (allColsCheck.rows ?? []).map((r) => rowString(r, "name").toLowerCase()),
  );
  if (existingColNames.size <= 1) {
    return null;
  }

  let missingCols = additionalColumns
    .map((c) => normalizeSpatialColumnName(c.name, tableName))
    .filter((cName) => !existingColNames.has(cName.toLowerCase()));
  if (missingCols.length === 0) {
    return null;
  }

  try {
    const xinfoCheck = await adapter.executeReadQuery(
      `SELECT name, hidden FROM pragma_table_xinfo(?, 'main')`,
      [tableName],
    );
    for (const r of xinfoCheck.rows ?? []) {
      if (Number(r["hidden"] ?? 0) !== 1) {
        const xName = rowString(r, "name").toLowerCase();
        if (xName !== "") existingColNames.add(xName);
      }
    }
    missingCols = missingCols.filter(
      (cName) => !existingColNames.has(cName.toLowerCase()),
    );
  } catch {
    // Ignore pragma_table_xinfo errors and preserve missingCols
  }

  if (missingCols.length > 0) {
    return formatHandlerError(
      new Error(
        `Table '${tableName}' already exists without requested column(s) '${missingCols.join(", ")}'.`,
      ),
    );
  }
  return null;
}

async function verifyMatchedGeometryColumn(
  adapter: NativeSqliteAdapter,
  matchedRow: Record<string, unknown>,
  params: SpatialTableVerificationParams,
): Promise<Record<string, unknown> | ErrorResponse> {
  const {
    tableName,
    geometryColumn,
    geometryType,
    dimension,
    srid,
    additionalColumns,
  } = params;

  const pragmaCheck = await adapter.executeReadQuery(
    `SELECT name FROM pragma_table_info(?, 'main') WHERE LOWER(name) = LOWER(?)`,
    [tableName, geometryColumn],
  );
  if (!pragmaCheck.rows || pragmaCheck.rows.length === 0) {
    return {
      success: false,
      error: `Table '${tableName}' exists and has orphaned spatial metadata for column '${geometryColumn}'. Please clean up geometry_columns first.`,
      code: "VALIDATION_ERROR",
      category: "validation" as const,
      recoverable: false,
    };
  }

  const existingSrid = rowNumber(matchedRow, "srid");
  const rawTypeInt = rowNumberOrNull(matchedRow, "geometry_type");
  const typeInt = rawTypeInt ?? 1;
  const existingGeomType = GEOMETRY_TYPE_MAP[typeInt % 1000] ?? "UNKNOWN";
  const existingDim = decodeGeometryDimension(typeInt);

  if (existingSrid !== srid) {
    return formatHandlerError(
      new Error(
        `Table '${tableName}' already exists with SRID ${existingSrid} for column '${geometryColumn}', which differs from requested SRID ${srid}.`,
      ),
    );
  }
  if (rawTypeInt !== null && existingGeomType !== geometryType) {
    return formatHandlerError(
      new Error(
        `Table '${tableName}' already exists with geometry type ${existingGeomType} for column '${geometryColumn}', which differs from requested type ${geometryType}.`,
      ),
    );
  }
  if (
    rawTypeInt !== null &&
    normalizeDimToken(existingDim) !== normalizeDimToken(dimension)
  ) {
    return formatHandlerError(
      new Error(
        `Table '${tableName}' already exists with dimension ${existingDim} for column '${geometryColumn}', which differs from requested dimension ${dimension}.`,
      ),
    );
  }

  const missingColsError = await verifyRequestedColumnsExist(
    adapter,
    tableName,
    additionalColumns,
  );
  if (missingColsError !== null) {
    return missingColsError;
  }

  return {
    success: true,
    message: `Spatial table '${tableName}' already exists`,
    alreadyExists: true,
    tableName,
    geometryColumn,
    geometryType:
      rawTypeInt !== null && existingGeomType !== "UNKNOWN"
        ? existingGeomType
        : geometryType,
    dimension: rawTypeInt !== null ? existingDim : dimension,
    srid: existingSrid,
  };
}

async function verifyExistingTableRows(
  adapter: NativeSqliteAdapter,
  spatialRows: Record<string, unknown>[] | undefined,
  params: SpatialTableVerificationParams,
): Promise<Record<string, unknown> | ErrorResponse> {
  if (!spatialRows || spatialRows.length === 0) {
    return formatHandlerError(
      new Error(
        `Table '${params.tableName}' already exists but is not a spatial table.`,
      ),
    );
  }

  let matchedRow: Record<string, unknown> | null = null;
  const existingGeomCols: string[] = [];
  for (const row of spatialRows) {
    const geomCol = rowString(row, "f_geometry_column");
    existingGeomCols.push(geomCol);
    if (geomCol.toLowerCase() === params.geometryColumn.toLowerCase()) {
      matchedRow = row;
      break;
    }
  }

  if (matchedRow === null) {
    return formatHandlerError(
      new Error(
        `Table '${params.tableName}' already exists with geometry column(s) '${existingGeomCols.join(", ")}', which differs from requested '${params.geometryColumn}'.`,
      ),
    );
  }

  return verifyMatchedGeometryColumn(adapter, matchedRow, params);
}

/**
 * Check if the target table/view already exists in `main` or `temp`, or has
 * existing/orphaned SpatiaLite metadata. Returns an early handler response
 * object if table creation should not proceed, or `null` if ready to create.
 */
export async function verifyExistingSpatialTable(
  adapter: NativeSqliteAdapter,
  params: SpatialTableVerificationParams,
): Promise<Record<string, unknown> | ErrorResponse | null> {
  const { tableName } = params;
  const existsCheck = await adapter.executeReadQuery(
    `SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name)=LOWER(?)`,
    [tableName],
  );
  const alreadyExists =
    existsCheck.rows != null && existsCheck.rows.length > 0;
  const existingObjType = rowString(existsCheck.rows?.[0], "type", "table");

  if (alreadyExists && existingObjType === "view") {
    return {
      success: false,
      error: `Cannot create spatial table '${tableName}' because a view already exists with that name.`,
      code: "VIEW_ALREADY_EXISTS",
      category: "resource" as const,
      suggestion:
        "Drop the existing view first or choose a different table name.",
      recoverable: false,
    };
  }

  const spatialCheck = await adapter.executeReadQuery(
    `SELECT f_table_name, f_geometry_column, geometry_type, srid FROM geometry_columns WHERE LOWER(f_table_name)=LOWER(?)`,
    [tableName],
  );
  const spatialRows = spatialCheck.rows;

  if (alreadyExists) {
    return verifyExistingTableRows(adapter, spatialRows, params);
  }
  if (spatialRows && spatialRows.length > 0) {
    return {
      success: false,
      error: `Table '${tableName}' does not exist, but orphaned spatial metadata was found in geometry_columns. Please clean up geometry_columns first.`,
      code: "VALIDATION_ERROR",
      category: "validation" as const,
      recoverable: false,
    };
  }

  // Guard against temp schema shadowing
  const tempConflictCheck = await adapter.executeReadQuery(
    `SELECT name, type FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name)=LOWER(?)`,
    [tableName],
  );
  if (tempConflictCheck.rows != null && tempConflictCheck.rows.length > 0) {
    const tempType = rowString(tempConflictCheck.rows[0], "type", "table");
    return {
      success: false,
      error: `Cannot create spatial table '${tableName}' because a temporary ${tempType} with that name exists in the temp schema and would shadow SpatiaLite DDL operations.`,
      code:
        tempType === "view" ? "VIEW_ALREADY_EXISTS" : "TABLE_ALREADY_EXISTS",
      category: "resource" as const,
      suggestion: `Drop the temporary ${tempType} 'temp.${tableName}' first or choose a different table name.`,
      recoverable: false,
    };
  }

  return null;
}
