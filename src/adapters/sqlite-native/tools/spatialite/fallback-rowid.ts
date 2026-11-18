/**
 * SpatiaLite Fallback Row Identifier Resolution
 *
 * Inspects `pragma_table_info` / `pragma_table_xinfo` for `WITHOUT ROWID` tables,
 * `VIEW`s, and tables with shadowed `rowid` columns to validate geometry column
 * existence and build a deterministic row identifier expression.
 */

import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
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

function splitQualifiedColumnRef(
  rawCol: string,
): { table: string; column: string } | null {
  let trimmed = rawCol.trim().replace(/\s*\.\s*/g, ".");
  const outer = unquoteIdentifier(trimmed);
  if (outer !== trimmed && outer.trim() !== "") {
    trimmed = outer.trim().replace(/\s*\.\s*/g, ".");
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

  if (
    isCodeMode &&
    (analysisType === "nearest_neighbor" ||
      analysisType === "distance_matrix") &&
    tgtTableInfo !== undefined &&
    !effectiveGeomProvided &&
    !effectiveTgtGeomProvided
  ) {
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
    if (tgtTempCols.length === 0) {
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
      const srcAllCols = [...srcCols, ...srcTempCols];
      if (srcAllCols.includes(tgtTableInfo.pragmaTable.toLowerCase())) {
        geomColInfo = resolveSpatialColumn(
          tgtTableInfo.pragmaTable,
          srcTableInfo.pragmaTable,
          input.sourceTable,
        );
        tgtTableInfo = undefined;
      }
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

/**
 * Inspect `pragma_table_info` for a `WITHOUT ROWID` table or `VIEW` to validate geometry column
 * existence and build a row identifier expression (`s."id"`, `json_array(...)`, or `AsText(...)`).
 */
export async function resolveFallbackRowIdExpr(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  expectedGeomCol: string,
  allowRowidProbe = false,
  avoidShadowedRowid = false,
): Promise<{ exprForAlias: (a: string) => string }> {
  const pragmaRes = await adapter.executeReadQuery(
    "SELECT name, pk FROM pragma_table_info(?, ?)",
    [tableInfo.pragmaTable, tableInfo.pragmaSchema],
  );
  let rows = pragmaRes.rows ?? [];
  if (!tableInfo.hasExplicitSchema && tableInfo.pragmaSchema === "main") {
    const mainHasGeom = rows.some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === expectedGeomCol.toLowerCase(),
    );
    let checkTemp = rows.length === 0 || !mainHasGeom;
    if (!checkTemp) {
      try {
        const tempCheck = await adapter.executeReadQuery(
          "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
          [tableInfo.pragmaTable],
        );
        checkTemp = (tempCheck.rows?.length ?? 0) > 0;
      } catch {
        // Ignore temp catalog check failure
      }
    }
    if (checkTemp) {
      try {
        const tempPragmaRes = await adapter.executeReadQuery(
          "SELECT name, pk FROM pragma_table_info(?, 'temp')",
          [tableInfo.pragmaTable],
        );
        if ((tempPragmaRes.rows?.length ?? 0) > 0) {
          rows = tempPragmaRes.rows ?? [];
          tableInfo.pragmaSchema = "temp";
          tableInfo.canonicalKey = `temp.${tableInfo.pragmaTable.toLowerCase()}`;
        }
      } catch {
        // Ignore temp fallback failure
      }
    }
  }

  const colNames: string[] = [];
  const pkCols: { name: string; pk: number }[] = [];

  for (const r of rows) {
    const cName = typeof r["name"] === "string" ? r["name"] : "";
    const pkVal = typeof r["pk"] === "number" ? r["pk"] : Number(r["pk"] ?? 0);
    if (cName !== "") {
      colNames.push(cName);
      if (pkVal > 0 && cName.toLowerCase() !== expectedGeomCol.toLowerCase()) {
        pkCols.push({ name: cName, pk: pkVal });
      }
    }
  }

  if (
    colNames.length > 0 &&
    (avoidShadowedRowid ||
      !colNames.some((c) => c.toLowerCase() === expectedGeomCol.toLowerCase()))
  ) {
    try {
      const xinfoRes = await adapter.executeReadQuery(
        "SELECT name, pk, hidden FROM pragma_table_xinfo(?, ?)",
        [tableInfo.pragmaTable, tableInfo.pragmaSchema],
      );
      for (const xr of xinfoRes.rows ?? []) {
        const xName = typeof xr["name"] === "string" ? xr["name"] : "";
        const hiddenVal =
          typeof xr["hidden"] === "number"
            ? xr["hidden"]
            : Number(xr["hidden"] ?? 0);
        if (
          xName !== "" &&
          hiddenVal !== 1 &&
          !colNames.some((c) => c.toLowerCase() === xName.toLowerCase())
        ) {
          colNames.push(xName);
        }
      }
    } catch {
      // Ignore pragma_table_xinfo fallback failure
    }
  }

  if (
    colNames.length > 0 &&
    !colNames.some((c) => c.toLowerCase() === expectedGeomCol.toLowerCase())
  ) {
    throw new ResourceNotFoundError(
      `Column '${expectedGeomCol}' not found`,
      "COLUMN_NOT_FOUND",
      {
        resourceType: "column",
        resourceName: expectedGeomCol,
        suggestion:
          "Column not found. Use sqlite_describe_table to see available columns.",
      },
    );
  }

  pkCols.sort((x, y) => x.pk - y.pk);

  if (pkCols.length === 1 && pkCols[0] !== undefined) {
    const quotedPk = quoteSingleIdentifier(pkCols[0].name);
    return {
      exprForAlias: (a: string) => `${a}.${quotedPk}`,
    };
  }
  if (pkCols.length > 1) {
    return {
      exprForAlias: (a: string) =>
        `json_array(${pkCols.map((p) => `${a}.${quoteSingleIdentifier(p.name)}`).join(", ")})`,
    };
  }

  if (avoidShadowedRowid) {
    for (const candidate of ["_rowid_", "oid"]) {
      if (!colNames.some((c) => c.toLowerCase() === candidate)) {
        try {
          await adapter.executeReadQuery(
            `SELECT ${candidate} FROM ${tableInfo.sqlExpr} LIMIT 0`,
          );
          return {
            exprForAlias: (a: string) => `${a}.${candidate}`,
          };
        } catch {
          // Candidate pseudocolumn not available
        }
      }
    }
  }

  const idCol = colNames.find(
    (c) =>
      c.toLowerCase() === "id" ||
      (!avoidShadowedRowid && c.toLowerCase() === "rowid"),
  );
  if (idCol !== undefined) {
    const quotedId = quoteSingleIdentifier(idCol);
    return {
      exprForAlias: (a: string) => `${a}.${quotedId}`,
    };
  }

  if (allowRowidProbe) {
    try {
      await adapter.executeReadQuery(
        `SELECT rowid FROM ${tableInfo.sqlExpr} LIMIT 0`,
      );
      return {
        exprForAlias: (a: string) => `${a}.rowid`,
      };
    } catch {
      // Table or view does not support .rowid pseudocolumn
    }
  }

  const nonGeomCols = colNames.filter(
    (c) =>
      c.toLowerCase() !== expectedGeomCol.toLowerCase() &&
      (!avoidShadowedRowid ||
        !["rowid", "_rowid_", "oid"].includes(c.toLowerCase())),
  );
  if (nonGeomCols.length === 1 && nonGeomCols[0] !== undefined) {
    const quotedCol = quoteSingleIdentifier(nonGeomCols[0]);
    return {
      exprForAlias: (a: string) => `${a}.${quotedCol}`,
    };
  }
  const keyCol = nonGeomCols.find((c) =>
    /(?:^|_)(?:id|key|code|uuid|name|label)$/i.test(c),
  );
  if (keyCol !== undefined) {
    const quotedKey = quoteSingleIdentifier(keyCol);
    return {
      exprForAlias: (a: string) => `${a}.${quotedKey}`,
    };
  }
  if (nonGeomCols.length > 1) {
    return {
      exprForAlias: (a: string) => {
        const colRefs = nonGeomCols
          .map((c) => `${a}.${quoteSingleIdentifier(c)}`)
          .join(", ");
        return `CASE WHEN COALESCE(${colRefs}) IS NOT NULL THEN json_array(${colRefs}) ELSE NULL END`;
      },
    };
  }

  const quotedGeom = quoteSingleIdentifier(expectedGeomCol);
  return {
    exprForAlias: (a: string) => `AsText(${a}.${quotedGeom})`,
  };
}
