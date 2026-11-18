/**
 * Constraint Analysis Tool
 *
 * Analyze database schema for constraint health issues: missing primary keys,
 * nullable reference columns, unindexed foreign keys, and missing FK declarations.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  ConstraintAnalysisCodeModeValidationSchema,
  ConstraintAnalysisOutputSchema,
  ConstraintAnalysisSchema,
  ConstraintAnalysisValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";
import {
  mapStrictAliases,
  resolveGraphTargetTable,
} from "../graph/helpers.js";
import { quoteSingleIdentifier } from "../../../../../utils/identifiers.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import {
  coerceSwappedTableChecks,
  loadConstraintVirtualAndShadowTables,
  loadBatchedForeignKeys,
  loadBatchedTableIndexColumns,
} from "./constraints-helpers.js";

// =============================================================================
// Tool Creator
// =============================================================================

export function createConstraintAnalysisTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_constraint_analysis",
    description:
      "Analyze database schema for constraint health issues: missing primary keys, columns that should be NOT NULL, foreign keys without indexes, and tables that could benefit from FK relationships.",
    group: "introspection",
    inputSchema: ConstraintAnalysisSchema,
    outputSchema: ConstraintAnalysisOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Constraint Analysis"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode alias/container/boolean/check coercions behind
        // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const rawParams = params === undefined ? {} : params;
        const input = isCodeMode
          ? ConstraintAnalysisCodeModeValidationSchema.parse(
              isMappableIntrospectionContainer(rawParams)
                ? mapStrictAliases(rawParams, {
                    tableName: "table",
                    table_name: "table",
                    tbl: "table",
                    name: "table",
                    target: "table",
                    check: "checks",
                    checksToRun: "checks",
                    checks_to_run: "checks",
                    excludeSystem: "excludeSystemTables",
                    exclude_system: "excludeSystemTables",
                    exclude_system_tables: "excludeSystemTables",
                  })
                : rawParams,
            )
          : ConstraintAnalysisValidationSchema.parse(params);

        if (input.table !== undefined) {
          const resolved = await resolveGraphTargetTable(
            adapter,
            input.table,
            "Constraint analysis",
          );
          if (!resolved.ok) {
            // [INVARIANT]: Only coerce swapped check names/wildcards from Code Mode
            // positional args; direct MCP calls validate literal table names strictly.
            const swapped =
              context.isCodeMode === true
                ? coerceSwappedTableChecks(input.table, input.checks)
                : { coerced: false as const };
            if (swapped.coerced) {
              input.checks = swapped.checks;
              input.table = undefined;
            } else {
              return resolved.response;
            }
          } else {
            input.table = resolved.canonicalName;
          }
        }

        const checksToRun = input.checks ?? [
          "missing_pk",
          "missing_not_null",
          "unindexed_fk",
          "missing_fk",
        ];
        // Get schema (tables and indexes) to avoid N+1 queries
        let schema = await adapter.getSchema();
        const { virtualTableNames, shadowTables } =
          await loadConstraintVirtualAndShadowTables(adapter);
        if (
          input.table !== undefined &&
          !virtualTableNames.has(input.table) &&
          !shadowTables.has(input.table) &&
          !schema.tables.some(
            (t) => t.name.toLowerCase() === input.table?.toLowerCase(),
          )
        ) {
          adapter.clearSchemaCache();
          schema = await adapter.getSchema();
        }

        let tables: string[] = [];
        for (const t of schema.tables) {
          if (t.type === "view") continue;
          const name = t.name;
          const lowerName = name.toLowerCase();
          if (lowerName.startsWith("sqlite_") || lowerName.startsWith("_mcp_")) {
            continue;
          }
          if (
            input.excludeSystemTables !== false &&
            isSpatialiteSystemTable(name)
          ) {
            continue;
          }
          if (shadowTables.has(name) || virtualTableNames.has(name)) continue;
          tables.push(name);
        }

        if (input.table !== undefined) {
          const targetLower = input.table.toLowerCase();
          tables = tables.filter((t) => t.toLowerCase() === targetLower);
        }

        if (input.table !== undefined && tables.length === 0) {
          if (virtualTableNames.has(input.table)) {
            return {
              success: false,
              error: `Entity '${input.table}' is a virtual table. Constraint analysis only supports standard tables.`,
              code: "VALIDATION_ERROR",
              category: "validation",
              recoverable: false,
            };
          }
          return {
            success: false,
            error: `Table '${input.table}' is excluded from results (likely because it is a system or shadow table). SQLite internal/shadow tables are always excluded. For SpatiaLite tables, pass excludeSystemTables: false to include them.`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        interface Finding {
          type: string;
          severity: "info" | "warning" | "error";
          table: string;
          description: string;
          suggestion?: string;
        }

        const findings: Finding[] = [];

        const fkMap =
          checksToRun.includes("unindexed_fk") ||
          checksToRun.includes("missing_fk") ||
          checksToRun.includes("missing_not_null")
            ? await loadBatchedForeignKeys(adapter, tables)
            : new Map<string, Record<string, unknown>[]>();

        const tableIndexCols = checksToRun.includes("unindexed_fk")
          ? await loadBatchedTableIndexColumns(adapter)
          : new Map<string, (string | null)[][]>();

        for (const tableName of tables) {
          const tableKey = tableName.toLowerCase();
          const tableInfo = schema.tables.find((t) => t.name === tableName);
          if (!tableInfo?.columns || tableInfo.columns.length === 0) continue;

          const columns = tableInfo.columns.map((c) => ({
            name: c.name,
            type: c.type,
            notnull: c.nullable ? 0 : 1,
            pk: c.primaryKey ? 1 : 0,
            pkIndex: c.pkIndex ?? 0,
            generated: c.generated === true,
          }));

          // Check: Implicit/missing primary keys
          if (checksToRun.includes("missing_pk")) {
            const hasPk = columns.some((col) => col.pk !== 0);
            if (!hasPk) {
              findings.push({
                type: "missing_pk",
                severity: "warning",
                table: tableName,
                description: `Table '${tableName}' has no primary key`,
                suggestion: `Add an explicitly declared integer primary key or use WITHOUT ROWID`,
              });
            }
          }

          // Check: Missing NOT NULL constraints
          // [INVARIANT]: Columns participating in ON DELETE/UPDATE SET NULL foreign keys
          // must remain nullable so cascading SET NULL actions do not fail at runtime.
          if (checksToRun.includes("missing_not_null")) {
            const tableFks = fkMap.get(tableKey) ?? [];
            const setNullFkCols = new Set<string>();
            for (const fk of tableFks) {
              const onDelete = rowString(fk, "on_delete").toUpperCase();
              const onUpdate = rowString(fk, "on_update").toUpperCase();
              if (onDelete === "SET NULL" || onUpdate === "SET NULL") {
                setNullFkCols.add(rowString(fk, "from").toLowerCase());
              }
            }

            for (const col of columns) {
              if (col.generated) continue;
              const notNull = col.notnull === 1;
              const pk = col.pk !== 0;
              const colName = col.name;

              if (!notNull && !pk && !setNullFkCols.has(colName.toLowerCase())) {
                if (colName.toLowerCase().endsWith("_id")) {
                  findings.push({
                    type: "missing_not_null",
                    severity: "info",
                    table: tableName,
                    description: `Column '${colName}' in '${tableName}' is nullable but appears to be a reference (ends with _id)`,
                    suggestion: `Consider adding NOT NULL if this column should always have a value`,
                  });
                }
              }
            }
          }

          // Check: Unindexed foreign keys
          if (checksToRun.includes("unindexed_fk")) {
            const fks = fkMap.get(tableKey) ?? [];

            if (fks.length > 0) {
              const indexColSeqs: (string | null)[][] = [
                ...(tableIndexCols.get(tableKey) ?? []),
              ];

              // Also treat the primary key columns (ordered by pkIndex) as an index
              const pkCols = columns
                .filter((c) => c.pk !== 0)
                .sort((a, b) => a.pkIndex - b.pkIndex)
                .map((c) => c.name.toLowerCase());
              if (pkCols.length > 0) {
                indexColSeqs.push(pkCols);
              }

              const groupedFks = new Map<
                number,
                { table: string; cols: string[] }
              >();
              for (const fk of fks) {
                const fkId = Number(fk["id"] ?? 0);
                const fromCol = rowString(fk, "from");
                const refTable = String(fk["table"]);
                let group = groupedFks.get(fkId);
                if (!group) {
                  group = { table: refTable, cols: [] };
                  groupedFks.set(fkId, group);
                }
                group.cols.push(fromCol);
              }

              for (const [, group] of groupedFks) {
                const fkColsLower = group.cols.map((c) => c.toLowerCase());
                const isIndexed = indexColSeqs.some((idxCols) => {
                  if (idxCols.length < fkColsLower.length) return false;
                  const prefix = idxCols.slice(0, fkColsLower.length);
                  return fkColsLower.every((c) => prefix.includes(c));
                });

                if (!isIndexed) {
                  if (group.cols.length === 1) {
                    const fromCol = group.cols[0] ?? "";
                    findings.push({
                      type: "unindexed_fk",
                      severity: "warning",
                      table: tableName,
                      description: `Foreign key column '${fromCol}' in '${tableName}' → '${group.table}' is not indexed`,
                      suggestion: `CREATE INDEX ${quoteSingleIdentifier(`idx_${tableName}_${fromCol}`)} ON ${quoteSingleIdentifier(tableName)}(${quoteSingleIdentifier(fromCol)})`,
                    });
                  } else {
                    const colList = group.cols.join(", ");
                    const quotedCols = group.cols
                      .map((c) => quoteSingleIdentifier(c))
                      .join(", ");
                    const idxName = `idx_${tableName}_${group.cols.join("_")}`;
                    findings.push({
                      type: "unindexed_fk",
                      severity: "warning",
                      table: tableName,
                      description: `Composite foreign key (${colList}) in '${tableName}' → '${group.table}' is not indexed`,
                      suggestion: `CREATE INDEX ${quoteSingleIdentifier(idxName)} ON ${quoteSingleIdentifier(tableName)}(${quotedCols})`,
                    });
                  }
                }
              }
            }
          }

          // Check: Missing FK (columns named _id without FK declaration)
          if (checksToRun.includes("missing_fk")) {
            const fks = fkMap.get(tableKey) ?? [];
            const fkColumns = new Set(
              fks.map((fk) => rowString(fk, "from").toLowerCase()),
            );

            for (const col of columns) {
              if (col.generated) continue;
              const colName = col.name;
              if (
                colName.toLowerCase().endsWith("_id") &&
                !fkColumns.has(colName.toLowerCase()) &&
                col.pk === 0
              ) {
                let inferredTable = colName
                  .replace(/_+id$/i, "")
                  .replace(/^_+/, "")
                  .trim();
                if (inferredTable === "") {
                  inferredTable = "parent_table";
                }
                findings.push({
                  type: "missing_fk",
                  severity: "info",
                  table: tableName,
                  description: `Column '${colName}' in '${tableName}' appears to be a reference but has no FOREIGN KEY constraint`,
                  suggestion: `Consider adding: REFERENCES ${quoteSingleIdentifier(inferredTable)}(id) if applicable`,
                });
              }
            }
          }
        }

        // Summary
        const byType: Record<string, number> = {};
        const bySeverity: Record<string, number> = {};
        for (const f of findings) {
          byType[f.type] = (byType[f.type] ?? 0) + 1;
          bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
        }

        return {
          success: true,
          findings,
          summary: {
            totalFindings: findings.length,
            byType,
            bySeverity,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
