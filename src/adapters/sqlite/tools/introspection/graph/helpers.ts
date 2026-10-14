/**
 * Graph Helpers
 *
 * Shared types and utilities for building foreign key dependency graphs
 * and detecting circular dependencies.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";

// =============================================================================
// Types
// =============================================================================

export interface ForeignKeyInfo {
  fromTable: string;
  toTable: string;
  fromColumn: string;
  toColumn: string | null;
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
  // Get all user tables (exclude internal/system)
  const sm: unknown = "schemaManager" in adapter ? (Reflect.get(adapter, "schemaManager") as unknown) : undefined;
  let tableNames: string[];

  const isSmObj = typeof sm === "object" && sm !== null;
  const getRawFn = isSmObj ? (Reflect.get(sm, "getRawTableNames") as unknown) : undefined;

  if (isSmObj && typeof getRawFn === "function") {
    tableNames = await (getRawFn as () => Promise<string[]>).call(sm);
  } else {
    const tablesResult = await adapter.executeReadQuery(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_mcp_%' ORDER BY name`,
    );
    tableNames = (tablesResult.rows ?? []).map((r) => rowString(r, "name"));
  }

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const fkInfo: ForeignKeyInfo[] = [];

  // Filter system tables if requested
  const filteredNames = excludeSystem
    ? tableNames.filter((name) => !isSpatialiteSystemTable(name))
    : tableNames;

  const shadowTables = new Set<string>();
  const virtualTableNames = new Set<string>();
  try {
    const sqlResult = await adapter.executeReadQuery(`SELECT name, sql FROM sqlite_master WHERE type='table'`);
    for (const row of sqlResult.rows ?? []) {
      const sql = rowString(row, "sql");
      if (sql) {
        const match = /^\s*CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:(?:`[^`]+`)|(?:"(?:[^"]|"")*")|(?:\[[^\]]+\])|(?:[a-zA-Z0-9_]+))\.)?(?:(?:`[^`]+`)|(?:"(?:[^"]|"")*")|(?:\[[^\]]+\])|(?:[a-zA-Z0-9_]+))\s+USING\s+([a-zA-Z0-9_]+)/i.exec(sql);
        if (match?.[1]) {
          const v = rowString(row, "name");
          virtualTableNames.add(v);
          const moduleName = match[1].toLowerCase();

          if (moduleName.startsWith("fts")) {
            shadowTables.add(`${v}_data`);
            shadowTables.add(`${v}_idx`);
            shadowTables.add(`${v}_content`);
            shadowTables.add(`${v}_docsize`);
            shadowTables.add(`${v}_config`);
            shadowTables.add(`${v}_segments`);
            shadowTables.add(`${v}_segdir`);
            shadowTables.add(`${v}_stat`);
          } else if (moduleName === "rtree") {
            shadowTables.add(`${v}_node`);
            shadowTables.add(`${v}_parent`);
            shadowTables.add(`${v}_rowid`);
          }
        }
      }
    }
  } catch {
    // Ignore on error
  }

  // Filter out FTS/RTree shadow tables correctly
  const targetTables = filteredNames.filter((name) => !shadowTables.has(name));

  const validTableSet = new Set(targetTables);
  const canonicalNames = new Map<string, string>();
  for (const t of targetTables) {
    canonicalNames.set(t.toLowerCase(), t);
  }

  // Get foreign keys in a single batched query to avoid N+1
  try {
    const batchedFkResult = await adapter.executeReadQuery(
      `SELECT 
         m.name as tableName, 
         fk.id as fkId,
         fk.seq as fkSeq,
         fk."table" as toTable, 
         fk."from" as fromColumn, 
         fk."to" as toColumn, 
         fk.on_delete as onDelete, 
         fk.on_update as onUpdate
       FROM sqlite_master m
       JOIN pragma_foreign_key_list(m.name) fk
       WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'
       ORDER BY m.name, fk.id, fk.seq`
    );
    
    const groupedBatchedFks = new Map<string, ForeignKeyInfo>();
    for (const row of batchedFkResult.rows ?? []) {
      const tableName = rowString(row, "tableName");
      if (!validTableSet.has(tableName)) continue;
      
      const rawToTable = rowString(row, "toTable");
      const toTable = canonicalNames.get(rawToTable.toLowerCase()) || rawToTable;
      const fkId = Number(row["fkId"]) || 0;
      const key = `${tableName}:${fkId}`;
      
      if (!groupedBatchedFks.has(key)) {
        groupedBatchedFks.set(key, {
          fromTable: tableName,
          toTable: toTable,
          fromColumn: rowString(row, "fromColumn"),
          toColumn: rowStringOrNull(row, "toColumn") || null,
          onDelete: rowString(row, "onDelete") || "NO ACTION",
          onUpdate: rowString(row, "onUpdate") || "NO ACTION",
        });
      } else {
        const existing = groupedBatchedFks.get(key);
          if (existing) {
            existing.fromColumn += `, ${rowString(row, "fromColumn")}`;
            const rowToCol = rowStringOrNull(row, "toColumn") || null;
            if (existing.toColumn && rowToCol) {
              existing.toColumn += `, ${rowToCol}`;
            } else if (!existing.toColumn && rowToCol) {
              existing.toColumn = rowToCol;
            }
          }
      }
    }

    for (const info of groupedBatchedFks.values()) {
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
  } catch {
    // Fallback for older SQLite versions that don't support table-valued functions
    // or if the JOIN query fails for any reason
    for (const tableName of targetTables) {
      try {
        const fkResult = await adapter.executeReadQuery(
          `PRAGMA foreign_key_list(${quoteSingleIdentifier(tableName)})`
        );
        
        const groupedFks = new Map<number, ForeignKeyInfo>();
        for (const row of fkResult.rows ?? []) {
          const fkId = Number(row["id"]) || 0;
          const rawToTable = rowString(row, "table");
          const toTable = canonicalNames.get(rawToTable.toLowerCase()) || rawToTable;
          
          if (!groupedFks.has(fkId)) {
            groupedFks.set(fkId, {
              fromTable: tableName,
              toTable: toTable,
              fromColumn: rowString(row, "from"),
              toColumn: rowStringOrNull(row, "to") || null,
              onDelete: rowString(row, "on_delete") || "NO ACTION",
              onUpdate: rowString(row, "on_update") || "NO ACTION",
            });
          } else {
            const existing = groupedFks.get(fkId);
            if (existing) {
              existing.fromColumn += `, ${rowString(row, "from")}`;
              const rowTo = rowStringOrNull(row, "to") || null;
              if (existing.toColumn && rowTo) {
                existing.toColumn += `, ${rowTo}`;
              } else if (!existing.toColumn && rowTo) {
                existing.toColumn = rowTo;
              }
            }
          }
        }
        
        for (const info of groupedFks.values()) {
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
      } catch {
        // Ignore errors for individual tables
      }
    }
  }

  
  const safeTables = targetTables.filter(t => !virtualTableNames.has(t));
  const virtualTables = targetTables.filter(t => virtualTableNames.has(t));

  for (const tableName of targetTables) {
    nodes.push({ table: tableName, rowCount: 0 });
  }

  return { nodes, edges, fkInfo, safeTables, virtualTables };
}

/**
 * Fetch row counts efficiently for a set of tables using batched UNION ALL queries.
 */
export async function fetchRowCounts(
  adapter: SqliteAdapter,
  targetTables: string[],
  safeTables?: string[],
  virtualTables?: string[]
): Promise<Map<string, number>> {
  const rowCounts = new Map<string, number>();
  if (targetTables.length === 0) return rowCounts;

  if (!safeTables || !virtualTables) {
    // If not provided, we just assume all are safe, but it's safer to check
    // Here we just use them as safeTables if not provided. In practice, they are provided.
    safeTables = safeTables ?? targetTables;
    virtualTables = virtualTables ?? [];
  }

  const BATCH_SIZE = 50;
  for (let i = 0; i < safeTables.length; i += BATCH_SIZE) {
    const batch = safeTables.slice(i, i + BATCH_SIZE);
    const queryParts = batch.map(
      (t) =>
        `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as count FROM ${quoteSingleIdentifier(t)}`
    );
    const query = queryParts.join(" UNION ALL ");
    try {
      const batchResult = await adapter.executeReadQuery(query);
      for (const row of batchResult.rows ?? []) {
        rowCounts.set(rowString(row, "tableName"), Number(row["count"]) || 0);
      }
    } catch {
      for (const t of batch) {
        try {
          const res = await adapter.executeReadQuery(
            `SELECT COUNT(*) as count FROM ${quoteSingleIdentifier(t)}`
          );
          rowCounts.set(t, Number(res.rows?.[0]?.["count"]) || 0);
        } catch {
          rowCounts.set(t, 0);
        }
      }
    }
  }

  const V_BATCH_SIZE = 10;
  for (let i = 0; i < virtualTables.length; i += V_BATCH_SIZE) {
    const vBatch = virtualTables.slice(i, i + V_BATCH_SIZE);
    const queryParts = vBatch.map(
      (t) =>
        `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as count FROM ${quoteSingleIdentifier(t)}`
    );
    try {
      const batchResult = await adapter.executeReadQuery(queryParts.join(" UNION ALL "));
      for (const row of batchResult.rows ?? []) {
        rowCounts.set(rowString(row, "tableName"), Number(row["count"]) || 0);
      }
    } catch {
      for (const t of vBatch) {
        try {
          const res = await adapter.executeReadQuery(
            `SELECT COUNT(*) as count FROM ${quoteSingleIdentifier(t)}`
          );
          rowCounts.set(t, Number(res.rows?.[0]?.["count"]) || 0);
        } catch {
          rowCounts.set(t, 0);
        }
      }
    }
  }

  return rowCounts;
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

    // Stack stores: { node, path, neighbors, neighborIndex }
    const stack: {
      node: string;
      path: string[];
      neighbors: string[];
      neighborIndex: number;
    }[] = [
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
      const current = stack[stack.length - 1];
      if (!current) {
        stack.pop();
        continue;
      }

      if (current.neighborIndex < current.neighbors.length) {
        const neighbor = current.neighbors[current.neighborIndex];
        current.neighborIndex++;
        if (neighbor === undefined) continue;

        if (inStack.has(neighbor)) {
          // Found a cycle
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
      } else {
        // Backtrack
        inStack.delete(current.node);
        stack.pop();
      }
    }
  }

  return cycles;
}
