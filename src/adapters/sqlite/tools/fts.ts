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
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier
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
import { isFts5UnavailableError, throwFts5UnavailableError } from "./text/fts-utils.js";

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

        if (effectiveContentTable?.toLowerCase() === targetTableName.toLowerCase()) {
          throw new ValidationError(
            "FTS table name cannot be the same as the source table or content table",
          );
        }

        const lowerColumns = input.columns.map(c => c.toLowerCase());
        if (new Set(lowerColumns).size !== input.columns.length) {
          throw new ValidationError(
            "Duplicate column names are not allowed in 'columns'",
          );
        }

        // Quote identifiers to properly support schema.table notation and prevent injection
        const safeTargetTable = quoteIdentifier(targetTableName);
        
        const parsedColumns = input.columns.map(c => parseTableReference(c).table);
        const safeColumns = parsedColumns.map(c => quoteSingleIdentifier(c));

        const targetParsed = parseTableReference(targetTableName);
        const tSchema = targetParsed.schema ?? null;
        const targetTableBaseName = targetParsed.table;
        
        let pragmaQuery = "SELECT type FROM pragma_table_list WHERE LOWER(name) = LOWER(?)";
        const pragmaParams: unknown[] = [targetTableBaseName];
        if (tSchema) {
           pragmaQuery = "SELECT type FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)";
           pragmaParams.length = 0;
           pragmaParams.push(tSchema, targetTableBaseName);
        }

        const existingTableQuery = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
        if (existingTableQuery.rows && existingTableQuery.rows.length > 0) {
          const firstRow = existingTableQuery.rows[0];
          const typeVal = firstRow ? firstRow["type"] : "";
          if (typeVal !== "virtual") {
            throw new ValidationError(
              `Table '${targetTableName}' already exists and is not an FTS5 virtual table`,
            );
          }
          // Clean up existing FTS table and its sync triggers before recreating
          const dropParsed = parseTableReference(targetTableName);
          const dropSchemaStr = dropParsed.schema ? `${quoteSingleIdentifier(dropParsed.schema)}.` : "";
          const dropBaseName = dropParsed.table;
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_ai`)}`);
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_ad`)}`);
          await adapter.executeQuery(`DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_au`)}`);
          await adapter.executeQuery(`DROP TABLE ${safeTargetTable}`);
        }

        const columnList = safeColumns.join(", ");
        let options = `tokenize="${input.tokenizer}"`;
        if (input.prefix) {
          options += `, prefix='${input.prefix}'`;
        }
        if (input.detail && input.detail !== "full") {
          options += `, detail=${input.detail}`;
        }
        if (input.columnsize !== undefined && input.columnsize !== 1) {
          options += `, columnsize=${input.columnsize}`;
        }

        let resolvedContentTable: string | undefined;
        let triggersCreated: string[] = [];

        if (effectiveContentTable) {
          const contentParsed = parseTableReference(effectiveContentTable);
          resolvedContentTable = effectiveContentTable;
          
          const effectiveTSchema = tSchema || "main";
          const effectiveCSchema = contentParsed.schema || "main";
          
          if (effectiveCSchema.toLowerCase() !== effectiveTSchema.toLowerCase()) {
            throw new ValidationError(`FTS table '${targetTableName}' and content table '${effectiveContentTable}' must be in the same schema.`);
          }
          
          if (!contentParsed.schema && tSchema) {
            resolvedContentTable = `${tSchema}.${contentParsed.table}`;
          }
          
          const cSchema = contentParsed.schema ?? tSchema;
          const baseContentName = contentParsed.table;

          // Pre-validate that the content table and columns exist before mutating
          await validateColumnsExist(adapter, resolvedContentTable, input.columns);

          // FTS5 external content tables must be in the same schema as the FTS table, and the content= argument takes just the table name without schema prefix.
          options += `, content=${quoteSingleIdentifier(baseContentName)}`;

          let contentPragmaQuery = "SELECT type, wr FROM pragma_table_list WHERE LOWER(name) = LOWER(?)";
          const contentPragmaParams: unknown[] = [baseContentName];
          if (cSchema) {
             contentPragmaQuery = "SELECT type, wr FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)";
             contentPragmaParams.length = 0;
             contentPragmaParams.push(cSchema, baseContentName);
          }

          const contentTableQuery = await adapter.executeReadQuery(
            contentPragmaQuery,
            contentPragmaParams,
          );
          
          if (contentTableQuery.rows && contentTableQuery.rows.length > 0) {
            const firstRow = contentTableQuery.rows[0];
            const type = firstRow ? firstRow["type"] : "";
            const wr = firstRow ? firstRow["wr"] : 0;
            if (wr === 1) {
              throw new ValidationError(
                `Source table '${effectiveContentTable}' must have a rowid. WITHOUT ROWID tables are not supported for FTS5 external content.`,
              );
            }
            if (type === "view") {
              throw new ValidationError(
                `Views are not supported for FTS5 external content (views lack a native rowid required for the rebuild step).`,
              );
            }
            if (type === "virtual") {
              throw new ValidationError(
                `Virtual tables are not supported for FTS5 external content (cannot create triggers on virtual tables).`,
              );
            }
          }
        }

        const sql = `CREATE VIRTUAL TABLE IF NOT EXISTS ${safeTargetTable} USING fts5(${columnList}, ${options})`;
        await adapter.executeQuery(sql);

        if (effectiveContentTable && resolvedContentTable) {
          // Create sync triggers for external content FTS tables
          if (input.createTriggers) {
            triggersCreated = await createSyncTriggers(
              adapter,
              targetTableName,
              resolvedContentTable,
              input.columns,
            );
          }

          // Populate the FTS index with existing data
          await adapter.executeQuery(
            `INSERT INTO ${safeTargetTable}(${quoteSingleIdentifier(targetTableBaseName)}) VALUES('rebuild')`,
          );
        }

        const message = !effectiveContentTable
          ? `Standalone FTS5 table '${targetTableName}' created`
          : triggersCreated.length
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
          throwFts5UnavailableError();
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
  
  const safeContentTable = quoteIdentifier(contentTable);
  const ftsParsed = parseTableReference(ftsTable);
  const ftsTableBaseName = ftsParsed.table;
  const schemaPrefix = ftsParsed.schema ? `${ftsParsed.schema}.` : "";
  const safeSchemaPrefix = ftsParsed.schema ? `${quoteSingleIdentifier(ftsParsed.schema)}.` : "";
  const safeFtsTableTriggerBody = quoteSingleIdentifier(ftsTableBaseName);
  const safeFtsTableCol = quoteSingleIdentifier(ftsTableBaseName);
  
  const parsedColumns = columns.map(c => parseTableReference(c).table);
  const colList = parsedColumns.map((c) => quoteSingleIdentifier(c)).join(", ");
  const newColList = parsedColumns.map((c) => `NEW.${quoteSingleIdentifier(c)}`).join(", ");
  const oldColList = parsedColumns.map((c) => `OLD.${quoteSingleIdentifier(c)}`).join(", ");

  // INSERT trigger - add new row to FTS index
  const insertTriggerName = `${schemaPrefix}${ftsTableBaseName}_ai`;
  const safeInsertTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_ai`)}`;
  const insertTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeInsertTriggerName} AFTER INSERT ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(rowid, ${colList}) VALUES (NEW.rowid, ${newColList});
    END;
  `;
  await adapter.rawQuery(insertTrigger, undefined);
  triggersCreated.push(insertTriggerName);

  // DELETE trigger - remove row from FTS index
  const deleteTriggerName = `${schemaPrefix}${ftsTableBaseName}_ad`;
  const safeDeleteTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_ad`)}`;
  const deleteTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeDeleteTriggerName} AFTER DELETE ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(${safeFtsTableCol}, rowid, ${colList}) VALUES('delete', OLD.rowid, ${oldColList});
    END;
  `;
  await adapter.rawQuery(deleteTrigger, undefined);
  triggersCreated.push(deleteTriggerName);

  // UPDATE trigger - delete old entry and insert new one
  const updateTriggerName = `${schemaPrefix}${ftsTableBaseName}_au`;
  const safeUpdateTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_au`)}`;
  const updateTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeUpdateTriggerName} AFTER UPDATE ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(${safeFtsTableCol}, rowid, ${colList}) VALUES('delete', OLD.rowid, ${oldColList});
      INSERT INTO ${safeFtsTableTriggerBody}(rowid, ${colList}) VALUES (NEW.rowid, ${newColList});
    END;
  `;
  await adapter.rawQuery(updateTrigger, undefined);
  triggersCreated.push(updateTriggerName);

  return triggersCreated;
}

// Search, Match Info, and Headline tools have been extracted to fts-search.ts
