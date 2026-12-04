/**
 * SpatiaLite Spatial Index Target & Metadata Resolution
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  validateIdentifier,
} from "../../../../utils/index.js";
import {
  getKnownSchemas,
  getSpatialTableColumnNames,
  literalTableExists,
} from "./analysis-targets.js";
import {
  detectRegisteredGeometryColumn,
  trySplitTableAndColumnShorthand,
} from "./identifiers.js";
import {
  normalizeSpatialColumnName,
  normalizeSpatialTableName,
} from "./table-helpers.js";

export interface ResolvedSpatialIndexTarget {
  tableName: string;
  geometryColumn: string;
  geoCol: Record<string, unknown>;
}

function assertValidSpatialIdentifier(ident: string): void {
  try {
    validateIdentifier(ident);
  } catch (e) {
    throw new ValidationError(
      e instanceof Error ? e.message : "Invalid identifier",
      "VALIDATION_ERROR",
    );
  }
}

async function resolveSpatialIndexTableAndColumn(
  adapter: NativeSqliteAdapter,
  rawTableName: string,
  rawGeometryColumn: string | undefined,
  isCodeMode: boolean,
): Promise<{
  tableName: string;
  geometryColumn: string;
  rawGeometryColumnProvided: boolean;
}> {
  let rawGeometryColumnProvided = rawGeometryColumn !== undefined;
  let rawTableInput = rawTableName;
  let rawGeomColInput = rawGeometryColumn ?? "geom";

  if (isCodeMode) {
    const shorthandSplit = await trySplitTableAndColumnShorthand(
      adapter,
      rawTableInput,
    );
    if (
      shorthandSplit !== null &&
      (!rawGeometryColumnProvided ||
        normalizeSpatialColumnName(
          rawGeomColInput,
          normalizeSpatialTableName(shorthandSplit.table),
        ).toLowerCase() === shorthandSplit.column.toLowerCase())
    ) {
      rawTableInput = shorthandSplit.table;
      rawGeomColInput = shorthandSplit.column;
      rawGeometryColumnProvided = true;
    }
  }

  let tableName = normalizeSpatialTableName(rawTableInput);
  const parsedTableRef = parseTableReference(tableName);
  if (
    parsedTableRef.schema !== undefined &&
    parsedTableRef.schema.toLowerCase() !== "main" &&
    !(await literalTableExists(adapter, tableName))
  ) {
    const schemaLower = parsedTableRef.schema.toLowerCase();
    const knownSchemas =
      schemaLower === "temp"
        ? ["main", "temp"]
        : await getKnownSchemas(adapter);
    if (
      isCodeMode &&
      !knownSchemas.includes(schemaLower) &&
      parsedTableRef.table.trim() !== "" &&
      !parsedTableRef.table.includes(".") &&
      (!rawGeometryColumnProvided ||
        normalizeSpatialColumnName(
          rawGeomColInput,
          parsedTableRef.schema,
        ).toLowerCase() === parsedTableRef.table.toLowerCase())
    ) {
      tableName = parsedTableRef.schema;
      rawGeomColInput = parsedTableRef.table;
      rawGeometryColumnProvided = true;
    } else {
      throw new ValidationError(
        `Invalid identifier "${tableName}": SpatiaLite spatial indexes are only supported in the 'main' schema.`,
        "VALIDATION_ERROR",
      );
    }
  }

  const geometryColumn = normalizeSpatialColumnName(rawGeomColInput, tableName);
  assertValidSpatialIdentifier(tableName);
  assertValidSpatialIdentifier(geometryColumn);
  return { tableName, geometryColumn, rawGeometryColumnProvided };
}

async function queryGeometryColumnMetadata(
  adapter: NativeSqliteAdapter,
  tableName: string,
  colName: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const check = await adapter.executeReadQuery(
      `SELECT spatial_index_enabled FROM geometry_columns WHERE LOWER(f_table_name) = LOWER(?) AND LOWER(f_geometry_column) = LOWER(?)`,
      [tableName, colName],
    );
    return check.rows?.[0];
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such table:\s*geometry_columns/i.test(msg)) {
      return undefined;
    }
    throw err;
  }
}

async function verifyPhysicalGeometryColumn(
  adapter: NativeSqliteAdapter,
  tableName: string,
  geometryColumn: string,
): Promise<void> {
  const colInfo = await adapter.executeReadQuery(
    `SELECT name FROM pragma_table_info(?, 'main')`,
    [tableName],
  );
  if (
    colInfo.rows !== undefined &&
    colInfo.rows.length > 0 &&
    !colInfo.rows.some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === geometryColumn.toLowerCase(),
    )
  ) {
    throw new ResourceNotFoundError(
      `Geometry column '${geometryColumn}' does not exist in table '${tableName}' (orphaned spatial metadata in geometry_columns)`,
      "COLUMN_NOT_FOUND",
      {
        resourceType: "column",
        resourceName: geometryColumn,
      },
    );
  }
}

/**
 * Resolve and validate the target main-schema spatial table, registered
 * geometry column (including single-column auto-detection), and physical
 * column existence for `sqlite_spatialite_index`.
 */
export async function resolveSpatialIndexTarget(
  adapter: NativeSqliteAdapter,
  rawTableName: string,
  rawGeometryColumn: string | undefined,
  isCodeMode: boolean,
): Promise<ResolvedSpatialIndexTarget> {
  const resolved = await resolveSpatialIndexTableAndColumn(
    adapter,
    rawTableName,
    rawGeometryColumn,
    isCodeMode,
  );
  const { tableName, rawGeometryColumnProvided } = resolved;
  let { geometryColumn } = resolved;

  const tableCheck = await adapter.executeReadQuery(
    `SELECT name FROM sqlite_master WHERE type='table' AND LOWER(name) = LOWER(?)`,
    [tableName],
  );
  if (!tableCheck.rows || tableCheck.rows.length === 0) {
    throw new ResourceNotFoundError(
      `Table '${tableName}' does not exist`,
      "TABLE_NOT_FOUND",
      {
        resourceType: "table",
        resourceName: tableName,
      },
    );
  }

  let geoCol = await queryGeometryColumnMetadata(
    adapter,
    tableName,
    geometryColumn,
  );
  if (!geoCol && !rawGeometryColumnProvided) {
    const detectedCol = await detectRegisteredGeometryColumn(
      adapter,
      {
        sqlExpr: `"main".${quoteSingleIdentifier(tableName)}`,
        canonicalKey: `main.${tableName.toLowerCase()}`,
        pragmaTable: tableName,
        pragmaSchema: "main",
        hasExplicitSchema: true,
      },
      geometryColumn,
      getSpatialTableColumnNames,
    );
    if (detectedCol !== undefined) {
      const candidateCol = normalizeSpatialColumnName(detectedCol, tableName);
      assertValidSpatialIdentifier(candidateCol);
      geometryColumn = candidateCol;
      geoCol = await queryGeometryColumnMetadata(
        adapter,
        tableName,
        geometryColumn,
      );
    }
  }

  if (!geoCol) {
    throw new ResourceNotFoundError(
      `Geometry column '${geometryColumn}' not found in table '${tableName}' or not registered as a spatial column`,
      "COLUMN_NOT_FOUND",
      {
        resourceType: "column",
        resourceName: geometryColumn,
      },
    );
  }

  await verifyPhysicalGeometryColumn(adapter, tableName, geometryColumn);

  return { tableName, geometryColumn, geoCol };
}
