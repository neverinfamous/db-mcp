/**
 * SQLite Schema Risk Metadata Collector
 *
 * Batched metadata collection (FK map, row counts, column counts & PK sequences,
 * and non-partial/explicit index counts) for sqlite_detect_schema_risks.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  rowString,
  rowStringOrNull,
  rowNumber,
} from "../../../../utils/row-accessors.js";
import { toNum } from "./anomaly-detection.js";

export interface SchemaRiskMetadata {
  fkMap: Map<string, { fkId: number; fkSeq: number; from: string }[]>;
  rowCounts: Map<string, number>;
  liveColCountByTable: Map<string, number>;
  pkColsByTable: Map<string, string[]>;
  nonPartialIndexColsByTable: Map<string, string[][]>;
  explicitIndexCountByTable: Map<string, number>;
}

interface FkEntry {
  fkId: number;
  fkSeq: number;
  from: string;
}

const isExplicitIndexOrigin = (origin: string | null, idxName: string): boolean =>
  origin === "c" ||
  (origin === null && !idxName.startsWith("sqlite_autoindex_"));

async function collectFallbackForeignKeys(
  adapter: SqliteAdapter,
  tablesToAnalyze: string[],
  pushFk: (tName: string, fkId: number, fkSeq: number, from: string) => void,
): Promise<void> {
  await tablesToAnalyze.reduce<Promise<void>>(async (prev, tName) => {
    await prev;
    try {
      const fkRes = await adapter.executeReadQuery(
        `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(tName)})`,
      );
      for (const row of fkRes.rows ?? []) {
        const fromCol = rowStringOrNull(row, "from");
        if (fromCol !== null && fromCol !== "") {
          pushFk(
            tName,
            rowNumber(row, "id"),
            rowNumber(row, "seq"),
            fromCol,
          );
        }
      }
    } catch {
      // Ignore per-table FK error
    }
  }, Promise.resolve());
}

async function collectForeignKeyMap(
  adapter: SqliteAdapter,
  tablesToAnalyze: string[],
  userTablesCte: string,
): Promise<Map<string, FkEntry[]>> {
  const fkMap = new Map<string, FkEntry[]>();
  const pushFk = (
    tName: string,
    fkId: number,
    fkSeq: number,
    from: string,
  ): void => {
    const arr = fkMap.get(tName) ?? [];
    arr.push({ fkId, fkSeq, from });
    fkMap.set(tName, arr);
  };

  try {
    const allFksResult = await adapter.executeReadQuery(
      `${userTablesCte}
       SELECT t.name as tableName, f."id" as fkId, f."seq" as fkSeq, f."from" as fromCol
       FROM user_tables t
       JOIN pragma_foreign_key_list(t.name, 'main') f
       ORDER BY t.name, f."id", f."seq"`,
    );
    for (const row of allFksResult.rows ?? []) {
      const fromCol = rowStringOrNull(row, "fromCol");
      if (fromCol !== null && fromCol !== "") {
        pushFk(
          rowString(row, "tableName"),
          rowNumber(row, "fkId"),
          rowNumber(row, "fkSeq"),
          fromCol,
        );
      }
    }
  } catch {
    await collectFallbackForeignKeys(adapter, tablesToAnalyze, pushFk);
  }
  return fkMap;
}

async function fetchSingleTableRowCount(
  adapter: SqliteAdapter,
  table: string,
  rowCounts: Map<string, number>,
): Promise<void> {
  try {
    const res = await adapter.executeReadQuery(
      `SELECT COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(table)}`,
    );
    rowCounts.set(table, toNum(res.rows?.[0]?.["cnt"]));
  } catch {
    rowCounts.set(table, 0);
  }
}

async function collectBatchRowCounts(
  adapter: SqliteAdapter,
  tablesToAnalyze: string[],
): Promise<Map<string, number>> {
  const rowCounts = new Map<string, number>();
  const BATCH_SIZE = 50;
  const batches: string[][] = [];
  for (let i = 0; i < tablesToAnalyze.length; i += BATCH_SIZE) {
    batches.push(tablesToAnalyze.slice(i, i + BATCH_SIZE));
  }

  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    const query = batch
      .map(
        (t) =>
          `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`,
      )
      .join(" UNION ALL ");
    try {
      const countResult = await adapter.executeReadQuery(query);
      for (const row of countResult.rows ?? []) {
        rowCounts.set(rowString(row, "tableName"), toNum(row["cnt"]));
      }
    } catch {
      await batch.reduce<Promise<void>>(
        (chain, t) =>
          chain.then(() => fetchSingleTableRowCount(adapter, t, rowCounts)),
        Promise.resolve(),
      );
    }
  }, Promise.resolve());

  return rowCounts;
}

async function collectColumnsAndPkMetadata(
  adapter: SqliteAdapter,
  userTablesCte: string,
): Promise<{
  liveColCountByTable: Map<string, number>;
  pkColsByTable: Map<string, string[]>;
}> {
  const liveColCountByTable = new Map<string, number>();
  const pkColsByTable = new Map<string, string[]>();
  try {
    const colQuery = await adapter.executeReadQuery(
      `${userTablesCte}
       SELECT t.name as tableName, p.name as columnName, p.pk as pkSeq, p.hidden as hidden
       FROM user_tables t
       JOIN pragma_table_xinfo(t.name, 'main') p
       WHERE p.hidden != 1
       ORDER BY t.name, p.cid`,
    );
    const rawPkEntries = new Map<string, { pkSeq: number; col: string }[]>();
    for (const row of colQuery.rows ?? []) {
      const tName = rowString(row, "tableName");
      const cName = rowStringOrNull(row, "columnName");
      if (cName === null || cName === "") continue;
      liveColCountByTable.set(
        tName,
        (liveColCountByTable.get(tName) ?? 0) + 1,
      );
      const pkSeq = rowNumber(row, "pkSeq");
      if (pkSeq > 0) {
        const entries = rawPkEntries.get(tName) ?? [];
        entries.push({ pkSeq, col: cName.toLowerCase() });
        rawPkEntries.set(tName, entries);
      }
    }
    for (const [tName, entries] of rawPkEntries.entries()) {
      entries.sort((a, b) => a.pkSeq - b.pkSeq);
      pkColsByTable.set(
        tName,
        entries.map((e) => e.col),
      );
    }
  } catch {
    // Fallback handled per table in caller
  }
  return { liveColCountByTable, pkColsByTable };
}

async function collectFallbackSingleTableIndexes(
  adapter: SqliteAdapter,
  tName: string,
  nonPartialIndexColsByTable: Map<string, string[][]>,
  explicitIndexCountByTable: Map<string, number>,
): Promise<void> {
  try {
    const idxListRes = await adapter.executeReadQuery(
      `PRAGMA main.index_list(${quoteSingleIdentifier(tName)})`,
    );
    let explicitCount = 0;
    const partialFalseNames: string[] = [];
    for (const idxRow of idxListRes.rows ?? []) {
      const idxName = rowString(idxRow, "name");
      if (isExplicitIndexOrigin(rowStringOrNull(idxRow, "origin"), idxName)) {
        explicitCount++;
      }
      if (toNum(idxRow["partial"]) === 0 && idxName !== "") {
        partialFalseNames.push(idxName);
      }
    }
    const idxColsList: string[][] = [];
    await partialFalseNames.reduce<Promise<void>>(async (prev, idxName) => {
      await prev;
      try {
        const infoRes = await adapter.executeReadQuery(
          `PRAGMA main.index_info(${quoteSingleIdentifier(idxName)})`,
        );
        const cols = (infoRes.rows ?? []).map((r) => {
          const cName = rowStringOrNull(r, "name");
          return cName !== null && cName !== "" ? cName.toLowerCase() : "";
        });
        if (cols.length > 0) idxColsList.push(cols);
      } catch {
        // Ignore per-index info error
      }
    }, Promise.resolve());

    explicitIndexCountByTable.set(tName, explicitCount);
    if (idxColsList.length > 0) {
      nonPartialIndexColsByTable.set(tName, idxColsList);
    }
  } catch {
    // Ignore per-table index_list error
  }
}

async function collectIndexesMetadata(
  adapter: SqliteAdapter,
  tablesToAnalyze: string[],
  userTablesCte: string,
): Promise<{
  nonPartialIndexColsByTable: Map<string, string[][]>;
  explicitIndexCountByTable: Map<string, number>;
}> {
  const nonPartialIndexColsByTable = new Map<string, string[][]>();
  const explicitIndexCountByTable = new Map<string, number>();

  try {
    const idxQuery = await adapter.executeReadQuery(
      `${userTablesCte},
       all_indexes AS (
         SELECT t.name as tableName, i.name as indexName, i.origin as origin, i.partial as isPartial
         FROM user_tables t
         JOIN pragma_index_list(t.name, 'main') i
       )
       SELECT a.tableName, a.indexName, a.origin, a.isPartial, p.name as columnName, p.seqno as seqno
       FROM all_indexes a
       LEFT JOIN pragma_index_info(a.indexName, 'main') p
       ORDER BY a.tableName, a.indexName, p.seqno`,
    );
    const explicitSeenByTable = new Map<string, Set<string>>();
    const indexColsMap = new Map<string, Map<string, string[]>>();
    for (const row of idxQuery.rows ?? []) {
      const tName = rowString(row, "tableName");
      const idxName = rowString(row, "indexName");
      const origin = rowStringOrNull(row, "origin");
      const isPartial = toNum(row["isPartial"]) !== 0;

      if (isExplicitIndexOrigin(origin, idxName)) {
        const seen = explicitSeenByTable.get(tName) ?? new Set<string>();
        seen.add(idxName);
        explicitSeenByTable.set(tName, seen);
      }
      if (
        !isPartial &&
        row["seqno"] !== null &&
        row["seqno"] !== undefined
      ) {
        const cName = rowStringOrNull(row, "columnName");
        const byIdx = indexColsMap.get(tName) ?? new Map<string, string[]>();
        const cols = byIdx.get(idxName) ?? [];
        cols.push(cName !== null && cName !== "" ? cName.toLowerCase() : "");
        byIdx.set(idxName, cols);
        indexColsMap.set(tName, byIdx);
      }
    }
    for (const [tName, seen] of explicitSeenByTable.entries()) {
      explicitIndexCountByTable.set(tName, seen.size);
    }
    for (const [tName, byIdx] of indexColsMap.entries()) {
      nonPartialIndexColsByTable.set(tName, Array.from(byIdx.values()));
    }
  } catch {
    await tablesToAnalyze.reduce<Promise<void>>(
      (prev, tName) =>
        prev.then(() =>
          collectFallbackSingleTableIndexes(
            adapter,
            tName,
            nonPartialIndexColsByTable,
            explicitIndexCountByTable,
          ),
        ),
      Promise.resolve(),
    );
  }
  return { nonPartialIndexColsByTable, explicitIndexCountByTable };
}

export async function collectSchemaRiskMetadata(
  adapter: SqliteAdapter,
  tablesToAnalyze: string[],
  userTablesCte: string,
): Promise<SchemaRiskMetadata> {
  const fkMap = await collectForeignKeyMap(
    adapter,
    tablesToAnalyze,
    userTablesCte,
  );
  const rowCounts = await collectBatchRowCounts(adapter, tablesToAnalyze);
  const { liveColCountByTable, pkColsByTable } =
    await collectColumnsAndPkMetadata(adapter, userTablesCte);
  const { nonPartialIndexColsByTable, explicitIndexCountByTable } =
    await collectIndexesMetadata(adapter, tablesToAnalyze, userTablesCte);

  return {
    fkMap,
    rowCounts,
    liveColCountByTable,
    pkColsByTable,
    nonPartialIndexColsByTable,
    explicitIndexCountByTable,
  };
}
