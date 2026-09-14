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

        // Handler-level enum validation (schema uses z.string() to avoid SDK raw MCP errors)
        if (!VALID_FORMATS.some((format) => format === input.format)) {
          return {
            success: false,
            error: `Invalid format: '${input.format.substring(0, 50)}'. Must be one of: ${VALID_FORMATS.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        // Use canonical identifier validation (CWE-89 remediation)
        try {
          validateIdentifier(input.tableName);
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
        if (input.format === "geojson") {
          // Parse GeoJSON and convert with SRID
          try {
            // Validate JSON to ensure it's valid GeoJSON
            const parsed = JSON.parse(input.data) as unknown;
            if (parsed === null || typeof parsed !== 'object') {
              throw new Error("Must be a JSON object");
            }
            const obj = parsed as Record<string, unknown>;
            const validTypes = ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon', 'GeometryCollection'];
            if (typeof obj["type"] !== 'string' || !validTypes.includes(obj["type"])) {
              throw new Error("Invalid or missing GeoJSON type");
            }
            if (obj["type"] !== 'GeometryCollection' && !Array.isArray(obj["coordinates"])) {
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
          const columns = [sanitizeIdentifier(input.geometryColumn)];
          const placeholders = [`SetSRID(GeomFromGeoJSON(?), CAST(? AS INTEGER))`];
          const insertParams: unknown[] = [input.data, input.srid];

          if (input.additionalData) {
            for (const [key, value] of Object.entries(input.additionalData)) {
              if (key === input.geometryColumn) {
                return {
                  success: false,
                  error: `Additional data cannot contain the geometry column '${key}'.`,
                  code: "VALIDATION_ERROR",
                  category: "validation" as const,
                  recoverable: false,
                };
              }
              if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
                return {
                  success: false,
                  error: `Invalid column name: '${key}'`,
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
                    finalValue = Buffer.from(finalValue.data as number[]);
                  } else if (typeof finalValue.data === 'string') {
                    // Validate base64 string
                    const isBase64 = /^[A-Za-z0-9+/]*={0,2}$/.test(finalValue.data) && (finalValue.data.length % 4 === 0);
                    if (!isBase64) {
                      return {
                        success: false,
                        error: `Invalid buffer data format for column: '${key}': invalid base64`,
                        code: "VALIDATION_ERROR",
                        category: "validation" as const,
                        recoverable: false,
                      };
                    }
                    finalValue = Buffer.from(finalValue.data, 'base64');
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
          const insertResult = await adapter.executeWriteQuery(
            sql,
            insertParams,
          );
          return {
            success: true,
            message: "GeoJSON geometry imported",
            rowsAffected: insertResult.rowsAffected ?? 1,
          };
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
        const columns = [sanitizeIdentifier(input.geometryColumn)];
        const placeholders = [`GeomFromText(?, CAST(? AS INTEGER))`];
        const insertParams: unknown[] = [wkt, input.srid];

        if (input.additionalData) {
          for (const [key, value] of Object.entries(input.additionalData)) {
            if (key === input.geometryColumn) {
              return {
                success: false,
                error: `Additional data cannot contain the geometry column '${key}'.`,
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
            if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
              return {
                success: false,
                error: `Invalid column name: '${key}'`,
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
                  if (!finalValue.data.every(n => typeof n === 'number')) {
                    return {
                      success: false,
                      error: `Invalid buffer data format for column: '${key}': data array must contain only numbers`,
                      code: "VALIDATION_ERROR",
                      category: "validation" as const,
                      recoverable: false,
                    };
                  }
                  finalValue = Buffer.from(finalValue.data);
                } else if (typeof finalValue.data === 'string') {
                  // Validate base64 string
                  const isBase64 = /^[A-Za-z0-9+/]*={0,2}$/.test(finalValue.data) && (finalValue.data.length % 4 === 0);
                  if (!isBase64) {
                    return {
                      success: false,
                      error: `Invalid buffer data format for column: '${key}': invalid base64`,
                      code: "VALIDATION_ERROR",
                      category: "validation" as const,
                      recoverable: false,
                    };
                  }
                  finalValue = Buffer.from(finalValue.data, 'base64');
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
          message: "WKT geometry imported",
          rowsAffected: insertResult.rowsAffected ?? 1,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
    };
}
