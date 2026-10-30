import {
  detectCycles,
  buildForeignKeyGraph,
  fetchRowCounts,
  resolveGraphTargetTable,
  mapStrictAliases,
} from "./helpers.js";
import type { ForeignKeyInfo } from "./helpers.js";
/**
 * Graph Tool Creators
 *
 * Dependency graph, topological sort, and cascade simulation tools.
 * All tools are read-only — they only query PRAGMAs.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  DependencyGraphOutputSchema,
  TopologicalSortOutputSchema,
  CascadeSimulatorOutputSchema,
  DependencyGraphSchema,
  TopologicalSortSchema,
  CascadeSimulatorSchema,
} from "../../../schemas/introspection.js";

// =============================================================================
// Tool Creators
// =============================================================================

export function createDependencyGraphTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_dependency_graph",
    description:
      "Build a foreign key dependency graph showing relationships between all tables. Returns nodes (tables), edges (FK references), circular dependency detection, and root/leaf table identification.",
    group: "introspection",
    inputSchema: DependencyGraphSchema,
    outputSchema: DependencyGraphOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Dependency Graph"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = DependencyGraphSchema.parse(
          mapStrictAliases(params, {
            tableName: "table",
            table_name: "table",
            tbl: "table",
            targetTable: "table",
            target_table: "table",
            sourceTable: "table",
            source_table: "table",
            name: "table",
            target: "table",
            excludeSystem: "excludeSystemTables",
            exclude_system: "excludeSystemTables",
            exclude_system_tables: "excludeSystemTables",
            includeRows: "includeRowCounts",
            include_rows: "includeRowCounts",
            include_row_counts: "includeRowCounts",
            rowCounts: "includeRowCounts",
            row_counts: "includeRowCounts",
            nodes_only: "nodesOnly",
            onlyNodes: "nodesOnly",
            only_nodes: "nodesOnly",
          }),
        );

        if (input.table) {
          const resolved = await resolveGraphTargetTable(adapter, input.table, "Dependency graph");
          if (!resolved.ok) return resolved.response;
          input.table = resolved.canonicalName;
        }

        const includeRowCounts = input.includeRowCounts !== false;
        const { nodes, edges, safeTables, virtualTables } = await buildForeignKeyGraph(adapter, {
          excludeSystemTables: input.excludeSystemTables,
        });

        let finalNodes = [...nodes];
        const validTables = new Set(nodes.map((n) => n.table));
        for (const e of edges) {
          if (validTables.has(e.from) && !validTables.has(e.to)) {
            finalNodes.push({ table: e.to, rowCount: 0 });
            validTables.add(e.to);
          }
        }

        let finalEdges = edges.filter((e) => validTables.has(e.from) && validTables.has(e.to));

        if (input.table) {
          const connected = new Set<string>([input.table]);
          let added = true;
          while (added) {
            added = false;
            for (const e of finalEdges) {
              if (connected.has(e.from) && !connected.has(e.to)) {
                connected.add(e.to);
                added = true;
              } else if (connected.has(e.to) && !connected.has(e.from)) {
                connected.add(e.from);
                added = true;
              }
            }
          }
          finalNodes = finalNodes.filter((n) => connected.has(n.table));
          finalEdges = finalEdges.filter((e) => connected.has(e.from) && connected.has(e.to));

          if (finalNodes.length === 0) {
            return {
              success: false,
              error: `Table '${input.table}' is excluded from results (likely because it is a system table). SQLite internal tables are always excluded. For SpatiaLite tables, pass excludeSystemTables: false to include them.`,
              code: "VALIDATION_ERROR",
              category: "validation",
              recoverable: false,
            };
          }
        }

        // Fetch row counts efficiently ONLY for the filtered final nodes
        let rowCounts: Map<string, number> | undefined;
        if (includeRowCounts) {
          rowCounts = await fetchRowCounts(adapter, finalNodes.map((n) => n.table), safeTables, virtualTables);
        }

        // Build adjacency for cycle detection
        const adjacency = new Map<string, string[]>();
        for (const node of finalNodes) adjacency.set(node.table, []);
        for (const edge of finalEdges) {
          const neighbors = adjacency.get(edge.from);
          if (neighbors && !neighbors.includes(edge.to)) neighbors.push(edge.to);
        }

        const cycles = detectCycles(adjacency, finalNodes.map((n) => n.table));

        // Self-referencing edges (e.from === e.to) are ignored for root/leaf classification
        const interTableEdges = finalEdges.filter((e) => e.from !== e.to);
        const referencedTables = new Set(interTableEdges.map((e) => e.to));
        const referencingTables = new Set(interTableEdges.map((e) => e.from));
        const rootTables = finalNodes
          .filter((n) => referencedTables.has(n.table) && !referencingTables.has(n.table))
          .map((n) => n.table);
        const leafTables = finalNodes
          .filter((n) => referencingTables.has(n.table) && !referencedTables.has(n.table))
          .map((n) => n.table);

        const nodesOnly = input.nodesOnly === true;
        return {
          success: true,
          nodes: finalNodes.map((n) => ({
            table: n.table,
            ...(includeRowCounts ? { rowCount: rowCounts?.get(n.table) ?? 0 } : {}),
          })),
          ...(!nodesOnly ? { edges: finalEdges } : {}),
          circularDependencies: cycles.length > 0 ? cycles : undefined,
          stats: {
            totalTables: finalNodes.length,
            totalRelationships: finalEdges.length,
            rootTables,
            leafTables,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createTopologicalSortTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_topological_sort",
    description:
      "Generate a safe DDL execution order for tables based on foreign key dependencies. 'create' direction lists parent tables first; 'drop' direction lists child tables first.",
    group: "introspection",
    inputSchema: TopologicalSortSchema,
    outputSchema: TopologicalSortOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Topological Sort"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TopologicalSortSchema.parse(
          mapStrictAliases(params, {
            excludeSystem: "excludeSystemTables",
            exclude_system: "excludeSystemTables",
            exclude_system_tables: "excludeSystemTables",
            dir: "direction",
            order: "direction",
            sortOrder: "direction",
            sort_order: "direction",
            mode: "direction",
          }),
        );
        const direction = input.direction ?? "create";
        const { nodes, edges } = await buildForeignKeyGraph(adapter, {
          excludeSystemTables: input.excludeSystemTables,
        });

        // Build adjacency + in-degree for Kahn's algorithm
        const adjacency = new Map<string, string[]>();
        const inDegree = new Map<string, number>();
        const deps = new Map<string, string[]>();

        for (const node of nodes) {
          adjacency.set(node.table, []);
          inDegree.set(node.table, 0);
          deps.set(node.table, []);
        }

        for (const edge of edges) {
          if (!adjacency.has(edge.to) || !adjacency.has(edge.from) || edge.from === edge.to) continue;
          const fromDeps = deps.get(edge.from);
          if (fromDeps && !fromDeps.includes(edge.to)) {
            fromDeps.push(edge.to);
            adjacency.get(edge.to)?.push(edge.from);
            inDegree.set(edge.from, (inDegree.get(edge.from) ?? 0) + 1);
          }
        }

        // Kahn's algorithm
        const queue: string[] = [];
        for (const [table, degree] of inDegree) {
          if (degree === 0) queue.push(table);
        }

        const sorted: { table: string; level: number; dependencies: string[] }[] = [];
        let level = 0;
        const remainingNodes = new Set(nodes.map((n) => n.table));

        while (queue.length > 0 || remainingNodes.size > 0) {
          if (queue.length === 0) {
            let bestNode: string | null = null;
            let minDegree = Infinity;
            let bestHasDependents = false;
            for (const node of remainingNodes) {
              const deg = inDegree.get(node) ?? 0;
              if (deg > 0) {
                const hasDependents = (adjacency.get(node) ?? []).some((n) => remainingNodes.has(n));
                const isBetter =
                  (hasDependents && !bestHasDependents) ||
                  (hasDependents === bestHasDependents &&
                    (deg < minDegree || (deg === minDegree && (bestNode === null || node < bestNode))));
                if (isBetter) {
                  minDegree = deg;
                  bestNode = node;
                  bestHasDependents = hasDependents;
                }
              }
            }
            if (bestNode) {
              inDegree.set(bestNode, 0);
              queue.push(bestNode);
            } else {
              break;
            }
          }

          const nextQueue: string[] = [];
          for (const table of queue) {
            remainingNodes.delete(table);
            sorted.push({ table, level, dependencies: deps.get(table) ?? [] });
            for (const neighbor of adjacency.get(table) ?? []) {
              const newDegree = (inDegree.get(neighbor) ?? 1) - 1;
              inDegree.set(neighbor, newDegree);
              if (newDegree === 0) nextQueue.push(neighbor);
            }
          }
          queue.length = 0;
          queue.push(...nextQueue);
          level++;
        }

        const cycles = detectCycles(deps, nodes.map((n) => n.table));
        const hasCycles = cycles.length > 0;
        const result = direction === "drop" ? [...sorted].reverse() : sorted;

        return {
          success: true,
          order: result,
          direction,
          hasCycles,
          ...(hasCycles ? { cycles } : {}),
          ...(hasCycles
            ? { hint: "Circular dependencies detected. Manual intervention may be required for safe DDL ordering." }
            : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createCascadeSimulatorTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_cascade_simulator",
    description:
      "Simulate the impact of a DELETE, DROP, or TRUNCATE on a table. Shows which tables would be affected through cascading foreign key actions, with severity scoring.",
    group: "introspection",
    inputSchema: CascadeSimulatorSchema,
    outputSchema: CascadeSimulatorOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Cascade Simulator"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = CascadeSimulatorSchema.parse(
          mapStrictAliases(params, {
            tableName: "table",
            table_name: "table",
            tbl: "table",
            targetTable: "table",
            target_table: "table",
            sourceTable: "table",
            source_table: "table",
            name: "table",
            target: "table",
            op: "operation",
            action: "operation",
            type: "operation",
            mode: "operation",
            excludeSystem: "excludeSystemTables",
            exclude_system: "excludeSystemTables",
            exclude_system_tables: "excludeSystemTables",
            includeRows: "includeEstimatedRows",
            include_rows: "includeEstimatedRows",
            includeRowCounts: "includeEstimatedRows",
            include_row_counts: "includeEstimatedRows",
            include_estimated_rows: "includeEstimatedRows",
            estimatedRows: "includeEstimatedRows",
            estimated_rows: "includeEstimatedRows",
          }),
        );
        const operation = input.operation ?? "DELETE";
        const resolved = await resolveGraphTargetTable(adapter, input.table, "Cascade simulation");
        if (!resolved.ok) return resolved.response;
        input.table = resolved.canonicalName;

        const { nodes, fkInfo, safeTables, virtualTables } = await buildForeignKeyGraph(adapter, {
          excludeSystemTables: input.excludeSystemTables,
        });

        const validTables = new Set(nodes.map((n) => n.table));
        if (!validTables.has(input.table)) {
          return {
            success: false,
            error: `Table '${input.table}' is excluded from results (likely because it is a system or shadow table). SQLite internal tables are always excluded. For SpatiaLite tables, pass excludeSystemTables: false to include them.`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        // Build reverse adjacency: for each table, find what references it
        const reverseAdj = new Map<string, ForeignKeyInfo[]>();
        for (const fk of fkInfo) {
          if (!reverseAdj.has(fk.toTable)) reverseAdj.set(fk.toTable, []);
          reverseAdj.get(fk.toTable)?.push(fk);
        }

        // BFS to walk cascading effects
        interface AffectedEntry {
          table: string;
          action: string;
          estimatedRows?: number | undefined;
          path: string[];
          depth: number;
        }

        const affected: AffectedEntry[] = [];
        const visited = new Set<string>();
        const queue: { table: string; path: string[]; depth: number }[] = [
          { table: input.table, path: [input.table], depth: 0 },
        ];

        let cascadeActions = 0;
        let blockingActions = 0;
        let setNullActions = 0;
        let maxDepth = 0;

        while (queue.length > 0) {
          const current = queue.shift();
          if (!current) break;
          const referencing = reverseAdj.get(current.table) ?? [];

          for (const fk of referencing) {
            // A self-referencing FK never blocks dropping its own table
            if (operation === "DROP" && fk.fromTable === current.table) continue;
            const fkId = JSON.stringify([fk.fromTable, fk.fromColumn, fk.toTable, fk.toColumn, fk.onDelete, fk.onUpdate]);
            if (visited.has(fkId)) continue;
            visited.add(fkId);

            const depth = current.depth + 1;
            maxDepth = Math.max(maxDepth, depth);

            let action: string;
            const onAction = operation === "UPDATE" ? fk.onUpdate : fk.onDelete;
            if (operation === "DROP") {
              action = "BLOCKED (Schema dependency)";
              blockingActions++;
            } else {
              switch (onAction.toUpperCase()) {
                case "CASCADE":
                  action = `CASCADE ${operation}`;
                  cascadeActions++;
                  break;
                case "SET NULL":
                  action = "SET NULL";
                  setNullActions++;
                  break;
                case "SET DEFAULT":
                  action = "SET DEFAULT";
                  setNullActions++;
                  break;
                case "RESTRICT":
                case "NO ACTION":
                  action = `BLOCKED (${onAction})`;
                  blockingActions++;
                  break;
                default:
                  action = onAction;
              }
            }

            const entry: AffectedEntry = {
              table: fk.fromTable,
              action,
              path: [...current.path, fk.fromTable],
              depth,
            };
            affected.push(entry);

            // Continue BFS for CASCADE actions
            if (action.startsWith("CASCADE")) {
              queue.push({
                table: fk.fromTable,
                path: entry.path,
                depth,
              });
            }
          }
        }

        const includeEstimatedRows = input.includeEstimatedRows !== false;
        let rowCounts: Map<string, number> | undefined;
        if (includeEstimatedRows) {
          const affectedTableNames = Array.from(new Set(affected.map((a) => a.table)));
          rowCounts = await fetchRowCounts(adapter, affectedTableNames, safeTables, virtualTables);
        }

        for (const entry of affected) {
          if (includeEstimatedRows) {
            entry.estimatedRows = rowCounts?.get(entry.table) ?? 0;
          }
        }

        // Calculate severity
        let severity: "low" | "medium" | "high" | "critical";
        if (affected.length === 0) {
          severity = "low";
        } else if (cascadeActions === 0 && blockingActions > 0) {
          severity = "medium";
        } else if (cascadeActions > 0 && maxDepth <= 2) {
          severity = "high";
        } else if (cascadeActions > 0 && maxDepth > 2) {
          severity = "critical";
        } else {
          severity = "medium";
        }

        return {
          success: true,
          sourceTable: input.table,
          operation,
          affectedTables: input.compact
            ? affected.map(({ path: _path, ...rest }) => rest)
            : affected,
          severity,
          stats: {
            totalTablesAffected: new Set(affected.map((a) => a.table)).size,
            cascadeActions,
            blockingActions,
            setNullActions,
            maxDepth,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
