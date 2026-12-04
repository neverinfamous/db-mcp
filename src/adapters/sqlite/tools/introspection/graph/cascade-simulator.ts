/**
 * Cascade Simulator Tool
 *
 * Simulate the impact of a DELETE, DROP, or TRUNCATE on a table via foreign key cascades.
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
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowNumber, rowString } from "../../../../../utils/row-accessors.js";
import {
  CascadeSimulatorCodeModeValidationSchema,
  CascadeSimulatorOutputSchema,
  CascadeSimulatorSchema,
  CascadeSimulatorValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import {
  buildForeignKeyGraph,
  fetchRowCounts,
  resolveGraphTargetTable,
  mapStrictAliases,
  type ForeignKeyInfo,
} from "./helpers.js";

type CascadeOperation = "DELETE" | "DROP" | "UPDATE" | "TRUNCATE";

interface CascadeSimulatorInput {
  table: string;
  operation?: CascadeOperation | undefined;
  compact?: boolean | undefined;
  excludeSystemTables?: boolean | undefined;
  includeEstimatedRows?: boolean | undefined;
}

interface AffectedEntry {
  table: string;
  action: string;
  estimatedRows?: number | undefined;
  path: string[];
  depth: number;
}

interface CascadeQueueItem {
  table: string;
  path: string[];
  depth: number;
  updatedColumns?: Set<string> | undefined;
}

interface CascadeWalkContext {
  adapter: SqliteAdapter;
  operation: CascadeOperation;
  reverseAdj: Map<string, ForeignKeyInfo[]>;
  pkColsCache: Map<string, string[]>;
  visited: Set<string>;
  queue: CascadeQueueItem[];
  affected: AffectedEntry[];
  cascadeActions: number;
  blockingActions: number;
  setNullActions: number;
  maxDepth: number;
}

function parseCascadeSimulatorInput(
  params: unknown,
  context: RequestContext,
): CascadeSimulatorInput {
  // [INVARIANT] Gate Code Mode alias/container/boolean/tuple coercions behind
  // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
  const isCodeMode = context.isCodeMode === true;
  const rawParams = params === undefined ? {} : params;
  if (!isCodeMode) {
    return CascadeSimulatorValidationSchema.parse(params);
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
      })
    : rawParams;
  return CascadeSimulatorCodeModeValidationSchema.parse(mapped);
}

async function getPrimaryKeyColumns(
  adapter: SqliteAdapter,
  pkColsCache: Map<string, string[]>,
  tableName: string,
): Promise<string[]> {
  const cached = pkColsCache.get(tableName);
  if (cached !== undefined) return cached;
  try {
    const info = await adapter.executeReadQuery(
      `PRAGMA main.table_info(${quoteSingleIdentifier(tableName)})`,
    );
    const pks = (info.rows ?? [])
      .filter((r) => rowNumber(r, "pk") > 0)
      .map((r) => rowString(r, "name").toLowerCase());
    pkColsCache.set(tableName, pks);
    return pks;
  } catch {
    pkColsCache.set(tableName, []);
    return [];
  }
}

async function doesUpdateCascadeOverlap(
  ctx: CascadeWalkContext,
  current: CascadeQueueItem,
  fk: ForeignKeyInfo,
): Promise<boolean> {
  if (ctx.operation !== "UPDATE" || current.updatedColumns === undefined) {
    return true;
  }
  const rawTargets = fk.toColumns ?? [fk.toColumn];
  const needsPk = rawTargets.some((col) => col === null);
  const pkCols = needsPk
    ? await getPrimaryKeyColumns(ctx.adapter, ctx.pkColsCache, current.table)
    : [];
  const targetCols = rawTargets.flatMap((col) =>
    col !== null ? [col.toLowerCase()] : pkCols,
  );
  return targetCols.some((c) => current.updatedColumns?.has(c) === true);
}

function classifyCascadeAction(
  ctx: CascadeWalkContext,
  fk: ForeignKeyInfo,
): string {
  if (ctx.operation === "DROP") {
    ctx.blockingActions++;
    return "BLOCKED (Schema dependency)";
  }
  const onAction = ctx.operation === "UPDATE" ? fk.onUpdate : fk.onDelete;
  switch (onAction.toUpperCase()) {
    case "CASCADE":
      ctx.cascadeActions++;
      return `CASCADE ${ctx.operation}`;
    case "SET NULL":
      ctx.setNullActions++;
      return "SET NULL";
    case "SET DEFAULT":
      ctx.setNullActions++;
      return "SET DEFAULT";
    case "RESTRICT":
    case "NO ACTION":
      ctx.blockingActions++;
      return `BLOCKED (${onAction})`;
    default:
      return onAction;
  }
}

async function evaluateCascadeEdge(
  ctx: CascadeWalkContext,
  current: CascadeQueueItem,
  fk: ForeignKeyInfo,
): Promise<void> {
  // A self-referencing FK never blocks dropping its own table
  if (ctx.operation === "DROP" && fk.fromTable === current.table) return;

  // [INVARIANT]: On UPDATE cascades at depth >= 1, ON UPDATE CASCADE only mutates
  // fk.fromColumns on the child table, so downstream FKs referencing other columns
  // (such as the child table's separate primary key) do not fire.
  const overlaps = await doesUpdateCascadeOverlap(ctx, current, fk);
  if (!overlaps) return;

  const fkId = JSON.stringify([
    fk.fromTable,
    fk.fromColumn,
    fk.toTable,
    fk.toColumn,
    fk.onDelete,
    fk.onUpdate,
  ]);
  if (ctx.visited.has(fkId)) return;
  ctx.visited.add(fkId);

  const depth = current.depth + 1;
  ctx.maxDepth = Math.max(ctx.maxDepth, depth);
  const action = classifyCascadeAction(ctx, fk);

  const entry: AffectedEntry = {
    table: fk.fromTable,
    action,
    path: [...current.path, fk.fromTable],
    depth,
  };
  ctx.affected.push(entry);

  if (!action.startsWith("CASCADE")) return;

  const nextUpdatedColumns =
    ctx.operation === "UPDATE"
      ? new Set((fk.fromColumns ?? [fk.fromColumn]).map((c) => c.toLowerCase()))
      : undefined;
  ctx.queue.push({
    table: fk.fromTable,
    path: entry.path,
    depth,
    ...(nextUpdatedColumns !== undefined
      ? { updatedColumns: nextUpdatedColumns }
      : {}),
  });
}

async function runCascadeBfs(
  ctx: CascadeWalkContext,
  cursor = 0,
): Promise<void> {
  const current = ctx.queue[cursor];
  if (current === undefined) return;
  const referencing = ctx.reverseAdj.get(current.table) ?? [];
  await referencing.reduce<Promise<void>>(async (prev, fk) => {
    await prev;
    await evaluateCascadeEdge(ctx, current, fk);
  }, Promise.resolve());
  await runCascadeBfs(ctx, cursor + 1);
}

function computeCascadeSeverity(
  affectedCount: number,
  cascadeActions: number,
  blockingActions: number,
  maxDepth: number,
): "low" | "medium" | "high" | "critical" {
  if (affectedCount === 0) return "low";
  if (cascadeActions === 0 && blockingActions > 0) return "medium";
  if (cascadeActions > 0 && maxDepth <= 2) return "high";
  if (cascadeActions > 0 && maxDepth > 2) return "critical";
  return "medium";
}

function buildReverseAdjacency(
  fkInfo: ForeignKeyInfo[],
): Map<string, ForeignKeyInfo[]> {
  const reverseAdj = new Map<string, ForeignKeyInfo[]>();
  for (const fk of fkInfo) {
    if (!reverseAdj.has(fk.toTable)) reverseAdj.set(fk.toTable, []);
    reverseAdj.get(fk.toTable)?.push(fk);
  }
  return reverseAdj;
}

function buildCascadeResponse(
  sourceTable: string,
  operation: CascadeOperation,
  compact: boolean | undefined,
  ctx: CascadeWalkContext,
): Record<string, unknown> {
  const severity = computeCascadeSeverity(
    ctx.affected.length,
    ctx.cascadeActions,
    ctx.blockingActions,
    ctx.maxDepth,
  );
  return {
    success: true,
    sourceTable,
    operation,
    affectedTables: compact
      ? ctx.affected.map(({ path: _path, ...rest }) => rest)
      : ctx.affected,
    severity,
    stats: {
      totalTablesAffected: new Set(ctx.affected.map((a) => a.table)).size,
      cascadeActions: ctx.cascadeActions,
      blockingActions: ctx.blockingActions,
      setNullActions: ctx.setNullActions,
      maxDepth: ctx.maxDepth,
    },
  };
}

async function handleCascadeSimulator(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const input = parseCascadeSimulatorInput(params, context);
    const operation = input.operation ?? "DELETE";
    const resolved = await resolveGraphTargetTable(
      adapter,
      input.table,
      "Cascade simulation",
    );
    if (!resolved.ok) return resolved.response;
    input.table = resolved.canonicalName;

    const { nodes, fkInfo, safeTables, virtualTables } =
      await buildForeignKeyGraph(adapter, {
        excludeSystemTables: input.excludeSystemTables,
      });

    if (!nodes.some((n) => n.table === input.table)) {
      return {
        success: false,
        error: `Table '${input.table}' is excluded from results (likely because it is a system or shadow table). SQLite internal tables are always excluded. For SpatiaLite tables, pass excludeSystemTables: false to include them.`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      };
    }

    const ctx: CascadeWalkContext = {
      adapter,
      operation,
      reverseAdj: buildReverseAdjacency(fkInfo),
      pkColsCache: new Map<string, string[]>(),
      visited: new Set<string>(),
      queue: [{ table: input.table, path: [input.table], depth: 0 }],
      affected: [],
      cascadeActions: 0,
      blockingActions: 0,
      setNullActions: 0,
      maxDepth: 0,
    };
    await runCascadeBfs(ctx);

    if (input.includeEstimatedRows !== false) {
      const affectedTableNames = Array.from(
        new Set(ctx.affected.map((a) => a.table)),
      );
      const rowCounts = await fetchRowCounts(
        adapter,
        affectedTableNames,
        safeTables,
        virtualTables,
      );
      for (const entry of ctx.affected) {
        entry.estimatedRows = rowCounts.get(entry.table) ?? 0;
      }
    }

    return buildCascadeResponse(input.table, operation, input.compact, ctx);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (params: unknown, context: RequestContext) =>
      handleCascadeSimulator(adapter, params, context),
  };
}
