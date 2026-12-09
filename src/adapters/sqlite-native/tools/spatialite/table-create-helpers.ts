/**
 * SpatiaLite Create Table Validation & Atomic DDL Helpers
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  validateIdentifier,
  sanitizeIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  VALID_GEOMETRY_TYPES,
  VALID_COLUMN_TYPES,
} from "./schemas.js";
import {
  RESERVED_SPATIAL_COLUMNS,
  normalizeSpatialTableName,
  normalizeSpatialColumnName,
} from "./table-helpers.js";
import { getKnownSchemas } from "./analysis-targets.js";

function validationFailure(error: string): Record<string, unknown> {
  return {
    success: false,
    error,
    code: "VALIDATION_ERROR",
    category: "validation" as const,
    recoverable: false,
  };
}

export function validateCreateTableExplicitSchema(
  schema: string | undefined,
  isCodeMode: boolean,
): void {
  if (schema === undefined) {
    return;
  }
  const trimmedSchema = schema.trim();
  const normSchema = (
    isCodeMode ? unquoteIdentifier(trimmedSchema).trim() : trimmedSchema
  ).toLowerCase();
  if (trimmedSchema === "" || normSchema === "") {
    throw new ValidationError(
      "Invalid identifier: schema cannot be empty.",
      "VALIDATION_ERROR",
    );
  }
  if (normSchema !== "main") {
    throw new ValidationError(
      `Invalid identifier "${trimmedSchema}": SpatiaLite spatial tables are only supported in the 'main' schema.`,
      "VALIDATION_ERROR",
    );
  }
}

export async function resolveCreateTableAndGeomColumn(
  adapter: NativeSqliteAdapter,
  rawTableName: string,
  rawGeometryColumn: string,
  isCodeMode: boolean,
  rawGeometryColumnProvided: boolean,
): Promise<{ tableName: string; geometryColumn: string }> {
  let rawGeomColInput = rawGeometryColumn;
  let tableName = normalizeSpatialTableName(rawTableName);
  const parsedTableRef = parseTableReference(tableName);
  if (
    parsedTableRef.schema !== undefined &&
    parsedTableRef.schema.toLowerCase() !== "main"
  ) {
    const schemaLower = parsedTableRef.schema.toLowerCase();
    const knownSchemas =
      schemaLower === "temp"
        ? ["main", "temp"]
        : await getKnownSchemas(adapter);
    if (
      isCodeMode &&
      !knownSchemas.includes(schemaLower) &&
      parsedTableRef.table.trim() !== "" &&
      !parsedTableRef.table.includes(".") &&
      (!rawGeometryColumnProvided ||
        normalizeSpatialColumnName(
          rawGeomColInput,
          parsedTableRef.schema,
        ).toLowerCase() === parsedTableRef.table.toLowerCase())
    ) {
      tableName = parsedTableRef.schema;
      rawGeomColInput = parsedTableRef.table;
    } else {
      throw new ValidationError(
        `Invalid identifier "${tableName}": SpatiaLite spatial tables are only supported in the 'main' schema.`,
        "VALIDATION_ERROR",
      );
    }
  }
  const geometryColumn = normalizeSpatialColumnName(rawGeomColInput, tableName);
  return { tableName, geometryColumn };
}

export function validateSpatialTableAndGeometrySpec(
  tableName: string,
  rawGeometryType: string,
  geometryColumn: string,
  rawDimension: string,
  isCodeMode: boolean,
):
  | { ok: true; geometryType: string; dimension: string }
  | { ok: false; response: Record<string, unknown> } {
  try {
    validateIdentifier(tableName);
  } catch (e) {
    return {
      ok: false,
      response: validationFailure(
        e instanceof Error ? e.message : "Invalid table name",
      ),
    };
  }

  const geometryType = (
    isCodeMode
      ? unquoteIdentifier(rawGeometryType.trim()).trim()
      : rawGeometryType.trim()
  ).toUpperCase();
  if (!(VALID_GEOMETRY_TYPES as readonly string[]).includes(geometryType)) {
    return {
      ok: false,
      response: validationFailure(
        `Invalid geometry type: '${rawGeometryType.substring(0, 50)}'. Must be one of: ${VALID_GEOMETRY_TYPES.join(", ")}`,
      ),
    };
  }

  try {
    validateIdentifier(geometryColumn);
  } catch (e) {
    return {
      ok: false,
      response: validationFailure(
        e instanceof Error ? e.message : "Invalid geometry column name",
      ),
    };
  }

  if (RESERVED_SPATIAL_COLUMNS.has(geometryColumn.toLowerCase())) {
    return {
      ok: false,
      response: validationFailure(
        `Geometry column cannot be named '${geometryColumn}' as it is reserved for the primary key or SQLite rowid.`,
      ),
    };
  }

  const validDimensions = ["XY", "XYZ", "XYM", "XYZM", "2D", "3D"];
  let dimension = (
    isCodeMode
      ? unquoteIdentifier(rawDimension.trim()).trim()
      : rawDimension.trim()
  ).toUpperCase();
  if (!validDimensions.includes(dimension)) {
    return {
      ok: false,
      response: validationFailure(
        `Invalid dimension: '${rawDimension.substring(0, 50)}'. Must be one of: ${validDimensions.join(", ")}`,
      ),
    };
  }
  if (dimension === "2D") dimension = "XY";
  if (dimension === "3D") dimension = "XYZ";

  return { ok: true, geometryType, dimension };
}

export function buildSpatialAdditionalColumnDefs(
  additionalColumns: { name: string; type: string }[],
  tableName: string,
  geometryColumn: string,
  isCodeMode: boolean,
):
  | { ok: true; columns: string[] }
  | { ok: false; response: Record<string, unknown> } {
  const columns = ["id INTEGER PRIMARY KEY AUTOINCREMENT"];
  const seenColumns = new Set<string>(RESERVED_SPATIAL_COLUMNS);
  seenColumns.add(geometryColumn.toLowerCase());

  for (const col of additionalColumns) {
    const colName = normalizeSpatialColumnName(col.name, tableName);
    const lowerName = colName.toLowerCase();
    if (seenColumns.has(lowerName)) {
      return {
        ok: false,
        response: validationFailure(
          `Additional column name '${colName}' is a duplicate or conflicts with reserved names.`,
        ),
      };
    }
    seenColumns.add(lowerName);
    try {
      validateIdentifier(colName);
    } catch (e) {
      return {
        ok: false,
        response: validationFailure(
          e instanceof Error ? e.message : "Invalid column name",
        ),
      };
    }

    const colTypeRaw = (
      isCodeMode ? unquoteIdentifier(col.type.trim()).trim() : col.type.trim()
    )
      .toUpperCase()
      .replace(/^DOUBLE\s+PRECISION\b/, "DOUBLE")
      .replace(/^CHARACTER\s+VARYING\b/, "VARCHAR");
    const typeMatch = /^([A-Z]+)\s*(?:\(\s*\d+(?:\s*,\s*\d+)?\s*\))?$/.exec(
      colTypeRaw,
    );
    const baseType = typeMatch?.[1] ?? "";

    if (
      !typeMatch ||
      !(VALID_COLUMN_TYPES as readonly string[]).includes(baseType)
    ) {
      return {
        ok: false,
        response: validationFailure(
          `Invalid column type: '${col.type.substring(0, 50)}'. Must be a valid type (e.g., ${VALID_COLUMN_TYPES.join(", ")}) optionally with size/precision.`,
        ),
      };
    }

    columns.push(`${sanitizeIdentifier(colName)} ${colTypeRaw}`);
  }
  return { ok: true, columns };
}

async function handleAddGeometryColumnZeroResult(
  adapter: NativeSqliteAdapter,
  geometryColumn: string,
  srid: number,
): Promise<Record<string, unknown>> {
  if (srid !== 4326 && srid !== -1 && srid !== 0) {
    const sridCheck = await adapter.executeReadQuery(
      `SELECT 1 FROM spatial_ref_sys WHERE srid = ? LIMIT 1`,
      [srid],
    );
    if (!sridCheck.rows || sridCheck.rows.length === 0) {
      return {
        success: false,
        error: `Invalid SRID ${String(srid)}: not found in spatial_ref_sys.`,
        code: "VALIDATION_ERROR",
        category: "validation" as const,
        suggestion:
          "Use a valid EPSG SRID from spatial_ref_sys (e.g., 4326 for WGS84, 3857 for Web Mercator, or -1 for undefined Cartesian).",
        recoverable: false,
      };
    }
  }
  return {
    success: false,
    error: `Failed to create geometry column '${geometryColumn}'. Table creation rolled back.`,
    code: "SPATIALITE_CREATE_FAILED",
    category: "internal" as const,
    recoverable: false,
  };
}

const SPATIAL_CREATE_SAVEPOINT = "spatialite_create_table";

function beginAtomicSpatialTx(adapter: NativeSqliteAdapter): boolean {
  try {
    adapter.beginTransaction("IMMEDIATE");
    return false;
  } catch (e: unknown) {
    if (e instanceof Error && e.message.includes("within a transaction")) {
      adapter.savepoint(SPATIAL_CREATE_SAVEPOINT);
      return true;
    }
    throw e;
  }
}

function rollbackAtomicSpatialTx(
  adapter: NativeSqliteAdapter,
  wasInTransaction: boolean,
): void {
  try {
    if (!wasInTransaction) {
      adapter.rollbackTransaction();
      return;
    }
    adapter.rollbackToSavepoint(SPATIAL_CREATE_SAVEPOINT);
    adapter.releaseSavepoint(SPATIAL_CREATE_SAVEPOINT);
  } catch {
    // Transaction may have already been rolled back
  }
}

function commitAtomicSpatialTx(
  adapter: NativeSqliteAdapter,
  wasInTransaction: boolean,
): void {
  if (!wasInTransaction) {
    adapter.commitTransaction();
    return;
  }
  adapter.releaseSavepoint(SPATIAL_CREATE_SAVEPOINT);
}

export async function executeAtomicSpatialTableCreation(
  adapter: NativeSqliteAdapter,
  tableName: string,
  geometryColumn: string,
  geometryType: string,
  dimension: string,
  srid: number,
  columns: string[],
): Promise<Record<string, unknown> | null> {
  const wasInTransaction = beginAtomicSpatialTx(adapter);

  try {
    await adapter.executeWriteQuery(
      `CREATE TABLE ${sanitizeIdentifier(tableName)} (${columns.join(", ")})`,
    );
    const addResult = await adapter.rawQuery(
      `SELECT AddGeometryColumn(?, ?, CAST(? AS INTEGER), ?, ?) as res`,
      [tableName, geometryColumn, srid, geometryType, dimension],
    );
    if (addResult.rows?.[0]?.["res"] === 0) {
      rollbackAtomicSpatialTx(adapter, wasInTransaction);
      return await handleAddGeometryColumnZeroResult(
        adapter,
        geometryColumn,
        srid,
      );
    }

    const verifyResult = await adapter.executeReadQuery(
      `SELECT name FROM pragma_table_info(?, 'main') WHERE LOWER(name) = LOWER(?)`,
      [tableName, geometryColumn],
    );
    if (!verifyResult.rows || verifyResult.rows.length === 0) {
      rollbackAtomicSpatialTx(adapter, wasInTransaction);
      return {
        success: false,
        error: `Failed to verify geometry column '${geometryColumn}'.`,
        code: "SPATIALITE_CREATE_FAILED",
        category: "internal" as const,
        recoverable: false,
      };
    }

    commitAtomicSpatialTx(adapter, wasInTransaction);
    adapter.clearSchemaCache();
    adapter.emit("schemaChanged");
    return null;
  } catch (e) {
    rollbackAtomicSpatialTx(adapter, wasInTransaction);
    throw e;
  }
}
