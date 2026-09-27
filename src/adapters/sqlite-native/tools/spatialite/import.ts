import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { writeFs } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { sanitizeIdentifier, validateIdentifier } from "../../../../utils/index.js";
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
        let columns: string[];
        let placeholders: string[];
        let insertParams: unknown[];
        let successMessage: string;
        if (input.format === "geojson") {
          // Parse GeoJSON and convert with SRID
          try {
            // Validate JSON to ensure it's valid GeoJSON
            const parsed = JSON.parse(input.data) as unknown;
            if (parsed === null || typeof parsed !== 'object') {
              throw new Error("Must be a JSON object");
            }
            const obj = parsed as Record<string, unknown>;
            
            let geomObj = obj;
            if (obj["type"] === 'Feature') {
              if (obj["geometry"] === null || typeof obj["geometry"] !== 'object') {
                throw new Error("Feature missing valid geometry");
              }
              geomObj = obj["geometry"] as Record<string, unknown>;
              
              // Merge Feature properties into additionalData (with additionalData taking precedence)
              if (obj["properties"] !== null && typeof obj["properties"] === 'object') {
                input.additionalData = {
                  ...(obj["properties"] as Record<string, unknown>),
                  ...(input.additionalData ?? {})
                };
              }

              // Update input.data to just the geometry so SQLite ST_GeomFromGeoJSON can parse it
              input.data = JSON.stringify(geomObj);
            }
            
            const validTypes = ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon', 'GeometryCollection'];
            if (typeof geomObj["type"] !== 'string' || !validTypes.includes(geomObj["type"])) {
              throw new Error("Invalid or missing GeoJSON type");
            }
            if (geomObj["type"] !== 'GeometryCollection' && !Array.isArray(geomObj["coordinates"])) {
              throw new Error("Missing or invalid coordinates array");
            }
          } catch (e) {
            return {
              success: false,
              error: `Invalid GeoJSON: ${e instanceof Error ? e.message : String(e)}`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }

          // Validate GeoJSON by attempting to parse it in SQLite
          const geojsonCheck = await adapter.executeReadQuery(
            `SELECT ST_IsValid(GeomFromGeoJSON(?)) as valid`,
            [input.data],
          );
          const isValid = geojsonCheck.rows?.[0]?.["valid"];
          if (isValid !== 1) {
            return {
              success: false,
              error: `Invalid GeoJSON geometry: could not be parsed by SpatiaLite (must be a valid Geometry object)`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }

          // Build INSERT with parameterized values
          // Use SetSRID(GeomFromGeoJSON(...), srid) to ensure SRID is set correctly
          columns = [sanitizeIdentifier(input.geometryColumn)];
          placeholders = [`SetSRID(GeomFromGeoJSON(?), CAST(? AS INTEGER))`];
          insertParams = [input.data, input.srid];
          successMessage = "GeoJSON geometry imported";
        } else {
          wkt = input.data;
          const trimmedData = wkt.trim().toUpperCase();
          const validWktTypes = [
            'POINT', 'LINESTRING', 'POLYGON', 
            'MULTIPOINT', 'MULTILINESTRING', 'MULTIPOLYGON', 
            'GEOMETRYCOLLECTION', 'CIRCULARSTRING', 'COMPOUNDCURVE', 
            'CURVEPOLYGON', 'MULTICURVE', 'MULTISURFACE', 
            'POLYHEDRALSURFACE', 'TRIANGLE', 'TIN'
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

          // Validate WKT by attempting to parse it
          const wktCheck = await adapter.executeReadQuery(
            `SELECT ST_IsValid(GeomFromText(?, CAST(? AS INTEGER))) as valid`,
            [wkt, input.srid],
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
          columns = [sanitizeIdentifier(input.geometryColumn)];
          placeholders = [`GeomFromText(?, CAST(? AS INTEGER))`];
          insertParams = [wkt, input.srid];
          successMessage = "WKT geometry imported";
        }

        if (input.additionalData) {
          for (const [key, value] of Object.entries(input.additionalData)) {
            if (key.toLowerCase() === input.geometryColumn.toLowerCase()) {
              return {
                success: false,
                error: `Additional data cannot contain the geometry column '${key}'.`,
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
            try {
              validateIdentifier(key);
            } catch (e) {
              return {
                success: false,
                error: e instanceof Error ? e.message : "Invalid column name",
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
            columns.push(sanitizeIdentifier(key));
            placeholders.push("?");
            let finalValue = value;
            if (finalValue !== null && typeof finalValue === "object") {
              if (Buffer.isBuffer(finalValue)) {
                // leave as is
              } else if (ArrayBuffer.isView(finalValue) || Object.prototype.toString.call(finalValue) === "[object ArrayBuffer]" || Object.prototype.toString.call(finalValue) === "[object Uint8Array]") {
                finalValue = Buffer.from(finalValue as ArrayBuffer);
              } else if (finalValue !== null && typeof finalValue === "object" && 'type' in finalValue && finalValue.type === 'Buffer') {
                if (!('data' in finalValue)) {
                  return {
                    success: false,
                    error: `Invalid buffer data format for column: '${key}': missing data`,
                    code: "VALIDATION_ERROR",
                    category: "validation" as const,
                    recoverable: false,
                  };
                }
                if (Array.isArray(finalValue.data)) {
                  if (!finalValue.data.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)) {
                    return {
                      success: false,
                      error: `Invalid buffer data format for column: '${key}': data array must contain only bytes (0-255)`,
                      code: "VALIDATION_ERROR",
                      category: "validation" as const,
                      recoverable: false,
                    };
                  }
                  finalValue = Buffer.from(finalValue.data);
                } else if (typeof finalValue.data === 'string') {
                  // Validate base64 string
                  const cleanBase64 = finalValue.data.replace(/\s+/g, '');
                  const isBase64 = /^[A-Za-z0-9+/_-]*={0,2}$/.test(cleanBase64) && (cleanBase64.length % 4 === 0 || cleanBase64.length % 4 === 2 || cleanBase64.length % 4 === 3);
                  if (!isBase64) {
                    return {
                      success: false,
                      error: `Invalid buffer data format for column: '${key}': invalid base64`,
                      code: "VALIDATION_ERROR",
                      category: "validation" as const,
                      recoverable: false,
                    };
                  }
                  finalValue = Buffer.from(cleanBase64, 'base64');
                } else {
                  return {
                    success: false,
                    error: `Invalid buffer data format for column: '${key}'`,
                    code: "VALIDATION_ERROR",
                    category: "validation" as const,
                    recoverable: false,
                  };
                }
              } else if (finalValue instanceof Date || Object.prototype.toString.call(finalValue) === "[object Date]") {
                const timeValue = finalValue instanceof Date ? finalValue.getTime() : new Date(finalValue as string | number | Date).getTime();
                if (isNaN(timeValue)) {
                  return {
                    success: false,
                    error: `Invalid date value for column: '${key}'`,
                    code: "VALIDATION_ERROR",
                    category: "validation" as const,
                    recoverable: false,
                  };
                }
                finalValue = new Date(finalValue as string | number | Date).toISOString();
              } else {
                finalValue = JSON.stringify(finalValue);
              }
            }
            insertParams.push(finalValue);
          }
        }

        const sql = `INSERT INTO ${sanitizeIdentifier(input.tableName)} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`;
        const insertResult = await adapter.executeWriteQuery(sql, insertParams);

        return {
          success: true,
          message: successMessage,
          rowsAffected: insertResult.rowsAffected ?? 1,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
    };
}
