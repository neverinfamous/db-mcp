import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { writeFs } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { sanitizeIdentifier, validateIdentifier } from "../../../../utils/index.js";
import { isRecord, isArrayBuffer } from "../../../../utils/type-guards.js";
import { SpatialiteImportOutputSchema } from "../../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { ensureSpatialite } from "./loader.js";
import { SpatialImportSchema, VALID_FORMATS } from "./schemas.js";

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
        const input = SpatialImportSchema.parse(params);

        ensureSpatialite(adapter);

        const formatLower = input.format.toLowerCase();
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

        // Use canonical identifier validation (CWE-89 remediation)
        try {
          validateIdentifier(input.tableName);
          validateIdentifier(input.geometryColumn);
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
        let wkt: string;
        let successMessage: string;
        let totalRowsAffected = 0;

        if (input.format === "geojson") {
          // Parse GeoJSON and convert with SRID
          try {
            // Validate JSON to ensure it's valid GeoJSON
            const parsed: unknown = JSON.parse(input.data);
            if (parsed === null || typeof parsed !== 'object') {
              throw new Error("Must be a JSON object");
            }
            
            // Arrays fall through to the "Invalid or missing GeoJSON type" error below
            const obj: Record<string, unknown> = isRecord(parsed) ? parsed : {};
            const featuresToImport: { geomStr: string, additionalData: Record<string, unknown> }[] = [];

            if (obj['type'] === 'FeatureCollection') {
              const features = obj['features'];
              if (!Array.isArray(features)) {
                throw new Error("FeatureCollection missing features array");
              }
              for (const f of features) {
                if (!isRecord(f) || f['type'] !== 'Feature') {
                  throw new Error("Invalid feature in FeatureCollection");
                }
                const geometry = f['geometry'];
                if (geometry === undefined) {
                  throw new Error("Feature missing geometry member");
                }
                if (geometry !== null && typeof geometry !== 'object') {
                  throw new Error("Feature geometry must be an object or null");
                }
                let featAdditionalData = { ...(input.additionalData ?? {}) };
                const featProps = f['properties'];
                if (isRecord(featProps)) {
                  featAdditionalData = { ...featAdditionalData, ...featProps };
                }
                featuresToImport.push({ 
                  geomStr: geometry === null ? "null" : JSON.stringify(geometry), 
                  additionalData: featAdditionalData 
                });
              }
            } else if (obj['type'] === 'Feature') {
              if (obj['geometry'] === undefined) {
                throw new Error("Feature missing geometry member");
              }
              if (obj['geometry'] !== null && typeof obj['geometry'] !== 'object') {
                throw new Error("Feature geometry must be an object or null");
              }
              let featAdditionalData = { ...(input.additionalData ?? {}) };
              const featProps = obj['properties'];
              if (isRecord(featProps)) {
                featAdditionalData = { ...featAdditionalData, ...featProps };
              }
              featuresToImport.push({ 
                geomStr: obj['geometry'] === null ? "null" : JSON.stringify(obj['geometry']), 
                additionalData: featAdditionalData 
              });
            } else {
              const validTypes = ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon', 'GeometryCollection'];
              if (typeof obj['type'] !== 'string' || !validTypes.includes(obj['type'])) {
                throw new Error("Invalid or missing GeoJSON type");
              }
              if (obj['type'] === 'GeometryCollection' && !Array.isArray(obj['geometries'])) {
                throw new Error("Missing or invalid geometries array");
              }
              if (obj['type'] !== 'GeometryCollection' && !Array.isArray(obj['coordinates'])) {
                throw new Error("Missing or invalid coordinates array");
              }
              featuresToImport.push({ geomStr: JSON.stringify(obj), additionalData: input.additionalData ?? {} });
            }

            let wasInTransaction = false;
            try {
              adapter.beginTransaction("DEFERRED");
            } catch (e: unknown) {
              if (e instanceof Error && e.message.includes("within a transaction")) {
                wasInTransaction = true;
                try {
                  adapter.savepoint("spatialite_import_geojson");
                } catch(e2: unknown) {
                  throw new Error(`DEBUG SAVEPOINT FAIL: ${e2 instanceof Error ? e2.message : String(e2)}`, { cause: e2 });
                }
              } else {
                throw new Error(`DEBUG BEGIN FAIL: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
              }
            }
            try {
              for (const item of featuresToImport) {
                const isNullGeom = item.geomStr === "null";
                if (!isNullGeom) {
                  // Validate GeoJSON geometry
                  const geojsonCheck = await adapter.executeReadQuery(
                    `SELECT ST_IsValid(GeomFromGeoJSON(?)) as valid`,
                    [item.geomStr],
                  );
                  const isValid = geojsonCheck.rows?.[0]?.["valid"];
                  if (isValid !== 1) {
                    throw new Error("Invalid GeoJSON geometry: could not be parsed by SpatiaLite (must be a valid Geometry object)");
                  }
                }

                const columns = [sanitizeIdentifier(input.geometryColumn)];
                const placeholders = [isNullGeom ? `?` : `SetSRID(GeomFromGeoJSON(?), CAST(? AS INTEGER))`];
                const insertParams: unknown[] = isNullGeom ? [null] : [item.geomStr, input.srid];

                if (Object.keys(item.additionalData).length > 0) {
                  const addResult = processAdditionalData(item.additionalData, input.geometryColumn, columns, placeholders, insertParams);
                  if (!addResult.success) {
                     throw new Error(addResult.error);
                  }
                }

                const sql = `INSERT INTO ${sanitizeIdentifier(input.tableName)} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`;
                const insertResult = await adapter.executeWriteQuery(sql, insertParams);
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
                }
              } catch {
                // Transaction may have already been rolled back by a SpatiaLite RAISE(ROLLBACK) trigger
              }
              throw e;
            }
            successMessage = "GeoJSON geometry imported";
          } catch (e) {
            if (e !== null && typeof e === "object" && "code" in e && "category" in e) {
              throw e; // Pass through DbMcpError instances (like QueryError for constraints)
            }
            const errMsg = e instanceof Error ? e.message : String(e);
            let code = "VALIDATION_ERROR";
            if (errMsg.startsWith("Column '") || errMsg.startsWith("Invalid identifier")) {
               code = errMsg.startsWith("Column") ? "COLUMN_NOT_FOUND" : "VALIDATION_ERROR";
            }
            
            const finalMsg = errMsg.startsWith("Invalid GeoJSON") ? errMsg : (errMsg.startsWith("Column") || errMsg.startsWith("Additional") || errMsg.startsWith("Invalid iden") || errMsg.startsWith("Invalid buf") || errMsg.startsWith("Invalid dat") || errMsg.startsWith("Invalid JSON") ? errMsg : `Invalid GeoJSON: ${errMsg}`);
            
            throw new ValidationError(finalMsg, code);
          }
        } else {
          wkt = input.data;
          const trimmedData = wkt.trim().toUpperCase();
          const validWktTypes = [
            'POINT', 'LINESTRING', 'POLYGON', 
            'MULTIPOINT', 'MULTILINESTRING', 'MULTIPOLYGON', 
            'GEOMETRYCOLLECTION', 'CIRCULARSTRING', 'COMPOUNDCURVE', 
            'CURVEPOLYGON', 'MULTICURVE', 'MULTISURFACE', 
            'POLYHEDRALSURFACE', 'TRIANGLE', 'TIN', 'SRID='
          ];
          if (!validWktTypes.some(t => trimmedData.startsWith(t))) {
            return {
              success: false,
              error: `Invalid WKT geometry: missing valid geometry type`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }

          const isEWKT = trimmedData.startsWith("SRID=");
          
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

          // Build INSERT with parameterized values
          const columns = [sanitizeIdentifier(input.geometryColumn)];
          const placeholders = [isEWKT ? `GeomFromEWKT(?)` : `GeomFromText(?, CAST(? AS INTEGER))`];
          const insertParams: unknown[] = isEWKT ? [wkt] : [wkt, input.srid];

          if (input.additionalData && Object.keys(input.additionalData).length > 0) {
            const addResult = processAdditionalData(input.additionalData, input.geometryColumn, columns, placeholders, insertParams);
            if (!addResult.success) {
              return {
                success: false,
                error: addResult.error,
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
          }

          const sql = `INSERT INTO ${sanitizeIdentifier(input.tableName)} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`;
          const insertResult = await adapter.executeWriteQuery(sql, insertParams);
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

// Helper to process additional data consistently
function processAdditionalData(
  additionalData: Record<string, unknown>,
  geometryColumn: string,
  columns: string[],
  placeholders: string[],
  insertParams: unknown[]
): { success: true } | { success: false, error: string } {
  for (const [key, value] of Object.entries(additionalData)) {
    if (key.toLowerCase() === geometryColumn.toLowerCase()) {
      return { success: false, error: `Additional data cannot contain the geometry column '${key}'.` };
    }
    try {
      validateIdentifier(key);
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : "Invalid column name" };
    }
    columns.push(sanitizeIdentifier(key));
    placeholders.push("?");
    let finalValue = value;
    if (finalValue === undefined) {
      finalValue = null;
    }
    if (finalValue !== null && typeof finalValue === "object") {
      if (Buffer.isBuffer(finalValue)) {
        // leave as is
      } else if (isArrayBuffer(finalValue)) {
        finalValue = Buffer.from(finalValue);
      } else if (ArrayBuffer.isView(finalValue)) {
        finalValue = Buffer.from(finalValue.buffer, finalValue.byteOffset, finalValue.byteLength);
      } else if (Object.prototype.toString.call(finalValue) === "[object Uint8Array]") {
        // Fallback for strange realms
        const arr = finalValue as unknown;
        if (ArrayBuffer.isView(arr)) {
          finalValue = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
        }
      } else if (finalValue !== null && typeof finalValue === "object" && 'type' in finalValue && finalValue.type === 'Buffer') {
        if (!('data' in finalValue)) {
          return { success: false, error: `Invalid buffer data format for column: '${key}': missing data` };
        }
        if (Array.isArray(finalValue.data)) {
          if (!finalValue.data.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)) {
            return { success: false, error: `Invalid buffer data format for column: '${key}': data array must contain only bytes (0-255)` };
          }
          finalValue = Buffer.from(finalValue.data);
        } else if (typeof finalValue.data === 'string') {
          const cleanBase64 = finalValue.data.replace(/\s+/g, '');
          const isBase64 = /^[A-Za-z0-9+/_-]*={0,2}$/.test(cleanBase64) && (cleanBase64.length % 4 === 0 || cleanBase64.length % 4 === 2 || cleanBase64.length % 4 === 3);
          if (!isBase64) {
            return { success: false, error: `Invalid buffer data format for column: '${key}': invalid base64` };
          }
          finalValue = Buffer.from(cleanBase64, 'base64');
        } else {
          return { success: false, error: `Invalid buffer data format for column: '${key}'` };
        }
      } else if (finalValue instanceof Date || Object.prototype.toString.call(finalValue) === "[object Date]") {
        const timeValue = finalValue instanceof Date ? finalValue.getTime() : Date.prototype.getTime.call(finalValue);
        if (isNaN(timeValue)) {
          return { success: false, error: `Invalid date value for column: '${key}'` };
        }
        finalValue = finalValue instanceof Date ? finalValue.toISOString() : Date.prototype.toISOString.call(finalValue);
      } else {
        try {
          finalValue = JSON.stringify(finalValue);
        } catch (e) {
          return { success: false, error: `Invalid JSON for column '${key}': ${e instanceof Error ? e.message : String(e)}` };
        }
      }
    }
    insertParams.push(finalValue);
  }
  return { success: true };
}

