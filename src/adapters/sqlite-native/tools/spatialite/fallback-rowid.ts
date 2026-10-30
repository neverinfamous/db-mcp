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
  resolveSpatialColumn,
  resolveSpatialTable,
  type ResolvedSpatialTable,
} from "./identifiers.js";

/**
 * Split top-level unquoted dot segments from a table/column reference string.
 */
function splitUnquotedDots(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && raw[i + 1] === quoteChar) {
          current += raw[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

/**
 * Check if a table or view exists and return its column names (lowercased).
 */
export async function getSpatialTableColumnNames(
  adapter: NativeSqliteAdapter,
  tableName: string,
  schemaName = "main",
): Promise<string[]> {
  try {
    const res = await adapter.executeReadQuery(
      "SELECT name, hidden FROM pragma_table_xinfo(?, ?)",
      [tableName, schemaName],
    );
    return (res.rows ?? [])
      .filter((r) => Number(r["hidden"] ?? 0) !== 1)
      .map((r) => (typeof r["name"] === "string" ? r["name"].toLowerCase() : ""))
      .filter((n) => n !== "");
  } catch {
    return [];
  }
}

/**
 * Check if a literal table/view name exists in `temp` or `main` (or an explicit schema).
 */
async function literalTableExists(
  adapter: NativeSqliteAdapter,
  literalName: string,
  schemaName?: string,
): Promise<boolean> {
  const schemas =
    schemaName !== undefined ? [schemaName.toLowerCase()] : ["temp", "main"];
  for (const s of schemas) {
    const cols = await getSpatialTableColumnNames(adapter, literalName, s);
    if (cols.length > 0) return true;
  }
  return false;
}

/**
 * When a caller passes a `table.column` or `schema.table.column` shorthand in `sourceTable`
 * or `targetTable` without explicitly specifying `geometryColumn`, split into `{ table, column }`
 * if the table exists and has that column (and no literal dotted table with the full name exists).
 */
export async function trySplitTableAndColumnShorthand(
  adapter: NativeSqliteAdapter,
  rawTable: string,
): Promise<{ table: string; column: string } | null> {
  const trimmed = rawTable.trim();
  if (trimmed === "" || trimmed.startsWith(".")) return null;

  const parts = splitUnquotedDots(trimmed).filter((p) => p !== "");
  if (parts.length === 3) {
    const [rawSchema, rawTbl, rawCol] = parts;
    if (rawSchema === undefined || rawTbl === undefined || rawCol === undefined) {
      return null;
    }
    const schemaClean = unquoteIdentifier(rawSchema).trim();
    const tblClean = unquoteIdentifier(rawTbl).trim();
    const colClean = unquoteIdentifier(rawCol).trim();
    if (schemaClean === "" || tblClean === "" || colClean === "") return null;
    if (await literalTableExists(adapter, `${tblClean}.${colClean}`, schemaClean)) {
      return null;
    }
    const quotedTbl =
      tblClean.includes(".") || tblClean.startsWith(".")
        ? `"${tblClean.replace(/"/g, '""')}"`
        : rawTbl;
    return {
      table: `${schemaClean}.${quotedTbl}`,
      column: colClean,
    };
  }

  if (parts.length === 2) {
    const [part0, part1] = parts;
    if (part0 === undefined || part1 === undefined) return null;
    const clean0 = unquoteIdentifier(part0).trim();
    const clean1 = unquoteIdentifier(part1).trim();
    if (clean0 === "" || clean1 === "") return null;

    if (clean0.toLowerCase() === "main" || clean0.toLowerCase() === "temp") {
      // Check if part1 was a quoted "table.column" (e.g., produced by qualifyTableWithSchema)
      if (clean1 !== part1 && clean1.includes(".") && !clean1.startsWith(".")) {
        if (await literalTableExists(adapter, clean1, clean0)) {
          return null;
        }
        const subRef = parseTableReference(clean1);
        if (subRef.schema !== undefined && subRef.table !== "") {
          const cols = await getSpatialTableColumnNames(
            adapter,
            subRef.schema,
            clean0,
          );
          if (cols.length > 0) {
            return {
              table: `${clean0}.${subRef.schema}`,
              column: subRef.table,
            };
          }
        }
      }
      return null;
    }

    // Unquoted `table.column` where part0 is not main/temp
    if (await literalTableExists(adapter, `${clean0}.${clean1}`)) {
      return null;
    }
    const mainCols = await getSpatialTableColumnNames(adapter, clean0, "main");
    const tempCols =
      mainCols.length > 0
        ? mainCols
        : await getSpatialTableColumnNames(adapter, clean0, "temp");
    if (tempCols.length > 0) {
      return {
        table: part0,
        column: clean1,
      };
    }
  }

  return null;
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
): Promise<{
  srcTableInfo: ResolvedSpatialTable;
  tgtTableInfo: ResolvedSpatialTable | undefined;
  geomColInfo: { sqlIdent: string; colName: string };
  tgtGeomColInfo: { sqlIdent: string; colName: string } | undefined;
}> {
  let effectiveGeomProvided = rawGeometryColumnProvided;
  let effectiveTgtGeomProvided = rawTargetGeometryColumnProvided;

  if (!effectiveGeomProvided) {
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
  const tgtGeomColInfo =
    input.targetGeometryColumn !== undefined && input.targetGeometryColumn !== ""
      ? resolveSpatialColumn(
          input.targetGeometryColumn,
          (tgtTableInfo ?? srcTableInfo).pragmaTable,
          input.targetTable ?? input.sourceTable,
        )
      : undefined;

  if (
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
      const srcAllCols =
        srcCols.length > 0 || srcTableInfo.hasExplicitSchema
          ? srcCols
          : await getSpatialTableColumnNames(
              adapter,
              srcTableInfo.pragmaTable,
              "temp",
            );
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
  if (
    rows.length === 0 &&
    !tableInfo.hasExplicitSchema &&
    tableInfo.pragmaSchema === "main"
  ) {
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
      (!avoidShadowedRowid || c.toLowerCase() !== "rowid"),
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
      exprForAlias: (a: string) =>
        `json_array(${nonGeomCols.map((c) => `${a}.${quoteSingleIdentifier(c)}`).join(", ")})`,
    };
  }

  const quotedGeom = quoteSingleIdentifier(expectedGeomCol);
  return {
    exprForAlias: (a: string) => `AsText(${a}.${quotedGeom})`,
  };
}
