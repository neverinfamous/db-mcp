import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import type { ResolvedSpatialTable } from "./identifiers.js";
import { tryResolveShiftedSchemaTable } from "./import-fallback.js";
import { parseGeoJsonFeatures } from "./import-helpers.js";
import {
  insertGeoJsonFeatureItem,
  insertGeoJsonFeaturesBatch,
  throwNormalizedGeoJsonError,
  validateEmptyGeoJsonImport,
  validateGeoJsonGeometriesBatch,
  type GeoJsonImportMutableState,
} from "./import-geojson-exec-helpers.js";

export { tryResolveShiftedSchemaTable };

export interface SpatialImportInput {
  tableName: string;
  format: string;
  data: string;
  geometryColumn: string;
  srid: number;
  additionalData?: Record<string, unknown> | undefined;
}

async function runGeoJsonTransaction(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  state: GeoJsonImportMutableState,
  rawDataRecord: Record<string, unknown> | undefined,
  rawGeometryColumnProvided: boolean,
  isCodeMode: boolean,
): Promise<void> {
  let wasInTransaction =
    typeof adapter.isInTransaction === "function" && adapter.isInTransaction();
  if (wasInTransaction) {
    adapter.savepoint("spatialite_import_geojson");
  } else {
    try {
      adapter.beginTransaction("IMMEDIATE");
    } catch (e: unknown) {
      if (e instanceof Error && e.message.includes("within a transaction")) {
        wasInTransaction = true;
        adapter.savepoint("spatialite_import_geojson");
      } else {
        throw e;
      }
    }
  }
  try {
    let nonNullCount = 0;
    for (const f of state.featuresToImport) {
      if (f.geomStr !== "null") {
        nonNullCount++;
        if (nonNullCount > 1) break;
      }
    }
    const skipGeomValidation = nonNullCount > 1;
    if (skipGeomValidation) {
      await validateGeoJsonGeometriesBatch(adapter, state.featuresToImport);
    }

    const firstFeature = state.featuresToImport[0];
    if (firstFeature !== undefined) {
      await insertGeoJsonFeatureItem(
        adapter,
        input,
        state,
        firstFeature,
        true,
        rawDataRecord,
        rawGeometryColumnProvided,
        isCodeMode,
        skipGeomValidation,
      );
    }
    if (state.featuresToImport.length > 1) {
      await insertGeoJsonFeaturesBatch(
        adapter,
        input,
        state,
        state.featuresToImport.slice(1),
        skipGeomValidation,
      );
    }
    if (!wasInTransaction) {
      adapter.commitTransaction();
    } else {
      adapter.releaseSavepoint("spatialite_import_geojson");
    }
  } catch (e) {
    try {
      if (!wasInTransaction) {
        adapter.rollbackTransaction();
      } else {
        adapter.rollbackToSavepoint("spatialite_import_geojson");
        adapter.releaseSavepoint("spatialite_import_geojson");
      }
    } catch {
      // Transaction may have already been rolled back by a SpatiaLite RAISE(ROLLBACK) trigger
    }
    throw e;
  }
}

export async function executeGeoJsonImport(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  initialTableInfo: ResolvedSpatialTable,
  initialGeomColInfo: { sqlIdent: string; colName: string },
  rawDataRecord: Record<string, unknown> | undefined,
  rawGeometryColumnProvided: boolean,
  isCodeMode = false,
): Promise<{ success: true; message: string; rowsAffected: number }> {
  try {
    const initialFeatures = parseGeoJsonFeatures(
      rawDataRecord ?? input.data,
      input.additionalData,
      initialTableInfo.pragmaTable,
      input.tableName,
      isCodeMode,
    );

    if (initialFeatures.length === 0) {
      return await validateEmptyGeoJsonImport(
        adapter,
        input,
        initialTableInfo,
        initialGeomColInfo,
        rawGeometryColumnProvided,
        isCodeMode,
      );
    }

    const state: GeoJsonImportMutableState = {
      tableInfo: initialTableInfo,
      geomColInfo: initialGeomColInfo,
      featuresToImport: initialFeatures,
      totalRowsAffected: 0,
    };

    await runGeoJsonTransaction(
      adapter,
      input,
      state,
      rawDataRecord,
      rawGeometryColumnProvided,
      isCodeMode,
    );

    return {
      success: true,
      message: "GeoJSON geometry imported",
      rowsAffected: state.totalRowsAffected,
    };
  } catch (e) {
    return throwNormalizedGeoJsonError(e);
  }
}
