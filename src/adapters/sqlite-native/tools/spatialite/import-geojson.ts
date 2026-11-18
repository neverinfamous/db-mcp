import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { getSpatialTableColumnNames } from "./analysis-targets.js";
import {
  detectRegisteredGeometryColumn,
  resolveSpatialColumn,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import {
  resolveImportWriteFallback,
  tryResolveShiftedSchemaTable,
} from "./import-fallback.js";
import {
  parseGeoJsonFeatures,
  processAdditionalData,
} from "./import-helpers.js";

export { tryResolveShiftedSchemaTable };

export interface SpatialImportInput {
  tableName: string;
  format: string;
  data: string;
  geometryColumn: string;
  srid: number;
  additionalData?: Record<string, unknown> | undefined;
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
  let tableInfo = initialTableInfo;
  let geomColInfo = initialGeomColInfo;
  let totalRowsAffected = 0;

  try {
    let featuresToImport = parseGeoJsonFeatures(
      rawDataRecord ?? input.data,
      input.additionalData,
      tableInfo.pragmaTable,
      input.tableName,
      isCodeMode,
    );

    if (featuresToImport.length === 0) {
      const checkCols: string[] = [];
      if (
        input.additionalData &&
        Object.keys(input.additionalData).length > 0
      ) {
        const addResult = processAdditionalData(
          input.additionalData,
          geomColInfo.colName,
          tableInfo.pragmaTable,
          checkCols,
          [],
          [],
          input.tableName,
        );
        if (!addResult.success) {
          throw new Error(addResult.error);
        }
      }
      let pragmaRes: { rows?: Record<string, unknown>[] } = {
        rows: [],
      };
      let effectivePragmaSchema = tableInfo.pragmaSchema;
      try {
        pragmaRes = await adapter.executeReadQuery(
          "SELECT name FROM pragma_table_info(?, ?)",
          [tableInfo.pragmaTable, tableInfo.pragmaSchema],
        );
      } catch {
        // Unknown schema prefix falls through to TABLE_NOT_FOUND below
      }
      if (
        (pragmaRes.rows?.length ?? 0) === 0 &&
        !tableInfo.hasExplicitSchema &&
        tableInfo.pragmaSchema === "main"
      ) {
        try {
          const tempPragmaRes = await adapter.executeReadQuery(
            "SELECT name FROM pragma_table_info(?, 'temp')",
            [tableInfo.pragmaTable],
          );
          if ((tempPragmaRes.rows?.length ?? 0) > 0) {
            pragmaRes = tempPragmaRes;
            effectivePragmaSchema = "temp";
          }
        } catch {
          // Ignore temp fallback failure
        }
      }
      let existingCols = (pragmaRes.rows ?? [])
        .map((r) =>
          typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
        )
        .filter((n) => n !== "");
      if (
        isCodeMode &&
        (existingCols.length === 0 ||
          !existingCols.includes(geomColInfo.colName.toLowerCase())) &&
        rawGeometryColumnProvided
      ) {
        const shifted = await tryResolveShiftedSchemaTable(
          adapter,
          tableInfo,
          geomColInfo,
        );
        if (shifted !== null) {
          tableInfo = shifted.tableInfo;
          geomColInfo = shifted.geomColInfo;
          input.tableName = shifted.effectiveTableName;
          effectivePragmaSchema = tableInfo.pragmaSchema;
          try {
            const shiftedPragmaRes = await adapter.executeReadQuery(
              "SELECT name FROM pragma_table_info(?, ?)",
              [tableInfo.pragmaTable, tableInfo.pragmaSchema],
            );
            existingCols = (shiftedPragmaRes.rows ?? [])
              .map((r) =>
                typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
              )
              .filter((n) => n !== "");
          } catch {
            // Ignore fallback failure
          }
        }
      }
      if (existingCols.length === 0) {
        const missingTableName =
          tableInfo.hasExplicitSchema === true &&
          tableInfo.pragmaSchema.toLowerCase() !== "main"
            ? `${tableInfo.pragmaSchema}.${tableInfo.pragmaTable}`
            : tableInfo.pragmaTable;
        throw new ResourceNotFoundError(
          `Table '${missingTableName}' not found`,
          "TABLE_NOT_FOUND",
          {
            resourceType: "table",
            resourceName: missingTableName,
          },
        );
      }
      const checkNotGeneratedColumn = async (
        missingCol: string,
      ): Promise<void> => {
        try {
          const xinfoRes = await adapter.executeReadQuery(
            "SELECT name, hidden FROM pragma_table_xinfo(?, ?)",
            [tableInfo.pragmaTable, effectivePragmaSchema],
          );
          const isGenerated = (xinfoRes.rows ?? []).some(
            (r) =>
              typeof r["name"] === "string" &&
              r["name"].toLowerCase() === missingCol.toLowerCase() &&
              (Number(r["hidden"] ?? 0) === 2 ||
                Number(r["hidden"] ?? 0) === 3),
          );
          if (isGenerated) {
            throw new ValidationError(
              `Write query failed: cannot INSERT into generated column "${missingCol}"`,
              "GENERATED_COLUMN_MODIFICATION",
            );
          }
        } catch (err) {
          if (err instanceof ValidationError) {
            throw err;
          }
        }
      };
      if (
        !rawGeometryColumnProvided &&
        !existingCols.includes(geomColInfo.colName.toLowerCase())
      ) {
        const detectedCol = await detectRegisteredGeometryColumn(
          adapter,
          tableInfo,
          geomColInfo.colName,
          getSpatialTableColumnNames,
        );
        if (detectedCol !== undefined) {
          geomColInfo = resolveSpatialColumn(
            detectedCol,
            tableInfo.pragmaTable,
            input.tableName,
          );
          input.geometryColumn = geomColInfo.colName;
          if (
            input.additionalData &&
            Object.keys(input.additionalData).length > 0
          ) {
            const recheckCols: string[] = [];
            const recheckResult = processAdditionalData(
              input.additionalData,
              geomColInfo.colName,
              tableInfo.pragmaTable,
              recheckCols,
              [],
              [],
              input.tableName,
            );
            if (!recheckResult.success) {
              throw new Error(recheckResult.error);
            }
          }
        }
      }
      if (!existingCols.includes(geomColInfo.colName.toLowerCase())) {
        await checkNotGeneratedColumn(geomColInfo.colName);
        throw new ResourceNotFoundError(
          `Column '${geomColInfo.colName}' not found`,
          "COLUMN_NOT_FOUND",
          {
            resourceType: "column",
            resourceName: geomColInfo.colName,
          },
        );
      }
      for (const rawKey of Object.keys(input.additionalData ?? {})) {
        const colName = resolveSpatialColumn(
          rawKey,
          tableInfo.pragmaTable,
          input.tableName,
        ).colName;
        if (!existingCols.includes(colName.toLowerCase())) {
          await checkNotGeneratedColumn(colName);
          throw new ResourceNotFoundError(
            `Column '${colName}' not found`,
            "COLUMN_NOT_FOUND",
            {
              resourceType: "column",
              resourceName: colName,
            },
          );
        }
      }
      return {
        success: true,
        message: "GeoJSON geometry imported",
        rowsAffected: 0,
      };
    }

    let wasInTransaction = false;
    try {
      adapter.beginTransaction("DEFERRED");
    } catch (e: unknown) {
      if (e instanceof Error && e.message.includes("within a transaction")) {
        wasInTransaction = true;
        adapter.savepoint("spatialite_import_geojson");
      } else {
        throw e;
      }
    }
    try {
      for (let idx = 0; idx < featuresToImport.length; idx++) {
        let item = featuresToImport[idx];
        if (item === undefined) continue;
        const isNullGeom = item.geomStr === "null";
        if (!isNullGeom) {
          const geojsonCheck = await adapter.executeReadQuery(
            `SELECT ST_IsValid(GeomFromGeoJSON(?)) as valid`,
            [item.geomStr],
          );
          const isValid = geojsonCheck.rows?.[0]?.["valid"];
          if (isValid !== 1) {
            throw new Error(
              "Invalid GeoJSON geometry: could not be parsed by SpatiaLite (must be a valid Geometry object)",
            );
          }
        }

        const buildGeoJsonInsert = (featItem: {
          geomStr: string;
          additionalData: Record<string, unknown>;
        }): {
          sql: string;
          insertParams: unknown[];
        } => {
          const columns = [geomColInfo.sqlIdent];
          const placeholders = [
            isNullGeom
              ? `?`
              : `SetSRID(GeomFromGeoJSON(?), CAST(? AS INTEGER))`,
          ];
          const insertParams: unknown[] = isNullGeom
            ? [null]
            : [featItem.geomStr, input.srid];

          if (Object.keys(featItem.additionalData).length > 0) {
            const addResult = processAdditionalData(
              featItem.additionalData,
              geomColInfo.colName,
              tableInfo.pragmaTable,
              columns,
              placeholders,
              insertParams,
              input.tableName,
            );
            if (!addResult.success) {
              throw new Error(addResult.error);
            }
          }
          const sql = `INSERT INTO ${tableInfo.sqlExpr} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`;
          return { sql, insertParams };
        };

        const initialInsert = buildGeoJsonInsert(item);
        let insertResult;
        try {
          insertResult = await adapter.executeWriteQuery(
            initialInsert.sql,
            initialInsert.insertParams,
          );
        } catch (writeErr: unknown) {
          const fallback =
            idx === 0
              ? await resolveImportWriteFallback(
                  adapter,
                  writeErr,
                  tableInfo,
                  geomColInfo,
                  input.tableName,
                  rawGeometryColumnProvided,
                  isCodeMode,
                )
              : null;
          if (fallback !== null) {
            const tableChanged =
              fallback.effectiveTableName !== input.tableName;
            tableInfo = fallback.tableInfo;
            geomColInfo = fallback.geomColInfo;
            input.tableName = fallback.effectiveTableName;
            input.geometryColumn = geomColInfo.colName;
            if (tableChanged) {
              featuresToImport = parseGeoJsonFeatures(
                rawDataRecord ?? input.data,
                input.additionalData,
                tableInfo.pragmaTable,
                input.tableName,
                isCodeMode,
              );
              item = featuresToImport[idx] ?? item;
            }
            const retryInsert = buildGeoJsonInsert(item);
            insertResult = await adapter.executeWriteQuery(
              retryInsert.sql,
              retryInsert.insertParams,
            );
          } else {
            throw writeErr;
          }
        }
        totalRowsAffected += insertResult.rowsAffected ?? 1;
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
    return {
      success: true,
      message: "GeoJSON geometry imported",
      rowsAffected: totalRowsAffected,
    };
  } catch (e) {
    if (e !== null && typeof e === "object" && "code" in e && "category" in e) {
      throw e; // Pass through DbMcpError instances (like QueryError for constraints)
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
}
