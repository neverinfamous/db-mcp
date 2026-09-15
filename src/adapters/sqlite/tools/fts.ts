/**
 * SQLite Full-Text Search (FTS5) Tools
 *
 * Create and query FTS5 virtual tables for full-text search.
 * 4 tools total.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../types/index.js";
import { idempotent } from "../../../utils/annotations.js";
import { sanitizeIdentifier } from "../../../utils/index.js";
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

        // Validate identifiers (FTS5 uses raw column names, not quoted)
        sanitizeIdentifier(targetTableName);
        sanitizeIdentifier(input.sourceTable);
        sanitizeIdentifier(effectiveContentTable);
        for (const col of input.columns) {
          sanitizeIdentifier(col);
        }

        const existingTableQuery = await adapter.executeReadQuery(
          "SELECT sql FROM sqlite_master WHERE name = ?",
          [targetTableName],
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
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS "${targetTableName}_ai"`);
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS "${targetTableName}_ad"`);
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS "${targetTableName}_au"`);
          await adapter.executeQuery(`DROP TABLE "${targetTableName}"`);
        }

        const columnList = input.columns.map((c) => `"${c}"`).join(", ");
        let options = `tokenize="${input.tokenizer}"`;
        options += `, content="${effectiveContentTable}"`;

        // Pre-validate that the content table and columns exist before mutating
        await validateColumnsExist(adapter, effectiveContentTable, input.columns);

        const sql = `CREATE VIRTUAL TABLE IF NOT EXISTS "${targetTableName}" USING fts5(${columnList}, ${options})`;
        await adapter.executeQuery(sql);

        // Create sync triggers for external content FTS tables
        let triggersCreated: string[] = [];
        if (input.createTriggers) {
          triggersCreated = await createSyncTriggers(
            adapter,
            targetTableName,
            effectiveContentTable,
            input.columns,
          );
        }

        // Populate the FTS index with existing data
        await adapter.executeQuery(
          `INSERT INTO "${targetTableName}"("${targetTableName}") VALUES('rebuild')`,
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
  const colList = columns.map((c) => `"${c}"`).join(", ");
  const newColList = columns.map((c) => `NEW."${c}"`).join(", ");
  const oldColList = columns.map((c) => `OLD."${c}"`).join(", ");

  // INSERT trigger - add new row to FTS index
  const insertTriggerName = `${ftsTable}_ai`;
  const insertTrigger = `
    CREATE TRIGGER IF NOT EXISTS "${insertTriggerName}" AFTER INSERT ON "${contentTable}" BEGIN
      INSERT INTO "${ftsTable}"(rowid, ${colList}) VALUES (NEW.rowid, ${newColList});
    END;
  `;
  await adapter.rawQuery(insertTrigger, undefined);
  triggersCreated.push(insertTriggerName);

  // DELETE trigger - remove row from FTS index
  const deleteTriggerName = `${ftsTable}_ad`;
  const deleteTrigger = `
    CREATE TRIGGER IF NOT EXISTS "${deleteTriggerName}" AFTER DELETE ON "${contentTable}" BEGIN
      INSERT INTO "${ftsTable}"("${ftsTable}", rowid, ${colList}) VALUES('delete', OLD.rowid, ${oldColList});
    END;
  `;
  await adapter.rawQuery(deleteTrigger, undefined);
  triggersCreated.push(deleteTriggerName);

  // UPDATE trigger - delete old entry and insert new one
  const updateTriggerName = `${ftsTable}_au`;
  const updateTrigger = `
    CREATE TRIGGER IF NOT EXISTS "${updateTriggerName}" AFTER UPDATE ON "${contentTable}" BEGIN
      INSERT INTO "${ftsTable}"("${ftsTable}", rowid, ${colList}) VALUES('delete', OLD.rowid, ${oldColList});
      INSERT INTO "${ftsTable}"(rowid, ${colList}) VALUES (NEW.rowid, ${newColList});
    END;
  `;
  await adapter.rawQuery(updateTrigger, undefined);
  triggersCreated.push(updateTriggerName);

  return triggersCreated;
}

// Search, Match Info, and Headline tools have been extracted to fts-search.ts
