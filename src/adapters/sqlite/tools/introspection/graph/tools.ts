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
import {
  type ErrorResponse,
  formatHandlerError,
} from "../../../../../utils/errors/index.js";
import {
  DependencyGraphOutputSchema,
  TopologicalSortOutputSchema,
  DependencyGraphSchema,
  DependencyGraphValidationSchema,
  DependencyGraphCodeModeValidationSchema,
  TopologicalSortSchema,
  TopologicalSortValidationSchema,
  TopologicalSortCodeModeValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import {
  type GraphNode,
  type GraphEdge,
  detectCycles,
  buildForeignKeyGraph,
  fetchRowCounts,
  resolveGraphTargetTable,
  mapStrictAliases,
} from "./helpers.js";

export { createCascadeSimulatorTool } from "./cascade-simulator.js";

interface DependencyGraphInput {
  table?: string | undefined;
  includeRowCounts?: boolean | undefined;
  nodesOnly?: boolean | undefined;
  excludeSystemTables?: boolean | undefined;
}

interface TopologicalSortInput {
  direction?: "create" | "drop" | undefined;
  excludeSystemTables?: boolean | undefined;
}

function parseDependencyGraphInput(
  params: unknown,
  context: RequestContext,
): DependencyGraphInput {
  // [INVARIANT] Gate Code Mode alias/container/boolean/tuple coercions behind
  // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
  const isCodeMode = context.isCodeMode === true;
  const rawParams = params === undefined ? {} : params;
  if (!isCodeMode) {
    return DependencyGraphValidationSchema.parse(params);
  }
  const mapped = isMappableIntrospectionContainer(rawParams)
    ? mapStrictAliases(rawParams, {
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
      })
    : rawParams;
  return DependencyGraphCodeModeValidationSchema.parse(mapped);
}

function collectConnectedTables(
  targetTable: string,
  edges: GraphEdge[],
): Set<string> {
  const undirected = new Map<string, string[]>();
  const addNeighbor = (a: string, b: string): void => {
    let list = undirected.get(a);
    if (list === undefined) {
      list = [];
      undirected.set(a, list);
    }
    list.push(b);
  };
  for (const e of edges) {
    addNeighbor(e.from, e.to);
    addNeighbor(e.to, e.from);
  }
  const connected = new Set<string>([targetTable]);
  const queue: string[] = [targetTable];
  for (const curr of queue) {
    for (const next of undirected.get(curr) ?? []) {
      if (!connected.has(next)) {
        connected.add(next);
        queue.push(next);
      }
    }
  }
  return connected;
}

function buildGraphStatsAndCycles(
  finalNodes: GraphNode[],
  finalEdges: GraphEdge[],
): {
  cycles: string[][];
  rootTables: string[];
  leafTables: string[];
} {
  const adjacency = new Map<string, string[]>();
  for (const node of finalNodes) adjacency.set(node.table, []);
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

  // Self-referencing edges (e.from === e.to) are ignored for root/leaf classification
  const interTableEdges = finalEdges.filter((e) => e.from !== e.to);
  const referencedTables = new Set(interTableEdges.map((e) => e.to));
  const referencingTables = new Set(interTableEdges.map((e) => e.from));
  const rootTables = finalNodes
    .filter(
      (n) => referencedTables.has(n.table) && !referencingTables.has(n.table),
    )
    .map((n) => n.table);
  const leafTables = finalNodes
    .filter(
      (n) => referencingTables.has(n.table) && !referencedTables.has(n.table),
    )
    .map((n) => n.table);

  return { cycles, rootTables, leafTables };
}

function resolveFilteredSubgraph(
  nodes: GraphNode[],
  edges: GraphEdge[],
  targetTable: string | undefined,
): { finalNodes: GraphNode[]; finalEdges: GraphEdge[] } {
  let finalNodes = [...nodes];
  const validTables = new Set(nodes.map((n) => n.table));
  for (const e of edges) {
    if (validTables.has(e.from) && !validTables.has(e.to)) {
      finalNodes.push({ table: e.to, rowCount: 0 });
      validTables.add(e.to);
    }
  }
  let finalEdges = edges.filter(
    (e) => validTables.has(e.from) && validTables.has(e.to),
  );
  if (targetTable !== undefined) {
    const connected = collectConnectedTables(targetTable, finalEdges);
    finalNodes = finalNodes.filter((n) => connected.has(n.table));
    finalEdges = finalEdges.filter(
      (e) => connected.has(e.from) && connected.has(e.to),
    );
  }
  return { finalNodes, finalEdges };
}

async function handleDependencyGraph(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const input = parseDependencyGraphInput(params, context);

    if (input.table !== undefined) {
      const resolved = await resolveGraphTargetTable(
        adapter,
        input.table,
        "Dependency graph",
      );
      if (!resolved.ok) return resolved.response;
      input.table = resolved.canonicalName;
    }

    const includeRowCounts = input.includeRowCounts !== false;
    const { nodes, edges, safeTables, virtualTables } =
      await buildForeignKeyGraph(adapter, {
        excludeSystemTables: input.excludeSystemTables,
      });

    const { finalNodes, finalEdges } = resolveFilteredSubgraph(
      nodes,
      edges,
      input.table,
    );

    if (input.table !== undefined && finalNodes.length === 0) {
      return {
        success: false,
        error: `Table '${input.table}' is excluded from results (likely because it is a system or shadow table). SQLite internal tables are always excluded. For SpatiaLite tables, pass excludeSystemTables: false to include them.`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      };
    }

    const rowCounts = includeRowCounts
      ? await fetchRowCounts(
          adapter,
          finalNodes.map((n) => n.table),
          safeTables,
          virtualTables,
        )
      : undefined;

    const { cycles, rootTables, leafTables } = buildGraphStatsAndCycles(
      finalNodes,
      finalEdges,
    );
    const nodesOnly = input.nodesOnly === true;

    return {
      success: true,
      nodes: finalNodes.map((n) => ({
        table: n.table,
        ...(includeRowCounts
          ? { rowCount: rowCounts?.get(n.table) ?? 0 }
          : {}),
      })),
      ...(!nodesOnly ? { edges: finalEdges } : {}),
      ...(cycles.length > 0 ? { circularDependencies: cycles } : {}),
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
}

function parseTopologicalSortInput(
  params: unknown,
  context: RequestContext,
): TopologicalSortInput {
  // [INVARIANT] Gate Code Mode alias/container/boolean/synonym coercions behind
  // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
  const isCodeMode = context.isCodeMode === true;
  const rawParams = params === undefined ? {} : params;
  if (!isCodeMode) {
    return TopologicalSortValidationSchema.parse(params);
  }
  const mapped = isMappableIntrospectionContainer(rawParams)
    ? mapStrictAliases(rawParams, {
        excludeSystem: "excludeSystemTables",
        exclude_system: "excludeSystemTables",
        exclude_system_tables: "excludeSystemTables",
        dir: "direction",
        order: "direction",
        sortOrder: "direction",
        sort_order: "direction",
        mode: "direction",
      })
    : rawParams;
  return TopologicalSortCodeModeValidationSchema.parse(mapped);
}

function pickCycleBreakNode(
  remainingNodes: Set<string>,
  inDegree: Map<string, number>,
  adjacency: Map<string, string[]>,
): string | null {
  let bestNode: string | null = null;
  let minDegree = Infinity;
  let bestHasDependents = false;

  for (const node of remainingNodes) {
    const deg = inDegree.get(node) ?? 0;
    if (deg <= 0) continue;
    const hasDependents = (adjacency.get(node) ?? []).some((n) =>
      remainingNodes.has(n),
    );
    const isBetter =
      (hasDependents && !bestHasDependents) ||
      (hasDependents === bestHasDependents &&
        (deg < minDegree ||
          (deg === minDegree && (bestNode === null || node < bestNode))));
    if (isBetter) {
      minDegree = deg;
      bestNode = node;
      bestHasDependents = hasDependents;
    }
  }
  return bestNode;
}

function runTopologicalKahnSort(
  nodes: GraphNode[],
  edges: GraphEdge[],
): {
  sorted: { table: string; level: number; dependencies: string[] }[];
  cycles: string[][];
} {
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  const deps = new Map<string, string[]>();

  for (const node of nodes) {
    adjacency.set(node.table, []);
    inDegree.set(node.table, 0);
    deps.set(node.table, []);
  }

  for (const edge of edges) {
    if (
      !adjacency.has(edge.to) ||
      !adjacency.has(edge.from) ||
      edge.from === edge.to
    ) {
      continue;
    }
    const fromDeps = deps.get(edge.from);
    if (fromDeps && !fromDeps.includes(edge.to)) {
      fromDeps.push(edge.to);
      adjacency.get(edge.to)?.push(edge.from);
      inDegree.set(edge.from, (inDegree.get(edge.from) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [table, degree] of inDegree) {
    if (degree === 0) queue.push(table);
  }

  const sorted: { table: string; level: number; dependencies: string[] }[] = [];
  let level = 0;
  const remainingNodes = new Set(nodes.map((n) => n.table));

  while (queue.length > 0 || remainingNodes.size > 0) {
    if (queue.length === 0) {
      const bestNode = pickCycleBreakNode(remainingNodes, inDegree, adjacency);
      if (!bestNode) break;
      inDegree.set(bestNode, 0);
      queue.push(bestNode);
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

  const cycles = detectCycles(
    deps,
    nodes.map((n) => n.table),
  );
  return { sorted, cycles };
}

async function handleTopologicalSort(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const input = parseTopologicalSortInput(params, context);
    const direction = input.direction ?? "create";
    const { nodes, edges } = await buildForeignKeyGraph(adapter, {
      excludeSystemTables: input.excludeSystemTables,
    });

    const { sorted, cycles } = runTopologicalKahnSort(nodes, edges);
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
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleDependencyGraph(adapter, params, context),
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
    handler: (params: unknown, context: RequestContext) =>
      handleTopologicalSort(adapter, params, context),
  };
}
