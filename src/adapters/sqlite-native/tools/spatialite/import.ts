import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { writeFs } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { SpatialiteImportOutputSchema } from "../../../sqlite/schemas/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  resolveSpatialColumn,
  resolveSpatialTable,
  trySplitTableAndColumnShorthand,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import {
  parseGeoJsonFeatures,
  parseWktGeometry,
  processAdditionalData,
  VALID_WKT_TYPES,
} from "./import-helpers.js";
import { ensureSpatialite } from "./loader.js";
import { SpatialImportSchema, VALID_FORMATS } from "./schemas.js";

async function tryResolveShiftedSchemaTable(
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
    if (knownSchemas.has(tableInfo.pragmaTable.toLowerCase())) {
      const checkRes = await adapter.executeReadQuery(
        "SELECT name FROM pragma_table_info(?, ?)",
        [geomColInfo.colName, tableInfo.pragmaTable],
      );
      if ((checkRes.rows?.length ?? 0) > 0) {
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
      if ((checkRes.rows?.length ?? 0) > 0) {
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

/**
 * Import spatial data
 */
export function createSpatialImportTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_spatialite_import",
    description:
      "Import geometry data from WKT or GeoJSON into a spatial table.",
    group: "geo",
    inputSchema: SpatialImportSchema,
    outputSchema: SpatialiteImportOutputSchema,
    requiredScopes: ["write"],
    annotations: writeFs("SpatiaLite Import"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliased = resolveAliases(params, {
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          type: "format",
          sourceFormat: "format",
          inputFormat: "format",
          geometry: "data",
          geom: "data",
          wkt: "data",
          geojson: "data",
          value: "data",
          input: "data",
          geomColumn: "geometryColumn",
          geomCol: "geometryColumn",
          column: "geometryColumn",
          col: "geometryColumn",
          columnName: "geometryColumn",
          colName: "geometryColumn",
          epsg: "srid",
          crs: "srid",
          srs: "srid",
          properties: "additionalData",
          attributes: "additionalData",
          values: "additionalData",
          extra: "additionalData",
          extraData: "additionalData",
          additionalColumns: "additionalData",
          otherColumns: "additionalData",
        });
        if (isRecord(aliased) && typeof aliased["tableName"] === "string") {
          const rawSchema =
            aliased["schema"] ??
            aliased["database"] ??
            aliased["db"] ??
            aliased["alias"];
          if (typeof rawSchema === "string") {
            const trimmedSchema = rawSchema.trim();
            if (trimmedSchema === "") {
              throw new ValidationError(
                "Invalid identifier: schema cannot be empty.",
                "VALIDATION_ERROR",
              );
            }
            const schemaClean = unquoteIdentifier(trimmedSchema).trim();
            if (schemaClean === "") {
              throw new ValidationError(
                "Invalid identifier: schema cannot be empty.",
                "VALIDATION_ERROR",
              );
            }
            const tblTrimmed = aliased["tableName"].trim();
            const parsedRef = parseTableReference(tblTrimmed);
            if (parsedRef.schema === undefined || parsedRef.schema === "") {
              const tblUnquoted = unquoteIdentifier(tblTrimmed);
              const quotedTbl =
                tblUnquoted.includes(".") || tblUnquoted.startsWith(".")
                  ? `"${tblUnquoted.replace(/"/g, '""')}"`
                  : tblTrimmed;
              aliased["tableName"] = `${schemaClean}.${quotedTbl}`;
            } else if (
              parsedRef.schema.toLowerCase() !== schemaClean.toLowerCase()
            ) {
              const tblUnquoted = unquoteIdentifier(tblTrimmed);
              aliased["tableName"] =
                `${schemaClean}."${tblUnquoted.replace(/"/g, '""')}"`;
            }
          }
        }
        const rawGeometryColumnProvided =
          isRecord(aliased) &&
          typeof aliased["geometryColumn"] === "string" &&
          aliased["geometryColumn"].trim() !== "";
        const rawDataVal = isRecord(aliased) ? aliased["data"] : undefined;
        const rawDataRecord =
          isRecord(rawDataVal) &&
          Object.prototype.toString.call(rawDataVal) === "[object Object]" &&
          !Buffer.isBuffer(rawDataVal) &&
          !ArrayBuffer.isView(rawDataVal)
            ? rawDataVal
            : undefined;
        if (
          isRecord(aliased) &&
          (aliased["format"] === undefined ||
            aliased["format"] === null ||
            (typeof aliased["format"] === "string" &&
              aliased["format"].trim() === ""))
        ) {
          if (isRecord(params) && params["wkt"] !== undefined) {
            aliased["format"] = "wkt";
          } else if (
            (isRecord(params) && params["geojson"] !== undefined) ||
            rawDataRecord !== undefined
          ) {
            aliased["format"] = "geojson";
          } else if (typeof aliased["data"] === "string") {
            const trimmedData = aliased["data"].trim();
            const upperData = trimmedData.toUpperCase();
            if (trimmedData.startsWith("{")) {
              aliased["format"] = "geojson";
            } else if (
              /^SRID\b/i.test(trimmedData) ||
              upperData.startsWith("SRID=") ||
              VALID_WKT_TYPES.some((t) => upperData.startsWith(t))
            ) {
              aliased["format"] = "wkt";
            }
          }
        }
        const input = SpatialImportSchema.parse(aliased);

        ensureSpatialite(adapter);

        const rawFormatClean = unquoteIdentifier(input.format.trim())
          .trim()
          .toLowerCase();
        const formatLower =
          rawFormatClean === "ewkt"
            ? "wkt"
            : rawFormatClean === "geo_json" || rawFormatClean === "geo-json"
              ? "geojson"
              : rawFormatClean;
        // Handler-level enum validation (schema uses z.string() to avoid SDK raw MCP errors)
        if (!VALID_FORMATS.some((format) => format === formatLower)) {
          return {
            success: false,
            error: `Invalid format: '${input.format.substring(0, 50)}'. Must be one of: ${VALID_FORMATS.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }
        input.format = formatLower;

        let tableInfo: ResolvedSpatialTable;
        let geomColInfo: { sqlIdent: string; colName: string };
        try {
          if (!rawGeometryColumnProvided) {
            const splitShorthand = await trySplitTableAndColumnShorthand(
              adapter,
              input.tableName,
            );
            if (splitShorthand !== null) {
              input.tableName = splitShorthand.table;
              input.geometryColumn = splitShorthand.column;
            }
          }
          tableInfo = await resolveSpatialTable(adapter, input.tableName);
          geomColInfo = resolveSpatialColumn(
            input.geometryColumn,
            tableInfo.pragmaTable,
            input.tableName,
          );
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid identifier",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // M-1b: Use parameterized queries for all user data (CWE-89 remediation)
        let successMessage: string;
        let totalRowsAffected = 0;

        if (input.format === "geojson") {
          // Parse GeoJSON and convert with SRID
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
                        typeof r["name"] === "string"
                          ? r["name"].toLowerCase()
                          : "",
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
              if (
                e instanceof Error &&
                e.message.includes("within a transaction")
              ) {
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
                  // Validate GeoJSON geometry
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

                const buildGeoJsonInsert = (
                  featItem: {
                    geomStr: string;
                    additionalData: Record<string, unknown>;
                  },
                ): {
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
                    writeErr instanceof Error
                      ? writeErr.message
                      : String(writeErr);
                  const isMissingTableOrCol =
                    (writeErr instanceof ResourceNotFoundError &&
                      (writeErr.code === "TABLE_NOT_FOUND" ||
                        writeErr.code === "COLUMN_NOT_FOUND")) ||
                    /no such table|has no column named|Table .* not found|Column .* not found/i.test(
                      writeMsg,
                    );
                  if (
                    idx === 0 &&
                    rawGeometryColumnProvided &&
                    isMissingTableOrCol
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
            successMessage = "GeoJSON geometry imported";
          } catch (e) {
            if (
              e !== null &&
              typeof e === "object" &&
              "code" in e &&
              "category" in e
            ) {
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
            const finalMsg = passThroughPrefixes.some((p) =>
              errMsg.startsWith(p),
            )
              ? errMsg
              : `Invalid GeoJSON: ${errMsg}`;

            throw new ValidationError(finalMsg, code);
          }
        } else {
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
            const preview =
              wkt.length > 50 ? wkt.substring(0, 50) + "..." : wkt;
            return {
              success: false,
              error: `Invalid WKT geometry: '${preview}' could not be parsed`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }

          const buildWktInsert = (): {
            ok: true;
            sql: string;
            insertParams: unknown[];
          } | { ok: false; error: string } => {
            const columns = [geomColInfo.sqlIdent];
            const placeholders = [
              isEWKT ? `GeomFromEWKT(?)` : `GeomFromText(?, CAST(? AS INTEGER))`,
            ];
            const insertParams: unknown[] = isEWKT ? [wkt] : [wkt, input.srid];

            if (
              input.additionalData &&
              Object.keys(input.additionalData).length > 0
            ) {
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
            const writeMsg =
              writeErr instanceof Error ? writeErr.message : String(writeErr);
            const isMissingTableOrCol =
              (writeErr instanceof ResourceNotFoundError &&
                (writeErr.code === "TABLE_NOT_FOUND" ||
                  writeErr.code === "COLUMN_NOT_FOUND")) ||
              /no such table|has no column named|Table .* not found|Column .* not found/i.test(
                writeMsg,
              );
            if (rawGeometryColumnProvided && isMissingTableOrCol) {
              const shifted = await tryResolveShiftedSchemaTable(
                adapter,
                tableInfo,
                geomColInfo,
              );
              if (shifted !== null) {
                tableInfo = shifted.tableInfo;
                geomColInfo = shifted.geomColInfo;
                input.tableName = shifted.effectiveTableName;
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
            } else {
              throw writeErr;
            }
          }
          totalRowsAffected = insertResult.rowsAffected ?? 1;
          successMessage = "WKT geometry imported";
        }

        return {
          success: true,
          message: successMessage,
          rowsAffected: totalRowsAffected,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

