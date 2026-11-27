import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { assertMutableTableTarget } from "../../../sqlite/tools/table-validation.js";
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
async function resolveKnownSchemaTableSwap(
  adapter: NativeSqliteAdapter,
  schemaName: string,
  rawTableCandidate: string,
  baseUnqualifiedTable: string,
  tableExistsInMainOrTemp: (tblName: string) => Promise<boolean>,
): Promise<ImportTargetResolution | null> {
  const checkRes = await adapter.executeReadQuery(
    "SELECT name FROM pragma_table_info(?, ?)",
    [rawTableCandidate, schemaName],
  );
  if (
    (checkRes.rows?.length ?? 0) === 0 &&
    (await tableExistsInMainOrTemp(baseUnqualifiedTable))
  ) {
    return null;
  }
  const quotedTbl =
    rawTableCandidate.includes(".") || rawTableCandidate.startsWith(".")
      ? `"${rawTableCandidate.replace(/"/g, '""')}"`
      : rawTableCandidate;
  return buildShiftedTableResolution(
    adapter,
    `${schemaName}.${quotedTbl}`,
    checkRes.rows ?? [],
  );
}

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
    const tableExistsInMainOrTemp = (tblName: string): Promise<boolean> =>
      ["main", "temp"].reduce<Promise<boolean>>(
        (foundPromise, s) =>
          foundPromise.then(async (found) => {
            if (found) return true;
            const res = await adapter.executeReadQuery(
              "SELECT name FROM pragma_table_info(?, ?)",
              [tblName, s],
            );
            return (res.rows?.length ?? 0) > 0;
          }),
        Promise.resolve(false),
      );
    if (knownSchemas.has(tableInfo.pragmaTable.toLowerCase())) {
      const matched = await resolveKnownSchemaTableSwap(
        adapter,
        tableInfo.pragmaTable,
        geomColInfo.colName,
        tableInfo.pragmaTable,
        tableExistsInMainOrTemp,
      );
      if (matched !== null) return matched;
    }
    if (knownSchemas.has(geomColInfo.colName.toLowerCase())) {
      const matched = await resolveKnownSchemaTableSwap(
        adapter,
        geomColInfo.colName,
        tableInfo.pragmaTable,
        tableInfo.pragmaTable,
        tableExistsInMainOrTemp,
      );
      if (matched !== null) return matched;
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
    const shifted = await tryResolveShiftedSchemaTable(adapter, tableInfo, geomColInfo);
    if (shifted !== null) {
      await assertMutableTableTarget(
        adapter,
        shifted.tableInfo.pragmaSchema,
        shifted.tableInfo.pragmaTable,
        shifted.effectiveTableName,
      );
    }
    return shifted;
  }
  return null;
}
