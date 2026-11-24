/**
 * SpatiaLite Fallback Row Identifier Query Helpers
 */

import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import type { ResolvedSpatialTable } from "./identifiers.js";

async function fetchPragmaRowsWithTempFallback(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  expectedGeomCol: string,
): Promise<Record<string, unknown>[]> {
  const pragmaRes = await adapter.executeReadQuery(
    "SELECT name, pk FROM pragma_table_info(?, ?)",
    [tableInfo.pragmaTable, tableInfo.pragmaSchema],
  );
  let rows = pragmaRes.rows ?? [];
  if (tableInfo.hasExplicitSchema || tableInfo.pragmaSchema !== "main") {
    return rows;
  }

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
  if (!checkTemp) {
    return rows;
  }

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
  return rows;
}

async function augmentColumnsFromXinfo(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  colNames: string[],
): Promise<void> {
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

function probeShadowedRowidCandidate(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  colNames: readonly string[],
): Promise<string | null> {
  return ["_rowid_", "oid"].reduce<Promise<string | null>>(
    (foundPromise, candidate) =>
      foundPromise.then(async (found) => {
        if (found !== null) return found;
        if (colNames.some((c) => c.toLowerCase() === candidate)) return null;
        try {
          await adapter.executeReadQuery(
            `SELECT ${candidate} FROM ${tableInfo.sqlExpr} LIMIT 0`,
          );
          return candidate;
        } catch {
          return null;
        }
      }),
    Promise.resolve(null),
  );
}

function buildFallbackColumnExpr(
  colNames: readonly string[],
  expectedGeomCol: string,
  avoidShadowedRowid: boolean,
): { exprForAlias: (a: string) => string } {
  const nonGeomCols = colNames.filter(
    (c) =>
      c.toLowerCase() !== expectedGeomCol.toLowerCase() &&
      (!avoidShadowedRowid ||
        !["rowid", "_rowid_", "oid"].includes(c.toLowerCase())),
  );
  if (nonGeomCols.length === 1 && nonGeomCols[0] !== undefined) {
    const quotedCol = quoteSingleIdentifier(nonGeomCols[0]);
    return { exprForAlias: (a: string) => `${a}.${quotedCol}` };
  }
  const keyCol = nonGeomCols.find((c) =>
    /(?:^|_)(?:id|key|code|uuid|name|label)$/i.test(c),
  );
  if (keyCol !== undefined) {
    const quotedKey = quoteSingleIdentifier(keyCol);
    return { exprForAlias: (a: string) => `${a}.${quotedKey}` };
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
  return { exprForAlias: (a: string) => `AsText(${a}.${quotedGeom})` };
}

async function collectFallbackColumnsAndPks(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  expectedGeomCol: string,
  avoidShadowedRowid: boolean,
): Promise<{ colNames: string[]; pkCols: { name: string; pk: number }[] }> {
  const rows = await fetchPragmaRowsWithTempFallback(
    adapter,
    tableInfo,
    expectedGeomCol,
  );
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
    await augmentColumnsFromXinfo(adapter, tableInfo, colNames);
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
  return { colNames, pkCols };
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
  const { colNames, pkCols } = await collectFallbackColumnsAndPks(
    adapter,
    tableInfo,
    expectedGeomCol,
    avoidShadowedRowid,
  );
  if (pkCols.length === 1 && pkCols[0] !== undefined) {
    const quotedPk = quoteSingleIdentifier(pkCols[0].name);
    return { exprForAlias: (a: string) => `${a}.${quotedPk}` };
  }
  if (pkCols.length > 1) {
    return {
      exprForAlias: (a: string) =>
        `json_array(${pkCols.map((p) => `${a}.${quoteSingleIdentifier(p.name)}`).join(", ")})`,
    };
  }

  if (avoidShadowedRowid) {
    const foundCandidate = await probeShadowedRowidCandidate(
      adapter,
      tableInfo,
      colNames,
    );
    if (foundCandidate !== null) {
      return { exprForAlias: (a: string) => `${a}.${foundCandidate}` };
    }
  }

  const idCol = colNames.find(
    (c) =>
      c.toLowerCase() === "id" ||
      (!avoidShadowedRowid && c.toLowerCase() === "rowid"),
  );
  if (idCol !== undefined) {
    const quotedId = quoteSingleIdentifier(idCol);
    return { exprForAlias: (a: string) => `${a}.${quotedId}` };
  }

  if (allowRowidProbe) {
    try {
      await adapter.executeReadQuery(
        `SELECT rowid FROM ${tableInfo.sqlExpr} LIMIT 0`,
      );
      return { exprForAlias: (a: string) => `${a}.rowid` };
    } catch {
      // Table or view does not support .rowid pseudocolumn
    }
  }

  return buildFallbackColumnExpr(colNames, expectedGeomCol, avoidShadowedRowid);
}
