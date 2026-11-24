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
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  isSpatialiteSystemIndex,
  isSpatialiteSystemTrigger,
} from "../../schema/system-filters.js";
import { extractVirtualTableModule } from "../../virtual/helpers.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowString, rowNumber } from "../../../../../utils/row-accessors.js";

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

function chunkItems<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function loadSnapshotVirtualAndShadowTables(
  adapter: SqliteAdapter,
): Promise<{ virtualTableNames: Set<string>; shadowTables: Set<string> }> {
  const shadowTables = new Set<string>();
  const virtualTableNames = new Set<string>();
  try {
    const sqlResult = await adapter.executeReadQuery(
      `SELECT name, sql FROM sqlite_master WHERE type='table'`,
    );
    for (const r of sqlResult.rows ?? []) {
      const sql = rowString(r, "sql");
      const cleanedSql = sql ? stripSqlComments(sql) : "";
      if (!cleanedSql || !/^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(cleanedSql)) {
        continue;
      }
      const v = rowString(r, "name");
      virtualTableNames.add(v);
      const moduleName = extractVirtualTableModule(cleanedSql).toLowerCase();
      if (moduleName.startsWith("fts")) {
        for (const s of ["_data", "_idx", "_content", "_docsize", "_config", "_segments", "_segdir", "_stat"]) {
          shadowTables.add(`${v}${s}`);
        }
      } else if (
        moduleName === "rtree" ||
        moduleName === "rtree_i32" ||
        moduleName === "geopoly"
      ) {
        for (const s of ["_node", "_parent", "_rowid"]) {
          shadowTables.add(`${v}${s}`);
        }
      }
    }
  } catch {
    // Ignore
  }
  return { virtualTableNames, shadowTables };
}

async function fetchSafeTableColumns(
  adapter: SqliteAdapter,
  safeTables: string[],
  columnsByTable: Map<string, Record<string, unknown>[]>,
): Promise<void> {
  try {
    const batches = chunkItems(safeTables, 50);
    await batches.reduce<Promise<void>>(async (prev, batch) => {
      await prev;
      const placeholders = batch.map(() => "?").join(",");
      const query = `
        SELECT m.name as tableName, p.* 
        FROM sqlite_master m
        LEFT JOIN pragma_table_xinfo(m.name, 'main') p ON p.hidden != 1
        WHERE m.type = 'table' AND m.name IN (${placeholders})
        ORDER BY m.name, p.cid
      `;
      const batchResult = await adapter.executeReadQuery(query, batch);
      for (const t of batch) columnsByTable.set(t, []);
      for (const row of batchResult.rows ?? []) {
        const tName = rowString(row, "tableName");
        if (
          row["name"] !== null &&
          row["name"] !== undefined &&
          rowNumber(row, "hidden") !== 1
        ) {
          const existing = columnsByTable.get(tName) ?? [];
          existing.push(row);
          columnsByTable.set(tName, existing);
        }
      }
    }, Promise.resolve());
  } catch {
    // If batch fails, individual fallback will handle remaining tables
  }
}

async function fetchFallbackBatchColumns(
  adapter: SqliteAdapter,
  batch: string[],
  virtualTableNames: Set<string>,
  columnsByTable: Map<string, Record<string, unknown>[]>,
): Promise<void> {
  await Promise.all(
    batch.map(async (tableName) => {
      try {
        const isVirt = virtualTableNames.has(tableName);
        const pragmaName = isVirt ? "table_info" : "table_xinfo";
        const colResult = await adapter.executeReadQuery(
          `PRAGMA main.${pragmaName}(${quoteSingleIdentifier(tableName)})`,
        );
        const rows = isVirt
          ? (colResult.rows ?? [])
          : (colResult.rows ?? []).filter((r) => rowNumber(r, "hidden") !== 1);
        columnsByTable.set(tableName, rows);
      } catch {
        columnsByTable.set(tableName, []);
      }
    }),
  );
}

async function fetchMissingTableColumns(
  adapter: SqliteAdapter,
  missingTables: string[],
  virtualTableNames: Set<string>,
  columnsByTable: Map<string, Record<string, unknown>[]>,
): Promise<void> {
  const batches = chunkItems(missingTables, 10);
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    const placeholders = batch.map(() => "?").join(",");
    try {
      const vBatchedResult = await adapter.executeReadQuery(
        `SELECT 
           m.name as tableName, 
           p.*
         FROM sqlite_master m
         JOIN pragma_table_info(m.name, 'main') p
         WHERE m.type = 'table' AND m.name IN (${placeholders})
         ORDER BY m.name, p.cid`,
        batch,
      );
      for (const row of vBatchedResult.rows ?? []) {
        const tName = rowString(row, "tableName");
        let existing = columnsByTable.get(tName);
        if (!existing) {
          existing = [];
          columnsByTable.set(tName, existing);
        }
        existing.push(row);
      }
      for (const tName of batch) {
        if (!columnsByTable.has(tName)) columnsByTable.set(tName, []);
      }
    } catch {
      await fetchFallbackBatchColumns(
        adapter,
        batch,
        virtualTableNames,
        columnsByTable,
      );
    }
  }, Promise.resolve());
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
