/**
 * SpatiaLite GeoJSON Import Execution Helpers
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import type { ResolvedSpatialTable } from "./identifiers.js";
import { resolveImportWriteFallback } from "./import-fallback.js";
import {
  parseGeoJsonFeatures,
  processAdditionalData,
  type GeoJsonFeatureToImport,
} from "./import-helpers.js";
import { validateEmptyGeoJsonImport } from "./import-geojson-empty-helpers.js";
import type { SpatialImportInput } from "./import-geojson.js";

export { validateEmptyGeoJsonImport };

export interface GeoJsonImportMutableState {
  tableInfo: ResolvedSpatialTable;
  geomColInfo: { sqlIdent: string; colName: string };
  featuresToImport: GeoJsonFeatureToImport[];
  totalRowsAffected: number;
}

function buildGeoJsonInsertStatement(
  input: SpatialImportInput,
  state: GeoJsonImportMutableState,
  featItem: GeoJsonFeatureToImport,
  isNullGeom: boolean,
): { sql: string; insertParams: unknown[] } {
  const columns = [state.geomColInfo.sqlIdent];
  const placeholders = [
    isNullGeom ? `?` : `SetSRID(GeomFromGeoJSON(?), CAST(? AS INTEGER))`,
  ];
  const insertParams: unknown[] = isNullGeom
    ? [null]
    : [featItem.geomStr, input.srid];

  if (Object.keys(featItem.additionalData).length > 0) {
    const addResult = processAdditionalData(
      featItem.additionalData,
      state.geomColInfo.colName,
      state.tableInfo.pragmaTable,
      columns,
      placeholders,
      insertParams,
      input.tableName,
    );
    if (!addResult.success) {
      throw new Error(addResult.error);
    }
  }
  const sql = `INSERT INTO ${state.tableInfo.sqlExpr} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`;
  return { sql, insertParams };
}

const GEOJSON_VALIDATION_BATCH_SIZE = 50;

export async function validateGeoJsonGeometriesBatch(
  adapter: NativeSqliteAdapter,
  features: readonly GeoJsonFeatureToImport[],
): Promise<void> {
  const nonNullGeoms: string[] = [];
  for (const feat of features) {
    if (feat.geomStr !== "null") {
      nonNullGeoms.push(feat.geomStr);
    }
  }
  if (nonNullGeoms.length <= 1) {
    return;
  }
  const batches: string[][] = [];
  for (let i = 0; i < nonNullGeoms.length; i += GEOJSON_VALIDATION_BATCH_SIZE) {
    batches.push(nonNullGeoms.slice(i, i + GEOJSON_VALIDATION_BATCH_SIZE));
  }
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    const expr = batch.map(() => "ST_IsValid(GeomFromGeoJSON(?))").join(" * ");
    const check = await adapter.executeReadQuery(
      `SELECT (${expr}) AS valid`,
      batch,
    );
    if (check.rows?.[0]?.["valid"] !== 1) {
      throw new Error(
        "Invalid GeoJSON geometry: could not be parsed by SpatiaLite (must be a valid Geometry object)",
      );
    }
  }, Promise.resolve());
}

export async function insertGeoJsonFeatureItem(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  state: GeoJsonImportMutableState,
  initialItem: GeoJsonFeatureToImport,
  allowWriteFallback: boolean,
  rawDataRecord: Record<string, unknown> | undefined,
  rawGeometryColumnProvided: boolean,
  isCodeMode: boolean,
  skipGeomValidation = false,
): Promise<void> {
  let item = initialItem;
  const isNullGeom = item.geomStr === "null";
  if (!isNullGeom && !skipGeomValidation) {
    const geojsonCheck = await adapter.executeReadQuery(
      `SELECT ST_IsValid(GeomFromGeoJSON(?)) as valid`,
      [item.geomStr],
    );
    if (geojsonCheck.rows?.[0]?.["valid"] !== 1) {
      throw new Error(
        "Invalid GeoJSON geometry: could not be parsed by SpatiaLite (must be a valid Geometry object)",
      );
    }
  }

  const initialInsert = buildGeoJsonInsertStatement(
    input,
    state,
    item,
    isNullGeom,
  );
  let insertResult;
  try {
    insertResult = await adapter.executeWriteQuery(
      initialInsert.sql,
      initialInsert.insertParams,
    );
  } catch (writeErr: unknown) {
    const fallback = allowWriteFallback
      ? await resolveImportWriteFallback(
          adapter,
          writeErr,
          state.tableInfo,
          state.geomColInfo,
          input.tableName,
          rawGeometryColumnProvided,
          isCodeMode,
        )
      : null;
    if (fallback === null) {
      throw writeErr;
    }
    const tableChanged = fallback.effectiveTableName !== input.tableName;
    state.tableInfo = fallback.tableInfo;
    state.geomColInfo = fallback.geomColInfo;
    input.tableName = fallback.effectiveTableName;
    input.geometryColumn = state.geomColInfo.colName;
    if (tableChanged) {
      state.featuresToImport = parseGeoJsonFeatures(
        rawDataRecord ?? input.data,
        input.additionalData,
        state.tableInfo.pragmaTable,
        input.tableName,
        isCodeMode,
      );
      item = state.featuresToImport[0] ?? item;
    }
    const retryInsert = buildGeoJsonInsertStatement(
      input,
      state,
      item,
      isNullGeom,
    );
    insertResult = await adapter.executeWriteQuery(
      retryInsert.sql,
      retryInsert.insertParams,
    );
  }
  state.totalRowsAffected += insertResult.rowsAffected ?? 1;
}

export function throwNormalizedGeoJsonError(e: unknown): never {
  if (e instanceof Error && "code" in e && "category" in e) {
    throw e;
  }
  const errMsg = e instanceof Error ? e.message : String(e);
  let code = "VALIDATION_ERROR";
  if (
    errMsg.startsWith("Column '") ||
    errMsg.startsWith("Invalid identifier")
  ) {
    code = errMsg.startsWith("Column")
      ? "COLUMN_NOT_FOUND"
      : "VALIDATION_ERROR";
  }
  const passThroughPrefixes = [
    "Invalid GeoJSON",
    "Column",
    "Additional",
    "Duplicate column",
    "Invalid iden",
    "Invalid buf",
    "Invalid dat",
    "Invalid num",
    "Invalid JSON",
  ];
  const finalMsg = passThroughPrefixes.some((p) => errMsg.startsWith(p))
    ? errMsg
    : `Invalid GeoJSON: ${errMsg}`;
  throw new ValidationError(finalMsg, code);
}
