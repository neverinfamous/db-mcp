/**
 * Schema Snapshot Tool + Shared Capture Helper
 *
 * Generate a comprehensive snapshot of the database schema —
 * tables, views, indexes, and triggers — in a single call.
 *
 * The `captureSchemaSnapshot()` helper is exported for reuse by
 * the schema diff tool (diff.ts).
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
} from "../../../../../utils/errors/index.js";
import type { SchemaSnapshotShape } from "../../../schemas/introspection.js";
import {
  SchemaSnapshotCodeModeValidationSchema,
  SchemaSnapshotOutputSchema,
  SchemaSnapshotSchema,
  SchemaSnapshotValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { mapStrictAliases } from "../graph/helpers.js";
import { isUniqueIndexSql } from "../diagnostics/helpers.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  isSpatialiteSystemIndex,
  isSpatialiteSystemTrigger,
} from "../../schema/system-filters.js";
import { rowString, rowNumber } from "../../../../../utils/row-accessors.js";
import {
  loadSnapshotVirtualAndShadowTables,
  fetchSafeTableColumns,
  fetchMissingTableColumns,
} from "./snapshot-columns.js";

// =============================================================================
// Types
// =============================================================================

/** Inferred type for a captured schema snapshot */
export type CapturedSnapshot = z.infer<typeof SchemaSnapshotShape>;

/** Options for capturing a schema snapshot from the live database */
export interface CaptureSnapshotOptions {
  /** Sections to include (default: all four) */
  sections?: ("tables" | "views" | "indexes" | "triggers")[] | undefined;
  /** Omit column details from tables (default: false) */
  compact?: boolean | undefined;
  /** Exclude SpatiaLite system objects (default: true) */
  excludeSystemTables?: boolean | undefined;
}

function isInternalName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("sqlite_") || lower.startsWith("_mcp_");
}

function formatSnapshotTableEntries(
  tablesList: string[],
  columnsByTable: Map<string, Record<string, unknown>[]>,
  compact: boolean,
): Record<string, unknown>[] {
  return tablesList.map((tableName) => {
    const tableEntry: Record<string, unknown> = { name: tableName };
    const cols = columnsByTable.get(tableName) ?? [];
    if (compact) {
      tableEntry["columnCount"] = cols.length;
      return tableEntry;
    }
    const columns = cols.map((c) => {
      const dflt = c["dflt_value"];
      return {
        name: rowString(c, "name"),
        type: typeof c["type"] === "string" ? c["type"] : "UNKNOWN",
        nullable: rowNumber(c, "notnull") === 0,
        primaryKey: rowNumber(c, "pk") > 0,
        ...(dflt !== null && dflt !== undefined ? { defaultValue: dflt } : {}),
      };
    });
    tableEntry["columnCount"] = columns.length;
    tableEntry["columns"] = columns;
    return tableEntry;
  });
}

async function captureSnapshotTables(
  adapter: SqliteAdapter,
  excludeSystem: boolean,
  shadowTables: Set<string>,
  virtualTableNames: Set<string>,
  compact: boolean,
): Promise<Record<string, unknown>[]> {
  const tablesResult = await adapter.executeReadQuery(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' ORDER BY name`,
  );
  const tablesList = (tablesResult.rows ?? [])
    .map((r) => rowString(r, "name"))
    .filter(
      (n) =>
        !isInternalName(n) &&
        !(excludeSystem && isSpatialiteSystemTable(n)) &&
        !shadowTables.has(n),
    );

  const columnsByTable = new Map<string, Record<string, unknown>[]>();
  const safeTables = tablesList.filter((t) => !virtualTableNames.has(t));
  await fetchSafeTableColumns(adapter, safeTables, columnsByTable);

  const missingTables = tablesList.filter((t) => !columnsByTable.has(t));
  if (missingTables.length > 0) {
    await fetchMissingTableColumns(
      adapter,
      missingTables,
      virtualTableNames,
      columnsByTable,
    );
  }
  return formatSnapshotTableEntries(tablesList, columnsByTable, compact);
}

async function captureSnapshotViews(
  adapter: SqliteAdapter,
  excludeSystem: boolean,
): Promise<{ name: string; sql: string }[]> {
  const viewsResult = await adapter.executeReadQuery(
    `SELECT name, sql FROM sqlite_master WHERE type='view' ORDER BY name`,
  );
  const views: { name: string; sql: string }[] = [];
  for (const v of viewsResult.rows ?? []) {
    const name = rowString(v, "name");
    if (isInternalName(name)) continue;
    if (excludeSystem && isSpatialiteSystemView(name)) continue;
    views.push({ name, sql: rowString(v, "sql") });
  }
  return views;
}

async function captureSnapshotIndexes(
  adapter: SqliteAdapter,
  excludeSystem: boolean,
  shadowTables: Set<string>,
): Promise<{ name: string; table: string; unique: boolean; sql: string }[]> {
  const indexResult = await adapter.executeReadQuery(
    `SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY tbl_name, name`,
  );
  const indexes: { name: string; table: string; unique: boolean; sql: string }[] = [];
  for (const idx of indexResult.rows ?? []) {
    const name = rowString(idx, "name");
    const table = rowString(idx, "tbl_name");
    if (isInternalName(name) || isInternalName(table) || shadowTables.has(table)) {
      continue;
    }
    if (
      excludeSystem &&
      (isSpatialiteSystemIndex(name) || isSpatialiteSystemTable(table))
    ) {
      continue;
    }
    const sql = rowString(idx, "sql");
    indexes.push({ name, table, unique: isUniqueIndexSql(sql), sql });
  }
  return indexes;
}

async function captureSnapshotTriggers(
  adapter: SqliteAdapter,
  excludeSystem: boolean,
  shadowTables: Set<string>,
): Promise<{ name: string; table: string; sql: string }[]> {
  const trigResult = await adapter.executeReadQuery(
    `SELECT name, tbl_name, sql FROM sqlite_master WHERE type='trigger' ORDER BY tbl_name, name`,
  );
  const triggers: { name: string; table: string; sql: string }[] = [];
  for (const t of trigResult.rows ?? []) {
    const name = rowString(t, "name");
    const table = rowString(t, "tbl_name");
    if (isInternalName(name) || isInternalName(table) || shadowTables.has(table)) {
      continue;
    }
    if (
      excludeSystem &&
      (isSpatialiteSystemTrigger(name) || isSpatialiteSystemTable(table))
    ) {
      continue;
    }
    triggers.push({ name, table, sql: rowString(t, "sql") });
  }
  return triggers;
}

// =============================================================================
// Shared Snapshot Capture Helper
// =============================================================================

/**
 * Capture a schema snapshot from the live database.
 *
 * Reusable by both `sqlite_schema_snapshot` and `sqlite_schema_diff`.
 */
export async function captureSchemaSnapshot(
  adapter: SqliteAdapter,
  options: CaptureSnapshotOptions = {},
): Promise<{
  snapshot: CapturedSnapshot;
  stats: { tables: number; views: number; indexes: number; triggers: number };
}> {
  const sections = options.sections ?? [
    "tables",
    "views",
    "indexes",
    "triggers",
  ];
  const compact = options.compact ?? false;
  const excludeSystem = options.excludeSystemTables !== false;
  const snapshot: Record<string, unknown> = {};
  const stats = { tables: 0, views: 0, indexes: 0, triggers: 0 };

  const needsTableDiscovery =
    sections.includes("tables") ||
    sections.includes("indexes") ||
    sections.includes("triggers");
  const { virtualTableNames, shadowTables } = needsTableDiscovery
    ? await loadSnapshotVirtualAndShadowTables(adapter)
    : { virtualTableNames: new Set<string>(), shadowTables: new Set<string>() };

  if (sections.includes("tables")) {
    const tables = await captureSnapshotTables(
      adapter,
      excludeSystem,
      shadowTables,
      virtualTableNames,
      compact,
    );
    snapshot["tables"] = tables;
    stats.tables = tables.length;
  }
  if (sections.includes("views")) {
    const views = await captureSnapshotViews(adapter, excludeSystem);
    snapshot["views"] = views;
    stats.views = views.length;
  }
  if (sections.includes("indexes")) {
    const indexes = await captureSnapshotIndexes(
      adapter,
      excludeSystem,
      shadowTables,
    );
    snapshot["indexes"] = indexes;
    stats.indexes = indexes.length;
  }
  if (sections.includes("triggers")) {
    const triggers = await captureSnapshotTriggers(
      adapter,
      excludeSystem,
      shadowTables,
    );
    snapshot["triggers"] = triggers;
    stats.triggers = triggers.length;
  }

  return { snapshot, stats };
}

async function handleSchemaSnapshot(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    // [INVARIANT] Gate Code Mode alias/container/boolean/section coercions behind
    // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
    const isCodeMode = context.isCodeMode === true;
    const rawParams = params === undefined ? {} : params;
    const input = isCodeMode
      ? SchemaSnapshotCodeModeValidationSchema.parse(
          isMappableIntrospectionContainer(rawParams)
            ? mapStrictAliases(rawParams, {
                section: "sections",
                excludeSystem: "excludeSystemTables",
                exclude_system: "excludeSystemTables",
                exclude_system_tables: "excludeSystemTables",
              })
            : rawParams,
        )
      : SchemaSnapshotValidationSchema.parse(params);
    const { snapshot, stats } = await captureSchemaSnapshot(adapter, {
      sections: input.sections,
      compact: input.compact,
      excludeSystemTables: input.excludeSystemTables,
    });

    return {
      success: true,
      snapshot,
      stats,
      generatedAt: new Date().toISOString(),
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

// =============================================================================
// Tool Creator
// =============================================================================

export function createSchemaSnapshotTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_schema_snapshot",
    description:
      "Generate a comprehensive snapshot of the database schema — tables, views, indexes, and triggers — in a single call. Useful for understanding an unfamiliar database or diffing schema changes.",
    group: "introspection",
    inputSchema: SchemaSnapshotSchema,
    outputSchema: SchemaSnapshotOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Schema Snapshot"),
    handler: (params: unknown, context: RequestContext) =>
      handleSchemaSnapshot(adapter, params, context),
  };
}
