/**
 * SpatiaLite Fallback Row Identifier Resolution
 *
 * Inspects `pragma_table_info` / `pragma_table_xinfo` for `WITHOUT ROWID` tables,
 * `VIEW`s, and tables with shadowed `rowid` columns to validate geometry column
 * existence and build a deterministic row identifier expression.
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { collapseSpacesAroundDots } from "../../../../utils/sql-comments.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  getKnownSchemas,
  getSpatialTableColumnNames,
  normalizeShiftedSchemaArgs,
  trySplitTableAndColumnShorthand,
} from "./analysis-targets.js";
import {
  resolveAutoDetectedGeometryColumns,
  resolveSpatialColumn,
  resolveSpatialTable,
  type ResolvedSpatialTable,
} from "./identifiers.js";
import { coerceSingleString } from "./schema-coercers.js";

export {
  getSpatialTableColumnNames,
  trySplitTableAndColumnShorthand,
} from "./analysis-targets.js";
export { resolveFallbackRowIdExpr } from "./fallback-rowid-helpers.js";

function splitQualifiedColumnRef(
  rawCol: string,
): { table: string; column: string } | null {
  let trimmed = collapseSpacesAroundDots(rawCol.trim());
  const outer = unquoteIdentifier(trimmed);
  if (outer !== trimmed && outer.trim() !== "") {
    trimmed = collapseSpacesAroundDots(outer.trim());
  }
  const ref1 = parseTableReference(trimmed);
  if (ref1.schema !== undefined && ref1.table.trim() !== "") {
    const ref2 = parseTableReference(ref1.table.trim());
    return ref2.schema !== undefined && ref2.table.trim() !== ""
      ? {
          table: `${ref1.schema.trim()}.${ref2.schema.trim()}`,
          column: ref2.table.trim(),
        }
      : { table: ref1.schema.trim(), column: ref1.table.trim() };
  }
  return null;
}

export async function deriveAnalysisTablesFromColumns(
  aliased: Record<string, unknown>,
  adapter: NativeSqliteAdapter,
): Promise<void> {
  for (const key of [
    "analysisType", "sourceTable", "targetTable", "geometryColumn",
    "targetGeometryColumn", "schema", "database", "db", "alias",
    "sourceSchema", "targetSchema",
  ]) {
    const unwrapped = coerceSingleString(aliased[key]);
    if (typeof unwrapped === "string") aliased[key] = unwrapped;
  }
  const rawSchemaVal =
    aliased["schema"] ?? aliased["database"] ?? aliased["db"] ?? aliased["alias"];
  if (
    typeof rawSchemaVal === "string" &&
    typeof aliased["sourceTable"] === "string" &&
    rawSchemaVal.trim() !== "" &&
    aliased["sourceTable"].trim() !== ""
  ) {
    const sClean = unquoteIdentifier(rawSchemaVal.trim()).trim().toLowerCase();
    const tClean = unquoteIdentifier(aliased["sourceTable"].trim()).trim().toLowerCase();
    if (sClean !== "" && tClean !== "" && sClean !== tClean) {
      const known = await getKnownSchemas(adapter);
      if (!known.includes(sClean) && known.includes(tClean)) {
        aliased["schema"] = aliased["sourceTable"];
        aliased["sourceTable"] = rawSchemaVal;
      }
    }
  }
  const isBlank = (v: unknown): boolean =>
    v === undefined || v === null || (typeof v === "string" && v.trim() === "");
  if (isBlank(aliased["sourceTable"]) && typeof aliased["geometryColumn"] === "string") {
    const split = splitQualifiedColumnRef(aliased["geometryColumn"]);
    if (split !== null) {
      aliased["sourceTable"] = split.table;
      aliased["geometryColumn"] = split.column;
    }
  }
  if (isBlank(aliased["targetTable"]) && typeof aliased["targetGeometryColumn"] === "string") {
    const split = splitQualifiedColumnRef(aliased["targetGeometryColumn"]);
    if (split !== null) {
      aliased["targetTable"] = split.table;
      aliased["targetGeometryColumn"] = split.column;
    }
  }
}

export async function hasShadowedRowid(
  adapter: NativeSqliteAdapter,
  tInfo: ResolvedSpatialTable,
): Promise<boolean> {
  try {
    let pRes = await adapter.executeReadQuery(
      "SELECT name, pk FROM pragma_table_xinfo(?, ?)",
      [tInfo.pragmaTable, tInfo.pragmaSchema],
    );
    if (
      (pRes.rows?.length ?? 0) === 0 &&
      !tInfo.hasExplicitSchema &&
      tInfo.pragmaSchema === "main"
    ) {
      try {
        const tempRes = await adapter.executeReadQuery(
          "SELECT name, pk FROM pragma_table_xinfo(?, 'temp')",
          [tInfo.pragmaTable],
        );
        if ((tempRes.rows?.length ?? 0) > 0) {
          pRes = tempRes;
        }
      } catch {
        // Ignore temp fallback failure
      }
    }
    return (pRes.rows ?? []).some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === "rowid" &&
        Number(r["pk"] ?? 0) === 0,
    );
  } catch {
    return false;
  }
}

async function tryReassignUnqualifiedTargetAsColumn(
  adapter: NativeSqliteAdapter,
  input: {
    sourceTable: string;
    geometryColumn: string;
  },
  analysisType: string,
  srcTableInfo: ResolvedSpatialTable,
  tgtTableInfo: ResolvedSpatialTable | undefined,
  effectiveGeomProvided: boolean,
  effectiveTgtGeomProvided: boolean,
): Promise<{
  tgtTableInfo: ResolvedSpatialTable | undefined;
  geomColInfo: { sqlIdent: string; colName: string } | undefined;
}> {
  if (
    (analysisType !== "nearest_neighbor" &&
      analysisType !== "distance_matrix") ||
    tgtTableInfo === undefined ||
    effectiveGeomProvided ||
    effectiveTgtGeomProvided
  ) {
    return { tgtTableInfo, geomColInfo: undefined };
  }
  const tgtCols = await getSpatialTableColumnNames(
    adapter,
    tgtTableInfo.pragmaTable,
    tgtTableInfo.pragmaSchema,
  );
  const tgtTempCols =
    tgtCols.length > 0 || tgtTableInfo.hasExplicitSchema
      ? tgtCols
      : await getSpatialTableColumnNames(
          adapter,
          tgtTableInfo.pragmaTable,
          "temp",
        );
  if (tgtTempCols.length > 0) {
    return { tgtTableInfo, geomColInfo: undefined };
  }
  const srcCols = await getSpatialTableColumnNames(
    adapter,
    srcTableInfo.pragmaTable,
    srcTableInfo.pragmaSchema,
  );
  const srcTempCols = srcTableInfo.hasExplicitSchema
    ? []
    : await getSpatialTableColumnNames(
        adapter,
        srcTableInfo.pragmaTable,
        "temp",
      );
  if ([...srcCols, ...srcTempCols].includes(tgtTableInfo.pragmaTable.toLowerCase())) {
    return {
      tgtTableInfo: undefined,
      geomColInfo: resolveSpatialColumn(
        tgtTableInfo.pragmaTable,
        srcTableInfo.pragmaTable,
        input.sourceTable,
      ),
    };
  }
  return { tgtTableInfo, geomColInfo: undefined };
}

async function resolveInitialSpatialTargetFlags(
  adapter: NativeSqliteAdapter,
  input: {
    sourceTable: string;
    targetTable?: string | undefined;
    geometryColumn: string;
    targetGeometryColumn?: string | undefined;
  },
  analysisType: string,
  rawGeometryColumnProvided: boolean,
  rawTargetGeometryColumnProvided: boolean,
  isCodeMode: boolean,
): Promise<{ effectiveGeomProvided: boolean; effectiveTgtGeomProvided: boolean }> {
  const shifted = isCodeMode
    ? await normalizeShiftedSchemaArgs(
        adapter,
        input,
        analysisType,
        rawGeometryColumnProvided,
        rawTargetGeometryColumnProvided,
      )
    : {
        effectiveGeomProvided: rawGeometryColumnProvided,
        effectiveTgtGeomProvided: rawTargetGeometryColumnProvided,
      };
  let effectiveGeomProvided = shifted.effectiveGeomProvided;
  let effectiveTgtGeomProvided = shifted.effectiveTgtGeomProvided;

  if (isCodeMode && !effectiveGeomProvided) {
    const srcSplit = await trySplitTableAndColumnShorthand(
      adapter,
      input.sourceTable,
    );
    if (srcSplit !== null) {
      input.sourceTable = srcSplit.table;
      input.geometryColumn = srcSplit.column;
      effectiveGeomProvided = true;
    }
  }

  if (
    isCodeMode &&
    input.targetTable !== undefined &&
    input.targetTable !== "" &&
    !effectiveTgtGeomProvided
  ) {
    const tgtSplit = await trySplitTableAndColumnShorthand(
      adapter,
      input.targetTable,
    );
    if (tgtSplit !== null) {
      input.targetTable = tgtSplit.table;
      input.targetGeometryColumn = tgtSplit.column;
      effectiveTgtGeomProvided = true;
    }
  }

  return { effectiveGeomProvided, effectiveTgtGeomProvided };
}

/**
 * Resolve source/target table and geometry column identifiers for `sqlite_spatialite_analyze`,
 * supporting `table.column` / `schema.table.column` shorthands and 3-arg positional
 * `(analysisType, sourceTable, geometryColumn)` calls for same-table analyses.
 */
export async function resolveSpatialAnalysisTargets(
  adapter: NativeSqliteAdapter,
  input: {
    sourceTable: string;
    targetTable?: string | undefined;
    geometryColumn: string;
    targetGeometryColumn?: string | undefined;
  },
  analysisType: string,
  rawGeometryColumnProvided: boolean,
  rawTargetGeometryColumnProvided: boolean,
  isCodeMode = false,
): Promise<{
  srcTableInfo: ResolvedSpatialTable;
  tgtTableInfo: ResolvedSpatialTable | undefined;
  geomColInfo: { sqlIdent: string; colName: string };
  tgtGeomColInfo: { sqlIdent: string; colName: string } | undefined;
}> {
  const { effectiveGeomProvided, effectiveTgtGeomProvided } =
    await resolveInitialSpatialTargetFlags(
      adapter,
      input,
      analysisType,
      rawGeometryColumnProvided,
      rawTargetGeometryColumnProvided,
      isCodeMode,
    );

  const srcTableInfo = await resolveSpatialTable(adapter, input.sourceTable);
  let tgtTableInfo =
    input.targetTable !== undefined && input.targetTable !== ""
      ? await resolveSpatialTable(adapter, input.targetTable)
      : undefined;
  let geomColInfo = resolveSpatialColumn(
    input.geometryColumn,
    srcTableInfo.pragmaTable,
    input.sourceTable,
  );
  let tgtGeomColInfo =
    input.targetGeometryColumn !== undefined &&
    input.targetGeometryColumn !== ""
      ? resolveSpatialColumn(
          input.targetGeometryColumn,
          (tgtTableInfo ?? srcTableInfo).pragmaTable,
          input.targetTable ?? input.sourceTable,
        )
      : undefined;

  if (isCodeMode) {
    const reassigned = await tryReassignUnqualifiedTargetAsColumn(
      adapter,
      input,
      analysisType,
      srcTableInfo,
      tgtTableInfo,
      effectiveGeomProvided,
      effectiveTgtGeomProvided,
    );
    tgtTableInfo = reassigned.tgtTableInfo;
    if (reassigned.geomColInfo !== undefined) {
      geomColInfo = reassigned.geomColInfo;
    }
  }

  ({ geomColInfo, tgtGeomColInfo } = await resolveAutoDetectedGeometryColumns({
    adapter,
    srcTableInfo,
    tgtTableInfo,
    geomColInfo,
    tgtGeomColInfo,
    sourceTableRaw: input.sourceTable,
    targetTableRaw: input.targetTable,
    effectiveGeomProvided,
    effectiveTgtGeomProvided,
    getTableColumns: getSpatialTableColumnNames,
  }));

  return {
    srcTableInfo,
    tgtTableInfo,
    geomColInfo,
    tgtGeomColInfo,
  };
}
