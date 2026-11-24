/**
 * Empty GeoJSON Import Validation Helpers
 */

import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { getSpatialTableColumnNames } from "./analysis-targets.js";
import {
  detectRegisteredGeometryColumn,
  resolveSpatialColumn,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import { tryResolveShiftedSchemaTable } from "./import-fallback.js";
import { processAdditionalData } from "./import-helpers.js";
import type { SpatialImportInput } from "./import-geojson.js";

async function fetchEmptyImportColumns(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
): Promise<{ cols: string[]; effectivePragmaSchema: string }> {
  let pragmaRes: { rows?: Record<string, unknown>[] } = { rows: [] };
  let effectivePragmaSchema = tableInfo.pragmaSchema;
  try {
    pragmaRes = await adapter.executeReadQuery(
      "SELECT name FROM pragma_table_info(?, ?)",
      [tableInfo.pragmaTable, tableInfo.pragmaSchema],
    );
  } catch {
    // Unknown schema prefix falls through to TABLE_NOT_FOUND
  }
  if (
    (pragmaRes.rows?.length ?? 0) === 0 &&
    !tableInfo.hasExplicitSchema &&
    tableInfo.pragmaSchema === "main"
  ) {
    try {
      const tempPragmaRes = await adapter.executeReadQuery(
        "SELECT name FROM pragma_table_info(?, 'temp')",
        [tableInfo.pragmaTable],
      );
      if ((tempPragmaRes.rows?.length ?? 0) > 0) {
        pragmaRes = tempPragmaRes;
        effectivePragmaSchema = "temp";
      }
    } catch {
      // Ignore temp fallback failure
    }
  }
  const cols = (pragmaRes.rows ?? [])
    .map((r) => (typeof r["name"] === "string" ? r["name"].toLowerCase() : ""))
    .filter((n) => n !== "");
  return { cols, effectivePragmaSchema };
}

async function assertNotGeneratedColumn(
  adapter: NativeSqliteAdapter,
  pragmaTable: string,
  effectivePragmaSchema: string,
  missingCol: string,
): Promise<void> {
  try {
    const xinfoRes = await adapter.executeReadQuery(
      "SELECT name, hidden FROM pragma_table_xinfo(?, ?)",
      [pragmaTable, effectivePragmaSchema],
    );
    const isGenerated = (xinfoRes.rows ?? []).some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === missingCol.toLowerCase() &&
        (Number(r["hidden"] ?? 0) === 2 || Number(r["hidden"] ?? 0) === 3),
    );
    if (isGenerated) {
      throw new ValidationError(
        `Write query failed: cannot INSERT into generated column "${missingCol}"`,
        "GENERATED_COLUMN_MODIFICATION",
      );
    }
  } catch (err) {
    if (err instanceof ValidationError) {
      throw err;
    }
  }
}

async function resolveEmptyGeoJsonGeomCol(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  tableInfo: ResolvedSpatialTable,
  initialGeomColInfo: { sqlIdent: string; colName: string },
  existingCols: readonly string[],
  rawGeometryColumnProvided: boolean,
): Promise<{ sqlIdent: string; colName: string }> {
  let geomColInfo = initialGeomColInfo;
  if (
    rawGeometryColumnProvided ||
    existingCols.includes(geomColInfo.colName.toLowerCase())
  ) {
    return geomColInfo;
  }
  const detectedCol = await detectRegisteredGeometryColumn(
    adapter,
    tableInfo,
    geomColInfo.colName,
    getSpatialTableColumnNames,
  );
  if (detectedCol === undefined) {
    return geomColInfo;
  }
  geomColInfo = resolveSpatialColumn(
    detectedCol,
    tableInfo.pragmaTable,
    input.tableName,
  );
  input.geometryColumn = geomColInfo.colName;
  if (input.additionalData && Object.keys(input.additionalData).length > 0) {
    const recheckResult = processAdditionalData(
      input.additionalData,
      geomColInfo.colName,
      tableInfo.pragmaTable,
      [],
      [],
      [],
      input.tableName,
    );
    if (!recheckResult.success) {
      throw new Error(recheckResult.error);
    }
  }
  return geomColInfo;
}

async function assertEmptyGeoJsonColumnsExist(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  tableInfo: ResolvedSpatialTable,
  geomColInfo: { sqlIdent: string; colName: string },
  existingCols: readonly string[],
  effectivePragmaSchema: string,
): Promise<void> {
  if (!existingCols.includes(geomColInfo.colName.toLowerCase())) {
    await assertNotGeneratedColumn(
      adapter,
      tableInfo.pragmaTable,
      effectivePragmaSchema,
      geomColInfo.colName,
    );
    throw new ResourceNotFoundError(
      `Column '${geomColInfo.colName}' not found`,
      "COLUMN_NOT_FOUND",
      { resourceType: "column", resourceName: geomColInfo.colName },
    );
  }
  const missingAdditionalCol = Object.keys(input.additionalData ?? {})
    .map((rawKey) =>
      resolveSpatialColumn(rawKey, tableInfo.pragmaTable, input.tableName).colName,
    )
    .find((colName) => !existingCols.includes(colName.toLowerCase()));
  if (missingAdditionalCol !== undefined) {
    await assertNotGeneratedColumn(
      adapter,
      tableInfo.pragmaTable,
      effectivePragmaSchema,
      missingAdditionalCol,
    );
    throw new ResourceNotFoundError(
      `Column '${missingAdditionalCol}' not found`,
      "COLUMN_NOT_FOUND",
      { resourceType: "column", resourceName: missingAdditionalCol },
    );
  }
}

async function tryShiftEmptyImportColumns(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  initialTableInfo: ResolvedSpatialTable,
  initialGeomColInfo: { sqlIdent: string; colName: string },
  initialCols: string[],
  rawGeometryColumnProvided: boolean,
  isCodeMode: boolean,
): Promise<{
  tableInfo: ResolvedSpatialTable;
  geomColInfo: { sqlIdent: string; colName: string };
  existingCols: string[];
  effectivePragmaSchema: string;
}> {
  let tableInfo = initialTableInfo;
  let geomColInfo = initialGeomColInfo;
  let existingCols = initialCols;
  let effectivePragmaSchema = tableInfo.pragmaSchema;
  if (
    !isCodeMode ||
    !rawGeometryColumnProvided ||
    (existingCols.length > 0 &&
      existingCols.includes(geomColInfo.colName.toLowerCase()))
  ) {
    return { tableInfo, geomColInfo, existingCols, effectivePragmaSchema };
  }
  const shifted = await tryResolveShiftedSchemaTable(
    adapter,
    tableInfo,
    geomColInfo,
  );
  if (shifted === null) {
    return { tableInfo, geomColInfo, existingCols, effectivePragmaSchema };
  }
  tableInfo = shifted.tableInfo;
  geomColInfo = shifted.geomColInfo;
  input.tableName = shifted.effectiveTableName;
  effectivePragmaSchema = tableInfo.pragmaSchema;
  try {
    const shiftedPragmaRes = await adapter.executeReadQuery(
      "SELECT name FROM pragma_table_info(?, ?)",
      [tableInfo.pragmaTable, tableInfo.pragmaSchema],
    );
    existingCols = (shiftedPragmaRes.rows ?? [])
      .map((r) => (typeof r["name"] === "string" ? r["name"].toLowerCase() : ""))
      .filter((n) => n !== "");
  } catch {
    // Ignore fallback failure
  }
  return { tableInfo, geomColInfo, existingCols, effectivePragmaSchema };
}

/** Validate empty GeoJSON import target table and column existence. */
export async function validateEmptyGeoJsonImport(
  adapter: NativeSqliteAdapter,
  input: SpatialImportInput,
  initialTableInfo: ResolvedSpatialTable,
  initialGeomColInfo: { sqlIdent: string; colName: string },
  rawGeometryColumnProvided: boolean,
  isCodeMode: boolean,
): Promise<{ success: true; message: string; rowsAffected: number }> {
  if (input.additionalData && Object.keys(input.additionalData).length > 0) {
    const addResult = processAdditionalData(
      input.additionalData,
      initialGeomColInfo.colName,
      initialTableInfo.pragmaTable,
      [],
      [],
      [],
      input.tableName,
    );
    if (!addResult.success) {
      throw new Error(addResult.error);
    }
  }

  const fetched = await fetchEmptyImportColumns(adapter, initialTableInfo);
  const shiftedState = await tryShiftEmptyImportColumns(
    adapter,
    input,
    initialTableInfo,
    initialGeomColInfo,
    fetched.cols,
    rawGeometryColumnProvided,
    isCodeMode,
  );
  const { tableInfo, existingCols } = shiftedState;
  const effectivePragmaSchema =
    shiftedState.tableInfo === initialTableInfo
      ? fetched.effectivePragmaSchema
      : shiftedState.effectivePragmaSchema;

  if (existingCols.length === 0) {
    const missingTableName =
      tableInfo.hasExplicitSchema === true &&
      tableInfo.pragmaSchema.toLowerCase() !== "main"
        ? `${tableInfo.pragmaSchema}.${tableInfo.pragmaTable}`
        : tableInfo.pragmaTable;
    throw new ResourceNotFoundError(
      `Table '${missingTableName}' not found`,
      "TABLE_NOT_FOUND",
      { resourceType: "table", resourceName: missingTableName },
    );
  }

  const geomColInfo = await resolveEmptyGeoJsonGeomCol(
    adapter,
    input,
    tableInfo,
    shiftedState.geomColInfo,
    existingCols,
    rawGeometryColumnProvided,
  );
  await assertEmptyGeoJsonColumnsExist(
    adapter,
    input,
    tableInfo,
    geomColInfo,
    existingCols,
    effectivePragmaSchema,
  );

  return {
    success: true,
    message: "GeoJSON geometry imported",
    rowsAffected: 0,
  };
}
