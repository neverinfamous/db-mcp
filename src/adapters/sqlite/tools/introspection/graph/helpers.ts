/**
 * Graph Helpers
 *
 * Shared types and utilities for building foreign key dependency graphs
 * and detecting circular dependencies.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";
import { extractVirtualTableModule } from "../../virtual/helpers.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";
import { isRecord } from "../../../../../utils/type-guards.js";

export * from "./target-resolution.js";

// =============================================================================
// Types
// =============================================================================

export interface ForeignKeyInfo {
  fromTable: string;
  toTable: string;
  fromColumn: string;
  toColumn: string | null;
  fromColumns?: string[] | undefined;
  toColumns?: (string | null)[] | undefined;
  onDelete: string;
  onUpdate: string;
}

export interface GraphNode {
  table: string;
  rowCount: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  fromColumn: string;
  toColumn: string | null;
  onDelete: string;
  onUpdate: string;
}

export interface DependencyEdge {
  from: string;
  to: string;
  fromColumn: string;
  toColumn: string | null;
  onDelete: string;
  onUpdate: string;
}

// =============================================================================
// Utilities
// =============================================================================

interface RawTableNameProvider {
  getRawTableNames: () => Promise<unknown>;
}

function isRawTableNameProvider(val: unknown): val is RawTableNameProvider {
  return isRecord(val) && typeof val["getRawTableNames"] === "function";
}

async function loadGraphRawTableNames(adapter: SqliteAdapter): Promise<string[]> {
  const sm: unknown =
    "schemaManager" in adapter
      ? (Reflect.get(adapter, "schemaManager") as unknown)
      : undefined;
  if (isRawTableNameProvider(sm)) {
    const rawNames = await sm.getRawTableNames();
    if (Array.isArray(rawNames)) {
      return rawNames.filter((item): item is string => typeof item === "string");
    }
  }
  const tablesResult = await adapter.executeReadQuery(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' ORDER BY name`,
  );
  return (tablesResult.rows ?? []).map((r) => rowString(r, "name"));
}

async function loadGraphVirtualAndShadowTables(
  adapter: SqliteAdapter,
): Promise<{ virtualTableNames: Set<string>; shadowTables: Set<string> }> {
  const shadowTables = new Set<string>();
  const virtualTableNames = new Set<string>();
  try {
    const sqlResult = await adapter.executeReadQuery(
      `SELECT name, sql FROM sqlite_master WHERE type='table'`,
    );
    for (const row of sqlResult.rows ?? []) {
      const sql = rowString(row, "sql");
      const cleanedSql = sql ? stripSqlComments(sql) : "";
      if (!cleanedSql || !/^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(cleanedSql)) {
        continue;
      }
      const v = rowString(row, "name");
      virtualTableNames.add(v);
      const moduleName = extractVirtualTableModule(cleanedSql).toLowerCase();
      if (moduleName.startsWith("fts")) {
        for (const s of [
          "_data",
          "_idx",
          "_content",
          "_docsize",
          "_config",
          "_segments",
          "_segdir",
          "_stat",
        ]) {
          shadowTables.add(`${v}${s}`);
        }
      } else if (
        moduleName === "rtree" ||
        moduleName === "rtree_i32" ||
        moduleName === "geopoly"
      ) {
        for (const s of ["_node", "_parent", "_rowid"]) {
          shadowTables.add(`${v}${s}`);
        }
      }
    }
  } catch {
    // Ignore on error
  }
  return { virtualTableNames, shadowTables };
}

function appendFkRow(
  map: Map<string, ForeignKeyInfo>,
  canonicalNames: Map<string, string>,
  key: string,
  fromTable: string,
  rawToTable: string,
  fromCol: string,
  toCol: string | null,
  onDelete: string,
  onUpdate: string,
): void {
  const toTable = canonicalNames.get(rawToTable.toLowerCase()) || rawToTable;
  const existing = map.get(key);
  if (!existing) {
    map.set(key, {
      fromTable,
      toTable,
      fromColumn: fromCol,
      toColumn: toCol,
      fromColumns: [fromCol],
      toColumns: [toCol],
      onDelete: onDelete || "NO ACTION",
      onUpdate: onUpdate || "NO ACTION",
    });
    return;
  }
  existing.fromColumn += `, ${fromCol}`;
  if (existing.toColumn && toCol) existing.toColumn += `, ${toCol}`;
  else if (!existing.toColumn && toCol) existing.toColumn = toCol;
  existing.fromColumns?.push(fromCol);
  existing.toColumns?.push(toCol);
}

function pushGroupedFks(
  map: Map<string, ForeignKeyInfo>,
  fkInfo: ForeignKeyInfo[],
  edges: GraphEdge[],
): void {
  for (const info of map.values()) {
    fkInfo.push(info);
    edges.push({
      from: info.fromTable,
      to: info.toTable,
      fromColumn: info.fromColumn,
      toColumn: info.toColumn,
      onDelete: info.onDelete,
      onUpdate: info.onUpdate,
    });
  }
}

async function loadGraphForeignKeys(
  adapter: SqliteAdapter,
  targetTables: string[],
  validTableSet: Set<string>,
  canonicalNames: Map<string, string>,
): Promise<{ fkInfo: ForeignKeyInfo[]; edges: GraphEdge[] }> {
  const fkInfo: ForeignKeyInfo[] = [];
  const edges: GraphEdge[] = [];
  try {
    const batchedFkResult = await adapter.executeReadQuery(
      `SELECT m.name as tableName, fk.id as fkId, fk.seq as fkSeq, fk."table" as toTable,
         fk."from" as fromColumn, fk."to" as toColumn, fk.on_delete as onDelete, fk.on_update as onUpdate
       FROM sqlite_master m
       JOIN pragma_foreign_key_list(m.name, 'main') fk
       WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
       ORDER BY m.name, fk.id, fk.seq`,
    );
    const groupedBatchedFks = new Map<string, ForeignKeyInfo>();
    for (const row of batchedFkResult.rows ?? []) {
      const tableName = rowString(row, "tableName");
      if (!validTableSet.has(tableName)) continue;
      const fkId = Number(row["fkId"]) || 0;
      appendFkRow(
        groupedBatchedFks,
        canonicalNames,
        `${tableName}:${fkId}`,
        tableName,
        rowString(row, "toTable"),
        rowString(row, "fromColumn"),
        rowStringOrNull(row, "toColumn") || null,
        rowString(row, "onDelete"),
        rowString(row, "onUpdate"),
      );
    }
    pushGroupedFks(groupedBatchedFks, fkInfo, edges);
  } catch {
    await targetTables.reduce<Promise<void>>(async (prev, tableName) => {
      await prev;
      try {
        const fkResult = await adapter.executeReadQuery(
          `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(tableName)})`,
        );
        const groupedFks = new Map<string, ForeignKeyInfo>();
        for (const row of fkResult.rows ?? []) {
          const fkId = Number(row["id"]) || 0;
          appendFkRow(
            groupedFks,
            canonicalNames,
            String(fkId),
            tableName,
            rowString(row, "table"),
            rowString(row, "from"),
            rowStringOrNull(row, "to") || null,
            rowString(row, "on_delete"),
            rowString(row, "on_update"),
          );
        }
        pushGroupedFks(groupedFks, fkInfo, edges);
      } catch {
        // Ignore errors for individual tables
      }
    }, Promise.resolve());
  }
  return { fkInfo, edges };
}

/**
 * Build the foreign key graph from all user tables.
 * Queries `PRAGMA foreign_key_list(table)` for each table.
 */
export async function buildForeignKeyGraph(
  adapter: SqliteAdapter,
  options: {
    excludeSystemTables?: boolean | undefined;
    includeRowCounts?: boolean | undefined;
  } = {},
): Promise<{
  nodes: GraphNode[];
  edges: GraphEdge[];
  fkInfo: ForeignKeyInfo[];
  safeTables: string[];
  virtualTables: string[];
}> {
  const excludeSystem = options.excludeSystemTables !== false;
  const tableNames = await loadGraphRawTableNames(adapter);
  const filteredNames = excludeSystem
    ? tableNames.filter((name) => !isSpatialiteSystemTable(name))
    : tableNames;

  const { virtualTableNames, shadowTables } =
    await loadGraphVirtualAndShadowTables(adapter);
  const targetTables = filteredNames.filter((name) => !shadowTables.has(name));
  const validTableSet = new Set(targetTables);
  const canonicalNames = new Map<string, string>();
  for (const t of targetTables) {
    canonicalNames.set(t.toLowerCase(), t);
  }

  const { fkInfo, edges } = await loadGraphForeignKeys(
    adapter,
    targetTables,
    validTableSet,
    canonicalNames,
  );
  const safeTables = targetTables.filter((t) => !virtualTableNames.has(t));
  const virtualTables = targetTables.filter((t) => virtualTableNames.has(t));
  const nodes: GraphNode[] = targetTables.map((tableName) => ({
    table: tableName,
    rowCount: 0,
  }));

  return { nodes, edges, fkInfo, safeTables, virtualTables };
}

async function countTableBatch(
  adapter: SqliteAdapter,
  tables: string[],
  batchSize: number,
  rowCounts: Map<string, number>,
): Promise<void> {
  const batches: string[][] = [];
  for (let i = 0; i < tables.length; i += batchSize) {
    batches.push(tables.slice(i, i + batchSize));
  }
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    const query = batch
      .map(
        (t) =>
          `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as count FROM "main".${quoteSingleIdentifier(t)}`,
      )
      .join(" UNION ALL ");
    try {
      const batchResult = await adapter.executeReadQuery(query);
      for (const row of batchResult.rows ?? []) {
        rowCounts.set(rowString(row, "tableName"), Number(row["count"]) || 0);
      }
    } catch {
      await Promise.all(
        batch.map(async (t) => {
          try {
            const res = await adapter.executeReadQuery(
              `SELECT COUNT(*) as count FROM "main".${quoteSingleIdentifier(t)}`,
            );
            rowCounts.set(t, Number(res.rows?.[0]?.["count"]) || 0);
          } catch {
            rowCounts.set(t, 0);
          }
        }),
      );
    }
  }, Promise.resolve());
}

/**
 * Fetch row counts efficiently for a set of tables using batched UNION ALL queries.
 */
export async function fetchRowCounts(
  adapter: SqliteAdapter,
  targetTables: string[],
  safeTables?: string[],
  virtualTables?: string[],
): Promise<Map<string, number>> {
  const rowCounts = new Map<string, number>();
  if (targetTables.length === 0) return rowCounts;

  const targetSet = new Set(targetTables);
  const filteredSafe = safeTables
    ? safeTables.filter((t) => targetSet.has(t))
    : targetTables;
  const filteredVirtual = virtualTables
    ? virtualTables.filter((t) => targetSet.has(t))
    : [];

  await countTableBatch(adapter, filteredSafe, 50, rowCounts);
  await countTableBatch(adapter, filteredVirtual, 10, rowCounts);

  const knownTables = new Set([...filteredSafe, ...filteredVirtual]);
  const extraTables = targetTables.filter((t) => !knownTables.has(t));
  if (extraTables.length > 0) {
    await countTableBatch(adapter, extraTables, 1, rowCounts);
  }

  return rowCounts;
}

interface CycleDfsFrame {
  node: string;
  path: string[];
  neighbors: string[];
  neighborIndex: number;
}

function advanceCycleDfsFrame(
  stack: CycleDfsFrame[],
  visited: Set<string>,
  inStack: Set<string>,
  cycles: string[][],
  adjacency: Map<string, string[]>,
): void {
  const current = stack[stack.length - 1];
  if (!current) {
    stack.pop();
    return;
  }
  if (current.neighborIndex >= current.neighbors.length) {
    inStack.delete(current.node);
    stack.pop();
    return;
  }
  const neighbor = current.neighbors[current.neighborIndex];
  current.neighborIndex++;
  if (neighbor === undefined) return;

  if (inStack.has(neighbor)) {
    const cycleStart = current.path.indexOf(neighbor);
    if (cycleStart !== -1) {
      cycles.push([...current.path.slice(cycleStart), neighbor]);
    }
  } else if (!visited.has(neighbor)) {
    visited.add(neighbor);
    inStack.add(neighbor);
    stack.push({
      node: neighbor,
      path: [...current.path, neighbor],
      neighbors: Array.from(new Set(adjacency.get(neighbor) ?? [])),
      neighborIndex: 0,
    });
  }
}

/**
 * Detect circular dependencies using DFS cycle detection.
 */
export function detectCycles(
  adjacency: Map<string, string[]>,
  tables: string[],
): string[][] {
  const cycles: string[][] = [];
  const visited = new Set<string>();
  const inStack = new Set<string>();

  for (const startNode of tables) {
    if (visited.has(startNode)) continue;

    const stack: CycleDfsFrame[] = [
      {
        node: startNode,
        path: [startNode],
        neighbors: Array.from(new Set(adjacency.get(startNode) ?? [])),
        neighborIndex: 0,
      },
    ];

    visited.add(startNode);
    inStack.add(startNode);

    while (stack.length > 0) {
      advanceCycleDfsFrame(stack, visited, inStack, cycles, adjacency);
    }
  }

  return cycles;
}
