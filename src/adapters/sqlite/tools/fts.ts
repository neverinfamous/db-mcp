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
  quoteSingleIdentifier,
  unquoteIdentifier
} from "../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../utils/errors/index.js";
import {
  FtsCreateSchema,
  FtsCreateOutputSchema,
} from "../schemas/fts.js";

import {
  validateTableExists,
  validateColumnsExist,
  validateIdentifierReference,
} from "./column-validation.js";
import {
  getTableColumnSet,
  resolveBareColumnName,
} from "./text/helpers.js";

import {
  createFtsSearchTool,
  createFtsMatchInfoTool,
  createFtsHeadlineTool,
} from "./text/fts-search.js";
import { createFtsRebuildTool } from "./text/fts-rebuild.js";
import { isFts5Available, isFts5UnavailableError, createFts5UnavailableError } from "./text/fts-utils.js";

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

        if (!isFts5Available(adapter)) {
          return formatHandlerError(createFts5UnavailableError());
        }

        const rawTargetTableName = input.tableName || input.ftsTable;
        let targetTableName = rawTargetTableName?.trim();
        if (!targetTableName || targetTableName.length === 0) {
          throw new ValidationError("Must provide either tableName or ftsTable");
        }
        validateIdentifierReference(targetTableName);

        if (input.prefix !== undefined) {
          const trimmedPrefix = input.prefix.trim();
          if (
            trimmedPrefix.length === 0 ||
            !/^\d+(?:\s+\d+)*$/.test(trimmedPrefix) ||
            trimmedPrefix.split(/\s+/).some((tok) => {
              const n = Number(tok);
              return !Number.isInteger(n) || n < 1 || n > 999;
            })
          ) {
            throw new ValidationError(
              "Invalid prefix parameter: must be one or more positive integers between 1 and 999 (e.g. '2' or '2 3')",
            );
          }
        }

        // Use contentTable if specified, otherwise use sourceTable
        const rawContentTable = input.contentTable ?? input.sourceTable;
        let effectiveContentTable = rawContentTable?.trim();
        const trimmedInputColumns = input.columns.map((c) => c.trim());

        if (effectiveContentTable?.toLowerCase() === targetTableName.toLowerCase()) {
          throw new ValidationError(
            "FTS table name cannot be the same as the source table or content table",
          );
        }

        let explicitSchema: string | null = null;
        if (input.schema !== undefined) {
          validateIdentifierReference(input.schema.trim());
          const cleanSchema = unquoteIdentifier(input.schema.trim());
          const dbList = await adapter.executeReadQuery("PRAGMA database_list");
          const knownSchemas = new Set<string>(["main", "temp"]);
          for (const r of dbList.rows ?? []) {
            if (typeof r["name"] === "string" && r["name"] !== "") {
              knownSchemas.add(r["name"]);
            }
          }
          let matchedSchema: string | undefined;
          for (const s of knownSchemas) {
            if (s.toLowerCase() === cleanSchema.toLowerCase()) {
              matchedSchema = s;
              break;
            }
          }
          if (
            matchedSchema === undefined &&
            parseTableReference(targetTableName).schema === undefined
          ) {
            const cleanTargetCandidate = unquoteIdentifier(targetTableName);
            for (const s of knownSchemas) {
              if (s.toLowerCase() === cleanTargetCandidate.toLowerCase()) {
                matchedSchema = s;
                targetTableName = input.schema.trim();
                validateIdentifierReference(targetTableName);
                break;
              }
            }
          }
          if (matchedSchema === undefined) {
            throw new ValidationError(
              `Database schema '${cleanSchema}' does not exist`,
              "INVALID_SCHEMA",
              {
                suggestion:
                  "Run PRAGMA database_list to see attached database schemas.",
              },
            );
          }
          explicitSchema = matchedSchema;
        } else if (
          effectiveContentTable &&
          parseTableReference(targetTableName).schema === undefined
        ) {
          const cleanCandidateSchema = unquoteIdentifier(targetTableName);
          const cleanContentCandidate = unquoteIdentifier(effectiveContentTable);
          const dbList = await adapter.executeReadQuery("PRAGMA database_list");
          let matchedAttachedSchema: string | undefined;
          let matchedContentAsSchema: string | undefined;
          for (const r of dbList.rows ?? []) {
            if (typeof r["name"] === "string" && r["name"] !== "") {
              if (r["name"].toLowerCase() === cleanCandidateSchema.toLowerCase()) {
                matchedAttachedSchema = r["name"];
              }
              if (r["name"].toLowerCase() === cleanContentCandidate.toLowerCase()) {
                matchedContentAsSchema = r["name"];
              }
            }
          }
          if (matchedAttachedSchema !== undefined) {
            const candidateContentBase = unquoteIdentifier(effectiveContentTable);
            const mainSourceCheck = await adapter.executeReadQuery(
              "SELECT type FROM pragma_table_list WHERE LOWER(schema) = 'main' AND LOWER(name) = LOWER(?) AND type != 'virtual'",
              [candidateContentBase],
            );
            if (!mainSourceCheck.rows || mainSourceCheck.rows.length === 0) {
              explicitSchema = matchedAttachedSchema;
              targetTableName = effectiveContentTable;
              effectiveContentTable = undefined;
              validateIdentifierReference(targetTableName);
            }
          } else if (matchedContentAsSchema !== undefined) {
            const mainSourceCheck = await adapter.executeReadQuery(
              "SELECT type FROM pragma_table_list WHERE LOWER(schema) = 'main' AND LOWER(name) = LOWER(?) AND type != 'virtual'",
              [cleanContentCandidate],
            );
            if (!mainSourceCheck.rows || mainSourceCheck.rows.length === 0) {
              explicitSchema = matchedContentAsSchema;
              effectiveContentTable = undefined;
            }
          }
        }

        const targetParsed = parseTableReference(targetTableName);
        let tSchema: string | null = null;
        let targetTableBaseName = targetParsed.table;
        let safeTargetTable = "";

        if (targetParsed.schema !== undefined) {
          if (targetParsed.schema !== "") {
            const dbList = await adapter.executeReadQuery("PRAGMA database_list");
            const isRealSchema = (dbList.rows ?? []).some(
              (r) =>
                String(r["name"]).toLowerCase() ===
                targetParsed.schema?.toLowerCase(),
            );
            if (isRealSchema) {
              tSchema = targetParsed.schema;
              if (
                explicitSchema !== null &&
                tSchema.toLowerCase() !== explicitSchema.toLowerCase()
              ) {
                throw new ValidationError(
                  `FTS table '${targetTableName}' and schema '${explicitSchema}' must be in the same schema.`,
                );
              }
              safeTargetTable = `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
            } else {
              targetTableBaseName = unquoteIdentifier(targetTableName);
              if (explicitSchema !== null) {
                tSchema = explicitSchema;
                safeTargetTable = `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
              } else {
                safeTargetTable = quoteSingleIdentifier(targetTableBaseName);
              }
            }
          } else {
            targetTableBaseName = unquoteIdentifier(targetTableName);
            if (explicitSchema !== null) {
              tSchema = explicitSchema;
              safeTargetTable = `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
            } else {
              safeTargetTable = quoteSingleIdentifier(targetTableBaseName);
            }
          }
        } else {
          const innerTargetParsed = parseTableReference(
            unquoteIdentifier(targetTableName),
          );
          if (
            innerTargetParsed.schema !== undefined &&
            innerTargetParsed.schema !== "" &&
            innerTargetParsed.table.trim() !== ""
          ) {
            const dbList = await adapter.executeReadQuery(
              "PRAGMA database_list",
            );
            const matchedInnerSchema = (dbList.rows ?? []).find(
              (r) =>
                typeof r["name"] === "string" &&
                r["name"].toLowerCase() ===
                  innerTargetParsed.schema?.toLowerCase(),
            );
            if (
              matchedInnerSchema !== undefined &&
              typeof matchedInnerSchema["name"] === "string"
            ) {
              tSchema = matchedInnerSchema["name"];
              if (
                explicitSchema !== null &&
                tSchema.toLowerCase() !== explicitSchema.toLowerCase()
              ) {
                throw new ValidationError(
                  `FTS table '${targetTableName}' and schema '${explicitSchema}' must be in the same schema.`,
                );
              }
              targetTableBaseName = innerTargetParsed.table;
              safeTargetTable = `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
            }
          }
          if (safeTargetTable === "") {
            if (explicitSchema !== null) {
              tSchema = explicitSchema;
              safeTargetTable = `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
            } else {
              safeTargetTable = quoteSingleIdentifier(targetTableBaseName);
            }
          }
        }

        if (targetTableBaseName.toLowerCase().startsWith("sqlite_")) {
          throw new ValidationError(
            `Table name '${targetTableBaseName}' is reserved by SQLite for internal use (cannot start with 'sqlite_').`,
          );
        }

        let effectiveTSchema = tSchema ?? "main";
        const checkTargetExistsAsFts5 = async (
          schemaToCheck: string,
        ): Promise<boolean> => {
          const existingTableQuery = await adapter.executeReadQuery(
            "SELECT type FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
            [schemaToCheck, targetTableBaseName],
          );
          const exists =
            existingTableQuery.rows !== undefined &&
            existingTableQuery.rows.length > 0;
          if (exists) {
            const firstRow = existingTableQuery.rows?.[0];
            const typeVal = firstRow ? firstRow["type"] : "";
            if (typeVal !== "virtual") {
              throw new ValidationError(
                `Table '${targetTableName}' already exists and is not an FTS5 virtual table`,
              );
            }
            const masterTable =
              schemaToCheck.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : `${quoteSingleIdentifier(schemaToCheck)}.sqlite_master`;
            const sqlCheck = await adapter.executeReadQuery(
              `SELECT sql FROM ${masterTable} WHERE type = 'table' AND LOWER(name) = LOWER(?)`,
              [targetTableBaseName],
            );
            const rawCreateSql = sqlCheck.rows?.[0]?.["sql"];
            const createSql =
              typeof rawCreateSql === "string" ? rawCreateSql : "";
            if (!/\busing\s+fts5\b/i.test(createSql)) {
              throw new ValidationError(
                `Table '${targetTableName}' already exists and is not an FTS5 virtual table`,
              );
            }
          }
          return exists;
        };

        let targetExistsAsFts5 = false;

        let options = `tokenize="${input.tokenizer}"`;
        if (input.prefix) {
          options += `, prefix='${input.prefix.trim()}'`;
        }
        if (input.detail && input.detail !== "full") {
          options += `, detail=${input.detail}`;
        }
        if (input.columnsize !== undefined && input.columnsize !== 1) {
          options += `, columnsize=${input.columnsize}`;
        }

        let resolvedContentTable: string | undefined;
        let safeContentTable: string | undefined;
        let safeContentRowidExpr = "rowid";
        let triggersCreated: string[] = [];
        let cleanColumns: string[];

        if (effectiveContentTable) {
          let contentTableRefToValidate = effectiveContentTable;
          const preferredSchema = explicitSchema ?? tSchema;
          if (
            preferredSchema !== null &&
            parseTableReference(effectiveContentTable).schema === undefined
          ) {
            const candidateBase = unquoteIdentifier(effectiveContentTable);
            const explicitCheck = await adapter.executeReadQuery(
              "SELECT name FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
              [preferredSchema, candidateBase],
            );
            if (explicitCheck.rows && explicitCheck.rows.length > 0) {
              contentTableRefToValidate = `${quoteSingleIdentifier(preferredSchema)}.${quoteSingleIdentifier(candidateBase)}`;
            }
          }
          const resolvedContent = await validateTableExists(
            adapter,
            contentTableRefToValidate,
          );
          const cSchema = resolvedContent.schema;
          const baseContentName = resolvedContent.table;
          resolvedContentTable = contentTableRefToValidate;

          const effectiveCSchema = cSchema || "main";

          if (
            tSchema === null &&
            effectiveCSchema.toLowerCase() !== "main"
          ) {
            tSchema = effectiveCSchema;
            effectiveTSchema = effectiveCSchema;
          }

          if (effectiveCSchema.toLowerCase() !== effectiveTSchema.toLowerCase()) {
            throw new ValidationError(
              `FTS table '${targetTableName}' and content table '${effectiveContentTable}' must be in the same schema.`,
            );
          }

          safeTargetTable = `${quoteSingleIdentifier(effectiveTSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
          targetExistsAsFts5 =
            await checkTargetExistsAsFts5(effectiveTSchema);

          if (baseContentName.toLowerCase() === targetTableBaseName.toLowerCase()) {
            throw new ValidationError(
              "FTS table name cannot be the same as the source table or content table",
            );
          }

          if (baseContentName.toLowerCase().startsWith("sqlite_")) {
            throw new ValidationError(
              `System tables ('${effectiveContentTable}') are not supported for FTS5 external content (cannot create triggers on system tables).`,
            );
          }

          const ftsShadowNames = [
            "_data",
            "_idx",
            "_content",
            "_docsize",
            "_config",
          ].map((suffix) => `${targetTableBaseName.toLowerCase()}${suffix}`);
          if (ftsShadowNames.includes(baseContentName.toLowerCase())) {
            throw new ValidationError(
              `FTS table '${targetTableName}' cannot use '${effectiveContentTable}' as its content table because '${baseContentName}' conflicts with an FTS5 internal shadow table name.`,
            );
          }

          safeContentTable =
            cSchema &&
            cSchema.toLowerCase() !== "main" &&
            cSchema.toLowerCase() !== "temp"
              ? `${quoteSingleIdentifier(cSchema)}.${quoteSingleIdentifier(baseContentName)}`
              : quoteSingleIdentifier(baseContentName);

          if (!parseTableReference(resolvedContentTable).schema && tSchema) {
            resolvedContentTable = `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(baseContentName)}`;
          }

          // Pre-validate that the content table and columns exist before mutating
          const validatedColumns = await validateColumnsExist(
            adapter,
            resolvedContentTable,
            trimmedInputColumns,
          );

          const existingColumns = await getTableColumnSet(
            adapter,
            resolvedContent,
          );
          cleanColumns = validatedColumns.map((c) =>
            resolveBareColumnName(
              c,
              baseContentName,
              existingColumns,
              resolvedContent.schema,
            ),
          );

          // FTS5 external content tables must be in the same schema as the FTS table, and the content= argument takes just the table name without schema prefix.
          options += `, content=${quoteSingleIdentifier(baseContentName)}`;

          const contentTableQuery = await adapter.executeReadQuery(
            "SELECT type, wr FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
            [effectiveCSchema, baseContentName],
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
            if (type === "shadow") {
              throw new ValidationError(
                `Shadow tables ('${effectiveContentTable}') are not supported for FTS5 external content (cannot create triggers on shadow tables).`,
              );
            }
          }

          // Check if the content table has a user-defined 'rowid' column that shadows the native rowid (including VIRTUAL/STORED generated columns)
          const colInfoQuery = await adapter.executeReadQuery(
            `SELECT name, type, pk, hidden FROM ${quoteSingleIdentifier(effectiveCSchema)}.pragma_table_xinfo(?)`,
            [baseContentName],
          );
          const colInfos = (colInfoQuery.rows ?? []).filter(
            (r) => Number(r["hidden"] ?? 0) !== 1,
          );
          const pkCols = colInfos.filter((r) => Number(r["pk"]) > 0);
          const isSinglePk = pkCols.length === 1;
          const rowidColInfo = colInfos.find(
            (r) => String(r["name"]).toLowerCase() === "rowid",
          );
          if (rowidColInfo !== undefined) {
            const rowidTypeStr =
              typeof rowidColInfo["type"] === "string"
                ? rowidColInfo["type"].trim()
                : "";
            const isRowidIpk =
              isSinglePk &&
              Number(rowidColInfo["pk"]) === 1 &&
              Number(rowidColInfo["hidden"] ?? 0) === 0 &&
              /^integer$/i.test(rowidTypeStr);
            if (!isRowidIpk) {
              const ipkCol = isSinglePk
                ? colInfos.find((r) => {
                    const tStr =
                      typeof r["type"] === "string" ? r["type"].trim() : "";
                    return Number(r["pk"]) === 1 && /^integer$/i.test(tStr);
                  })
                : undefined;
              const existingLowerNames = new Set(
                colInfos.map((r) => String(r["name"]).toLowerCase()),
              );
              let fallbackRowidCol: string | undefined;
              if (ipkCol !== undefined) {
                fallbackRowidCol = String(ipkCol["name"]);
              } else if (!existingLowerNames.has("_rowid_")) {
                fallbackRowidCol = "_rowid_";
              } else if (!existingLowerNames.has("oid")) {
                fallbackRowidCol = "oid";
              }
              if (fallbackRowidCol === undefined) {
                throw new ValidationError(
                  `Source table '${effectiveContentTable}' shadows 'rowid', '_rowid_', and 'oid' without an INTEGER PRIMARY KEY required by FTS5.`,
                );
              }
              safeContentRowidExpr = quoteSingleIdentifier(fallbackRowidCol);
              options += `, content_rowid=${safeContentRowidExpr}`;
            }
          }
        } else {
          safeTargetTable = `${quoteSingleIdentifier(effectiveTSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
          targetExistsAsFts5 =
            await checkTargetExistsAsFts5(effectiveTSchema);
          for (const col of trimmedInputColumns) {
            validateIdentifierReference(col);
          }
          cleanColumns = trimmedInputColumns.map((c) => unquoteIdentifier(c));
        }

        const lowerColumns = cleanColumns.map((c) => c.toLowerCase());
        if (new Set(lowerColumns).size !== cleanColumns.length) {
          throw new ValidationError(
            "Duplicate column names are not allowed in 'columns'",
          );
        }

        // Pre-validate reserved FTS5 column names before dropping any existing FTS5 table
        const lowerTargetBase = targetTableBaseName.toLowerCase();
        for (const col of cleanColumns) {
          const lowerCol = col.toLowerCase();
          if (lowerCol === "rowid" || lowerCol === "rank") {
            throw new ValidationError(
              `Column name '${col}' is reserved by FTS5 and cannot be indexed directly.`,
            );
          }
          if (lowerCol === lowerTargetBase) {
            throw new ValidationError(
              `Column name '${col}' cannot be the same as the FTS5 table name '${targetTableBaseName}'.`,
            );
          }
        }

        const safeColumns = cleanColumns.map((c) => quoteSingleIdentifier(c));

        if (targetExistsAsFts5) {
          // Clean up existing FTS table and its sync triggers before recreating
          const dropSchemaStr = `${quoteSingleIdentifier(effectiveTSchema)}.`;
          const dropBaseName = targetTableBaseName;
          await adapter.executeQuery(
            `DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_ai`)}`,
          );
          await adapter.executeQuery(
            `DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_ad`)}`,
          );
          await adapter.executeQuery(
            `DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_au`)}`,
          );
          await adapter.executeQuery(`DROP TABLE ${safeTargetTable}`);
        }

        const columnList = safeColumns.join(", ");
        const sql = `CREATE VIRTUAL TABLE IF NOT EXISTS ${safeTargetTable} USING fts5(${columnList}, ${options})`;
        await adapter.executeQuery(sql);

        if (effectiveContentTable && resolvedContentTable) {
          // Create sync triggers for external content FTS tables
          if (input.createTriggers) {
            triggersCreated = await createSyncTriggers(
              adapter,
              targetTableName,
              resolvedContentTable,
              cleanColumns,
              tSchema,
              targetTableBaseName,
              safeContentTable,
              safeContentRowidExpr,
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
          return formatHandlerError(createFts5UnavailableError());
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
  cleanColumns: string[],
  tSchema?: string | null,
  targetTableBaseName?: string,
  safeContentTableArg?: string,
  safeRowidExpr = "rowid",
): Promise<string[]> {
  const triggersCreated: string[] = [];

  const ftsParsed = parseTableReference(ftsTable);
  const ftsTableBaseName = targetTableBaseName ?? ftsParsed.table;
  const effectiveTSchema = tSchema !== undefined ? tSchema : (ftsParsed.schema ?? null);
  const schemaPrefix = effectiveTSchema ? `${effectiveTSchema}.` : "";
  const sqlSchema = effectiveTSchema ?? "main";
  const safeSchemaPrefix = `${quoteSingleIdentifier(sqlSchema)}.`;
  const safeFtsTableTriggerBody = quoteSingleIdentifier(ftsTableBaseName);
  const safeFtsTableCol = quoteSingleIdentifier(ftsTableBaseName);

  let safeContentTable = safeContentTableArg;
  if (!safeContentTable) {
    const cParsed = parseTableReference(contentTable);
    safeContentTable = cParsed.schema
      ? `${quoteSingleIdentifier(cParsed.schema)}.${quoteSingleIdentifier(cParsed.table)}`
      : quoteSingleIdentifier(cParsed.table);
  }

  const colList = cleanColumns.map((c) => quoteSingleIdentifier(c)).join(", ");
  const newColList = cleanColumns.map((c) => `NEW.${quoteSingleIdentifier(c)}`).join(", ");
  const oldColList = cleanColumns.map((c) => `OLD.${quoteSingleIdentifier(c)}`).join(", ");

  // INSERT trigger - add new row to FTS index
  const insertTriggerName = `${schemaPrefix}${ftsTableBaseName}_ai`;
  const safeInsertTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_ai`)}`;
  const insertTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeInsertTriggerName} AFTER INSERT ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(rowid, ${colList}) VALUES (NEW.${safeRowidExpr}, ${newColList});
    END;
  `;
  await adapter.rawQuery(insertTrigger, undefined);
  triggersCreated.push(insertTriggerName);

  // DELETE trigger - remove row from FTS index
  const deleteTriggerName = `${schemaPrefix}${ftsTableBaseName}_ad`;
  const safeDeleteTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_ad`)}`;
  const deleteTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeDeleteTriggerName} AFTER DELETE ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(${safeFtsTableCol}, rowid, ${colList}) VALUES('delete', OLD.${safeRowidExpr}, ${oldColList});
    END;
  `;
  await adapter.rawQuery(deleteTrigger, undefined);
  triggersCreated.push(deleteTriggerName);

  // UPDATE trigger - delete old entry and insert new one
  const updateTriggerName = `${schemaPrefix}${ftsTableBaseName}_au`;
  const safeUpdateTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_au`)}`;
  const updateTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeUpdateTriggerName} AFTER UPDATE ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(${safeFtsTableCol}, rowid, ${colList}) VALUES('delete', OLD.${safeRowidExpr}, ${oldColList});
      INSERT INTO ${safeFtsTableTriggerBody}(rowid, ${colList}) VALUES (NEW.${safeRowidExpr}, ${newColList});
    END;
  `;
  await adapter.rawQuery(updateTrigger, undefined);
  triggersCreated.push(updateTriggerName);

  return triggersCreated;
}

// Search, Match Info, and Headline tools have been extracted to fts-search.ts
