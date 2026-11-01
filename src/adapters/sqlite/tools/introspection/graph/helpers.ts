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
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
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
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' ORDER BY name`,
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
      if (sql && /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(stripSqlComments(sql))) {
        const v = rowString(row, "name");
        virtualTableNames.add(v);
        const moduleName = extractVirtualTableModule(sql).toLowerCase();
        if (moduleName.startsWith("fts")) {
          for (const s of ["_data", "_idx", "_content", "_docsize", "_config", "_segments", "_segdir", "_stat"]) {
            shadowTables.add(`${v}${s}`);
          }
        } else if (moduleName === "rtree" || moduleName === "rtree_i32") {
          for (const s of ["_node", "_parent", "_rowid"]) shadowTables.add(`${v}${s}`);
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

  const appendFkRow = (
    map: Map<string, ForeignKeyInfo>,
    key: string,
    fromTable: string,
    rawToTable: string,
    fromCol: string,
    toCol: string | null,
    onDelete: string,
    onUpdate: string,
  ): void => {
    const toTable = canonicalNames.get(rawToTable.toLowerCase()) || rawToTable;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        fromTable,
        toTable,
        fromColumn: fromCol,
        toColumn: toCol,
        onDelete: onDelete || "NO ACTION",
        onUpdate: onUpdate || "NO ACTION",
      });
    } else {
      existing.fromColumn += `, ${fromCol}`;
      if (existing.toColumn && toCol) existing.toColumn += `, ${toCol}`;
      else if (!existing.toColumn && toCol) existing.toColumn = toCol;
    }
  };

  const pushGroupedFks = (map: Map<string, ForeignKeyInfo>): void => {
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
  };

  // Get foreign keys in a single batched query to avoid N+1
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
        `${tableName}:${fkId}`,
        tableName,
        rowString(row, "toTable"),
        rowString(row, "fromColumn"),
        rowStringOrNull(row, "toColumn") || null,
        rowString(row, "onDelete"),
        rowString(row, "onUpdate"),
      );
    }
    pushGroupedFks(groupedBatchedFks);
  } catch {
    for (const tableName of targetTables) {
      try {
        const fkResult = await adapter.executeReadQuery(
          `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(tableName)})`,
        );
        const groupedFks = new Map<string, ForeignKeyInfo>();
        for (const row of fkResult.rows ?? []) {
          const fkId = Number(row["id"]) || 0;
          appendFkRow(
            groupedFks,
            String(fkId),
            tableName,
            rowString(row, "table"),
            rowString(row, "from"),
            rowStringOrNull(row, "to") || null,
            rowString(row, "on_delete"),
            rowString(row, "on_update"),
          );
        }
        pushGroupedFks(groupedFks);
      } catch {
        // Ignore errors for individual tables
      }
    }
  }

  const safeTables = targetTables.filter((t) => !virtualTableNames.has(t));
  const virtualTables = targetTables.filter((t) => virtualTableNames.has(t));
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

  const targetSet = new Set(targetTables);
  const filteredSafe = safeTables ? safeTables.filter((t) => targetSet.has(t)) : targetTables;
  const filteredVirtual = virtualTables ? virtualTables.filter((t) => targetSet.has(t)) : [];

  const countBatch = async (tables: string[], batchSize: number): Promise<void> => {
    for (let i = 0; i < tables.length; i += batchSize) {
      const batch = tables.slice(i, i + batchSize);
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
        for (const t of batch) {
          try {
            const res = await adapter.executeReadQuery(
              `SELECT COUNT(*) as count FROM "main".${quoteSingleIdentifier(t)}`,
            );
            rowCounts.set(t, Number(res.rows?.[0]?.["count"]) || 0);
          } catch {
            rowCounts.set(t, 0);
          }
        }
      }
    }
  };

  await countBatch(filteredSafe, 50);
  await countBatch(filteredVirtual, 10);

  const knownTables = new Set([...filteredSafe, ...filteredVirtual]);
  const extraTables = targetTables.filter((t) => !knownTables.has(t));
  if (extraTables.length > 0) await countBatch(extraTables, 1);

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

export function mapStrictAliases(
  params: unknown,
  aliasMap: Record<string, string>,
): unknown {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return params;
  const obj: Record<string, unknown> = { ...params };
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (alias in obj) {
      if (
        (obj[canonical] === undefined ||
          obj[canonical] === null ||
          (typeof obj[canonical] === "string" && obj[canonical].trim() === "")) &&
        obj[alias] !== null &&
        obj[alias] !== undefined
      ) {
        obj[canonical] = obj[alias];
      }
      Reflect.deleteProperty(obj, alias);
    }
  }
  const includeKeys = [
    "includeSystemTables",
    "includeSystem",
    "include_system_tables",
    "include_system",
  ];
  let rawInclude: unknown;
  for (const k of includeKeys) {
    if (k in obj) {
      if (rawInclude === undefined) rawInclude = obj[k];
      Reflect.deleteProperty(obj, k);
    }
  }
  if (
    (obj["excludeSystemTables"] === undefined || obj["excludeSystemTables"] === null) &&
    rawInclude !== undefined &&
    rawInclude !== null
  ) {
    if (typeof rawInclude === "boolean") {
      obj["excludeSystemTables"] = !rawInclude;
    } else if (typeof rawInclude === "number" && (rawInclude === 1 || rawInclude === 0)) {
      obj["excludeSystemTables"] = rawInclude === 0;
    } else if (typeof rawInclude === "bigint" && (rawInclude === 1n || rawInclude === 0n)) {
      obj["excludeSystemTables"] = rawInclude === 0n;
    } else if (typeof rawInclude === "string") {
      const lower = rawInclude
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase();
      if (lower === "true" || lower === "1") obj["excludeSystemTables"] = false;
      else if (lower === "false" || lower === "0") obj["excludeSystemTables"] = true;
      else obj["excludeSystemTables"] = rawInclude;
    } else {
      obj["excludeSystemTables"] = rawInclude;
    }
  }
  const preservesSchema = Object.values(aliasMap).includes("schema");
  if (!preservesSchema) {
    const schemaKeys = ["schema", "database", "db", "alias"];
    let rawSchema: unknown;
    for (const k of schemaKeys) {
      if (k in obj) {
        if (rawSchema === undefined) rawSchema = obj[k];
        Reflect.deleteProperty(obj, k);
      }
    }
    if (typeof rawSchema === "string") {
      const cleanSchema = rawSchema
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      if (cleanSchema !== "" && cleanSchema.toLowerCase() !== "main") {
        if (typeof obj["table"] === "string" && obj["table"].trim() !== "") {
          const cleanTable = unquoteIdentifier(obj["table"].trim()).trim();
          if (
            cleanTable.toLowerCase() === "main" &&
            cleanSchema.toLowerCase() !== "temp"
          ) {
            obj["table"] = rawSchema.trim();
          } else if (
            !obj["table"]
              .trim()
              .toLowerCase()
              .startsWith(`${cleanSchema.toLowerCase()}.`)
          ) {
            obj["table"] = `${cleanSchema}.${obj["table"].trim()}`;
          }
        }
      }
    }
  }
  return obj;
}

export type TargetTableResolution =
  | { ok: true; canonicalName: string }
  | { ok: false; response: Record<string, unknown> };

/**
 * Validate and resolve a target table name for graph tools (`dependency_graph` and `cascade_simulator`).
 */
export async function resolveGraphTargetTable(
  adapter: SqliteAdapter,
  rawTable: string,
  toolLabel: "Dependency graph" | "Cascade simulation" | "Constraint analysis",
): Promise<TargetTableResolution> {
  const trimmed = rawTable.trim();
  const rawUnquoted = unquoteIdentifier(trimmed);
  const parsed = parseTableReference(trimmed);
  const hasEmptySchemaPrefix =
    parsed.schema?.trim() === "" && !trimmed.startsWith(".");

  if (
    trimmed.includes("\x00") ||
    rawUnquoted.trim() === "" ||
    rawUnquoted.length > 255 ||
    /^\.+$/.test(rawUnquoted.trim()) ||
    parsed.table.trim() === "" ||
    /^\.+$/.test(parsed.table.trim()) ||
    hasEmptySchemaPrefix
  ) {
    const truncated = trimmed.length > 50 ? `${trimmed.substring(0, 50)}...` : trimmed;
    return {
      ok: false,
      response: { success: false, error: `Invalid table name '${truncated}'`, code: "VALIDATION_ERROR", category: "validation", recoverable: false },
    };
  }

  const catalogTables = new Set(["sqlite_master", "sqlite_schema", "sqlite_temp_master", "sqlite_temp_schema"]);
  if (
    catalogTables.has(rawUnquoted.toLowerCase()) ||
    (parsed.schema !== undefined && ["main", "temp"].includes(parsed.schema.toLowerCase()) && catalogTables.has(parsed.table.toLowerCase()))
  ) {
    return {
      ok: false,
      response: {
        success: false,
        error: `Table '${trimmed}' is excluded from results (internal SQLite catalog table). SQLite internal tables are always excluded.`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      },
    };
  }

  const entitySql =
    "SELECT name, type FROM sqlite_master WHERE name=? COLLATE NOCASE ORDER BY CASE WHEN type='table' THEN 0 ELSE 1 END, CASE WHEN name=? THEN 0 ELSE 1 END";

  let entityCheck = await adapter.executeReadQuery(entitySql, [rawUnquoted, rawUnquoted]);
  if ((entityCheck.rows?.length ?? 0) === 0 && parsed.schema?.toLowerCase() === "main") {
    entityCheck = await adapter.executeReadQuery(entitySql, [parsed.table, parsed.table]);
  }
  if ((entityCheck.rows?.length ?? 0) === 0 && parsed.schema === undefined && rawUnquoted.includes(".")) {
    const innerParsed = parseTableReference(rawUnquoted);
    if (innerParsed.schema?.toLowerCase() === "main" && innerParsed.table.trim() !== "") {
      entityCheck = await adapter.executeReadQuery(entitySql, [innerParsed.table, innerParsed.table]);
    }
  }
  if ((entityCheck.rows?.length ?? 0) === 0) {
    const tableNameStr = trimmed.length > 100 ? `${trimmed.substring(0, 97)}...` : trimmed;
    return {
      ok: false,
      response: {
        success: false,
        error: `Table '${tableNameStr}' does not exist`,
        code: "TABLE_NOT_FOUND",
        category: "resource",
        suggestion: "Table not found. Run sqlite_list_tables to see available tables.",
        recoverable: false,
      },
    };
  }
  const firstRow = entityCheck.rows?.[0];
  if (!firstRow) {
    return {
      ok: false,
      response: { success: false, error: "Unexpected missing row from entity check", code: "INTERNAL_ERROR", category: "internal", recoverable: false },
    };
  }

  const entityType = rowString(firstRow, "type");
  if (entityType !== "table") {
    return {
      ok: false,
      response: {
        success: false,
        error: `Entity '${trimmed}' is a ${entityType}. ${toolLabel} only supports tables.`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      },
    };
  }

  return { ok: true, canonicalName: rowString(firstRow, "name") };
}
