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
import { formatHandlerError } from "../../../../../utils/errors/index.js";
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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode alias/container/boolean/tuple coercions behind
        // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const rawParams = params === undefined ? {} : params;
        const input = isCodeMode
          ? CascadeSimulatorCodeModeValidationSchema.parse(
              isMappableIntrospectionContainer(rawParams)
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
                : rawParams,
            )
          : CascadeSimulatorValidationSchema.parse(params);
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
        const queue: {
          table: string;
          path: string[];
          depth: number;
          updatedColumns?: Set<string> | undefined;
        }[] = [{ table: input.table, path: [input.table], depth: 0 }];

        const pkColsCache = new Map<string, string[]>();
        const getPrimaryKeyColumns = async (
          tableName: string,
        ): Promise<string[]> => {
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
        };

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

            // [INVARIANT]: On UPDATE cascades at depth >= 1, ON UPDATE CASCADE only mutates
            // fk.fromColumns on the child table, so downstream FKs referencing other columns
            // (such as the child table's separate primary key) do not fire.
            if (
              operation === "UPDATE" &&
              current.updatedColumns !== undefined
            ) {
              const rawTargets = fk.toColumns ?? [fk.toColumn];
              const targetCols: string[] = [];
              for (const col of rawTargets) {
                if (col !== null) {
                  targetCols.push(col.toLowerCase());
                } else {
                  const pkCols = await getPrimaryKeyColumns(current.table);
                  targetCols.push(...pkCols);
                }
              }
              const overlaps = targetCols.some(
                (c) => current.updatedColumns?.has(c) === true,
              );
              if (!overlaps) continue;
            }

            const fkId = JSON.stringify([
              fk.fromTable,
              fk.fromColumn,
              fk.toTable,
              fk.toColumn,
              fk.onDelete,
              fk.onUpdate,
            ]);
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
              const nextUpdatedColumns =
                operation === "UPDATE"
                  ? new Set(
                      (fk.fromColumns ?? [fk.fromColumn]).map((c) =>
                        c.toLowerCase(),
                      ),
                    )
                  : undefined;
              queue.push({
                table: fk.fromTable,
                path: entry.path,
                depth,
                ...(nextUpdatedColumns !== undefined
                  ? { updatedColumns: nextUpdatedColumns }
                  : {}),
              });
            }
          }
        }

        const includeEstimatedRows = input.includeEstimatedRows !== false;
        let rowCounts: Map<string, number> | undefined;
        if (includeEstimatedRows) {
          const affectedTableNames = Array.from(
            new Set(affected.map((a) => a.table)),
          );
          rowCounts = await fetchRowCounts(
            adapter,
            affectedTableNames,
            safeTables,
            virtualTables,
          );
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
