import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import type { ResolvedSpatialTable } from "./identifiers.js";
import { resolveImportWriteFallback } from "./import-fallback.js";
import { parseWktGeometry, processAdditionalData } from "./import-helpers.js";
import type { SpatialImportInput } from "./import-geojson.js";

function validationErrorResponse(error: string): Record<string, unknown> {
  return {
    success: false,
    error,
    code: "VALIDATION_ERROR",
    category: "validation" as const,
    recoverable: false,
  };
}

async function validateWktWithSpatialite(
  adapter: NativeSqliteAdapter,
  wkt: string,
  isEWKT: boolean,
  srid: number,
): Promise<string | null> {
  const wktCheck = await adapter.executeReadQuery(
    isEWKT
      ? `SELECT ST_IsValid(GeomFromEWKT(?)) as valid`
      : `SELECT ST_IsValid(GeomFromText(?, CAST(? AS INTEGER))) as valid`,
    isEWKT ? [wkt] : [wkt, srid],
  );
  if (wktCheck.rows?.[0]?.["valid"] !== 1) {
    const preview = wkt.length > 50 ? `${wkt.substring(0, 50)}...` : wkt;
    return `Invalid WKT geometry: '${preview}' could not be parsed`;
  }
  return null;
}

function buildWktInsertStatement(
  input: SpatialImportInput,
  tableInfo: ResolvedSpatialTable,
  geomColInfo: { sqlIdent: string; colName: string },
  wkt: string,
  isEWKT: boolean,
):
  | { ok: true; sql: string; insertParams: unknown[] }
  | { ok: false; error: string } {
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
}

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
    return validationErrorResponse(parsedWkt.error);
  }
  const { wkt, isEWKT } = parsedWkt;

  const wktErr = await validateWktWithSpatialite(
    adapter,
    wkt,
    isEWKT,
    input.srid,
  );
  if (wktErr !== null) {
    return validationErrorResponse(wktErr);
  }

  const initialWktInsert = buildWktInsertStatement(
    input,
    tableInfo,
    geomColInfo,
    wkt,
    isEWKT,
  );
  if (!initialWktInsert.ok) {
    return validationErrorResponse(initialWktInsert.error);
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
    if (fallback === null) {
      throw writeErr;
    }
    tableInfo = fallback.tableInfo;
    geomColInfo = fallback.geomColInfo;
    input.tableName = fallback.effectiveTableName;
    input.geometryColumn = geomColInfo.colName;
    const retryWktInsert = buildWktInsertStatement(
      input,
      tableInfo,
      geomColInfo,
      wkt,
      isEWKT,
    );
    if (!retryWktInsert.ok) {
      return validationErrorResponse(retryWktInsert.error);
    }
    insertResult = await adapter.executeWriteQuery(
      retryWktInsert.sql,
      retryWktInsert.insertParams,
    );
  }
  return {
    success: true,
    message: "WKT geometry imported",
    rowsAffected: insertResult.rowsAffected ?? 1,
  };
}
