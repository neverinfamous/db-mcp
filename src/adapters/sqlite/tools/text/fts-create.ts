/**
 * FTS5 Create Tool
 *
 * Creates standalone or external-content FTS5 virtual tables with optional sync triggers.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  FtsCreateCodeModeValidationSchema,
  FtsCreateOutputSchema,
  FtsCreateSchema,
  FtsCreateValidationSchema,
} from "../../schemas/fts.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import {
  validateTableExists,
  validateColumnsExist,
  validateIdentifierReference,
} from "../column-validation.js";
import {
  getTableColumnSet,
  resolveBareColumnName,
} from "./helpers.js";
import {
  isFts5Available,
  isFts5UnavailableError,
  createFts5UnavailableError,
} from "./fts-utils.js";
import {
  resolveFtsCreateTarget,
  checkTargetExistsAsFts5,
  createSyncTriggers,
} from "./fts-create-helpers.js";

/**
 * Create an FTS5 table
 */
export function createFtsCreateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fts_create",
    description: "Create an FTS5 full-text search virtual table.",
    group: "text",
    inputSchema: FtsCreateSchema,
    outputSchema: FtsCreateOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("FTS Create"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = (
          isCodeMode
            ? FtsCreateCodeModeValidationSchema
            : FtsCreateValidationSchema
        ).parse(params ?? {});

        if (!isFts5Available(adapter)) {
          return formatHandlerError(createFts5UnavailableError());
        }

        const rawTargetTableName = input.tableName;
        const initialTargetTableName = rawTargetTableName?.trim();
        if (!initialTargetTableName || initialTargetTableName.length === 0) {
          throw new ValidationError("Must provide either tableName or ftsTable");
        }
        validateIdentifierReference(initialTargetTableName);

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

        // Validate both sourceTable and contentTable if provided (prevents alias shadowing)
        const trimmedSourceTable = input.sourceTable?.trim();
        const trimmedContentTable = input.contentTable?.trim();
        if (trimmedSourceTable !== undefined) {
          validateIdentifierReference(trimmedSourceTable);
        }
        if (trimmedContentTable !== undefined) {
          validateIdentifierReference(trimmedContentTable);
        }
        if (
          trimmedSourceTable !== undefined &&
          trimmedContentTable !== undefined &&
          trimmedSourceTable.toLowerCase() !== trimmedContentTable.toLowerCase()
        ) {
          throw new ValidationError(
            `Invalid conflicting sourceTable ('${trimmedSourceTable}') and contentTable ('${trimmedContentTable}') parameters; specify only one matching source table.`,
          );
        }
        const initialContentTable = trimmedContentTable ?? trimmedSourceTable;
        const trimmedInputColumns = input.columns.map((c) => c.trim());

        if (
          initialContentTable?.toLowerCase() ===
          initialTargetTableName.toLowerCase()
        ) {
          throw new ValidationError(
            "FTS table name cannot be the same as the source table or content table",
          );
        }

        const resolvedTarget = await resolveFtsCreateTarget(
          adapter,
          input.schema,
          initialTargetTableName,
          initialContentTable,
          isCodeMode,
        );
        const {
          explicitSchema,
          targetTableName,
          effectiveContentTable,
          targetTableBaseName,
          knownSchemasLower,
        } = resolvedTarget;
        let { tSchema, safeTargetTable, effectiveTSchema } = resolvedTarget;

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
          const parsedContentRef = parseTableReference(effectiveContentTable);
          const hasKnownContentSchemaPrefix =
            parsedContentRef.schema !== undefined &&
            knownSchemasLower.has(parsedContentRef.schema.toLowerCase());
          if (preferredSchema !== null && !hasKnownContentSchemaPrefix) {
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

          if (tSchema === null && effectiveCSchema.toLowerCase() !== "main") {
            tSchema = effectiveCSchema;
            effectiveTSchema = effectiveCSchema;
          }

          if (effectiveCSchema.toLowerCase() !== effectiveTSchema.toLowerCase()) {
            throw new ValidationError(
              `FTS table '${targetTableName}' and content table '${effectiveContentTable}' must be in the same schema.`,
            );
          }

          safeTargetTable = `${quoteSingleIdentifier(effectiveTSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
          targetExistsAsFts5 = await checkTargetExistsAsFts5(
            adapter,
            effectiveTSchema,
            targetTableBaseName,
            targetTableName,
          );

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
          if (isSpatialiteSystemTable(baseContentName)) {
            throw new ValidationError(
              `System tables ('${effectiveContentTable}') are not supported for FTS5 external content (cannot create triggers on system tables).`,
              "SHADOW_TABLE_PROTECTED",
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

          const parsedResolvedContent = parseTableReference(resolvedContentTable);
          const hasKnownResolvedSchema =
            parsedResolvedContent.schema !== undefined &&
            knownSchemasLower.has(parsedResolvedContent.schema.toLowerCase());
          if (!hasKnownResolvedSchema && tSchema) {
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
          targetExistsAsFts5 = await checkTargetExistsAsFts5(
            adapter,
            effectiveTSchema,
            targetTableBaseName,
            targetTableName,
          );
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
