/**
 * Create Index Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { validateSafeExpression } from "../../../../utils/validate-json-path.js";
import {
  CreateIndexSchema,
  CreateIndexValidationSchema,
  CreateIndexCodeModeValidationSchema,
  CreateIndexOutputSchema,
} from "../../schemas/schema.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
  collectShadowTablesInSchema,
  validateTargetIdentifier,
  formatIndexColumn,
  getDatabaseSchemas,
  loadIndexTableMetadata,
  validateExistingIndexTarget,
} from "./system-filters.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { assertDeterministicIndexExpression } from "./index-determinism.js";
import {
  resolveCreateIndexSchemaAndCondition,
  resolveCreateIndexTargetsWithSwaps,
} from "./indexes-create-helpers.js";

/**
 * Create an index
 */
export function createCreateIndexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_index",
    description: "Create an index on one or more columns to improve query performance.",
    group: "schema",
    inputSchema: CreateIndexSchema,
    outputSchema: CreateIndexOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Index"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;
      try {
        // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        input = isCodeMode
          ? CreateIndexCodeModeValidationSchema.parse(params)
          : CreateIndexValidationSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      if (input.columns.length === 0) {
        return formatHandlerError(new ValidationError("At least one column is required to create an index"));
      }

      try {
        validateTargetIdentifier(input.indexName, "Index");
        validateTargetIdentifier(input.table, "Table");
      } catch (err: unknown) {
        const errorMsg =
          err instanceof Error
            ? err.message
            : "Invalid identifier: index and table names must be non-empty strings without null bytes";
        return formatHandlerError(new ValidationError(errorMsg));
      }

      let explicitSchema: string | undefined;
      try {
        const resolvedSchemaCond = await resolveCreateIndexSchemaAndCondition(
          adapter,
          input,
          isCodeMode,
        );
        input = resolvedSchemaCond.input;
        explicitSchema = resolvedSchemaCond.explicitSchema;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      let actualIndexName: string;
      let indexSchema: string | undefined;
      let targetSchema: string;
      let actualTableName: string;
      let tableRefToValidate: string;
      try {
        const resolvedTargets = await resolveCreateIndexTargetsWithSwaps(
          adapter,
          input,
          explicitSchema,
          isCodeMode,
        );
        input = resolvedTargets.input;
        actualIndexName = resolvedTargets.actualIndexName;
        indexSchema = resolvedTargets.indexSchema;
        targetSchema = resolvedTargets.targetSchema;
        actualTableName = resolvedTargets.actualTableName;
        tableRefToValidate = resolvedTargets.tableRefToValidate;

        if (indexSchema !== undefined && indexSchema.toLowerCase() !== targetSchema.toLowerCase()) {
          return formatHandlerError(
            new ValidationError(`Schema mismatch: table schema '${targetSchema}' does not match index schema '${indexSchema}'`),
          );
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (
        actualTableName.toLowerCase().startsWith("sqlite_") ||
        isSpatialiteSystemTable(actualTableName)
      ) {
        return formatHandlerError(
          new ValidationError(`Cannot create index on system table '${input.table}'`, "SYSTEM_TABLE_PROTECTED"),
        );
      }
      const shadowTablesLower = await collectShadowTablesInSchema(
        adapter,
        targetSchema,
      );
      if (shadowTablesLower.has(actualTableName.toLowerCase())) {
        return formatHandlerError(
          new ValidationError(
            `Cannot create index on virtual-table shadow table '${input.table}'`,
            "SHADOW_TABLE_PROTECTED",
            {
              suggestion:
                "This is an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid'). Create indexes on regular base tables instead.",
            },
          ),
        );
      }
      const parsedActualIdx = parseTableReference(actualIndexName);
      const hasOuterQuotedSchemaReservedPrefix =
        parsedActualIdx.schema !== undefined &&
        parsedActualIdx.schema !== "" &&
        unquoteIdentifier(parsedActualIdx.table.trim())
          .trim()
          .toLowerCase()
          .startsWith("sqlite_") &&
        (await getDatabaseSchemas(adapter)).some(
          (s) => s.toLowerCase() === parsedActualIdx.schema?.toLowerCase(),
        );
      if (
        actualIndexName.toLowerCase().startsWith("sqlite_") ||
        hasOuterQuotedSchemaReservedPrefix
      ) {
        return formatHandlerError(
          new ValidationError(
            "Names starting with 'sqlite_' are reserved for internal SQLite use. Choose a different name.",
            "RESERVED_NAME",
          ),
        );
      }
      if (isSpatialiteSystemIndex(actualIndexName)) {
        return formatHandlerError(
          new ValidationError(`Cannot create system index '${input.indexName}'`, "SYSTEM_INDEX_PROTECTED"),
        );
      }

      const { tableColumnsLower, fullIndexPrefix } = await loadIndexTableMetadata(
        adapter,
        targetSchema,
        actualTableName,
        tableRefToValidate,
        indexSchema,
      );
      const fullIndexName = `${fullIndexPrefix}${quoteSingleIdentifier(actualIndexName)}`;

      const unique = input.unique ? "UNIQUE " : "";
      const ifNotExists = input.ifNotExists ? "IF NOT EXISTS " : "";
      let formattedColumns: { sql: string; exprSql: string; columnName?: string }[];
      let columns: string;
      let condition: string;
      try {
        formattedColumns = input.columns.map((col) =>
          formatIndexColumn(col, tableColumnsLower, actualTableName, targetSchema),
        );
        columns = formattedColumns.map((c) => c.sql).join(", ");
        for (const col of formattedColumns) {
          assertDeterministicIndexExpression(col.exprSql, "index expression");
        }
        const rawCondition =
          input.condition !== undefined && input.condition !== null
            ? input.condition.trim()
            : "";
        if (/^WHERE$/i.test(rawCondition)) {
          throw new ValidationError(
            "Invalid where condition: WHERE clause cannot be empty",
            "INVALID_EXPRESSION",
          );
        }
        const trimmedCondition = rawCondition
          .replace(/^WHERE(?:\s+|(?=\())/i, "")
          .trim();
        if (trimmedCondition !== "") {
          validateSafeExpression(trimmedCondition, "where condition");
          assertDeterministicIndexExpression(trimmedCondition, "partial index WHERE clause");
        }
        condition = trimmedCondition !== "" ? ` WHERE ${trimmedCondition}` : "";
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      let indexExisted = false;
      if (input.ifNotExists) {
        try {
          const existsQuery =
            targetSchema.toLowerCase() === "temp"
              ? `SELECT tbl_name FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`
              : `SELECT tbl_name FROM ${quoteSingleIdentifier(targetSchema)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;

          const existsResult = await adapter.executeReadQuery(existsQuery, [actualIndexName]);
          if (existsResult.rows !== undefined && existsResult.rows.length > 0) {
            const firstRow = existsResult.rows[0];
            if (firstRow !== undefined) {
              const existingTable = rowString(firstRow, "tbl_name");
              if (existingTable.toLowerCase() !== actualTableName.toLowerCase()) {
                return formatHandlerError(
                  new ValidationError(
                    `Index '${actualIndexName}' already exists on a different table ('${existingTable}')`,
                    "INDEX_EXISTS_ON_DIFFERENT_TABLE",
                    { suggestion: "Choose a different index name, or drop the existing index first." },
                  ),
                );
              }
            }
            indexExisted = true;
          }
        } catch (error: unknown) {
          return formatHandlerError(error);
        }
      }

      const sql = `CREATE ${unique}INDEX ${ifNotExists}${fullIndexName} ON ${quoteSingleIdentifier(actualTableName)} (${columns})${condition}`;

      if (indexExisted) {
        try {
          await validateExistingIndexTarget(adapter, targetSchema, actualTableName, tableColumnsLower, formattedColumns, condition);
        } catch (error: unknown) {
          return { ...formatHandlerError(error), sql };
        }
      }

      try {
        await adapter.executeQuery(sql);
        return {
          success: true,
          message: indexExisted
            ? `Index '${input.indexName}' already exists (no changes made)`
            : `Index '${input.indexName}' created on ${input.table}(${input.columns.join(", ")})`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql };
      }
    },
  };
}
