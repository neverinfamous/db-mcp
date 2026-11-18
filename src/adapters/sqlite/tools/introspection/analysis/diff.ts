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
  SchemaDiffCodeModeValidationSchema,
  SchemaDiffOutputSchema,
  SchemaDiffSchema,
  SchemaDiffValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { captureSchemaSnapshot } from "./snapshot.js";
import { loadConstraintVirtualAndShadowTables } from "./constraints-helpers.js";
import { mapStrictAliases } from "../graph/helpers.js";
import {
  type ColumnChange,
  type DiffSection,
  type NamedWithTable,
  type SqlItem,
  type TableColumn,
  computeSeverity,
  diffNameSets,
  diffTableColumns,
  inspectRawDiffEndpoint,
} from "./diff-helpers.js";

type SnapshotData = z.infer<typeof SchemaSnapshotShape>;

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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode alias/container/boolean/endpoint coercions behind
        // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const rawParams = params === undefined ? {} : params;
        const mappedParams = isCodeMode
          ? isMappableIntrospectionContainer(rawParams)
            ? mapStrictAliases(rawParams, {
                section: "sections",
                from: "baseline",
                to: "target",
                source: "baseline",
                destination: "target",
                dest: "target",
                before: "baseline",
                after: "target",
                base: "baseline",
                old: "baseline",
                previous: "baseline",
                prev: "baseline",
                left: "baseline",
                new: "target",
                next: "target",
                right: "target",
                compare: "target",
                excludeSystem: "excludeSystemTables",
                exclude_system: "excludeSystemTables",
                exclude_system_tables: "excludeSystemTables",
              })
            : rawParams
          : params;
        const rawBaseMeta =
          isCodeMode && typeof mappedParams === "object" && mappedParams !== null
            ? inspectRawDiffEndpoint(Reflect.get(mappedParams, "baseline"))
            : { fromListTables: false, singleTableScope: false };
        const rawTargetMeta =
          isCodeMode && typeof mappedParams === "object" && mappedParams !== null
            ? inspectRawDiffEndpoint(Reflect.get(mappedParams, "target"))
            : { fromListTables: false, singleTableScope: false };
        const input = isCodeMode
          ? SchemaDiffCodeModeValidationSchema.parse(mappedParams)
          : SchemaDiffValidationSchema.parse(params);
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
          let baseTables = (baselineData.tables ?? []) as TableEntry[];
          let targetTables = (targetData.tables ?? []) as TableEntry[];
          if (
            (rawBaseMeta.fromListTables && input.target === "current") ||
            (rawTargetMeta.fromListTables && input.baseline === "current")
          ) {
            const { virtualTableNames } =
              await loadConstraintVirtualAndShadowTables(adapter);
            const vLower = new Set(
              Array.from(virtualTableNames, (v) => v.toLowerCase()),
            );
            if (rawBaseMeta.fromListTables && input.target === "current") {
              const baseNames = new Set(
                baseTables.map((t) => t.name.toLowerCase()),
              );
              targetTables = targetTables.filter(
                (t) =>
                  !vLower.has(t.name.toLowerCase()) ||
                  baseNames.has(t.name.toLowerCase()),
              );
            }
            if (rawTargetMeta.fromListTables && input.baseline === "current") {
              const targetNames = new Set(
                targetTables.map((t) => t.name.toLowerCase()),
              );
              baseTables = baseTables.filter(
                (t) =>
                  !vLower.has(t.name.toLowerCase()) ||
                  targetNames.has(t.name.toLowerCase()),
              );
            }
          }
          if (
            rawBaseMeta.singleTableScope &&
            input.target === "current" &&
            baseTables.length === 1 &&
            baseTables[0] !== undefined
          ) {
            const scopedLower = baseTables[0].name.toLowerCase();
            if (targetTables.some((t) => t.name.toLowerCase() === scopedLower)) {
              targetTables = targetTables.filter(
                (t) => t.name.toLowerCase() === scopedLower,
              );
            }
          } else if (
            rawTargetMeta.singleTableScope &&
            input.baseline === "current" &&
            targetTables.length === 1 &&
            targetTables[0] !== undefined
          ) {
            const scopedLower = targetTables[0].name.toLowerCase();
            if (baseTables.some((t) => t.name.toLowerCase() === scopedLower)) {
              baseTables = baseTables.filter(
                (t) => t.name.toLowerCase() === scopedLower,
              );
            }
          }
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
