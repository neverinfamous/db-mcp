import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  resolveSpatialColumn,
  resolveSpatialTable,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import {
  parseGeoJsonFeatures,
  processAdditionalData,
} from "./import-helpers.js";

export interface SpatialImportInput {
  tableName: string;
  format: string;
  data: string;
  geometryColumn: string;
  srid: number;
  additionalData?: Record<string, unknown> | undefined;
}

export async function tryResolveShiftedSchemaTable(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  geomColInfo: { sqlIdent: string; colName: string },
): Promise<{
  tableInfo: ResolvedSpatialTable;
  geomColInfo: { sqlIdent: string; colName: string };
  effectiveTableName: string;
} | null> {
  if (tableInfo.hasExplicitSchema) {
    return null;
  }
  try {
    const dbListRes = await adapter.executeReadQuery(
      "SELECT name FROM pragma_database_list",
    );
    const dbNames = new Set(
      (dbListRes.rows ?? [])
        .map((r) =>
          typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
        )
        .filter((n) => n !== ""),
    );
    if (dbNames.size === 0) {
      return null;
    }
    const knownSchemas = new Set(["main", "temp", ...dbNames]);
    const tableExistsInMainOrTemp = async (tblName: string): Promise<boolean> => {
      for (const s of ["main", "temp"]) {
        const res = await adapter.executeReadQuery(
          "SELECT name FROM pragma_table_info(?, ?)",
          [tblName, s],
        );
        if ((res.rows?.length ?? 0) > 0) return true;
      }
      return false;
    };
    if (knownSchemas.has(tableInfo.pragmaTable.toLowerCase())) {
      const checkRes = await adapter.executeReadQuery(
        "SELECT name FROM pragma_table_info(?, ?)",
        [geomColInfo.colName, tableInfo.pragmaTable],
      );
      if (
        (checkRes.rows?.length ?? 0) > 0 ||
        !(await tableExistsInMainOrTemp(tableInfo.pragmaTable))
      ) {
        const quotedTbl =
          geomColInfo.colName.includes(".") ||
          geomColInfo.colName.startsWith(".")
            ? `"${geomColInfo.colName.replace(/"/g, '""')}"`
            : geomColInfo.colName;
        const candidateTable = `${tableInfo.pragmaTable}.${quotedTbl}`;
        const newTableInfo = await resolveSpatialTable(adapter, candidateTable);
        const newGeomColInfo = resolveSpatialColumn(
          "geom",
          newTableInfo.pragmaTable,
          candidateTable,
        );
        return {
          tableInfo: newTableInfo,
          geomColInfo: newGeomColInfo,
          effectiveTableName: candidateTable,
        };
      }
    }
    if (knownSchemas.has(geomColInfo.colName.toLowerCase())) {
      const checkRes = await adapter.executeReadQuery(
        "SELECT name FROM pragma_table_info(?, ?)",
        [tableInfo.pragmaTable, geomColInfo.colName],
      );
      if (
        (checkRes.rows?.length ?? 0) > 0 ||
        !(await tableExistsInMainOrTemp(tableInfo.pragmaTable))
      ) {
        const quotedTbl =
          tableInfo.pragmaTable.includes(".") ||
          tableInfo.pragmaTable.startsWith(".")
            ? `"${tableInfo.pragmaTable.replace(/"/g, '""')}"`
            : tableInfo.pragmaTable;
        const candidateTable = `${geomColInfo.colName}.${quotedTbl}`;
        const newTableInfo = await resolveSpatialTable(adapter, candidateTable);
        const newGeomColInfo = resolveSpatialColumn(
          "geom",
          newTableInfo.pragmaTable,
          candidateTable,
        );
        return {
          tableInfo: newTableInfo,
          geomColInfo: newGeomColInfo,
          effectiveTableName: candidateTable,
        };
      }
    }
  } catch {
    // Ignore fallback lookup errors
  }
  return null;
}

export async function executeGeoJsonImport(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  initialTableInfo: ResolvedSpatialTable,
  initialGeomColInfo: { sqlIdent: string; colName: string },
  rawDataRecord: Record<string, unknown> | undefined,
  rawGeometryColumnProvided: boolean,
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
          tableInfo.hasExplicitSchema &&
          tableInfo.pragmaSchema.toLowerCase() !== "main" &&
          tableInfo.pragmaSchema.toLowerCase() !== "temp"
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
          const writeMsg =
            writeErr instanceof Error ? writeErr.message : String(writeErr);
          const isMissingTableOrCol =
            (writeErr instanceof ResourceNotFoundError &&
              (writeErr.code === "TABLE_NOT_FOUND" ||
                writeErr.code === "COLUMN_NOT_FOUND")) ||
            /no such table|has no column named|Table .* not found|Column .* not found/i.test(
              writeMsg,
            );
          if (idx === 0 && rawGeometryColumnProvided && isMissingTableOrCol) {
            const shifted = await tryResolveShiftedSchemaTable(
              adapter,
              tableInfo,
              geomColInfo,
            );
            if (shifted !== null) {
              tableInfo = shifted.tableInfo;
              geomColInfo = shifted.geomColInfo;
              input.tableName = shifted.effectiveTableName;
              featuresToImport = parseGeoJsonFeatures(
                rawDataRecord ?? input.data,
                input.additionalData,
                tableInfo.pragmaTable,
                input.tableName,
              );
              item = featuresToImport[idx] ?? item;
              const retryInsert = buildGeoJsonInsert(item);
              insertResult = await adapter.executeWriteQuery(
                retryInsert.sql,
                retryInsert.insertParams,
              );
            } else {
              throw writeErr;
            }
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
