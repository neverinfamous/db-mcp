/**
 * Schema Diff Tool
 *
 * Compare two schema snapshots and report structured drift.
 * Accepts "current" (live DB) or inline snapshot objects
 * from a previous sqlite_schema_snapshot call.
 */

import type { z } from "zod";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../../utils/errors/index.js";
import type { SchemaSnapshotShape } from "../../../schemas/introspection.js";
import {
  SchemaDiffSchema,
  SchemaDiffOutputSchema,
} from "../../../schemas/introspection.js";
import { captureSchemaSnapshot } from "./snapshot.js";
import { mapStrictAliases } from "../graph/helpers.js";

// =============================================================================
// Types
// =============================================================================

type SnapshotData = z.infer<typeof SchemaSnapshotShape>;
type DiffSection = "tables" | "views" | "indexes" | "triggers";
type Severity = "none" | "low" | "medium" | "high";

interface ColumnChange {
  type:
    | "column_added"
    | "column_removed"
    | "column_type_changed"
    | "column_nullable_changed"
    | "column_pk_changed"
    | "column_default_changed"
    | "column_count_changed";
  column?: string;
  baseline?: string;
  target?: string;
}

interface TableColumn {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultValue?: unknown;
}

interface NamedItem {
  name: string;
}

interface NamedWithTable {
  name: string;
  table: string;
}

interface SqlItem extends NamedItem {
  sql: string;
  table?: string;
}

// =============================================================================
// Diff Helpers
// =============================================================================

/**
 * Diff two sets of named items — returns added, removed, and common names.
 */
function diffNameSets<T extends NamedItem>(
  baseline: T[],
  target: T[],
): { added: T[]; removed: T[]; common: [T, T][] } {
  const baseMap = new Map<string, T>();
  for (const b of baseline) baseMap.set(b.name.toLowerCase(), b);
  
  const targetMap = new Map<string, T>();
  for (const t of target) targetMap.set(t.name.toLowerCase(), t);

  const added = target.filter((t) => !baseMap.has(t.name.toLowerCase()));
  const removed = baseline.filter((b) => !targetMap.has(b.name.toLowerCase()));
  const common: [T, T][] = [];
  for (const [lowerName, baseItem] of baseMap) {
    const targetItem = targetMap.get(lowerName);
    if (targetItem) {
      common.push([baseItem, targetItem]);
    }
  }

  return { added, removed, common };
}

/**
 * Compare columns between two table snapshots.
 */
function diffTableColumns(
  baselineColumns: TableColumn[],
  targetColumns: TableColumn[],
): ColumnChange[] {
  const changes: ColumnChange[] = [];
  const baseMap = new Map<string, TableColumn>();
  for (const c of baselineColumns) baseMap.set(c.name.toLowerCase(), c);
  
  const targetMap = new Map<string, TableColumn>();
  for (const c of targetColumns) targetMap.set(c.name.toLowerCase(), c);

  // Added columns
  for (const [lowerName, targetCol] of targetMap) {
    if (!baseMap.has(lowerName)) {
      changes.push({ type: "column_added", column: targetCol.name });
    }
  }

  // Removed columns
  for (const [lowerName, baseCol] of baseMap) {
    if (!targetMap.has(lowerName)) {
      changes.push({ type: "column_removed", column: baseCol.name });
    }
  }

  // Modified columns
  for (const [lowerName, baseCol] of baseMap) {
    const targetCol = targetMap.get(lowerName);
    if (!targetCol) continue;

    if (baseCol.type.trim().toLowerCase() !== targetCol.type.trim().toLowerCase()) {
      changes.push({
        type: "column_type_changed",
        column: baseCol.name,
        baseline: baseCol.type,
        target: targetCol.type,
      });
    }
    if (baseCol.nullable !== targetCol.nullable) {
      changes.push({
        type: "column_nullable_changed",
        column: baseCol.name,
        baseline: String(baseCol.nullable),
        target: String(targetCol.nullable),
      });
    }
    if (baseCol.primaryKey !== targetCol.primaryKey) {
      changes.push({
        type: "column_pk_changed",
        column: baseCol.name,
        baseline: String(baseCol.primaryKey),
        target: String(targetCol.primaryKey),
      });
    }
    const serializeDefaultValue = (val: unknown): string =>
      JSON.stringify(val ?? null, (_key, v: unknown) =>
        typeof v === "bigint" ? v.toString() : v,
      );
    const baseDef = serializeDefaultValue(baseCol.defaultValue);
    const targetDef = serializeDefaultValue(targetCol.defaultValue);
    if (baseDef !== targetDef) {
      changes.push({
        type: "column_default_changed",
        column: baseCol.name,
        baseline: baseDef,
        target: targetDef,
      });
    }
  }

  return changes;
}

/**
 * Compute overall severity from change counts.
 *
 * - none:   0 changes
 * - low:    only additions (backward compatible)
 * - medium: modifications (column type changes, SQL changes)
 * - high:   removals (breaking changes)
 */
function computeSeverity(
  addedCount: number,
  removedCount: number,
  modifiedCount: number,
): Severity {
  if (addedCount + removedCount + modifiedCount === 0) return "none";
  if (removedCount > 0) return "high";
  if (modifiedCount > 0) return "medium";
  return "low";
}

// =============================================================================
// Tool Creator
// =============================================================================

export function createSchemaDiffTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_schema_diff",
    description:
      "Compare two schema snapshots and report structured drift — added, removed, and modified tables, views, indexes, and triggers. Accepts 'current' to capture the live database, or an inline snapshot object from a previous sqlite_schema_snapshot call.",
    group: "introspection",
    inputSchema: SchemaDiffSchema,
    outputSchema: SchemaDiffOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Schema Diff"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = SchemaDiffSchema.parse(
          mapStrictAliases(params, {
            section: "sections",
            from: "baseline",
            to: "target",
            source: "baseline",
            destination: "target",
            dest: "target",
            before: "baseline",
            after: "target",
            excludeSystem: "excludeSystemTables",
            exclude_system: "excludeSystemTables",
            exclude_system_tables: "excludeSystemTables",
          }),
        );
        if (input.baseline === undefined || input.target === undefined) {
          throw new ValidationError("'baseline' and 'target' are required");
        }
        const allSections: DiffSection[] = [
          "tables",
          "views",
          "indexes",
          "triggers",
        ];
        let sections: DiffSection[] = input.sections ?? allSections;
        if (input.sections === undefined) {
          const baseInput = input.baseline;
          const targetInput = input.target;
          const baseDefined =
            baseInput !== "current"
              ? allSections.filter((s) => baseInput[s] !== undefined)
              : [];
          const targetDefined =
            targetInput !== "current"
              ? allSections.filter((s) => targetInput[s] !== undefined)
              : [];
          if (baseInput !== "current" && targetInput === "current" && baseDefined.length > 0) {
            sections = baseDefined;
          } else if (targetInput !== "current" && baseInput === "current" && targetDefined.length > 0) {
            sections = targetDefined;
          } else if (
            baseInput !== "current" &&
            targetInput !== "current" &&
            (baseDefined.length > 0 || targetDefined.length > 0)
          ) {
            sections = allSections.filter(
              (s) => baseDefined.includes(s) || targetDefined.includes(s),
            );
          }
        }
        const captureOpts = {
          sections,
          compact: false as const,
          excludeSystemTables: input.excludeSystemTables,
        };

        // Resolve baseline and target snapshots
        const baselineData: SnapshotData =
          input.baseline === "current"
            ? (await captureSchemaSnapshot(adapter, captureOpts)).snapshot
            : input.baseline;

        const targetData: SnapshotData =
          input.target === "current"
            ? (await captureSchemaSnapshot(adapter, captureOpts)).snapshot
            : input.target;

        // Build diff for each requested section
        const result: Record<string, unknown> = {};
        let totalAdded = 0;
        let totalRemoved = 0;
        let totalModified = 0;

        // --- Tables ---
        if (sections.includes("tables")) {
          interface TableEntry {
            name: string;
            columnCount?: number | undefined;
            columns?: TableColumn[] | undefined;
          }
          const baseTables = (baselineData.tables ?? []) as TableEntry[];
          const targetTables = (targetData.tables ?? []) as TableEntry[];
          const { added, removed, common } = diffNameSets(
            baseTables,
            targetTables,
          );

          const modified: { name: string; changes: ColumnChange[] }[] = [];
          for (const [baseTable, targetTable] of common) {
            const baseColumns = baseTable.columns;
            const targetColumns = targetTable.columns;
            const baseColCount =
              baseTable.columnCount ?? baseColumns?.length;
            const targetColCount =
              targetTable.columnCount ?? targetColumns?.length;
            
            // Only diff columns if both snapshots included column data (not compact)
            if (baseColumns !== undefined && targetColumns !== undefined) {
              const changes = diffTableColumns(baseColumns, targetColumns);
              if (changes.length > 0) {
                modified.push({ name: baseTable.name, changes });
              }
            } else if (
              baseColCount !== undefined &&
              targetColCount !== undefined &&
              baseColCount !== targetColCount
            ) {
              modified.push({
                name: baseTable.name,
                changes: [{
                  type: "column_count_changed",
                  baseline: String(baseColCount),
                  target: String(targetColCount),
                }]
              });
            }
          }

          totalAdded += added.length;
          totalRemoved += removed.length;
          totalModified += modified.length;

          result["tables"] = {
            added: added.map((t) => ({ name: t.name })),
            removed: removed.map((t) => ({ name: t.name })),
            modified,
          };
        }

        // --- Views ---
        if (sections.includes("views")) {
          const baseViews = (baselineData.views ?? []) as SqlItem[];
          const targetViews = (targetData.views ?? []) as SqlItem[];
          const { added, removed, common } = diffNameSets(
            baseViews,
            targetViews,
          );

          const modified: {
            name: string;
            baselineSql: string;
            targetSql: string;
          }[] = [];
          for (const [baseView, targetView] of common) {
            if (baseView.sql !== targetView.sql) {
              modified.push({
                name: baseView.name,
                baselineSql: baseView.sql,
                targetSql: targetView.sql,
              });
            }
          }

          totalAdded += added.length;
          totalRemoved += removed.length;
          totalModified += modified.length;

          result["views"] = {
            added: added.map((v) => ({ name: v.name })),
            removed: removed.map((v) => ({ name: v.name })),
            modified,
          };
        }

        // --- Indexes ---
        if (sections.includes("indexes")) {
          const baseIndexes = (baselineData.indexes ?? []) as (SqlItem &
            NamedWithTable)[];
          const targetIndexes = (targetData.indexes ?? []) as (SqlItem &
            NamedWithTable)[];
          const { added, removed, common } = diffNameSets(
            baseIndexes,
            targetIndexes,
          );

          const modified: {
            name: string;
            table: string;
            baselineSql: string;
            targetSql: string;
          }[] = [];
          for (const [baseIdx, targetIdx] of common) {
            if (baseIdx.sql !== targetIdx.sql) {
              modified.push({
                name: baseIdx.name,
                table: baseIdx.table,
                baselineSql: baseIdx.sql,
                targetSql: targetIdx.sql,
              });
            }
          }

          totalAdded += added.length;
          totalRemoved += removed.length;
          totalModified += modified.length;

          result["indexes"] = {
            added: added.map((idx) => ({
              name: idx.name,
              table: idx.table,
            })),
            removed: removed.map((idx) => ({
              name: idx.name,
              table: idx.table,
            })),
            modified,
          };
        }

        // --- Triggers ---
        if (sections.includes("triggers")) {
          const baseTriggers = (baselineData.triggers ?? []) as (SqlItem &
            NamedWithTable)[];
          const targetTriggers = (targetData.triggers ?? []) as (SqlItem &
            NamedWithTable)[];
          const { added, removed, common } = diffNameSets(
            baseTriggers,
            targetTriggers,
          );

          const modified: {
            name: string;
            table: string;
            baselineSql: string;
            targetSql: string;
          }[] = [];
          for (const [baseTrig, targetTrig] of common) {
            if (baseTrig.sql !== targetTrig.sql) {
              modified.push({
                name: baseTrig.name,
                table: baseTrig.table,
                baselineSql: baseTrig.sql,
                targetSql: targetTrig.sql,
              });
            }
          }

          totalAdded += added.length;
          totalRemoved += removed.length;
          totalModified += modified.length;

          result["triggers"] = {
            added: added.map((t) => ({
              name: t.name,
              table: t.table,
            })),
            removed: removed.map((t) => ({
              name: t.name,
              table: t.table,
            })),
            modified,
          };
        }

        return {
          success: true,
          sections: result,
          summary: {
            totalChanges: totalAdded + totalRemoved + totalModified,
            added: totalAdded,
            removed: totalRemoved,
            modified: totalModified,
            severity: computeSeverity(totalAdded, totalRemoved, totalModified),
          },
          comparedAt: new Date().toISOString(),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
