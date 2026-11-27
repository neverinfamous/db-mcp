import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { writeFs } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { SpatialiteImportOutputSchema } from "../../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { assertMutableTableTarget } from "../../../sqlite/tools/table-validation.js";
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

function qualifyImportTableSchema(
  tableName: string,
  schema: string | undefined,
  isCodeMode: boolean,
): string {
  if (schema === undefined) {
    return tableName;
  }
  const trimmedSchema = schema.trim();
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
  const tblTrimmed = tableName.trim();
  const parsedRef = parseTableReference(tblTrimmed);
  if (parsedRef.schema === undefined || parsedRef.schema === "") {
    const tblUnquoted = unquoteIdentifier(tblTrimmed);
    const quotedTbl =
      tblUnquoted.includes(".") || tblUnquoted.startsWith(".")
        ? `"${tblUnquoted.replace(/"/g, '""')}"`
        : tblTrimmed;
    return `${schemaClean}.${quotedTbl}`;
  }
  if (parsedRef.schema.toLowerCase() !== schemaClean.toLowerCase()) {
    const tblUnquoted = unquoteIdentifier(tblTrimmed);
    return `${schemaClean}."${tblUnquoted.replace(/"/g, '""')}"`;
  }
  return tableName;
}

function normalizeAndValidateImportFormat(
  rawFormat: string,
  isCodeMode: boolean,
): string | null {
  const rawFormatClean = (
    isCodeMode
      ? unquoteIdentifier(rawFormat.trim()).trim()
      : rawFormat.trim()
  ).toLowerCase();
  const formatLower = isCodeMode
    ? rawFormatClean === "ewkt"
      ? "wkt"
      : rawFormatClean === "geo_json" || rawFormatClean === "geo-json"
        ? "geojson"
        : rawFormatClean
    : rawFormatClean;
  return VALID_FORMATS.some((format) => format === formatLower)
    ? formatLower
    : null;
}

async function resolveImportTableAndColumn(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  rawGeometryColumnProvided: boolean,
  isCodeMode: boolean,
): Promise<{
  tableInfo: ResolvedSpatialTable;
  geomColInfo: { sqlIdent: string; colName: string };
  rawGeometryColumnProvided: boolean;
}> {
  let effectiveRawGeometryColumnProvided = rawGeometryColumnProvided;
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
      effectiveRawGeometryColumnProvided = true;
    }
  }
  const tableInfo = await resolveSpatialTable(adapter, input.tableName);
  await assertMutableTableTarget(
    adapter,
    tableInfo.pragmaSchema,
    tableInfo.pragmaTable,
    input.tableName,
  );
  const geomColInfo = resolveSpatialColumn(
    input.geometryColumn,
    tableInfo.pragmaTable,
    input.tableName,
  );
  return {
    tableInfo,
    geomColInfo,
    rawGeometryColumnProvided: effectiveRawGeometryColumnProvided,
  };
}

function parseNormalizedSpatialImportInput(
  params: unknown,
  isCodeMode: boolean,
): {
  input: SpatialImportInput;
  rawGeometryColumnProvided: boolean;
  rawDataRecord: Record<string, unknown> | undefined;
} {
  const parsedInput = isCodeMode
    ? SpatialImportCodeModeValidationSchema.parse(params)
    : SpatialImportValidationSchema.parse(params);
  const effectiveTableName = qualifyImportTableSchema(
    parsedInput.tableName,
    parsedInput.schema,
    isCodeMode,
  );
  const rawGeometryColumnProvided = parsedInput.geometryColumn !== undefined;
  const rawDataRecord = isRecord(parsedInput.data) ? parsedInput.data : undefined;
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
  return { input, rawGeometryColumnProvided, rawDataRecord };
}

async function handleSpatialImport(
  adapter: NativeSqliteAdapter,
  params: unknown,
  _context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = _context.isCodeMode === true;
    const { input, rawGeometryColumnProvided, rawDataRecord } =
      parseNormalizedSpatialImportInput(params, isCodeMode);

    ensureSpatialite(adapter);

    const formatLower = normalizeAndValidateImportFormat(input.format, isCodeMode);
    if (formatLower === null) {
      return {
        success: false,
        error: `Invalid format: '${input.format.substring(0, 50)}'. Must be one of: ${VALID_FORMATS.join(", ")}`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      };
    }
    input.format = formatLower;

    let resolved: {
      tableInfo: ResolvedSpatialTable;
      geomColInfo: { sqlIdent: string; colName: string };
      rawGeometryColumnProvided: boolean;
    };
    try {
      resolved = await resolveImportTableAndColumn(
        adapter,
        input,
        rawGeometryColumnProvided,
        isCodeMode,
      );
    } catch (e) {
      return formatHandlerError(e);
    }

    if (input.format === "geojson") {
      return await executeGeoJsonImport(
        adapter,
        input,
        resolved.tableInfo,
        resolved.geomColInfo,
        rawDataRecord,
        resolved.rawGeometryColumnProvided,
        isCodeMode,
      );
    }
    return await executeWktImport(
      adapter,
      input,
      resolved.tableInfo,
      resolved.geomColInfo,
      resolved.rawGeometryColumnProvided,
      isCodeMode,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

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
    handler: (params: unknown, _context: RequestContext) =>
      handleSpatialImport(adapter, params, _context),
  };
}
