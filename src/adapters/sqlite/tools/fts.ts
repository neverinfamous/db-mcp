/**
 * SQLite Full-Text Search (FTS5) Tools
 *
 * Create and query FTS5 virtual tables for full-text search.
 * 4 tools total.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../types/index.js";
import { idempotent } from "../../../utils/annotations.js";
import { 
  sanitizeTableName, 
  sanitizeColumnRef 
} from "../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../utils/errors/index.js";
import {
  FtsCreateSchema,
  FtsCreateOutputSchema,
} from "../schemas/fts.js";

import { validateColumnsExist } from "./column-validation.js";

import {
  createFtsSearchTool,
  createFtsMatchInfoTool,
  createFtsHeadlineTool,
} from "./text/fts-search.js";
import { createFtsRebuildTool } from "./text/fts-rebuild.js";
import { isFts5UnavailableError, buildFts5UnavailableError } from "./text/fts-utils.js";

// Utils have been extracted to fts-utils.ts

/**
 * Get all FTS tools
 */
export function getFtsTools(adapter: SqliteAdapter): ToolDefinition[] {
  return [
    createFtsCreateTool(adapter),
    createFtsSearchTool(adapter),
    createFtsRebuildTool(adapter),
    createFtsMatchInfoTool(adapter),
    createFtsHeadlineTool(adapter),
  ];
}

/**
 * Create an FTS5 table
 */
function createFtsCreateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fts_create",
    description: "Create an FTS5 full-text search virtual table.",
    group: "text",
    inputSchema: FtsCreateSchema,
    outputSchema: FtsCreateOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("FTS Create"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = FtsCreateSchema.parse(params);

        const targetTableName = input.tableName || input.ftsTable;
        if (!targetTableName) {
          throw new ValidationError("Must provide either tableName or ftsTable");
        }

        // Use contentTable if specified, otherwise use sourceTable
        const effectiveContentTable = input.contentTable ?? input.sourceTable;

        if (targetTableName === effectiveContentTable) {
          throw new ValidationError(
            "FTS table name cannot be the same as the source table or content table",
          );
        }

        if (new Set(input.columns).size !== input.columns.length) {
          throw new ValidationError(
            "Duplicate column names are not allowed in 'columns'",
          );
        }

        // validate identifiers
        sanitizeTableName(input.sourceTable);
        if (input.contentTable) sanitizeTableName(input.contentTable);

        // Sanitize identifiers to properly support schema.table notation and prevent injection
        const safeTargetTable = sanitizeTableName(targetTableName);
        
        const safeColumns = input.columns.map(c => sanitizeColumnRef(c));

        const targetTableBaseName = targetTableName.split('.').pop() || targetTableName;

        const existingTableQuery = await adapter.executeReadQuery(
          "SELECT sql FROM sqlite_master WHERE name = ?",
          [targetTableBaseName],
        );
        if (existingTableQuery.rows && existingTableQuery.rows.length > 0) {
          const firstRow = existingTableQuery.rows[0];
          const sqlVal = firstRow ? firstRow["sql"] : "";
          const sqlDef = typeof sqlVal === "string" ? sqlVal : "";
          if (!sqlDef.toLowerCase().includes("using fts5")) {
            throw new ValidationError(
              `Table '${targetTableName}' already exists and is not an FTS5 virtual table`,
            );
          }
          // Clean up existing FTS table and its sync triggers before recreating
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS ${sanitizeTableName(targetTableName + "_ai")}`);
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS ${sanitizeTableName(targetTableName + "_ad")}`);
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS ${sanitizeTableName(targetTableName + "_au")}`);
          await adapter.executeQuery(`DROP TABLE ${safeTargetTable}`);
        }

        const columnList = safeColumns.join(", ");
        let options = `tokenize="${input.tokenizer}"`;
        // FTS5 content option must be unquoted if it doesn't need quoting, but FTS5 handles standard identifiers. We'll use the raw name, but we must ensure it's safe.
        // FTS5 external content tables must be in the same schema as the FTS table, and the content= argument takes just the table name without schema prefix.
        const contentTableBaseName = effectiveContentTable.split('.').pop() || effectiveContentTable;
        options += `, content="${contentTableBaseName}"`;

        // Pre-validate that the content table and columns exist before mutating
        await validateColumnsExist(adapter, effectiveContentTable, input.columns);

        const sql = `CREATE VIRTUAL TABLE IF NOT EXISTS ${safeTargetTable} USING fts5(${columnList}, ${options})`;
        await adapter.executeQuery(sql);

        // Create sync triggers for external content FTS tables
        let triggersCreated: string[] = [];
        if (input.createTriggers) {
          const contentTableQuery = await adapter.executeReadQuery(
            "SELECT type, sql FROM sqlite_master WHERE name = ?",
            [contentTableBaseName],
          );
          if (contentTableQuery.rows && contentTableQuery.rows.length > 0) {
            const firstRow = contentTableQuery.rows[0];
            const type = firstRow ? firstRow["type"] : "";
            const sqlDef = firstRow && typeof firstRow["sql"] === "string" ? firstRow["sql"].toLowerCase() : "";
            if (type === "view" || sqlDef.includes("without rowid")) {
              throw new ValidationError(
                `Source table '${effectiveContentTable}' must have a rowid. Views and WITHOUT ROWID tables are not supported for FTS5 sync triggers.`,
              );
            }
          }

          triggersCreated = await createSyncTriggers(
            adapter,
            targetTableName,
            effectiveContentTable,
            input.columns,
          );
        }

        // Populate the FTS index with existing data
        await adapter.executeQuery(
          `INSERT INTO ${safeTargetTable}(${sanitizeColumnRef(targetTableBaseName)}) VALUES('rebuild')`,
        );

        const message = triggersCreated.length
          ? `FTS5 table '${targetTableName}' created with ${triggersCreated.length} sync triggers`
          : `FTS5 table '${targetTableName}' created`;

        return {
          success: true,
          message,
          tableName: targetTableName,
          triggersCreated: triggersCreated.length ? triggersCreated : undefined,
        };
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          const isObj = typeof params === "object" && params !== null;
          const pTableName = isObj ? (Reflect.get(params, "tableName") as unknown) : undefined;
          const pFtsTable = isObj ? (Reflect.get(params, "ftsTable") as unknown) : undefined;
          const tableName = typeof pTableName === "string" ? pTableName : undefined;
          const ftsTable = typeof pFtsTable === "string" ? pFtsTable : undefined;
          return buildFts5UnavailableError(tableName || ftsTable);
        }
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Create INSERT/UPDATE/DELETE triggers to keep FTS5 index in sync with content table
 */
async function createSyncTriggers(
  adapter: SqliteAdapter,
  ftsTable: string,
  contentTable: string,
  columns: string[],
): Promise<string[]> {
  const triggersCreated: string[] = [];
  
  const safeContentTable = sanitizeTableName(contentTable);
  const ftsTableBaseName = ftsTable.split('.').pop() || ftsTable;
  const safeFtsTableTriggerBody = sanitizeTableName(ftsTableBaseName);
  const safeFtsTableCol = sanitizeColumnRef(ftsTableBaseName);
  
  const colList = columns.map((c) => sanitizeColumnRef(c)).join(", ");
  const newColList = columns.map((c) => `NEW.${sanitizeColumnRef(c)}`).join(", ");
  const oldColList = columns.map((c) => `OLD.${sanitizeColumnRef(c)}`).join(", ");

  // INSERT trigger - add new row to FTS index
  const insertTriggerName = `${ftsTable}_ai`;
  const insertTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${sanitizeTableName(insertTriggerName)} AFTER INSERT ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(rowid, ${colList}) VALUES (NEW.rowid, ${newColList});
    END;
  `;
  await adapter.rawQuery(insertTrigger, undefined);
  triggersCreated.push(insertTriggerName);

  // DELETE trigger - remove row from FTS index
  const deleteTriggerName = `${ftsTable}_ad`;
  const deleteTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${sanitizeTableName(deleteTriggerName)} AFTER DELETE ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(${safeFtsTableCol}, rowid, ${colList}) VALUES('delete', OLD.rowid, ${oldColList});
    END;
  `;
  await adapter.rawQuery(deleteTrigger, undefined);
  triggersCreated.push(deleteTriggerName);

  // UPDATE trigger - delete old entry and insert new one
  const updateTriggerName = `${ftsTable}_au`;
  const updateTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${sanitizeTableName(updateTriggerName)} AFTER UPDATE ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(${safeFtsTableCol}, rowid, ${colList}) VALUES('delete', OLD.rowid, ${oldColList});
      INSERT INTO ${safeFtsTableTriggerBody}(rowid, ${colList}) VALUES (NEW.rowid, ${newColList});
    END;
  `;
  await adapter.rawQuery(updateTrigger, undefined);
  triggersCreated.push(updateTriggerName);

  return triggersCreated;
}

// Search, Match Info, and Headline tools have been extracted to fts-search.ts
