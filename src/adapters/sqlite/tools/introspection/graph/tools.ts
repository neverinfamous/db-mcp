import { detectCycles, buildForeignKeyGraph, fetchRowCounts } from "./helpers.js";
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
import { rowString } from "../../../../../utils/row-accessors.js";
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
        const input = DependencyGraphSchema.parse(params);

        if (input.table) {
          const { parseTableReference, unquoteIdentifier } = await import("../../../../../utils/identifiers.js");
          const rawUnquoted = unquoteIdentifier(input.table.trim());
          let entityCheck = await adapter.executeReadQuery(
            `SELECT name, type FROM sqlite_master WHERE name=? COLLATE NOCASE`,
            [rawUnquoted],
          );
          if ((entityCheck.rows?.length ?? 0) === 0) {
            const parsed = parseTableReference(input.table.trim());
            if (!parsed.schema || parsed.schema.toLowerCase() === "main") {
              entityCheck = await adapter.executeReadQuery(
                `SELECT name, type FROM sqlite_master WHERE name=? COLLATE NOCASE`,
                [parsed.table],
              );
            }
          }
          if ((entityCheck.rows?.length ?? 0) === 0) {
            const tableNameStr = input.table.length > 100 ? input.table.substring(0, 97) + "..." : input.table;
            return {
              success: false,
              error: `Table '${tableNameStr}' does not exist`,
              code: "TABLE_NOT_FOUND",
              category: "resource",
              suggestion:
                "Table not found. Run sqlite_list_tables to see available tables.",
              recoverable: false,
            };
          }
          const firstRow = entityCheck.rows?.[0];
          if (!firstRow) {
            return {
              success: false,
              error: "Unexpected missing row from entity check",
              code: "INTERNAL_ERROR",
              category: "internal",
              recoverable: false,
            };
          }
          const entityType = rowString(firstRow, "type");
          if (entityType !== "table") {
            return {
              success: false,
              error: `Entity '${input.table}' is a ${entityType}. Dependency graph only supports tables.`,
              code: "VALIDATION_ERROR",
              category: "validation",
              recoverable: false,
            };
          }
          const canonicalName = rowString(firstRow, "name");
          input.table = canonicalName;
        }

        const includeRowCounts = input.includeRowCounts !== false;
        const { nodes, edges, safeTables, virtualTables } = await buildForeignKeyGraph(adapter, {
          excludeSystemTables: input.excludeSystemTables,
        });

        let finalNodes = [...nodes];
        const validTables = new Set(nodes.map(n => n.table));
        
        for (const e of edges) {
          if (validTables.has(e.from) && !validTables.has(e.to)) {
            finalNodes.push({ table: e.to, rowCount: 0 });
            validTables.add(e.to);
          }
        }

        let finalEdges = edges.filter(e => validTables.has(e.from) && validTables.has(e.to));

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
          finalEdges = finalEdges.filter(
            (e) => connected.has(e.from) && connected.has(e.to),
          );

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
          rowCounts = await fetchRowCounts(adapter, finalNodes.map(n => n.table), safeTables, virtualTables);
        }

        // Build adjacency for cycle detection
        const adjacency = new Map<string, string[]>();
        for (const node of finalNodes) {
          adjacency.set(node.table, []);
        }
        for (const edge of finalEdges) {
          const neighbors = adjacency.get(edge.from);
          if (neighbors && !neighbors.includes(edge.to)) {
            neighbors.push(edge.to);
          }
        }

        const cycles = detectCycles(
          adjacency,
          finalNodes.map((n) => n.table),
        );

        // Identify root tables (referenced by other tables but don't reference other tables)
        // and leaf tables (reference other tables but aren't referenced by other tables).
        // Self-referencing edges (e.from === e.to) are ignored for root/leaf classification
        // so hierarchical root/leaf tables are still recognized, while isolated tables
        // (no inter-table FK relationships) are excluded from both sets.
        const interTableEdges = finalEdges.filter((e) => e.from !== e.to);
        const referencedTables = new Set(interTableEdges.map((e) => e.to));
        const referencingTables = new Set(interTableEdges.map((e) => e.from));
        const rootTables = finalNodes
          .filter(
            (n) =>
              referencedTables.has(n.table) && !referencingTables.has(n.table),
          )
          .map((n) => n.table);
        const leafTables = finalNodes
          .filter(
            (n) =>
              referencingTables.has(n.table) && !referencedTables.has(n.table),
          )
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
        const input = TopologicalSortSchema.parse(params);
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
          if (!adjacency.has(edge.to)) continue; // ignore edges to excluded/missing nodes
          if (!adjacency.has(edge.from)) continue; // ignore edges from excluded/missing nodes
          if (edge.from === edge.to) continue; // Self-referencing FKs do not affect topological ordering

          // from depends on to: from -> to is a dependency (deduplicate parallel FKs between same tables)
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

        const sorted: {
          table: string;
          level: number;
          dependencies: string[];
        }[] = [];
        let level = 0;

        // Extract nodes map for fast lookup
        const remainingNodes = new Set(nodes.map(n => n.table));

        while (queue.length > 0 || remainingNodes.size > 0) {
          if (queue.length === 0) {
            // Cycle detected. To proceed and still topologically sort any non-cyclic
            // downstream nodes, we artificially break the cycle by picking a node
            // with the minimum non-zero in-degree that has remaining dependents.
            let bestNode: string | null = null;
            let minDegree = Infinity;
            let bestHasDependents = false;
            for (const node of remainingNodes) {
              const deg = inDegree.get(node) ?? 0;
              if (deg > 0) {
                const hasDependents = (adjacency.get(node) ?? []).some((n) =>
                  remainingNodes.has(n),
                );
                const isBetter =
                  (hasDependents && !bestHasDependents) ||
                  (hasDependents === bestHasDependents &&
                    (deg < minDegree ||
                      (deg === minDegree &&
                        (bestNode === null || node < bestNode))));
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
              break; // Failsafe
            }
          }

          const nextQueue: string[] = [];
          for (const table of queue) {
            remainingNodes.delete(table);
            sorted.push({
              table,
              level,
              dependencies: deps.get(table) ?? [],
            });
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

        const cycles = detectCycles(
          deps,
          nodes.map((n) => n.table),
        );
        const hasCycles = cycles.length > 0;

        const result = direction === "drop" ? [...sorted].reverse() : sorted;

        return {
          success: true,
          order: result,
          direction,
          hasCycles,
          ...(hasCycles ? { cycles } : {}),
          ...(hasCycles
            ? {
                hint: "Circular dependencies detected. Manual intervention may be required for safe DDL ordering.",
              }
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
        const input = CascadeSimulatorSchema.parse(params);
        const operation = input.operation ?? "DELETE";
        // Verify table exists
        const { parseTableReference, unquoteIdentifier } = await import("../../../../../utils/identifiers.js");
        const rawUnquoted = unquoteIdentifier(input.table.trim());
        let entityCheck = await adapter.executeReadQuery(
          `SELECT name, type FROM sqlite_master WHERE name=? COLLATE NOCASE`,
          [rawUnquoted],
        );
        if ((entityCheck.rows?.length ?? 0) === 0) {
          const parsed = parseTableReference(input.table.trim());
          if (!parsed.schema || parsed.schema.toLowerCase() === "main") {
            entityCheck = await adapter.executeReadQuery(
              `SELECT name, type FROM sqlite_master WHERE name=? COLLATE NOCASE`,
              [parsed.table],
            );
          }
        }
        if ((entityCheck.rows?.length ?? 0) === 0) {
          const tableNameStr = input.table.length > 100 ? input.table.substring(0, 97) + "..." : input.table;
          return {
            success: false,
            error: `Table '${tableNameStr}' does not exist`,
            code: "TABLE_NOT_FOUND",
            category: "resource",
            suggestion:
              "Table not found. Run sqlite_list_tables to see available tables.",
            recoverable: false,
          };
        }
        const firstRow = entityCheck.rows?.[0];
        if (!firstRow) {
          return {
            success: false,
            error: "Unexpected missing row from entity check",
            code: "INTERNAL_ERROR",
            category: "internal",
            recoverable: false,
          };
        }
        
        const entityType = rowString(firstRow, "type");
        if (entityType !== "table") {
          return {
            success: false,
            error: `Entity '${input.table}' is a ${entityType}. Cascade simulation only supports tables.`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }
        const canonicalName = rowString(firstRow, "name");
        input.table = canonicalName;

        const { fkInfo, safeTables, virtualTables } = await buildForeignKeyGraph(adapter, {
          excludeSystemTables: input.excludeSystemTables,
        });

        // Build reverse adjacency: for each table, find what references it
        const reverseAdj = new Map<string, ForeignKeyInfo[]>();
        for (const fk of fkInfo) {
          if (!reverseAdj.has(fk.toTable)) {
            reverseAdj.set(fk.toTable, []);
          }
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
