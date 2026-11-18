import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import type { ResolvedSpatialTable } from "./identifiers.js";
import { resolveImportWriteFallback } from "./import-fallback.js";
import { parseWktGeometry, processAdditionalData } from "./import-helpers.js";
import type { SpatialImportInput } from "./import-geojson.js";

export async function executeWktImport(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  initialTableInfo: ResolvedSpatialTable,
  initialGeomColInfo: { sqlIdent: string; colName: string },
  rawGeometryColumnProvided: boolean,
  isCodeMode = false,
): Promise<Record<string, unknown>> {
  let tableInfo = initialTableInfo;
  let geomColInfo = initialGeomColInfo;

  const parsedWkt = parseWktGeometry(input.data);
  if (!parsedWkt.ok) {
    return {
      success: false,
      error: parsedWkt.error,
      code: "VALIDATION_ERROR",
      category: "validation" as const,
      recoverable: false,
    };
  }
  const { wkt, isEWKT } = parsedWkt;

  // Validate WKT by attempting to parse it
  const wktCheck = await adapter.executeReadQuery(
    isEWKT
      ? `SELECT ST_IsValid(GeomFromEWKT(?)) as valid`
      : `SELECT ST_IsValid(GeomFromText(?, CAST(? AS INTEGER))) as valid`,
    isEWKT ? [wkt] : [wkt, input.srid],
  );
  const isValid = wktCheck.rows?.[0]?.["valid"];
  if (isValid !== 1) {
    const preview = wkt.length > 50 ? wkt.substring(0, 50) + "..." : wkt;
    return {
      success: false,
      error: `Invalid WKT geometry: '${preview}' could not be parsed`,
      code: "VALIDATION_ERROR",
      category: "validation" as const,
      recoverable: false,
    };
  }

  const buildWktInsert = ():
    | {
        ok: true;
        sql: string;
        insertParams: unknown[];
      }
    | { ok: false; error: string } => {
    const columns = [geomColInfo.sqlIdent];
    const placeholders = [
      isEWKT ? `GeomFromEWKT(?)` : `GeomFromText(?, CAST(? AS INTEGER))`,
    ];
    const insertParams: unknown[] = isEWKT ? [wkt] : [wkt, input.srid];

    if (input.additionalData && Object.keys(input.additionalData).length > 0) {
      const addResult = processAdditionalData(
        input.additionalData,
        geomColInfo.colName,
        tableInfo.pragmaTable,
        columns,
        placeholders,
        insertParams,
        input.tableName,
      );
      if (!addResult.success) {
        return { ok: false, error: addResult.error };
      }
    }
    const sql = `INSERT INTO ${tableInfo.sqlExpr} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`;
    return { ok: true, sql, insertParams };
  };

  const initialWktInsert = buildWktInsert();
  if (!initialWktInsert.ok) {
    return {
      success: false,
      error: initialWktInsert.error,
      code: "VALIDATION_ERROR",
      category: "validation" as const,
      recoverable: false,
    };
  }

  let insertResult;
  try {
    insertResult = await adapter.executeWriteQuery(
      initialWktInsert.sql,
      initialWktInsert.insertParams,
    );
  } catch (writeErr: unknown) {
    const fallback = await resolveImportWriteFallback(
      adapter,
      writeErr,
      tableInfo,
      geomColInfo,
      input.tableName,
      rawGeometryColumnProvided,
      isCodeMode,
    );
    if (fallback !== null) {
      tableInfo = fallback.tableInfo;
      geomColInfo = fallback.geomColInfo;
      input.tableName = fallback.effectiveTableName;
      input.geometryColumn = geomColInfo.colName;
      const retryWktInsert = buildWktInsert();
      if (!retryWktInsert.ok) {
        return {
          success: false,
          error: retryWktInsert.error,
          code: "VALIDATION_ERROR",
          category: "validation" as const,
          recoverable: false,
        };
      }
      insertResult = await adapter.executeWriteQuery(
        retryWktInsert.sql,
        retryWktInsert.insertParams,
      );
    } else {
      throw writeErr;
    }
  }
  return {
    success: true,
    message: "WKT geometry imported",
    rowsAffected: insertResult.rowsAffected ?? 1,
  };
}
