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
  ResourceNotFoundError,
  InternalError,
} from "../../../../utils/errors/index.js";
import { createReadonlyViolationResponse } from "../../../../codemode/readonly-context.js";
import { write } from "../../../../utils/annotations.js";
import {
  validateIdentifier,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  SpatialIndexSchema,
  SpatialIndexValidationSchema,
  VALID_INDEX_ACTIONS,
} from "./schemas.js";
import { ensureSpatialite } from "./loader.js";
import { SpatialiteIndexOutputSchema } from "../../../sqlite/schemas/index.js";
import {
  detectRegisteredGeometryColumn,
  trySplitTableAndColumnShorthand,
} from "./identifiers.js";
import {
  getKnownSchemas,
  getSpatialTableColumnNames,
  literalTableExists,
} from "./analysis-targets.js";
import {
  normalizeSpatialColumnName,
  normalizeSpatialTableName,
} from "./table-helpers.js";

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
        const input = SpatialIndexValidationSchema.parse(params);
        if (input.schema !== undefined) {
          const trimmedSchema = input.schema.trim();
          const normSchema = unquoteIdentifier(trimmedSchema)
            .trim()
            .toLowerCase();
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
        let rawGeometryColumnProvided = input.geometryColumn !== undefined;
        const actionInput = input.action ?? "create";
        const normalizedAction = unquoteIdentifier(actionInput.trim())
          .trim()
          .toLowerCase();

        if (_context.readonly === true && normalizedAction !== "check") {
          return createReadonlyViolationResponse("spatialiteIndex");
        }

        ensureSpatialite(adapter);

        let rawTableInput = input.tableName;
        let rawGeomColInput = input.geometryColumn ?? "geom";
        const shorthandSplit = await trySplitTableAndColumnShorthand(adapter, rawTableInput);
        if (
          shorthandSplit !== null &&
          (!rawGeometryColumnProvided ||
            normalizeSpatialColumnName(rawGeomColInput, normalizeSpatialTableName(shorthandSplit.table)).toLowerCase() === shorthandSplit.column.toLowerCase())
        ) {
          rawTableInput = shorthandSplit.table;
          rawGeomColInput = shorthandSplit.column;
          rawGeometryColumnProvided = true;
        }

        let tableName = normalizeSpatialTableName(rawTableInput);
        const parsedTableRef = parseTableReference(tableName);
        if (
          parsedTableRef.schema !== undefined &&
          parsedTableRef.schema.toLowerCase() !== "main" &&
          !(await literalTableExists(adapter, tableName))
        ) {
          const schemaLower = parsedTableRef.schema.toLowerCase();
          const knownSchemas =
            schemaLower === "temp"
              ? ["main", "temp"]
              : await getKnownSchemas(adapter);
          if (
            !knownSchemas.includes(schemaLower) &&
            parsedTableRef.table.trim() !== "" &&
            !parsedTableRef.table.includes(".") &&
            (!rawGeometryColumnProvided ||
              normalizeSpatialColumnName(rawGeomColInput, parsedTableRef.schema).toLowerCase() === parsedTableRef.table.toLowerCase())
          ) {
            tableName = parsedTableRef.schema;
            rawGeomColInput = parsedTableRef.table;
            rawGeometryColumnProvided = true;
          } else {
            throw new ValidationError(
              `Invalid identifier "${tableName}": SpatiaLite spatial indexes are only supported in the 'main' schema.`,
              "VALIDATION_ERROR",
            );
          }
        }
        let geometryColumn = normalizeSpatialColumnName(
          rawGeomColInput,
          tableName,
        );

        // Validate names
        // Use canonical identifier validation (CWE-89 remediation)
        try {
          validateIdentifier(tableName);
        } catch (e) {
          throw new ValidationError(
            e instanceof Error ? e.message : "Invalid identifier",
            "VALIDATION_ERROR"
          );
        }

        // Handler-level enum validation (schema uses z.string() to avoid silent coercion)
        if (
          !VALID_INDEX_ACTIONS.some((action) => action === normalizedAction)
        ) {
          throw new ValidationError(
            `Invalid action: '${actionInput.substring(0, 50)}'. Must be one of: ${VALID_INDEX_ACTIONS.join(", ")}`,
            "VALIDATION_ERROR"
          );
        }

        // Validate geometry column name (CWE-89 remediation — M-1a)
        try {
          validateIdentifier(geometryColumn);
        } catch (e) {
          throw new ValidationError(
            e instanceof Error ? e.message : "Invalid identifier",
            "VALIDATION_ERROR"
          );
        }

        // Validate table exists before attempting index operations
        const tableCheck = await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type='table' AND LOWER(name) = LOWER(?)`,
          [tableName],
        );
        if (!tableCheck.rows || tableCheck.rows.length === 0) {
          throw new ResourceNotFoundError(
            `Table '${tableName}' does not exist`,
            "TABLE_NOT_FOUND",
            {
              resourceType: "table",
              resourceName: tableName,
            },
          );
        }

        // Helper: get geometry column info
        const getGeoColumn = async (
          colName: string,
        ): Promise<Record<string, unknown> | undefined> => {
          const check = await adapter.executeReadQuery(
            `SELECT spatial_index_enabled FROM geometry_columns WHERE LOWER(f_table_name) = LOWER(?) AND LOWER(f_geometry_column) = LOWER(?)`,
            [tableName, colName],
          );
          return check.rows?.[0];
        };

        let geoCol = await getGeoColumn(geometryColumn);
        if (!geoCol && !rawGeometryColumnProvided) {
          const detectedCol = await detectRegisteredGeometryColumn(
            adapter,
            {
              sqlExpr: `"main".${quoteSingleIdentifier(tableName)}`,
              canonicalKey: `main.${tableName.toLowerCase()}`,
              pragmaTable: tableName,
              pragmaSchema: "main",
              hasExplicitSchema: true,
            },
            geometryColumn,
            getSpatialTableColumnNames,
          );
          if (detectedCol !== undefined) {
            const candidateCol = normalizeSpatialColumnName(
              detectedCol,
              tableName,
            );
            try {
              validateIdentifier(candidateCol);
            } catch (e) {
              throw new ValidationError(
                e instanceof Error ? e.message : "Invalid identifier",
                "VALIDATION_ERROR",
              );
            }
            geometryColumn = candidateCol;
            geoCol = await getGeoColumn(geometryColumn);
          }
        }
        if (!geoCol) {
          throw new ResourceNotFoundError(
            `Geometry column '${geometryColumn}' not found in table '${tableName}' or not registered as a spatial column`,
            "COLUMN_NOT_FOUND",
            {
              resourceType: "column",
              resourceName: geometryColumn,
            },
          );
        }

        // Verify the physical geometry column actually exists on main.<tableName>
        // (guards against orphaned geometry_columns metadata if the column was dropped)
        const colInfo = await adapter.executeReadQuery(
          `SELECT name FROM pragma_table_info(?, 'main')`,
          [tableName],
        );
        if (
          colInfo.rows !== undefined &&
          colInfo.rows.length > 0 &&
          !colInfo.rows.some(
            (r) =>
              typeof r["name"] === "string" &&
              r["name"].toLowerCase() === geometryColumn.toLowerCase(),
          )
        ) {
          throw new ResourceNotFoundError(
            `Geometry column '${geometryColumn}' does not exist in table '${tableName}' (orphaned spatial metadata in geometry_columns)`,
            "COLUMN_NOT_FOUND",
            {
              resourceType: "column",
              resourceName: geometryColumn,
            },
          );
        }

        const indexExists = (): boolean => {
          const val = geoCol["spatial_index_enabled"];
          return val === 1 || val === "1";
        };

        const virtualTableName = `idx_${tableName}_${geometryColumn}`;
        const hasVirtualTable = async (): Promise<boolean> => {
          const vtCheck = await adapter.executeReadQuery(
            `SELECT name FROM sqlite_master WHERE type='table' AND LOWER(name) = LOWER(?)`,
            [virtualTableName],
          );
          return (vtCheck.rows?.length ?? 0) > 0;
        };

        switch (normalizedAction) {
          case "create": {
            // Guard against temp schema shadowing: SpatiaLite's CreateSpatialIndex issues
            // unqualified SQL against tableName and virtualTableName which SQLite resolves against temp before main.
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

            if (indexExists()) {
              if (await hasVirtualTable()) {
                return {
                  success: true,
                  message: `Spatial index already exists on ${tableName}.${geometryColumn}`,
                  alreadyExists: true,
                  action: "create",
                  indexed: true,
                };
              }
              // Reset orphaned spatial index metadata when the underlying R-Tree table is missing
              await adapter.executeReadQuery(
                `SELECT DisableSpatialIndex(?, ?) as res`,
                [tableName, geometryColumn],
              );
            }
            // NOTE: CreateSpatialIndex is a SELECT function, must use executeReadQuery
            const createRes = await adapter.executeReadQuery(
              `SELECT CreateSpatialIndex(?, ?) as res`,
              [tableName, geometryColumn]
            );
            if (createRes.rows?.[0]?.["res"] === 0) {
              throw new InternalError(
                `Failed to create spatial index on ${tableName}.${geometryColumn}`,
                "SPATIAL_INDEX_CREATE_FAILED"
              );
            }
            // Invalidate schema cache because CreateSpatialIndex creates triggers and virtual tables (DDL)
            adapter.clearSchemaCache();
            adapter.emit("schemaChanged");
            return {
              success: true,
              message: `Spatial index created on ${tableName}.${geometryColumn}`,
              action: "create",
              indexed: true,
            };
          }

          case "drop": {
            if (!(indexExists())) {
              try {
                await adapter.executeWriteQuery(
                  `DROP TABLE IF EXISTS "main"."${virtualTableName}"`,
                );
              } catch {
                // Silently ignore
              }
              return {
                success: true,
                message: `No spatial index exists on ${tableName}.${geometryColumn}`,
                alreadyDropped: true,
                action: "drop",
                indexed: false,
              };
            }
            // NOTE: DisableSpatialIndex is a SELECT function, must use executeReadQuery
            const dropRes = await adapter.executeReadQuery(
              `SELECT DisableSpatialIndex(?, ?) as res`,
              [tableName, geometryColumn]
            );
            if (dropRes.rows?.[0]?.["res"] === 0) {
              throw new InternalError(
                `Failed to drop spatial index on ${tableName}.${geometryColumn}`,
                "SPATIAL_INDEX_DROP_FAILED"
              );
            }
            
            // Also drop the underlying virtual table to reclaim space and fully remove the index
            try {
              // Ignore errors if table doesn't exist or is locked
              await adapter.executeWriteQuery(
                `DROP TABLE IF EXISTS "main"."${virtualTableName}"`,
              );
            } catch {
              // Silently ignore
            }

            // Invalidate schema cache because DisableSpatialIndex drops triggers and virtual tables (DDL)
            adapter.clearSchemaCache();
            adapter.emit("schemaChanged");
            return {
              success: true,
              message: `Spatial index dropped from ${tableName}.${geometryColumn}`,
              action: "drop",
              indexed: false,
            };
          }

          case "check": {
            const hasIndex = indexExists();
            if (!hasIndex) {
              return {
                success: true,
                message: "No spatial index found",
                action: "check",
                indexed: false,
              };
            }
            const checkResult = await adapter.executeReadQuery(
              `SELECT CheckSpatialIndex(?, ?)`,
              [tableName, geometryColumn]
            );
            const checkValue = checkResult.rows?.[0];
            let rawResult =
              checkValue != null ? Object.values(checkValue)[0] : null;

            if (rawResult !== 1 && (await hasVirtualTable())) {
              const tempShadow = await adapter.executeReadQuery(
                `SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) IN (LOWER(?), LOWER(?))`,
                [tableName, virtualTableName],
              );
              if (tempShadow.rows !== undefined && tempShadow.rows.length > 0) {
                const mainCountRes = await adapter.executeReadQuery(
                  `SELECT COUNT(*) as cnt FROM "main"."${tableName}" WHERE "${geometryColumn}" IS NOT NULL AND NOT ST_IsEmpty("${geometryColumn}")`,
                );
                const rtreeCountRes = await adapter.executeReadQuery(
                  `SELECT COUNT(*) as cnt FROM "main"."${virtualTableName}"`,
                );
                const mainCnt = mainCountRes.rows?.[0]?.["cnt"];
                const rtreeCnt = rtreeCountRes.rows?.[0]?.["cnt"];
                if (typeof mainCnt === "number" && typeof rtreeCnt === "number") {
                  rawResult = mainCnt === rtreeCnt ? 1 : 0;
                }
              }
            }

            // CheckSpatialIndex returns: 1 = valid, 0 = invalid, null = inconclusive
            // null is common in SpatiaLite 5.x or when the underlying idx_ table was dropped
            if (rawResult === 1) {
              return {
                success: true,
                message: "Spatial index is valid",
                action: "check",
                indexed: true,
                valid: true,
              };
            } else if (rawResult === 0) {
              return {
                success: true,
                message:
                  "Spatial index exists but is invalid (rebuild recommended)",
                action: "check",
                indexed: true,
                valid: false,
              };
            } else {
              if (!(await hasVirtualTable())) {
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
          }

          default:
            throw new ValidationError(
              `Invalid action: '${actionInput.substring(0, 50)}'. Must be one of: ${VALID_INDEX_ACTIONS.join(", ")}`,
              "VALIDATION_ERROR"
            );
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
