/**
 * SQLite Schema Risk Detection Tool
 *
 * Detects schema health risks — missing indexes on FK columns,
 * tables without primary keys, wide tables, and large unindexed tables.
 * Replaces the connection spike tool from postgres-mcp/mysql-mcp with
 * a more useful analysis for embedded databases.
 *
 * Tools:
 *   - sqlite_stats_detect_schema_risks: multi-factor schema health scoring
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";

import {
  PerformanceDetectSchemaRisksOutputSchema,
  DetectSchemaRisksSchema,
  DetectSchemaRisksValidationSchema,
  DetectSchemaRisksCodeModeValidationSchema,
} from "../../schemas/performance.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { riskFromScore } from "./anomaly-detection.js";
import type { RiskLevel } from "./anomaly-detection.js";
import {
  collectVirtualAndShadowTables,
  isExcludedSystemOrShadowTable,
} from "../introspection/diagnostics/helpers.js";
import { collectSchemaRiskMetadata } from "./schema-risks-collector.js";

const BASE_TABLES_WHERE = `type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'`;

interface TableRisk {
  name: string;
  rowCount: number;
  columnCount: number;
  indexCount: number;
  hasPrimaryKey: boolean;
  foreignKeyCount: number;
  unindexedForeignKeys: string[];
  riskScore: number;
  riskLevel: RiskLevel;
  factors: {
    missingFkIndexes: number;
    wideTable: number;
    noPrimaryKey: number;
    largeUnindexed: number;
  };
  recommendations: string[];
}

async function resolveFallbackColumnInfoForTable(
  adapter: SqliteAdapter,
  tableName: string,
  liveColCountByTable: Map<string, number>,
  pkColsByTable: Map<string, string[]>,
): Promise<void> {
  try {
    let pragmaRes = await adapter.executeReadQuery(
      `PRAGMA main.table_xinfo(${quoteSingleIdentifier(tableName)})`,
    );
    if (!pragmaRes.rows || pragmaRes.rows.length === 0) {
      pragmaRes = await adapter.executeReadQuery(
        `PRAGMA main.table_info(${quoteSingleIdentifier(tableName)})`,
      );
    }
    if (!pragmaRes.rows || pragmaRes.rows.length === 0) return;

    const visibleRows = pragmaRes.rows.filter(
      (r: Record<string, unknown>) => Number(r["hidden"] ?? 0) !== 1,
    );
    liveColCountByTable.set(tableName, visibleRows.length);
    const pkCols = visibleRows
      .filter((r: Record<string, unknown>) => Number(r["pk"] ?? 0) > 0)
      .sort(
        (a: Record<string, unknown>, b: Record<string, unknown>) =>
          Number(a["pk"] ?? 0) - Number(b["pk"] ?? 0),
      )
      .map((r: Record<string, unknown>) =>
        typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
      );
    if (pkCols.length > 0) {
      pkColsByTable.set(tableName, pkCols);
    }
  } catch {
    // Ignore fallback failure
  }
}

function findUnindexedForeignKeys(
  foreignKeys: { fkId: number; fkSeq: number; from: string }[],
  pkCols: string[],
  tableIdxSeqs: string[][],
): { foreignKeyCount: number; unindexedForeignKeys: string[] } {
  const fkGroups = new Map<number, { fkSeq: number; from: string }[]>();
  for (const fk of foreignKeys) {
    let group = fkGroups.get(fk.fkId);
    if (!group) {
      group = [];
      fkGroups.set(fk.fkId, group);
    }
    group.push({ fkSeq: fk.fkSeq, from: fk.from });
  }
  const unindexedFkMap = new Map<string, string>();

  for (const group of fkGroups.values()) {
    group.sort((a, b) => a.fkSeq - b.fkSeq);
    const fkColsLower = group.map((g) => g.from.toLowerCase());
    const fkColSet = new Set(fkColsLower);
    const isCoveredBySeq = (idxCols: string[]): boolean => {
      if (idxCols.length < fkColsLower.length) return false;
      const prefix = idxCols.slice(0, fkColsLower.length);
      return (
        prefix.every((p) => p !== "" && fkColSet.has(p)) &&
        fkColsLower.every((c) => c !== "" && prefix.includes(c))
      );
    };
    const isIndexed =
      isCoveredBySeq(pkCols) ||
      tableIdxSeqs.some((seq) => isCoveredBySeq(seq));
    if (isIndexed) continue;

    for (const g of group) {
      const lowerKey = g.from.toLowerCase();
      if (!unindexedFkMap.has(lowerKey)) {
        unindexedFkMap.set(lowerKey, g.from);
      }
    }
  }
  return {
    foreignKeyCount: fkGroups.size,
    unindexedForeignKeys: Array.from(unindexedFkMap.values()),
  };
}

function buildTableRiskRecommendations(
  unindexedForeignKeys: string[],
  hasPrimaryKey: boolean,
  columnCount: number,
  rowCount: number,
  indexCount: number,
  largeUnindexedScore: number,
): string[] {
  const recommendations: string[] = [];
  if (unindexedForeignKeys.length > 0) {
    recommendations.push(
      `Create indexes on foreign key columns: ${unindexedForeignKeys.join(", ")}. Without indexes, JOINs on these columns cause full table scans.`,
    );
  }
  if (!hasPrimaryKey) {
    recommendations.push(
      "Table has no explicit PRIMARY KEY. Add one for efficient lookups and to avoid implicit rowid-based addressing.",
    );
  }
  if (columnCount >= 20) {
    recommendations.push(
      `Table has ${String(columnCount)} columns. Consider normalizing into related tables to reduce row width.`,
    );
  }
  if (largeUnindexedScore > 0) {
    recommendations.push(
      indexCount === 0
        ? `Table has ${String(rowCount)} rows but no indexes. Add indexes on frequently queried columns.`
        : `Table has ${String(rowCount)} rows and only ${String(indexCount)} index. Consider adding indexes on frequently queried columns.`,
    );
  }
  return recommendations;
}

function scoreSingleTableSchemaRisk(
  tableName: string,
  columnCount: number,
  pkCols: string[],
  rowCount: number,
  indexCount: number,
  foreignKeys: { fkId: number; fkSeq: number; from: string }[],
  tableIdxSeqs: string[][],
): TableRisk {
  const hasPrimaryKey = pkCols.length > 0;
  const { foreignKeyCount, unindexedForeignKeys } = findUnindexedForeignKeys(
    foreignKeys,
    pkCols,
    tableIdxSeqs,
  );

  let fkIndexScore = 0;
  if (unindexedForeignKeys.length >= 3) fkIndexScore = 100;
  else if (unindexedForeignKeys.length === 2) fkIndexScore = 70;
  else if (unindexedForeignKeys.length === 1) fkIndexScore = 40;

  let wideScore = 0;
  if (columnCount >= 40) wideScore = 100;
  else if (columnCount >= 30) wideScore = 70;
  else if (columnCount >= 20) wideScore = 40;

  const noPkScore = hasPrimaryKey
    ? 0
    : rowCount >= 1000
      ? 100
      : rowCount >= 100
        ? 70
        : 40;

  let largeUnindexedScore = 0;
  if (indexCount === 0 && !hasPrimaryKey && rowCount >= 10000)
    largeUnindexedScore = 100;
  else if (indexCount === 0 && !hasPrimaryKey && rowCount >= 1000)
    largeUnindexedScore = 60;
  else if ((indexCount === 0 || indexCount <= 1) && rowCount >= 50000)
    largeUnindexedScore = 50;

  const riskScore = Math.round(
    fkIndexScore * 0.3 +
      wideScore * 0.2 +
      noPkScore * 0.25 +
      largeUnindexedScore * 0.25,
  );

  return {
    name: tableName,
    rowCount,
    columnCount,
    indexCount,
    hasPrimaryKey,
    foreignKeyCount,
    unindexedForeignKeys,
    riskScore,
    riskLevel: riskFromScore(riskScore),
    factors: {
      missingFkIndexes: Math.round(fkIndexScore * 0.3),
      wideTable: Math.round(wideScore * 0.2),
      noPrimaryKey: Math.round(noPkScore * 0.25),
      largeUnindexed: Math.round(largeUnindexedScore * 0.25),
    },
    recommendations: buildTableRiskRecommendations(
      unindexedForeignKeys,
      hasPrimaryKey,
      columnCount,
      rowCount,
      indexCount,
      largeUnindexedScore,
    ),
  };
}

async function analyzeTablesSchemaRisks(
  adapter: SqliteAdapter,
  tablesToAnalyze: string[],
  userTablesCte: string,
): Promise<TableRisk[]> {
  const {
    fkMap,
    rowCounts,
    liveColCountByTable,
    pkColsByTable,
    nonPartialIndexColsByTable,
    explicitIndexCountByTable,
  } = await collectSchemaRiskMetadata(adapter, tablesToAnalyze, userTablesCte);

  const missingColTables = tablesToAnalyze.filter(
    (t) => (liveColCountByTable.get(t) ?? 0) === 0,
  );
  await missingColTables.reduce<Promise<void>>(
    (prev, tableName) =>
      prev.then(() =>
        resolveFallbackColumnInfoForTable(
          adapter,
          tableName,
          liveColCountByTable,
          pkColsByTable,
        ),
      ),
    Promise.resolve(),
  );

  const tables: TableRisk[] = [];
  for (const tableName of tablesToAnalyze) {
    const columnCount = liveColCountByTable.get(tableName) ?? 0;
    if (columnCount === 0) continue;
    tables.push(
      scoreSingleTableSchemaRisk(
        tableName,
        columnCount,
        pkColsByTable.get(tableName) ?? [],
        rowCounts.get(tableName) ?? 0,
        explicitIndexCountByTable.get(tableName) ?? 0,
        fkMap.get(tableName) ?? [],
        nonPartialIndexColsByTable.get(tableName) ?? [],
      ),
    );
  }
  return tables;
}

async function handleDetectSchemaRisks(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    // [INVARIANT] Gate Map/Set/Array/JSON-string/snake_case/blank-override heuristics
    // behind context.isCodeMode === true so Direct MCP validates literal inputs strictly.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? DetectSchemaRisksCodeModeValidationSchema.parse(params)
      : DetectSchemaRisksValidationSchema.parse(params);
    const { limit, includeZeroRisk } = input;
    const rawIncludeSys = input.includeSystemTables ?? input.includeSystem;
    const excludeSystem =
      input.excludeSystemTables ??
      input.excludeSystem ??
      (rawIncludeSys !== undefined ? !rawIncludeSys : true);

    const tablesResult = await adapter.executeReadQuery(
      `SELECT name FROM main.sqlite_master WHERE ${BASE_TABLES_WHERE} ORDER BY name`,
    );
    const { virtualTables, shadowTables } =
      await collectVirtualAndShadowTables(adapter, "main.");

    const tablesToAnalyze: string[] = [];
    const excludedTables = new Set<string>([
      ...virtualTables,
      ...shadowTables,
    ]);
    for (const row of tablesResult.rows ?? []) {
      const name = rowString(row, "name");
      if (
        isExcludedSystemOrShadowTable(
          name,
          excludeSystem,
          virtualTables,
          shadowTables,
        )
      ) {
        excludedTables.add(name);
        continue;
      }
      tablesToAnalyze.push(name);
    }

    const excludedList = [...excludedTables];
    const excludeVtableSql =
      excludedList.length > 0
        ? ` AND name NOT IN (${excludedList.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ")})`
        : "";
    const userTablesCte = `WITH user_tables AS (
  SELECT name FROM main.sqlite_master
  WHERE ${BASE_TABLES_WHERE}${excludeVtableSql}
)`;

    let tables = await analyzeTablesSchemaRisks(
      adapter,
      tablesToAnalyze,
      userTablesCte,
    );
    const totalAnalyzed = tables.length;
    const highRiskCount = tables.filter((t) => t.riskScore >= 60).length;
    if (!includeZeroRisk) {
      tables = tables.filter((t) => t.riskScore > 0);
    }
    tables.sort(
      (a, b) => b.riskScore - a.riskScore || a.name.localeCompare(b.name),
    );
    tables = tables.slice(0, limit);

    const summary =
      highRiskCount === 0
        ? `No high-risk schema issues detected across ${String(totalAnalyzed)} tables`
        : `${String(highRiskCount)} table(s) with schema health risks out of ${String(totalAnalyzed)} analyzed`;

    return {
      success: true,
      tables,
      highRiskCount,
      totalAnalyzed,
      summary,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createDetectSchemaRisksTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_detect_schema_risks",
    description:
      "Scores tables by schema health risk using multiple factors: " +
      "missing indexes on foreign key columns, tables without primary keys, " +
      "wide tables (>=20 columns), and large unindexed tables. Returns " +
      "per-table risk scores (0-100) with actionable recommendations.",
    group: "performance",
    inputSchema: DetectSchemaRisksSchema,
    outputSchema: PerformanceDetectSchemaRisksOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Detect Schema Risks"),
    handler: (params: unknown, context: RequestContext) =>
      handleDetectSchemaRisks(adapter, params, context),
  };
}
