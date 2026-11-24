/**
 * SpatiaLite Create Table Tool Implementation
 */

import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { write } from "../../../../utils/annotations.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { coerceSingleString } from "./schema-coercers.js";
import {
  CreateSpatialTableCodeModeValidationSchema,
  CreateSpatialTableSchema,
  CreateSpatialTableValidationSchema,
} from "./schemas.js";
import { ensureSpatialite } from "./loader.js";
import { SpatialiteCreateTableOutputSchema } from "../../../sqlite/schemas/index.js";
import { verifyExistingSpatialTable } from "./table-helpers.js";
import {
  buildSpatialAdditionalColumnDefs,
  executeAtomicSpatialTableCreation,
  resolveCreateTableAndGeomColumn,
  validateCreateTableExplicitSchema,
  validateSpatialTableAndGeometrySpec,
} from "./table-create-helpers.js";

const GEOM_COL_KEY_CANDIDATES = [
  "geometryColumn",
  "geometry_column",
  "geomColumn",
  "geom_column",
  "column",
  "col",
  "geom",
  "geometry",
] as const;

function hasExplicitCodeModeGeometryColumn(rawParams: unknown): boolean {
  let target: unknown = rawParams;
  if (target instanceof Set) {
    const items = Array.from(target);
    if (items.length !== 1) return false;
    target = items[0];
  } else if (Array.isArray(target)) {
    if (target.length !== 1) return false;
    target = target[0];
  }
  if (target instanceof Map) {
    for (const k of GEOM_COL_KEY_CANDIDATES) {
      const val = coerceSingleString(target.get(k));
      if (typeof val === "string" && val.trim() !== "") {
        return true;
      }
    }
    return false;
  }
  if (!isRecord(target)) return false;
  return GEOM_COL_KEY_CANDIDATES.some((k) => {
    const val = coerceSingleString(target[k]);
    return typeof val === "string" && val.trim() !== "";
  });
}

async function validateAndCheckSpatialTableCreate(
  adapter: NativeSqliteAdapter,
  input: ReturnType<typeof CreateSpatialTableValidationSchema.parse>,
  tableName: string,
  geometryColumn: string,
  isCodeMode: boolean,
): Promise<
  | {
      ok: true;
      geometryType: string;
      dimension: string;
      columns: string[];
    }
  | { ok: false; response: Record<string, unknown> | ErrorResponse }
> {
  const specCheck = validateSpatialTableAndGeometrySpec(
    tableName,
    input.geometryType,
    geometryColumn,
    input.dimension,
    isCodeMode,
  );
  if (!specCheck.ok) {
    return specCheck;
  }
  const colsCheck = buildSpatialAdditionalColumnDefs(
    input.additionalColumns,
    tableName,
    geometryColumn,
    isCodeMode,
  );
  if (!colsCheck.ok) {
    return colsCheck;
  }
  const existingCheckResult = await verifyExistingSpatialTable(adapter, {
    tableName,
    geometryColumn,
    geometryType: specCheck.geometryType,
    dimension: specCheck.dimension,
    srid: input.srid,
    additionalColumns: input.additionalColumns,
  });
  if (existingCheckResult !== null) {
    return { ok: false, response: existingCheckResult };
  }
  return {
    ok: true,
    geometryType: specCheck.geometryType,
    dimension: specCheck.dimension,
    columns: colsCheck.columns,
  };
}

async function handleCreateSpatialTable(
  adapter: NativeSqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? CreateSpatialTableCodeModeValidationSchema.parse(params)
      : CreateSpatialTableValidationSchema.parse(params);

    validateCreateTableExplicitSchema(input.schema, isCodeMode);
    const rawGeometryColumnProvided = isCodeMode
      ? hasExplicitCodeModeGeometryColumn(params)
      : false;

    ensureSpatialite(adapter);

    const { tableName, geometryColumn } =
      await resolveCreateTableAndGeomColumn(
        adapter,
        input.tableName,
        input.geometryColumn,
        isCodeMode,
        rawGeometryColumnProvided,
      );

    const validated = await validateAndCheckSpatialTableCreate(
      adapter,
      input,
      tableName,
      geometryColumn,
      isCodeMode,
    );
    if (!validated.ok) {
      return validated.response;
    }

    const atomicFailure = await executeAtomicSpatialTableCreation(
      adapter,
      tableName,
      geometryColumn,
      validated.geometryType,
      validated.dimension,
      input.srid,
      validated.columns,
    );
    if (atomicFailure !== null) {
      return atomicFailure;
    }

    return {
      success: true,
      message: `Spatial table '${tableName}' created`,
      tableName,
      geometryColumn,
      geometryType: validated.geometryType,
      dimension: validated.dimension,
      srid: input.srid,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Create spatial table
 */
export function createSpatialTableTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_create_table",
    description:
      "Create a spatial table with geometry column using SpatiaLite.",
    group: "geo",
    inputSchema: CreateSpatialTableSchema,
    outputSchema: SpatialiteCreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: write("SpatiaLite Create Table"),
    handler: (params: unknown, context: RequestContext) =>
      handleCreateSpatialTable(adapter, params, context),
  };
}
