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
import {
  type ErrorResponse,
  formatHandlerError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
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
type ParsedDiffInput = z.infer<typeof SchemaDiffCodeModeValidationSchema>;

interface EndpointMeta {
  fromListTables: boolean;
  singleTableScope: boolean;
}

interface TableEntry {
  name: string;
  columnCount?: number | undefined;
  columns?: TableColumn[] | undefined;
}

interface SectionCounts {
  added: number;
  removed: number;
  modified: number;
}

const ALL_DIFF_SECTIONS: DiffSection[] = [
  "tables",
  "views",
  "indexes",
  "triggers",
];

function parseSchemaDiffRequest(
  params: unknown,
  context: RequestContext,
): {
  input: ParsedDiffInput;
  rawBaseMeta: EndpointMeta;
  rawTargetMeta: EndpointMeta;
} {
  // [INVARIANT] Gate Code Mode alias/container/boolean/endpoint coercions behind
  // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
  const isCodeMode = context.isCodeMode === true;
  const rawParams = params === undefined ? {} : params;
  const mappedParams = isCodeMode && isMappableIntrospectionContainer(rawParams)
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
    : isCodeMode
      ? rawParams
      : params;

  const isObj = typeof mappedParams === "object" && mappedParams !== null;
  const rawBaseMeta =
    isCodeMode && isObj
      ? inspectRawDiffEndpoint(Reflect.get(mappedParams, "baseline"))
      : { fromListTables: false, singleTableScope: false };
  const rawTargetMeta =
    isCodeMode && isObj
      ? inspectRawDiffEndpoint(Reflect.get(mappedParams, "target"))
      : { fromListTables: false, singleTableScope: false };
  const input = isCodeMode
    ? SchemaDiffCodeModeValidationSchema.parse(mappedParams)
    : SchemaDiffValidationSchema.parse(params);

  if (input.baseline === undefined || input.target === undefined) {
    throw new ValidationError("'baseline' and 'target' are required");
  }
  return { input, rawBaseMeta, rawTargetMeta };
}

function resolveDiffSections(
  baseline: "current" | SnapshotData,
  target: "current" | SnapshotData,
  explicitSections: DiffSection[] | undefined,
): DiffSection[] {
  if (explicitSections !== undefined) return explicitSections;
  const baseDefined =
    baseline !== "current"
      ? ALL_DIFF_SECTIONS.filter((s) => baseline[s] !== undefined)
      : [];
  const targetDefined =
    target !== "current"
      ? ALL_DIFF_SECTIONS.filter((s) => target[s] !== undefined)
      : [];

  if (baseline !== "current" && target === "current" && baseDefined.length > 0) {
    return baseDefined;
  }
  if (target !== "current" && baseline === "current" && targetDefined.length > 0) {
    return targetDefined;
  }
  if (
    baseline !== "current" &&
    target !== "current" &&
    (baseDefined.length > 0 || targetDefined.length > 0)
  ) {
    return ALL_DIFF_SECTIONS.filter(
      (s) => baseDefined.includes(s) || targetDefined.includes(s),
    );
  }
  return ALL_DIFF_SECTIONS;
}

function scopeSingleTable(
  sourceTables: TableEntry[],
  tablesToFilter: TableEntry[],
): TableEntry[] {
  if (sourceTables.length !== 1 || sourceTables[0] === undefined) {
    return tablesToFilter;
  }
  const scopedLower = sourceTables[0].name.toLowerCase();
  if (!tablesToFilter.some((t) => t.name.toLowerCase() === scopedLower)) {
    return tablesToFilter;
  }
  return tablesToFilter.filter((t) => t.name.toLowerCase() === scopedLower);
}

async function filterScopeTables(
  adapter: SqliteAdapter,
  initialBase: TableEntry[],
  initialTarget: TableEntry[],
  input: ParsedDiffInput,
  rawBaseMeta: EndpointMeta,
  rawTargetMeta: EndpointMeta,
): Promise<{ baseTables: TableEntry[]; targetTables: TableEntry[] }> {
  let baseTables = initialBase;
  let targetTables = initialTarget;

  const filterBaseVirtual = rawBaseMeta.fromListTables && input.target === "current";
  const filterTargetVirtual = rawTargetMeta.fromListTables && input.baseline === "current";
  if (filterBaseVirtual || filterTargetVirtual) {
    const { virtualTableNames } =
      await loadConstraintVirtualAndShadowTables(adapter);
    const vLower = new Set(Array.from(virtualTableNames, (v) => v.toLowerCase()));
    if (filterBaseVirtual) {
      const baseNames = new Set(baseTables.map((t) => t.name.toLowerCase()));
      targetTables = targetTables.filter(
        (t) => !vLower.has(t.name.toLowerCase()) || baseNames.has(t.name.toLowerCase()),
      );
    }
    if (filterTargetVirtual) {
      const targetNames = new Set(targetTables.map((t) => t.name.toLowerCase()));
      baseTables = baseTables.filter(
        (t) => !vLower.has(t.name.toLowerCase()) || targetNames.has(t.name.toLowerCase()),
      );
    }
  }

  if (rawBaseMeta.singleTableScope && input.target === "current") {
    targetTables = scopeSingleTable(baseTables, targetTables);
  } else if (rawTargetMeta.singleTableScope && input.baseline === "current") {
    baseTables = scopeSingleTable(targetTables, baseTables);
  }
  return { baseTables, targetTables };
}

function collectModifiedTables(
  common: [TableEntry, TableEntry][],
): { name: string; changes: ColumnChange[] }[] {
  const modified: { name: string; changes: ColumnChange[] }[] = [];
  for (const [baseTable, targetTable] of common) {
    const baseColumns = baseTable.columns;
    const targetColumns = targetTable.columns;
    if (baseColumns !== undefined && targetColumns !== undefined) {
      const changes = diffTableColumns(baseColumns, targetColumns);
      if (changes.length > 0) {
        modified.push({ name: baseTable.name, changes });
      }
      continue;
    }
    const baseColCount = baseTable.columnCount ?? baseColumns?.length;
    const targetColCount = targetTable.columnCount ?? targetColumns?.length;
    if (
      baseColCount !== undefined &&
      targetColCount !== undefined &&
      baseColCount !== targetColCount
    ) {
      modified.push({
        name: baseTable.name,
        changes: [
          {
            type: "column_count_changed",
            baseline: String(baseColCount),
            target: String(targetColCount),
          },
        ],
      });
    }
  }
  return modified;
}

async function diffTablesSection(
  adapter: SqliteAdapter,
  baselineData: SnapshotData,
  targetData: SnapshotData,
  input: ParsedDiffInput,
  rawBaseMeta: EndpointMeta,
  rawTargetMeta: EndpointMeta,
): Promise<{ section: Record<string, unknown>; counts: SectionCounts }> {
  const { baseTables, targetTables } = await filterScopeTables(
    adapter,
    baselineData.tables ?? [],
    targetData.tables ?? [],
    input,
    rawBaseMeta,
    rawTargetMeta,
  );
  const { added, removed, common } = diffNameSets(baseTables, targetTables);
  const modified = collectModifiedTables(common);
  return {
    section: {
      added: added.map((t) => ({ name: t.name })),
      removed: removed.map((t) => ({ name: t.name })),
      modified,
    },
    counts: {
      added: added.length,
      removed: removed.length,
      modified: modified.length,
    },
  };
}

function diffViewsSection(
  baselineData: SnapshotData,
  targetData: SnapshotData,
): { section: Record<string, unknown>; counts: SectionCounts } {
  const baseViews: SqlItem[] = baselineData.views ?? [];
  const targetViews: SqlItem[] = targetData.views ?? [];
  const { added, removed, common } = diffNameSets(baseViews, targetViews);
  const modified: { name: string; baselineSql: string; targetSql: string }[] =
    [];
  for (const [baseView, targetView] of common) {
    if (baseView.sql !== targetView.sql) {
      modified.push({
        name: baseView.name,
        baselineSql: baseView.sql,
        targetSql: targetView.sql,
      });
    }
  }
  return {
    section: {
      added: added.map((v) => ({ name: v.name })),
      removed: removed.map((v) => ({ name: v.name })),
      modified,
    },
    counts: {
      added: added.length,
      removed: removed.length,
      modified: modified.length,
    },
  };
}

function diffTableScopedItems(
  baseItems: (SqlItem & NamedWithTable)[],
  targetItems: (SqlItem & NamedWithTable)[],
): { section: Record<string, unknown>; counts: SectionCounts } {
  const { added, removed, common } = diffNameSets(baseItems, targetItems);
  const modified: {
    name: string;
    table: string;
    baselineSql: string;
    targetSql: string;
  }[] = [];
  for (const [baseItem, targetItem] of common) {
    if (baseItem.sql !== targetItem.sql) {
      modified.push({
        name: baseItem.name,
        table: baseItem.table,
        baselineSql: baseItem.sql,
        targetSql: targetItem.sql,
      });
    }
  }
  return {
    section: {
      added: added.map((item) => ({ name: item.name, table: item.table })),
      removed: removed.map((item) => ({ name: item.name, table: item.table })),
      modified,
    },
    counts: {
      added: added.length,
      removed: removed.length,
      modified: modified.length,
    },
  };
}

async function computeAllDiffSections(
  adapter: SqliteAdapter,
  sections: DiffSection[],
  baselineData: SnapshotData,
  targetData: SnapshotData,
  input: ParsedDiffInput,
  rawBaseMeta: EndpointMeta,
  rawTargetMeta: EndpointMeta,
): Promise<{ result: Record<string, unknown>; totals: SectionCounts }> {
  const result: Record<string, unknown> = {};
  const totals: SectionCounts = { added: 0, removed: 0, modified: 0 };
  const accumulate = (counts: SectionCounts): void => {
    totals.added += counts.added;
    totals.removed += counts.removed;
    totals.modified += counts.modified;
  };

  if (sections.includes("tables")) {
    const diff = await diffTablesSection(
      adapter,
      baselineData,
      targetData,
      input,
      rawBaseMeta,
      rawTargetMeta,
    );
    result["tables"] = diff.section;
    accumulate(diff.counts);
  }
  if (sections.includes("views")) {
    const diff = diffViewsSection(baselineData, targetData);
    result["views"] = diff.section;
    accumulate(diff.counts);
  }
  if (sections.includes("indexes")) {
    const diff = diffTableScopedItems(
      baselineData.indexes ?? [],
      targetData.indexes ?? [],
    );
    result["indexes"] = diff.section;
    accumulate(diff.counts);
  }
  if (sections.includes("triggers")) {
    const diff = diffTableScopedItems(
      baselineData.triggers ?? [],
      targetData.triggers ?? [],
    );
    result["triggers"] = diff.section;
    accumulate(diff.counts);
  }
  return { result, totals };
}

async function handleSchemaDiff(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const { input, rawBaseMeta, rawTargetMeta } = parseSchemaDiffRequest(
      params,
      context,
    );
    const sections = resolveDiffSections(
      input.baseline,
      input.target,
      input.sections,
    );
    const captureOpts = {
      sections,
      compact: false as const,
      excludeSystemTables: input.excludeSystemTables,
    };
    const baselineData: SnapshotData =
      input.baseline === "current"
        ? (await captureSchemaSnapshot(adapter, captureOpts)).snapshot
        : input.baseline;
    const targetData: SnapshotData =
      input.target === "current"
        ? (await captureSchemaSnapshot(adapter, captureOpts)).snapshot
        : input.target;

    const { result, totals } = await computeAllDiffSections(
      adapter,
      sections,
      baselineData,
      targetData,
      input,
      rawBaseMeta,
      rawTargetMeta,
    );

    return {
      success: true,
      sections: result,
      summary: {
        totalChanges: totals.added + totals.removed + totals.modified,
        added: totals.added,
        removed: totals.removed,
        modified: totals.modified,
        severity: computeSeverity(totals.added, totals.removed, totals.modified),
      },
      comparedAt: new Date().toISOString(),
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (params: unknown, context: RequestContext) =>
      handleSchemaDiff(adapter, params, context),
  };
}
