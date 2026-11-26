/**
 * Index Audit Check Functions
 *
 * Evaluation checks for `sqlite_index_audit`:
 * - Redundant prefix indexes
 * - Missing foreign key indexes
 * - Large tables without secondary indexes
 * - Composite/covering index query plan analysis
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";
import {
  stripLeadingExplainAndComments,
  isExplainableQuery,
  isUniqueIndexSql,
  isPartialIndexSql,
  extractIndexColumnCollations,
  collectLocalSyntheticTables,
  isSyntheticPlanTarget,
  extractExplainTargetAndIndex,
  resolveTableAliasFromSql,
  isExcludedSystemOrShadowTable,
} from "./helpers.js";

export interface IndexEntry {
  name: string;
  table: string;
  sqlDef: string | null;
  columns: string[];
  isExpression: boolean[];
  unique: boolean;
  isImplicit: boolean;
  isPartial: boolean;
}

export type FindingType =
  | "redundant"
  | "missing_fk_index"
  | "unindexed_large_table"
  | "missing_composite_index"
  | "invalid_query";

export interface AuditFinding {
  type: FindingType;
  severity: "info" | "warning" | "error";
  table?: string;
  index?: string;
  redundantOf?: string;
  column?: string;
  suggestion: string;
}

export function buildIndexEntry(
  name: string,
  table: string,
  sqlDef: string | null,
  columns: string[],
  isExpression: boolean[] = columns.map((c) => c === "<expression>"),
): IndexEntry {
  return {
    name, table, sqlDef, columns, isExpression,
    unique: isUniqueIndexSql(sqlDef),
    isImplicit: sqlDef === null || sqlDef === "",
    isPartial: isPartialIndexSql(sqlDef),
  };
}

export function findRedundantIndexes(
  byTable: Map<string, IndexEntry[]>,
  findings: AuditFinding[],
): void {
  for (const [, tableIndexes] of byTable) {
    const collationsByIdx = new Map<string, string[]>(
      tableIndexes.map((idx) => [idx.name, extractIndexColumnCollations(idx.sqlDef, idx.columns.length)]),
    );
    const sortedCandidates = [...tableIndexes].sort((a, b) => {
      if (a.isImplicit !== b.isImplicit) return (a.isImplicit ? 0 : 1) - (b.isImplicit ? 0 : 1);
      if (a.unique !== b.unique) return (a.unique ? 0 : 1) - (b.unique ? 0 : 1);
      const aHasExpr = a.isExpression.some(Boolean) ? 1 : 0;
      const bHasExpr = b.isExpression.some(Boolean) ? 1 : 0;
      if (aHasExpr !== bHasExpr) return aHasExpr - bHasExpr;
      if (a.columns.length !== b.columns.length) return a.columns.length - b.columns.length;
      return a.name.localeCompare(b.name);
    });

    for (const shorter of tableIndexes) {
      if (shorter.isImplicit || shorter.isPartial) continue;
      const sColls = collationsByIdx.get(shorter.name) ?? [];
      for (const longer of sortedCandidates) {
        if (shorter.name === longer.name || longer.isPartial) continue;
        const lColls = collationsByIdx.get(longer.name) ?? [];
        const isPrefix =
          shorter.columns.length > 0 &&
          shorter.columns.length <= longer.columns.length &&
          shorter.columns.every((col, k) => {
            const lCol = longer.columns[k];
            return (
              shorter.isExpression[k] !== true &&
              longer.isExpression[k] !== true &&
              col.toLowerCase() === lCol?.toLowerCase() &&
              (sColls[k] ?? "binary") === (lColls[k] ?? "binary")
            );
          });
        if (!isPrefix) continue;
        if (shorter.unique && (shorter.columns.length < longer.columns.length || !longer.unique)) continue;
        if (
          shorter.columns.length === longer.columns.length &&
          !longer.isImplicit &&
          shorter.unique === longer.unique &&
          shorter.name.localeCompare(longer.name) <= 0
        ) {
          continue;
        }

        findings.push({
          type: "redundant", severity: "warning", table: shorter.table, index: shorter.name, redundantOf: longer.name,
          suggestion: `DROP INDEX ${quoteSingleIdentifier(shorter.name)} — columns (${shorter.columns.join(", ")}) are a prefix of ${quoteSingleIdentifier(longer.name)} (${longer.columns.join(", ")})`,
        });
        break;
      }
    }
  }
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function loadFallbackFkAndPkMetadata(
  adapter: SqliteAdapter,
  tableRows: Record<string, unknown>[],
  schemaPrefix: string,
  shouldIncludeTable: (tblName: string) => boolean,
  pksByTable: Map<string, string[]>,
  fksByTableAndId: Map<string, Map<number, string[]>>,
): Promise<void> {
  pksByTable.clear();
  fksByTableAndId.clear();
  await tableRows.reduce<Promise<void>>(async (prev, tRow) => {
    await prev;
    const tableName = rowString(tRow, "name");
    if (!shouldIncludeTable(tableName)) return;
    try {
      const qTbl = quoteSingleIdentifier(tableName);
      const fkRes = await adapter.executeReadQuery(
        `PRAGMA ${schemaPrefix}foreign_key_list(${qTbl})`,
      );
      if ((fkRes.rows ?? []).length === 0) return;
      const pkRes = await adapter.executeReadQuery(
        `PRAGMA ${schemaPrefix}table_info(${qTbl})`,
      );
      const pks = (pkRes.rows ?? [])
        .filter((r) => Number(r["pk"] ?? 0) > 0)
        .sort((a, b) => Number(a["pk"] ?? 0) - Number(b["pk"] ?? 0))
        .map((r) => rowString(r, "name"));
      pksByTable.set(tableName, pks);
      const tableFks = new Map<number, string[]>();
      for (const r of fkRes.rows ?? []) {
        const fkId = Number(r["id"] ?? 0);
        const cols = tableFks.get(fkId) ?? [];
        cols.push(rowString(r, "from"));
        tableFks.set(fkId, cols);
      }
      fksByTableAndId.set(tableName, tableFks);
    } catch {
      /* Ignore */
    }
  }, Promise.resolve());
}

function collectMissingFkFindings(
  fksByTableAndId: Map<string, Map<number, string[]>>,
  pksByTable: Map<string, string[]>,
  byTable: Map<string, IndexEntry[]>,
  byTableLower: Map<string, IndexEntry[]>,
  findings: AuditFinding[],
): void {
  for (const [tableName, tableFks] of fksByTableAndId) {
    const tableIdxs =
      byTable.get(tableName) ?? byTableLower.get(tableName.toLowerCase()) ?? [];
    const pkCols = pksByTable.get(tableName) ?? [];

    for (const [fkId, cols] of tableFks) {
      if (pkCols.length >= cols.length) {
        const pkPrefixLower = pkCols
          .slice(0, cols.length)
          .map((c) => c.toLowerCase());
        if (cols.every((c) => pkPrefixLower.includes(c.toLowerCase()))) continue;
      }

      const hasIndex = tableIdxs.some((idx) => {
        if (idx.isPartial || idx.columns.length < cols.length) return false;
        for (let k = 0; k < cols.length; k++) {
          if (idx.isExpression[k] === true) return false;
        }
        const prefixLower = idx.columns
          .slice(0, cols.length)
          .map((c) => c.toLowerCase());
        return cols.every((c) => prefixLower.includes(c.toLowerCase()));
      });

      if (!hasIndex) {
        const quotedCols = cols.map((c) => quoteSingleIdentifier(c)).join(", ");
        const idxName =
          cols.length === 1
            ? `idx_${tableName}_${cols[0] ?? ""}`
            : `idx_${tableName}_fk_${fkId}`;
        findings.push({
          type: "missing_fk_index",
          severity: "warning",
          table: tableName,
          column: cols.length === 1 ? (cols[0] ?? "") : cols.join(", "),
          suggestion: `CREATE INDEX ${quoteSingleIdentifier(idxName)} ON ${quoteSingleIdentifier(tableName)}(${quotedCols})`,
        });
      }
    }
  }
}

export async function findMissingFkIndexes(
  adapter: SqliteAdapter,
  tableFilter: string,
  tableRows: Record<string, unknown>[],
  schemaPrefix: string,
  schemaParamEscaped: string,
  shouldIncludeTable: (tblName: string) => boolean,
  byTable: Map<string, IndexEntry[]>,
  byTableLower: Map<string, IndexEntry[]>,
  findings: AuditFinding[],
): Promise<void> {
  const pksByTable = new Map<string, string[]>();
  const fksByTableAndId = new Map<string, Map<number, string[]>>();
  try {
    const pkResult = await adapter.executeReadQuery(
      `WITH user_tables AS (${tableFilter}) SELECT t.name as tableName, i.name as colName FROM user_tables t JOIN pragma_table_info(t.name, '${schemaParamEscaped}') i WHERE i.pk > 0 ORDER BY t.name, i.pk`,
    );
    for (const pkRow of pkResult.rows ?? []) {
      const tableName = rowString(pkRow, "tableName");
      const existing = pksByTable.get(tableName) ?? [];
      existing.push(rowString(pkRow, "colName"));
      pksByTable.set(tableName, existing);
    }

    const fkResult = await adapter.executeReadQuery(
      `WITH user_tables AS (${tableFilter}) SELECT t.name as tableName, f.id as fkId, f."from" as fromCol FROM user_tables t JOIN pragma_foreign_key_list(t.name, '${schemaParamEscaped}') f ORDER BY t.name, f.id, f.seq`,
    );
    for (const row of fkResult.rows ?? []) {
      const tableName = rowString(row, "tableName");
      if (!shouldIncludeTable(tableName)) continue;
      const fkId = Number(row["fkId"]);
      const tableFks = fksByTableAndId.get(tableName) ?? new Map<number, string[]>();
      const cols = tableFks.get(fkId) ?? [];
      cols.push(rowString(row, "fromCol"));
      tableFks.set(fkId, cols);
      fksByTableAndId.set(tableName, tableFks);
    }
  } catch {
    await loadFallbackFkAndPkMetadata(
      adapter,
      tableRows,
      schemaPrefix,
      shouldIncludeTable,
      pksByTable,
      fksByTableAndId,
    );
  }

  collectMissingFkFindings(
    fksByTableAndId,
    pksByTable,
    byTable,
    byTableLower,
    findings,
  );
}

function recordLargeTableFinding(
  tableName: string,
  rowCount: number,
  findings: AuditFinding[],
): void {
  if (rowCount < 1000) return;
  findings.push({
    type: "unindexed_large_table",
    severity: "info",
    table: tableName,
    suggestion: `Table ${quoteSingleIdentifier(tableName)} has ${rowCount} rows but no secondary indexes. Consider adding indexes on frequently queried columns.`,
  });
}

async function countBatchFallback(
  adapter: SqliteAdapter,
  batch: string[],
  schemaPrefix: string,
  findings: AuditFinding[],
): Promise<void> {
  const counts = await Promise.all(
    batch.map(async (tableName) => {
      try {
        const res = await adapter.executeReadQuery(
          `SELECT COUNT(*) as cnt FROM ${schemaPrefix}${quoteSingleIdentifier(tableName)}`,
        );
        return { tableName, rowCount: Number(res.rows?.[0]?.["cnt"] ?? 0) };
      } catch {
        return { tableName, rowCount: 0 };
      }
    }),
  );
  for (const entry of counts) {
    recordLargeTableFinding(entry.tableName, entry.rowCount, findings);
  }
}

export async function findUnindexedLargeTables(
  adapter: SqliteAdapter,
  tableRows: Record<string, unknown>[],
  schemaPrefix: string,
  shouldIncludeTable: (tblName: string) => boolean,
  virtualTables: Set<string>,
  byTable: Map<string, IndexEntry[]>,
  byTableLower: Map<string, IndexEntry[]>,
  findings: AuditFinding[],
): Promise<void> {
  const unindexedTables: string[] = [];
  for (const row of tableRows) {
    const tableName = rowString(row, "name");
    const sql = rowStringOrNull(row, "sql");
    if (!shouldIncludeTable(tableName)) continue;
    if (virtualTables.has(tableName) || (sql !== null && /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(sql))) continue;
    const tableIdxs = byTable.get(tableName) ?? byTableLower.get(tableName.toLowerCase()) ?? [];
    if (!tableIdxs.some((idx) => !idx.isImplicit)) unindexedTables.push(tableName);
  }
  if (unindexedTables.length === 0) return;

  const batches = chunkArray(unindexedTables, 50);
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    const queryParts = batch.map(
      (t) => `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM ${schemaPrefix}${quoteSingleIdentifier(t)}`,
    );
    try {
      const countResult = await adapter.executeReadQuery(queryParts.join(" UNION ALL "));
      for (const row of countResult.rows ?? []) {
        recordLargeTableFinding(
          rowString(row, "tableName"),
          Number(row["cnt"] ?? 0),
          findings,
        );
      }
    } catch {
      await countBatchFallback(adapter, batch, schemaPrefix, findings);
    }
  }, Promise.resolve());
}

function inspectPlanRowsForCompositeFindings(
  planRows: Record<string, unknown>[],
  safeQuery: string,
  targetTable: string | undefined,
  excludeSystem: boolean,
  virtualTables: Set<string>,
  shadowTables: Set<string>,
  findings: AuditFinding[],
): void {
  const localSyntheticTables = collectLocalSyntheticTables(planRows);
  const dynamicSyntheticTables = collectLocalSyntheticTables(planRows, false);
  const seenInQuery = new Set<string>();

  for (const row of planRows) {
    const detail = typeof row["detail"] === "string" ? row["detail"] : "";
    const detailUpper = detail.toUpperCase();
    const isScan = detailUpper.startsWith("SCAN TABLE") || detailUpper.startsWith("SCAN ");
    const isSearch = detailUpper.startsWith("SEARCH TABLE") || detailUpper.startsWith("SEARCH ");
    if (!isScan && !isSearch) continue;

    const { rawTable, usingClause, isVirtualTableScan } =
      extractExplainTargetAndIndex(detail, safeQuery);
    const hasCovering =
      usingClause !== undefined &&
      (/\bUSING\s+(?:AUTOMATIC\s+)?(?:PARTIAL\s+)?COVERING\s+INDEX\b/i.test(usingClause) ||
        /\bUSING\s+(?:INTEGER\s+)?PRIMARY\s+KEY\b/i.test(usingClause));
    if (hasCovering || isVirtualTableScan || rawTable === undefined || rawTable === "") {
      continue;
    }

    const tableName = resolveTableAliasFromSql(rawTable, safeQuery, localSyntheticTables);
    if (
      tableName === "" ||
      tableName === "unknown" ||
      isSyntheticPlanTarget(tableName, safeQuery, localSyntheticTables, dynamicSyntheticTables) ||
      tableName.toUpperCase().includes("VIRTUAL TABLE") ||
      virtualTables.has(tableName.toLowerCase()) ||
      isExcludedSystemOrShadowTable(tableName, excludeSystem, virtualTables, shadowTables) ||
      (targetTable !== undefined && tableName.toLowerCase() !== targetTable.toLowerCase())
    ) {
      continue;
    }

    const dedupKey = `${isScan ? "SCAN" : "SEARCH"}:${tableName.toLowerCase()}`;
    if (seenInQuery.has(dedupKey)) continue;
    seenInQuery.add(dedupKey);
    findings.push({
      type: "missing_composite_index",
      severity: "warning",
      table: tableName,
      suggestion: `Query resulted in ${isScan ? "SCAN" : "SEARCH"} TABLE ${quoteSingleIdentifier(tableName)}. Consider analyzing WHERE/JOIN clauses to add a composite or covering index.`,
    });
  }
}

export async function analyzeCompositeIndexQueries(
  adapter: SqliteAdapter,
  queriesToAnalyze: (
    | string
    | { sql: string; parameters?: unknown[] | Record<string, unknown> | undefined }
  )[],
  targetTable: string | undefined,
  excludeSystem: boolean,
  virtualTables: Set<string>,
  shadowTables: Set<string>,
  findings: AuditFinding[],
): Promise<void> {
  await queriesToAnalyze.reduce<Promise<void>>(async (prev, item) => {
    await prev;
    const query = typeof item === "string" ? item : item.sql;
    const queryParams = typeof item === "string" ? undefined : item.parameters;
    const safeQuery = stripLeadingExplainAndComments(query);

    if (safeQuery === "" || !isExplainableQuery(safeQuery)) {
      findings.push({
        type: "invalid_query",
        severity: "error",
        suggestion: `Query skipped: only SELECT, WITH, UPDATE, DELETE, INSERT, REPLACE, and VALUES queries can be analyzed.`,
      });
      return;
    }

    try {
      const planResult = await adapter.executeReadQuery(
        `EXPLAIN QUERY PLAN ${safeQuery}`,
        queryParams,
      );
      inspectPlanRowsForCompositeFindings(
        planResult.rows ?? [],
        safeQuery,
        targetTable,
        excludeSystem,
        virtualTables,
        shadowTables,
        findings,
      );
    } catch (e: unknown) {
      findings.push({
        type: "invalid_query",
        severity: "error",
        suggestion: `Failed to analyze query: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }, Promise.resolve());
}
