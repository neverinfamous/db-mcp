import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { getSpatialTableColumnNames } from "./analysis-targets.js";
import {
  detectRegisteredGeometryColumn,
  resolveSpatialColumn,
  resolveSpatialTable,
  type ResolvedSpatialTable,
} from "./identifiers.js";

export interface ImportTargetResolution {
  tableInfo: ResolvedSpatialTable;
  geomColInfo: { sqlIdent: string; colName: string };
  effectiveTableName: string;
}

function isMissingColumnError(err: unknown): boolean {
  if (err instanceof ResourceNotFoundError && err.code === "COLUMN_NOT_FOUND") {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /has no column named|no such column|Column .* not found/i.test(msg);
}

function isMissingTableOrColumnError(err: unknown): boolean {
  if (err instanceof ResourceNotFoundError && err.code === "TABLE_NOT_FOUND") {
    return true;
  }
  if (isMissingColumnError(err)) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table|Table .* not found/i.test(msg);
}

async function buildShiftedTableResolution(
  adapter: NativeSqliteAdapter,
  candidateTable: string,
  checkRows: Record<string, unknown>[],
): Promise<ImportTargetResolution> {
  const newTableInfo = await resolveSpatialTable(adapter, candidateTable);
  let newGeomColInfo = resolveSpatialColumn(
    "geom",
    newTableInfo.pragmaTable,
    candidateTable,
  );
  const hasGeomCol = checkRows.some(
    (r) =>
      typeof r["name"] === "string" && r["name"].toLowerCase() === "geom",
  );
  if (checkRows.length > 0 && !hasGeomCol) {
    const detected = await detectRegisteredGeometryColumn(
      adapter,
      newTableInfo,
      newGeomColInfo.colName,
      getSpatialTableColumnNames,
    );
    if (detected !== undefined) {
      newGeomColInfo = resolveSpatialColumn(
        detected,
        newTableInfo.pragmaTable,
        candidateTable,
      );
    }
  }
  return {
    tableInfo: newTableInfo,
    geomColInfo: newGeomColInfo,
    effectiveTableName: candidateTable,
  };
}

/**
 * Recover legacy `(schema, tableName)` parameter ordering where `tableName`
 * holds an attached/main schema and `geometryColumn` holds the table name.
 */
export async function tryResolveShiftedSchemaTable(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  geomColInfo: { sqlIdent: string; colName: string },
): Promise<ImportTargetResolution | null> {
  if (tableInfo.hasExplicitSchema) {
    return null;
  }
  try {
    const dbListRes = await adapter.executeReadQuery(
      "SELECT name FROM pragma_database_list",
    );
    const dbNames = new Set(
      (dbListRes.rows ?? [])
        .map((r) =>
          typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
        )
        .filter((n) => n !== ""),
    );
    if (dbNames.size === 0) {
      return null;
    }
    const knownSchemas = new Set(["main", "temp", ...dbNames]);
    const tableExistsInMainOrTemp = async (tblName: string): Promise<boolean> => {
      for (const s of ["main", "temp"]) {
        const res = await adapter.executeReadQuery(
          "SELECT name FROM pragma_table_info(?, ?)",
          [tblName, s],
        );
        if ((res.rows?.length ?? 0) > 0) return true;
      }
      return false;
    };
    if (knownSchemas.has(tableInfo.pragmaTable.toLowerCase())) {
      const checkRes = await adapter.executeReadQuery(
        "SELECT name FROM pragma_table_info(?, ?)",
        [geomColInfo.colName, tableInfo.pragmaTable],
      );
      if (
        (checkRes.rows?.length ?? 0) > 0 ||
        !(await tableExistsInMainOrTemp(tableInfo.pragmaTable))
      ) {
        const quotedTbl =
          geomColInfo.colName.includes(".") ||
          geomColInfo.colName.startsWith(".")
            ? `"${geomColInfo.colName.replace(/"/g, '""')}"`
            : geomColInfo.colName;
        return await buildShiftedTableResolution(
          adapter,
          `${tableInfo.pragmaTable}.${quotedTbl}`,
          checkRes.rows ?? [],
        );
      }
    }
    if (knownSchemas.has(geomColInfo.colName.toLowerCase())) {
      const checkRes = await adapter.executeReadQuery(
        "SELECT name FROM pragma_table_info(?, ?)",
        [tableInfo.pragmaTable, geomColInfo.colName],
      );
      if (
        (checkRes.rows?.length ?? 0) > 0 ||
        !(await tableExistsInMainOrTemp(tableInfo.pragmaTable))
      ) {
        const quotedTbl =
          tableInfo.pragmaTable.includes(".") ||
          tableInfo.pragmaTable.startsWith(".")
            ? `"${tableInfo.pragmaTable.replace(/"/g, '""')}"`
            : tableInfo.pragmaTable;
        return await buildShiftedTableResolution(
          adapter,
          `${geomColInfo.colName}.${quotedTbl}`,
          checkRes.rows ?? [],
        );
      }
    }
  } catch {
    // Ignore fallback lookup errors
  }
  return null;
}

/**
 * Attempt fallback column or shifted-schema resolution when an import write
 * fails due to a missing default `"geom"` column or swapped `(schema, table)`.
 */
export async function resolveImportWriteFallback(
  adapter: NativeSqliteAdapter,
  writeErr: unknown,
  tableInfo: ResolvedSpatialTable,
  geomColInfo: { sqlIdent: string; colName: string },
  currentTableName: string,
  rawGeometryColumnProvided: boolean,
  isCodeMode = false,
): Promise<ImportTargetResolution | null> {
  if (!rawGeometryColumnProvided && isMissingColumnError(writeErr)) {
    const detectedCol = await detectRegisteredGeometryColumn(
      adapter,
      tableInfo,
      geomColInfo.colName,
      getSpatialTableColumnNames,
    );
    if (detectedCol !== undefined) {
      return {
        tableInfo,
        geomColInfo: resolveSpatialColumn(
          detectedCol,
          tableInfo.pragmaTable,
          currentTableName,
        ),
        effectiveTableName: currentTableName,
      };
    }
    return null;
  }
  if (
    isCodeMode &&
    rawGeometryColumnProvided &&
    isMissingTableOrColumnError(writeErr)
  ) {
    return await tryResolveShiftedSchemaTable(adapter, tableInfo, geomColInfo);
  }
  return null;
}
