/**
 * SpatiaLite Core Tool Implementations
 *
 * Core SpatiaLite tool creator functions:
 * - sqlite_spatialite_load
 * - sqlite_spatialite_create_table
 * - sqlite_spatialite_query
 * - sqlite_spatialite_index
 *
 * Analysis, transform, and import tools are in analysis.ts.
 */

import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  formatHandlerError,
  ValidationError,
  InternalError,
} from "../../../../utils/errors/index.js";
import { logger } from "../../../../utils/logger/index.js";
import { createReadonlyViolationResponse } from "../../../../codemode/readonly-context.js";
import { write } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import {
  SpatialIndexCodeModeValidationSchema,
  SpatialIndexSchema,
  SpatialIndexValidationSchema,
  VALID_INDEX_ACTIONS,
} from "./schemas.js";
import { ensureSpatialite, requireSpatialiteLoaded } from "./loader.js";
import { SpatialiteIndexOutputSchema } from "../../../sqlite/schemas/index.js";
import { resolveSpatialIndexTarget } from "./index-target.js";

function validateSpatialIndexSchemaAndAction(
  schema: string | undefined,
  action: string | undefined,
  isCodeMode: boolean,
): string {
  if (schema !== undefined) {
    const trimmedSchema = schema.trim();
    const normSchema = (
      isCodeMode ? unquoteIdentifier(trimmedSchema).trim() : trimmedSchema
    ).toLowerCase();
    if (trimmedSchema === "" || normSchema === "") {
      throw new ValidationError(
        `Invalid identifier: schema cannot be empty.`,
        "VALIDATION_ERROR",
      );
    }
    if (normSchema !== "main") {
      throw new ValidationError(
        `Invalid identifier "${trimmedSchema}": SpatiaLite spatial indexes are only supported in the 'main' schema.`,
        "VALIDATION_ERROR",
      );
    }
  }
  const actionInput = action ?? "create";
  const normalizedAction = (
    isCodeMode
      ? unquoteIdentifier(actionInput.trim()).trim()
      : actionInput.trim()
  ).toLowerCase();

  if (!VALID_INDEX_ACTIONS.some((act) => act === normalizedAction)) {
    throw new ValidationError(
      `Invalid action: '${actionInput.substring(0, 50)}'. Must be one of: ${VALID_INDEX_ACTIONS.join(", ")}`,
      "VALIDATION_ERROR",
    );
  }
  return normalizedAction;
}

async function hasVirtualRtreeTable(
  adapter: NativeSqliteAdapter,
  virtualTableName: string,
): Promise<boolean> {
  const vtCheck = await adapter.executeReadQuery(
    `SELECT name FROM sqlite_master WHERE type='table' AND LOWER(name) = LOWER(?)`,
    [virtualTableName],
  );
  return (vtCheck.rows?.length ?? 0) > 0;
}

async function handleCreateSpatialIndex(
  adapter: NativeSqliteAdapter,
  tableName: string,
  geometryColumn: string,
  virtualTableName: string,
  indexed: boolean,
): Promise<Record<string, unknown>> {
  const tempCheck = await adapter.executeReadQuery(
    `SELECT name, type FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) IN (LOWER(?), LOWER(?))`,
    [tableName, virtualTableName],
  );
  if (tempCheck.rows !== undefined && tempCheck.rows.length > 0) {
    const conflictName =
      typeof tempCheck.rows[0]?.["name"] === "string"
        ? tempCheck.rows[0]["name"]
        : tableName;
    throw new ValidationError(
      `Cannot create spatial index on table '${tableName}' because a temporary table or view '${conflictName}' exists in the temp schema and would shadow SpatiaLite DDL operations.`,
      "VALIDATION_ERROR",
    );
  }

  if (indexed) {
    if (await hasVirtualRtreeTable(adapter, virtualTableName)) {
      return {
        success: true,
        message: `Spatial index already exists on ${tableName}.${geometryColumn}`,
        alreadyExists: true,
        action: "create",
        indexed: true,
      };
    }
    await adapter.executeWriteQuery(`SELECT DisableSpatialIndex(?, ?) as res`, [
      tableName,
      geometryColumn,
    ]);
  }
  const createRes = await adapter.executeWriteQuery(
    `SELECT CreateSpatialIndex(?, ?) as res`,
    [tableName, geometryColumn],
  );
  if (createRes.rows?.[0]?.["res"] === 0) {
    throw new InternalError(
      `Failed to create spatial index on ${tableName}.${geometryColumn}`,
      "SPATIAL_INDEX_CREATE_FAILED",
    );
  }
  adapter.clearSchemaCache();
  adapter.emit("schemaChanged");
  return {
    success: true,
    message: `Spatial index created on ${tableName}.${geometryColumn}`,
    action: "create",
    indexed: true,
  };
}

async function cleanupLeftoverVirtualRtreeTable(
  adapter: NativeSqliteAdapter,
  virtualTableName: string,
  quotedVirtualTable: string,
): Promise<void> {
  if (!(await hasVirtualRtreeTable(adapter, virtualTableName))) {
    return;
  }
  try {
    await adapter.executeWriteQuery(
      `DROP TABLE IF EXISTS "main".${quotedVirtualTable}`,
    );
  } catch (err: unknown) {
    logger.warn(
      `Failed to clean up spatial index virtual table '${virtualTableName}': ${err instanceof Error ? err.message : String(err)}`,
      { module: "SQLITE", operation: "spatialiteIndex" },
    );
    throw err;
  }
}

async function handleDropSpatialIndex(
  adapter: NativeSqliteAdapter,
  tableName: string,
  geometryColumn: string,
  virtualTableName: string,
  indexed: boolean,
): Promise<Record<string, unknown>> {
  const quotedVirtualTable = quoteSingleIdentifier(virtualTableName);
  if (!indexed) {
    await cleanupLeftoverVirtualRtreeTable(
      adapter,
      virtualTableName,
      quotedVirtualTable,
    );
    return {
      success: true,
      message: `No spatial index exists on ${tableName}.${geometryColumn}`,
      alreadyDropped: true,
      action: "drop",
      indexed: false,
    };
  }
  const dropRes = await adapter.executeWriteQuery(
    `SELECT DisableSpatialIndex(?, ?) as res`,
    [tableName, geometryColumn],
  );
  if (dropRes.rows?.[0]?.["res"] === 0) {
    throw new InternalError(
      `Failed to drop spatial index on ${tableName}.${geometryColumn}`,
      "SPATIAL_INDEX_DROP_FAILED",
    );
  }
  await cleanupLeftoverVirtualRtreeTable(
    adapter,
    virtualTableName,
    quotedVirtualTable,
  );
  adapter.clearSchemaCache();
  adapter.emit("schemaChanged");
  return {
    success: true,
    message: `Spatial index dropped from ${tableName}.${geometryColumn}`,
    action: "drop",
    indexed: false,
  };
}

async function resolveTempShadowCheckResult(
  adapter: NativeSqliteAdapter,
  tableName: string,
  geometryColumn: string,
  virtualTableName: string,
  rawResult: unknown,
): Promise<unknown> {
  if (rawResult === 1 || !(await hasVirtualRtreeTable(adapter, virtualTableName))) {
    return rawResult;
  }
  const tempShadow = await adapter.executeReadQuery(
    `SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) IN (LOWER(?), LOWER(?))`,
    [tableName, virtualTableName],
  );
  if (tempShadow.rows === undefined || tempShadow.rows.length === 0) {
    return rawResult;
  }
  const mainCountRes = await adapter.executeReadQuery(
    `SELECT COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(tableName)} WHERE ${quoteSingleIdentifier(geometryColumn)} IS NOT NULL AND NOT ST_IsEmpty(${quoteSingleIdentifier(geometryColumn)})`,
  );
  const rtreeCountRes = await adapter.executeReadQuery(
    `SELECT COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(virtualTableName)}`,
  );
  const mainCnt = mainCountRes.rows?.[0]?.["cnt"];
  const rtreeCnt = rtreeCountRes.rows?.[0]?.["cnt"];
  if (typeof mainCnt === "number" && typeof rtreeCnt === "number") {
    return mainCnt === rtreeCnt ? 1 : 0;
  }
  return rawResult;
}

async function handleCheckSpatialIndex(
  adapter: NativeSqliteAdapter,
  tableName: string,
  geometryColumn: string,
  virtualTableName: string,
  indexed: boolean,
): Promise<Record<string, unknown>> {
  if (!indexed) {
    return {
      success: true,
      message: "No spatial index found",
      action: "check",
      indexed: false,
    };
  }
  const checkResult = await adapter.executeReadQuery(
    `SELECT CheckSpatialIndex(?, ?)`,
    [tableName, geometryColumn],
  );
  const checkValue = checkResult.rows?.[0];
  const initialRaw = checkValue != null ? Object.values(checkValue)[0] : null;
  const rawResult = await resolveTempShadowCheckResult(
    adapter,
    tableName,
    geometryColumn,
    virtualTableName,
    initialRaw,
  );

  if (rawResult === 1) {
    return {
      success: true,
      message: "Spatial index is valid",
      action: "check",
      indexed: true,
      valid: true,
    };
  }
  if (rawResult === 0) {
    return {
      success: true,
      message: "Spatial index exists but is invalid (rebuild recommended)",
      action: "check",
      indexed: true,
      valid: false,
    };
  }
  if (!(await hasVirtualRtreeTable(adapter, virtualTableName))) {
    return {
      success: true,
      message:
        "Spatial index exists in metadata but R-Tree table is missing (rebuild recommended)",
      action: "check",
      indexed: true,
      valid: false,
    };
  }
  return {
    success: true,
    message:
      "Spatial index exists (validation inconclusive — common in SpatiaLite 5.x)",
    action: "check",
    indexed: true,
    valid: null,
  };
}

/**
 * Spatial index management
 */
export function createSpatialIndexTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_index",
    description:
      "Create, drop, or check spatial R-Tree index on geometry column.",
    group: "geo",
    inputSchema: SpatialIndexSchema,
    outputSchema: SpatialiteIndexOutputSchema,
    requiredScopes: ["write"],
    annotations: write("SpatiaLite Index"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const isCodeMode = _context.isCodeMode === true;
        const input = isCodeMode
          ? SpatialIndexCodeModeValidationSchema.parse(params)
          : SpatialIndexValidationSchema.parse(params);
        const normalizedAction = validateSpatialIndexSchemaAndAction(
          input.schema,
          input.action,
          isCodeMode,
        );
        if (_context.readonly === true && normalizedAction !== "check") {
          return createReadonlyViolationResponse("spatialiteIndex");
        }

        if (normalizedAction === "check") {
          requireSpatialiteLoaded(adapter);
        } else {
          ensureSpatialite(adapter);
        }
        const { tableName, geometryColumn, geoCol } =
          await resolveSpatialIndexTarget(
            adapter,
            input.tableName,
            input.geometryColumn,
            isCodeMode,
          );
        const val = geoCol["spatial_index_enabled"];
        const indexed = val === 1 || val === "1";
        const virtualTableName = `idx_${tableName}_${geometryColumn}`;
        if (virtualTableName.length > 128) {
          throw new ValidationError(
            `Derived spatial index virtual table name '${virtualTableName.slice(0, 64)}...' exceeds maximum identifier length (128).`,
            "VALIDATION_ERROR",
          );
        }

        if (normalizedAction === "create") {
          return await handleCreateSpatialIndex(
            adapter,
            tableName,
            geometryColumn,
            virtualTableName,
            indexed,
          );
        }
        if (normalizedAction === "drop") {
          return await handleDropSpatialIndex(
            adapter,
            tableName,
            geometryColumn,
            virtualTableName,
            indexed,
          );
        }
        return await handleCheckSpatialIndex(
          adapter,
          tableName,
          geometryColumn,
          virtualTableName,
          indexed,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
