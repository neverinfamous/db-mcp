import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { writeFs } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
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
import { VALID_WKT_TYPES } from "./import-helpers.js";
import {
  executeGeoJsonImport,
  type SpatialImportInput,
} from "./import-geojson.js";
import { executeWktImport } from "./import-wkt.js";
import { ensureSpatialite } from "./loader.js";
import { coerceGeometryData, coerceSingleString } from "./schema-coercers.js";
import { SpatialImportSchema, VALID_FORMATS } from "./schemas.js";
import { deriveTableNameFromGeometryColumn } from "./table-helpers.js";

const unwrapSingleCollectionItem = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 1) return unwrapSingleCollectionItem(arr[0]);
    return val;
  }
  if (Array.isArray(val) && val.length === 1) {
    return unwrapSingleCollectionItem(val[0]);
  }
  return val;
};

/**
 * Import spatial data
 */
export function createSpatialImportTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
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
        let rawParams: unknown = unwrapSingleCollectionItem(params);
        if (
          rawParams instanceof Map ||
          Object.prototype.toString.call(rawParams) === "[object Map]"
        ) {
          rawParams = Object.fromEntries(
            (rawParams as Map<unknown, unknown>).entries(),
          );
        }
        const aliased = resolveAliases(rawParams, {
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          sourceTable: "tableName",
          targetTable: "tableName",
          target: "tableName",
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
        if (isRecord(aliased)) {
          if (aliased["data"] !== undefined) {
            aliased["data"] = unwrapSingleCollectionItem(aliased["data"]);
          }
          if (aliased["format"] !== undefined) {
            aliased["format"] = coerceSingleString(aliased["format"]);
          }
          const rawSchema = coerceSingleString(
            aliased["schema"] ??
              aliased["database"] ??
              aliased["db"] ??
              aliased["alias"],
          );
          deriveTableNameFromGeometryColumn(aliased, rawSchema);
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
            if (typeof aliased["tableName"] === "string") {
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
          if (isRecord(rawParams) && rawParams["wkt"] !== undefined) {
            aliased["format"] = "wkt";
          } else if (
            (isRecord(rawParams) && rawParams["geojson"] !== undefined) ||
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
        const parsedInput = SpatialImportSchema.parse(aliased);
        const coercedData =
          typeof parsedInput.data === "string"
            ? parsedInput.data
            : coerceGeometryData(parsedInput.data);
        const input: SpatialImportInput = {
          tableName: parsedInput.tableName,
          format: parsedInput.format,
          data: typeof coercedData === "string" ? coercedData : "",
          geometryColumn: parsedInput.geometryColumn ?? "geom",
          srid: parsedInput.srid ?? 4326,
          ...(parsedInput.additionalData !== undefined
            ? { additionalData: parsedInput.additionalData }
            : {}),
        };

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
          const splitShorthand = await trySplitTableAndColumnShorthand(
            adapter,
            input.tableName,
          );
          if (
            splitShorthand !== null &&
            (!rawGeometryColumnProvided ||
              resolveSpatialColumn(
                input.geometryColumn,
                splitShorthand.table,
                input.tableName,
              ).colName.toLowerCase() === splitShorthand.column.toLowerCase())
          ) {
            input.tableName = splitShorthand.table;
            input.geometryColumn = splitShorthand.column;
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
        if (input.format === "geojson") {
          return await executeGeoJsonImport(
            adapter,
            input,
            tableInfo,
            geomColInfo,
            rawDataRecord,
            rawGeometryColumnProvided,
          );
        }
        return await executeWktImport(
          adapter,
          input,
          tableInfo,
          geomColInfo,
          rawGeometryColumnProvided,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
