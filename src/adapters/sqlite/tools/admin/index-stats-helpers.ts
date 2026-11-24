/**
 * Index Statistics Query Helpers
 *
 * Extracted from `index-stats.ts` to keep modules concise, shallow, and
 * free of `no-await-in-loop` warnings.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";

export interface IndexColumnInfo {
  name: string;
  seqno: number;
}

export interface IndexMetaInfo {
  unique: boolean;
  partial: boolean;
}

const BATCH_SIZE = 50;

export function toIndexKey(schema: string, name: string): string {
  return JSON.stringify([schema.toLowerCase(), name.toLowerCase()]);
}

async function discoverCandidateTables(
  adapter: SqliteAdapter,
  schemas: string[],
  tableNameStr: string | undefined,
): Promise<{ schema: string; table: string }[]> {
  if (tableNameStr !== undefined) {
    return [{ schema: schemas[0] ?? "main", table: tableNameStr }];
  }
  const candidateTables: { schema: string; table: string }[] = [];
  try {
    const wrQueries = schemas.map((sch) => {
      const master =
        sch.toLowerCase() === "temp" ? "sqlite_temp_master" : "sqlite_master";
      return `SELECT '${sch.replace(/'/g, "''")}' as schema, name as "table" FROM ${quoteSingleIdentifier(sch)}.${master} WHERE type = 'table' AND UPPER(sql) LIKE '%WITHOUT%ROWID%'`;
    });
    if (wrQueries.length === 0) return candidateTables;
    const wrRes = await adapter.executeQuery(wrQueries.join("\nUNION ALL\n"));
    for (const wrRow of wrRes.rows ?? []) {
      const wrSchema = rowString(wrRow, "schema");
      const wrTable = rowString(wrRow, "table");
      if (wrSchema && wrTable) {
        candidateTables.push({ schema: wrSchema, table: wrTable });
      }
    }
  } catch {
    // Ignore if WITHOUT ROWID discovery query fails
  }
  return candidateTables;
}

export async function appendAutoIndexes(
  adapter: SqliteAdapter,
  schemas: string[],
  tableNameStr: string | undefined,
  rawIndexes: Record<string, unknown>[],
): Promise<void> {
  const existingKeys = new Set(
    rawIndexes.map((r) =>
      toIndexKey(rowString(r, "schema"), rowString(r, "name")),
    ),
  );
  const candidateTables = await discoverCandidateTables(
    adapter,
    schemas,
    tableNameStr,
  );

  const addedAutoIndex = await candidateTables.reduce<Promise<boolean>>(
    async (addedPromise, { schema: sch, table: tbl }) => {
      let added = await addedPromise;
      try {
        const escapedTable = tbl.replace(/'/g, "''");
        const escapedSch = sch.replace(/'/g, "''");
        const listRes = await adapter.executeQuery(
          `SELECT name FROM pragma_index_list('${escapedTable}', '${escapedSch}')`,
        );
        for (const lRow of listRes.rows ?? []) {
          const idxName = rowString(lRow, "name");
          if (idxName && !existingKeys.has(toIndexKey(sch, idxName))) {
            existingKeys.add(toIndexKey(sch, idxName));
            rawIndexes.push({
              schema: sch,
              name: idxName,
              table: tbl,
              sql: null,
            });
            added = true;
          }
        }
      } catch {
        // Ignore when pragma_index_list is unavailable
      }
      return added;
    },
    Promise.resolve(false),
  );

  if (addedAutoIndex && tableNameStr === undefined) {
    rawIndexes.sort(
      (a, b) =>
        rowString(a, "table").localeCompare(rowString(b, "table")) ||
        rowString(a, "name").localeCompare(rowString(b, "name")),
    );
  }
}

async function fetchColumnsBatchWithFallback(
  adapter: SqliteAdapter,
  batch: Record<string, unknown>[],
  columnsByIndex: Map<string, IndexColumnInfo[]>,
): Promise<void> {
  const queryParts = batch.map((row) => {
    const idxName = rowString(row, "name").replace(/'/g, "''");
    const escapedSchema = rowString(row, "schema").replace(/'/g, "''");
    return `SELECT '${escapedSchema}' as schemaName, '${idxName}' as idxName, seqno, name as colName FROM pragma_index_info('${idxName}', '${escapedSchema}')`;
  });
  if (queryParts.length === 0) return;

  try {
    const colResult = await adapter.executeQuery(queryParts.join(" UNION ALL "));
    for (const cRow of colResult.rows ?? []) {
      const key = toIndexKey(
        rowString(cRow, "schemaName"),
        rowString(cRow, "idxName"),
      );
      const cols = columnsByIndex.get(key) ?? [];
      columnsByIndex.set(key, cols);
      const colName = cRow["colName"];
      cols.push({
        name:
          typeof colName === "string" && colName !== ""
            ? colName
            : "<expression>",
        seqno: Number(cRow["seqno"] ?? 0),
      });
    }
  } catch {
    await batch.reduce<Promise<void>>(async (prev, row) => {
      await prev;
      const idxName = rowString(row, "name");
      const idxSchema = rowString(row, "schema");
      try {
        const infoRes = await adapter.executeQuery(
          `PRAGMA ${quoteSingleIdentifier(idxSchema)}.index_info(${quoteSingleIdentifier(idxName)})`,
        );
        columnsByIndex.set(
          toIndexKey(idxSchema, idxName),
          (infoRes.rows ?? []).map((col) => {
            const cName = col["name"];
            return {
              name:
                typeof cName === "string" && cName !== ""
                  ? cName
                  : "<expression>",
              seqno: Number(col["seqno"] ?? 0),
            };
          }),
        );
      } catch {
        // Ignore errors for individual indexes
      }
    }, Promise.resolve());
  }
}

export async function collectIndexColumnsMap(
  adapter: SqliteAdapter,
  validIndexes: Record<string, unknown>[],
): Promise<Map<string, IndexColumnInfo[]>> {
  const columnsByIndex = new Map<string, IndexColumnInfo[]>();
  const batches: Record<string, unknown>[][] = [];
  for (let i = 0; i < validIndexes.length; i += BATCH_SIZE) {
    batches.push(validIndexes.slice(i, i + BATCH_SIZE));
  }
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    await fetchColumnsBatchWithFallback(adapter, batch, columnsByIndex);
  }, Promise.resolve());
  return columnsByIndex;
}

async function fetchMetadataBatchWithFallback(
  adapter: SqliteAdapter,
  batch: [string, string][],
  indexMetadata: Map<string, IndexMetaInfo>,
): Promise<void> {
  const queryParts = batch.map(([tblSchema, tableName]) => {
    const tName = tableName.replace(/'/g, "''");
    const escapedSchema = tblSchema.replace(/'/g, "''");
    return `SELECT '${escapedSchema}' as schemaName, name, "unique", partial FROM pragma_index_list('${tName}', '${escapedSchema}')`;
  });
  if (queryParts.length === 0) return;

  try {
    const listResult = await adapter.executeQuery(queryParts.join(" UNION ALL "));
    for (const lRow of listResult.rows ?? []) {
      const key = toIndexKey(
        rowString(lRow, "schemaName"),
        rowString(lRow, "name"),
      );
      indexMetadata.set(key, {
        unique: Boolean(lRow["unique"]),
        partial: Boolean(lRow["partial"]),
      });
    }
  } catch {
    await batch.reduce<Promise<void>>(async (prev, [tblSchema, tableName]) => {
      await prev;
      try {
        const res = await adapter.executeQuery(
          `PRAGMA ${quoteSingleIdentifier(tblSchema)}.index_list(${quoteSingleIdentifier(tableName)})`,
        );
        for (const lRow of res.rows ?? []) {
          indexMetadata.set(toIndexKey(tblSchema, rowString(lRow, "name")), {
            unique: Boolean(lRow["unique"]),
            partial: Boolean(lRow["partial"]),
          });
        }
      } catch {
        // Ignore errors
      }
    }, Promise.resolve());
  }
}

export async function collectIndexMetadataMap(
  adapter: SqliteAdapter,
  validIndexes: Record<string, unknown>[],
): Promise<Map<string, IndexMetaInfo>> {
  const tablesMap = new Map<string, [string, string]>();
  for (const row of validIndexes) {
    const tblSchema = rowString(row, "schema");
    const tblName = rowString(row, "table");
    tablesMap.set(
      JSON.stringify([tblSchema.toLowerCase(), tblName.toLowerCase()]),
      [tblSchema, tblName],
    );
  }
  const tableEntries = Array.from(tablesMap.values());
  const batches: [string, string][][] = [];
  for (let i = 0; i < tableEntries.length; i += BATCH_SIZE) {
    batches.push(tableEntries.slice(i, i + BATCH_SIZE));
  }

  const indexMetadata = new Map<string, IndexMetaInfo>();
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    await fetchMetadataBatchWithFallback(adapter, batch, indexMetadata);
  }, Promise.resolve());
  return indexMetadata;
}
