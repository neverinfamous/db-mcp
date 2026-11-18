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
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  resolveSpatialColumn,
  resolveSpatialTable,
  trySplitTableAndColumnShorthand,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import {
  executeGeoJsonImport,
  type SpatialImportInput,
} from "./import-geojson.js";
import { executeWktImport } from "./import-wkt.js";
import { ensureSpatialite } from "./loader.js";
import { coerceGeometryData } from "./schema-coercers.js";
import {
  SpatialImportCodeModeValidationSchema,
  SpatialImportSchema,
  SpatialImportValidationSchema,
  VALID_FORMATS,
} from "./schemas.js";

const SCHEMA_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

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
        const isCodeMode = _context.isCodeMode === true;
        const parsedInput = isCodeMode
          ? SpatialImportCodeModeValidationSchema.parse(params)
          : SpatialImportValidationSchema.parse(params);
        let effectiveTableName = parsedInput.tableName;
        if (parsedInput.schema !== undefined) {
          const trimmedSchema = parsedInput.schema.trim();
          const schemaClean = isCodeMode
            ? unquoteIdentifier(trimmedSchema).trim()
            : trimmedSchema;
          if (trimmedSchema === "" || schemaClean === "") {
            throw new ValidationError(
              "Invalid identifier: schema cannot be empty.",
              "VALIDATION_ERROR",
            );
          }
          if (!SCHEMA_IDENT_RE.test(schemaClean)) {
            throw new ValidationError(
              `Invalid schema identifier "${trimmedSchema.slice(0, 50)}"`,
              "VALIDATION_ERROR",
            );
          }
          const tblTrimmed = effectiveTableName.trim();
          const parsedRef = parseTableReference(tblTrimmed);
          if (parsedRef.schema === undefined || parsedRef.schema === "") {
            const tblUnquoted = unquoteIdentifier(tblTrimmed);
            const quotedTbl =
              tblUnquoted.includes(".") || tblUnquoted.startsWith(".")
                ? `"${tblUnquoted.replace(/"/g, '""')}"`
                : tblTrimmed;
            effectiveTableName = `${schemaClean}.${quotedTbl}`;
          } else if (
            parsedRef.schema.toLowerCase() !== schemaClean.toLowerCase()
          ) {
            const tblUnquoted = unquoteIdentifier(tblTrimmed);
            effectiveTableName =
              `${schemaClean}."${tblUnquoted.replace(/"/g, '""')}"`;
          }
        }
        let rawGeometryColumnProvided =
          parsedInput.geometryColumn !== undefined;
        const rawDataRecord = isRecord(parsedInput.data)
          ? parsedInput.data
          : undefined;
        const coercedData =
          typeof parsedInput.data === "string"
            ? parsedInput.data
            : coerceGeometryData(parsedInput.data);
        const input: SpatialImportInput = {
          tableName: effectiveTableName,
          format: parsedInput.format,
          data: typeof coercedData === "string" ? coercedData : "",
          geometryColumn: parsedInput.geometryColumn ?? "geom",
          srid: parsedInput.srid ?? 4326,
          ...(parsedInput.additionalData !== undefined
            ? { additionalData: parsedInput.additionalData }
            : {}),
        };

        ensureSpatialite(adapter);

        const rawFormatClean = (
          isCodeMode
            ? unquoteIdentifier(input.format.trim()).trim()
            : input.format.trim()
        ).toLowerCase();
        const formatLower = isCodeMode
          ? rawFormatClean === "ewkt"
            ? "wkt"
            : rawFormatClean === "geo_json" || rawFormatClean === "geo-json"
              ? "geojson"
              : rawFormatClean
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
          if (isCodeMode) {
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
              rawGeometryColumnProvided = true;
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
        if (input.format === "geojson") {
          return await executeGeoJsonImport(
            adapter,
            input,
            tableInfo,
            geomColInfo,
            rawDataRecord,
            rawGeometryColumnProvided,
            isCodeMode,
          );
        }
        return await executeWktImport(
          adapter,
          input,
          tableInfo,
          geomColInfo,
          rawGeometryColumnProvided,
          isCodeMode,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
