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
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import type { SchemaSnapshotShape } from "../../../schemas/introspection.js";
import {
  SchemaSnapshotOutputSchema,
  SchemaSnapshotSchema,
} from "../../../schemas/introspection.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  isSpatialiteSystemIndex,
} from "../../schema/tables.js";
import { quoteIdentifier } from "../../../../../utils/index.js";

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

  if (sections.includes("tables")) {
    // Prefer schema manager if available, fallback to raw query
    const sm: unknown = "schemaManager" in adapter ? (Reflect.get(adapter, "schemaManager") as unknown) : undefined;
    let tablesList: string[];

    const isSmObj = typeof sm === "object" && sm !== null;
    const getRawFn = isSmObj ? (Reflect.get(sm, "getRawTableNames") as unknown) : undefined;

    if (isSmObj && typeof getRawFn === "function") {
      tablesList = await (getRawFn as () => Promise<string[]>).call(sm);
    } else {
      const tablesResult = await adapter.executeReadQuery(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_mcp_%' ORDER BY name`,
      );
      tablesList = (tablesResult.rows ?? []).map((r) => r["name"] as string);
    }

    const shadowTables = new Set<string>();
    const virtualTableNames = new Set<string>();
    try {
      const sqlQuery = `SELECT name, sql FROM sqlite_master WHERE type='table'`;
      const sqlResult = await adapter.executeReadQuery(sqlQuery);
      for (const r of sqlResult.rows ?? []) {
        const sql = r["sql"] as string;
        if (sql && /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(sql)) {
          const v = r["name"] as string;
          virtualTableNames.add(v);
          shadowTables.add(`${v}_data`);
          shadowTables.add(`${v}_idx`);
          shadowTables.add(`${v}_content`);
          shadowTables.add(`${v}_docsize`);
          shadowTables.add(`${v}_config`);
          shadowTables.add(`${v}_segments`);
          shadowTables.add(`${v}_segdir`);
          shadowTables.add(`${v}_stat`);
          shadowTables.add(`${v}_node`);
          shadowTables.add(`${v}_parent`);
          shadowTables.add(`${v}_rowid`);
        }
      }
    } catch {
      // Ignore
    }

    // Filter SpatiaLite system tables and FTS shadow tables
    tablesList = tablesList.reduce<string[]>((acc, n) => {
      if ((excludeSystem && isSpatialiteSystemTable(n)) || shadowTables.has(n)) return acc;
      acc.push(n);
      return acc;
    }, []);

    const tables = [];
    // Batch column fetching to prevent N+1 queries
    const columnsByTable = new Map<string, Record<string, unknown>[]>();
    
    // Determine safe tables vs virtual tables to prevent UNION ALL crashes
    const safeTables: string[] = [];
    const virtualTables: string[] = [];
    
    try {
      const sqlQuery = `SELECT name, sql FROM sqlite_master WHERE type='table'`;
      const sqlResult = await adapter.executeReadQuery(sqlQuery);
      const virtualTableNames = new Set<string>();
      for (const r of sqlResult.rows ?? []) {
        const sql = r["sql"] as string;
        if (sql && /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(sql)) {
          virtualTableNames.add(r["name"] as string);
        }
      }
      
      for (const t of tablesList) {
        if (virtualTableNames.has(t)) {
          virtualTables.push(t);
        } else {
          safeTables.push(t);
        }
      }
    } catch {
      // Fallback: treat all as safe and rely on the catch block if it fails
      safeTables.push(...tablesList);
    }
    
    try {
      const BATCH_SIZE = 50;
      for (let i = 0; i < safeTables.length; i += BATCH_SIZE) {
        const batch = safeTables.slice(i, i + BATCH_SIZE);
        const placeholders = batch.map(() => "?").join(",");
        const query = `
          SELECT m.name as tableName, p.* 
          FROM sqlite_master m
          LEFT JOIN pragma_table_info(m.name) p
          WHERE m.name IN (${placeholders})
          ORDER BY m.name, p.cid
        `;
        const batchResult = await adapter.executeReadQuery(query, batch);
        const rows = batchResult.rows ?? [];
        for (const t of batch) columnsByTable.set(t, []);
        for (const row of rows) {
          const tName = row["tableName"] as string;
          const existing = columnsByTable.get(tName) ?? [];
          existing.push(row);
          columnsByTable.set(tName, existing);
        }
      }
    } catch {
      // If batch fails (should be rare now), individual fallback will handle safe tables
    }

    const missingTables = tablesList.filter((t) => !columnsByTable.has(t));
    if (missingTables.length > 0) {
      const V_BATCH_SIZE = 10;
      for (let i = 0; i < missingTables.length; i += V_BATCH_SIZE) {
        const batch = missingTables.slice(i, i + V_BATCH_SIZE);
        const placeholders = batch.map(() => "?").join(",");
        try {
          const vBatchedResult = await adapter.executeReadQuery(
            `SELECT 
               m.name as tableName, 
               p.*
             FROM sqlite_master m
             JOIN pragma_table_info(m.name) p
             WHERE m.name IN (${placeholders})
             ORDER BY m.name, p.cid`,
            batch
          );
          for (const row of vBatchedResult.rows ?? []) {
            const tName = row["tableName"] as string;
            if (!columnsByTable.has(tName)) {
              columnsByTable.set(tName, []);
            }
            const existing = columnsByTable.get(tName);
            if (existing) {
              existing.push(row);
            }
          }
          // Ensure all tables in batch exist in map even if no columns
          for (const tName of batch) {
            if (!columnsByTable.has(tName)) columnsByTable.set(tName, []);
          }
        } catch {
          // Fallback to sequential queries for this specific batch if JOIN fails
          for (const tableName of batch) {
            try {
              const colResult = await adapter.executeReadQuery(
                `PRAGMA table_info(${quoteIdentifier(tableName)})`,
              );
              columnsByTable.set(tableName, colResult.rows ?? []);
            } catch {
              columnsByTable.set(tableName, []);
            }
          }
        }
      }
    }

    const processedTables = [];
    for (const tableName of tablesList) {
      const tableEntry: Record<string, unknown> = {
        name: tableName,
      };

      if (!compact) {
        try {
          const cols = columnsByTable.get(tableName) ?? [];
          const columns = cols.map((c) => ({
            name: c["name"] as string,
            type: typeof c["type"] === "string" ? c["type"] : "UNKNOWN",
            nullable: (c["notnull"] as number) === 0,
            primaryKey: (c["pk"] as number) > 0,
            defaultValue: c["dflt_value"] ?? undefined,
          }));
          tableEntry["columnCount"] = columns.length;
          tableEntry["columns"] = columns;
        } catch {
          tableEntry["columnCount"] = 0;
        }
      } else {
        try {
          const cols = columnsByTable.get(tableName) ?? [];
          tableEntry["columnCount"] = cols.length;
        } catch {
          tableEntry["columnCount"] = 0;
        }
      }

      processedTables.push(tableEntry);
    }
    tables.push(...processedTables);
    snapshot["tables"] = tables;
    stats.tables = tables.length;
  }

  if (sections.includes("views")) {
    const viewsResult = await adapter.executeReadQuery(
      `SELECT name, sql FROM sqlite_master WHERE type='view' ORDER BY name`,
    );
    const views: { name: string; sql: string }[] = [];
    for (const v of viewsResult.rows ?? []) {
      const name = v["name"] as string;
      if (excludeSystem && isSpatialiteSystemView(name)) continue;
      views.push({ name, sql: v["sql"] as string });
    }
    snapshot["views"] = views;
    stats.views = views.length;
  }

  if (sections.includes("indexes")) {
    const indexResult = await adapter.executeReadQuery(
      `SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY tbl_name, name`,
    );
    const indexes: { name: string; table: string; unique: boolean; sql: string }[] = [];
    for (const idx of indexResult.rows ?? []) {
      const name = idx["name"] as string;
      const table = idx["tbl_name"] as string;
      if (excludeSystem && (isSpatialiteSystemIndex(name) || isSpatialiteSystemTable(table))) continue;
      
      indexes.push({
        name,
        table,
        unique: /CREATE\s+UNIQUE\s+INDEX/i.test((idx["sql"] as string) || ""),
        sql: idx["sql"] as string,
      });
    }
    snapshot["indexes"] = indexes;
    stats.indexes = indexes.length;
  }

  if (sections.includes("triggers")) {
    const trigResult = await adapter.executeReadQuery(
      `SELECT name, tbl_name, sql FROM sqlite_master WHERE type='trigger' ORDER BY tbl_name, name`,
    );
    const triggers: { name: string; table: string; sql: string }[] = [];
    for (const t of trigResult.rows ?? []) {
      const name = t["name"] as string;
      const table = t["tbl_name"] as string;
      if (excludeSystem && isSpatialiteSystemTable(table)) continue;
      
      triggers.push({
        name,
        table,
        sql: t["sql"] as string,
      });
    }
    snapshot["triggers"] = triggers;
    stats.triggers = triggers.length;
  }

  return { snapshot, stats };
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = SchemaSnapshotSchema.parse(params);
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
    },
  };
}
