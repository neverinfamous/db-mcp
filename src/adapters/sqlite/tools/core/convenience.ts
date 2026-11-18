/**
 * SQLite Core Tools - Convenience Operations
 *
 * Implements simplified wrappers for common operations:
 * upsert, batch_insert, count, exists, truncate.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, destructive } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { ValidationError } from "../../../../utils/errors/classes.js";

import {
  COUNT_ALIAS_MAP,
  CountCodeModeValidationSchema,
  CountSchema,
  CountValidationSchema,
  EXISTS_ALIAS_MAP,
  ExistsCodeModeValidationSchema,
  ExistsSchema,
  ExistsValidationSchema,
  TRUNCATE_ALIAS_MAP,
  TruncateCodeModeValidationSchema,
  TruncateSchema,
  TruncateValidationSchema,
  WriteQueryOutputSchema,
  CountOutputSchema,
  ExistsOutputSchema,
  type CountDirectPostPreprocessSchema,
  type ExistsDirectPostPreprocessSchema,
  type TruncateDirectPostPreprocessSchema,
} from "../../schemas/core.js";
import type { z } from "zod";
import { resolveSwappedTableSchemaPair } from "../../schemas/core/upsert-and-batch-preprocess.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  getDatabaseSchemas,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  quoteTableColumn,
  resolveConvenienceColumn,
  formatQualifiedTableCandidate,
  buildConvenienceWhereFilter,
  recoverDottedCountTarget,
} from "./convenience-columns.js";

export * from "./convenience-columns.js";
export { createUpsertTool } from "./upsert.js";
export { createBatchInsertTool } from "./batch-insert.js";

/**
 * Execute a count query
 */
export function createCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_count",
    description:
      "Count rows in a table, optionally filtered by a WHERE clause.",
    group: "core",
    inputSchema: CountSchema,
    outputSchema: CountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Rows"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input: z.infer<typeof CountDirectPostPreprocessSchema>;
      try {
        // [INVARIANT] Gate Code Mode container/swapped-schema/dotted-shorthand/scalar
        // coercions behind context.isCodeMode === true so Direct MCP validates literally.
        const candidateParams = isCodeMode
          ? await resolveSwappedTableSchemaPair(
              params,
              COUNT_ALIAS_MAP,
              () => getDatabaseSchemas(adapter),
            )
          : params;
        input = isCodeMode
          ? CountCodeModeValidationSchema.parse(candidateParams)
          : CountValidationSchema.parse(candidateParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error) };
      }

      let validationError = await validateConvenienceTableExists(
        adapter,
        input.table,
        isCodeMode,
      );
      if (
        isCodeMode &&
        input.column !== undefined &&
        input.column !== "*" &&
        input.column !== "1" &&
        parseTableReference(input.table.trim()).schema === undefined
      ) {
        const rawFirst = unquoteIdentifier(input.table.trim()).trim();
        const rawSecond = unquoteIdentifier(input.column.trim()).trim();
        if (
          rawFirst !== "" &&
          rawSecond !== "" &&
          parseTableReference(input.column.trim()).schema === undefined
        ) {
          const schemas = await getDatabaseSchemas(adapter).catch(() => [
            "main",
            "temp",
          ]);
          const firstAsSchema =
            validationError?.code === "TABLE_NOT_FOUND"
              ? schemas.find((s) => s.toLowerCase() === rawFirst.toLowerCase())
              : undefined;
          const secondAsSchema =
            firstAsSchema === undefined
              ? schemas.find((s) => s.toLowerCase() === rawSecond.toLowerCase())
              : undefined;
          const matchedSchema = firstAsSchema ?? secondAsSchema;
          const matchedTable =
            firstAsSchema !== undefined ? rawSecond : rawFirst;
          if (matchedSchema !== undefined) {
            let shouldSwap = validationError?.code === "TABLE_NOT_FOUND";
            if (!shouldSwap && secondAsSchema !== undefined) {
              try {
                const tempTarget = await resolveConvenienceTableTarget(
                  adapter,
                  input.table,
                  isCodeMode,
                );
                await resolveConvenienceColumn(
                  adapter,
                  input.table,
                  tempTarget,
                  input.column,
                );
              } catch {
                shouldSwap = true;
              }
            }
            if (shouldSwap) {
              const combinedTable = formatQualifiedTableCandidate(
                matchedSchema,
                matchedTable,
              );
              if (
                (await validateConvenienceTableExists(
                  adapter,
                  combinedTable,
                  isCodeMode,
                )) === null
              ) {
                const restInput: typeof input = {
                  ...input,
                  table: combinedTable,
                };
                Reflect.deleteProperty(restInput, "column");
                input = restInput;
                validationError = null;
              }
            }
          }
        }
      }
      if (isCodeMode && validationError?.code === "TABLE_NOT_FOUND") {
        try {
          const recoveredInput = await recoverDottedCountTarget(adapter, input);
          if (recoveredInput !== null) {
            input = recoveredInput;
            validationError = null;
          }
        } catch (error: unknown) {
          return { ...formatHandlerError(error) };
        }
      }
      if (validationError) return validationError;

      try {
        const target = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        let column = "*";
        const trimmedColumn = input.column?.trim();
        if (trimmedColumn !== undefined && trimmedColumn !== "" && trimmedColumn !== "*") {
          if (trimmedColumn === "1" && !/^["'`[]/.test(trimmedColumn)) {
            column = "1";
          } else if (input.column !== undefined && input.column !== "") {
            try {
              const resolved = await resolveConvenienceColumn(adapter, input.table, target, input.column);
              column = resolved.sqlExpr;
            } catch (colErr: unknown) {
              if (!/["'`\]]\s*$/.test(trimmedColumn) && unquoteIdentifier(quoteTableColumn(trimmedColumn, target.table, target.schema)) === "*") {
                column = "*";
              } else {
                throw colErr;
              }
            }
          }
        }

        if (input.distinct && (column === "*" || column === "1")) {
          throw new ValidationError(
            "A specific column must be provided when using distinct = true. COUNT(DISTINCT *) is not supported.",
          );
        }

        const distinctStr = input.distinct ? "DISTINCT " : "";
        let sql = `SELECT COUNT(${distinctStr}${column}) as count FROM ${target.safeTable}`;
        sql += await buildConvenienceWhereFilter(
          adapter,
          input.table,
          target,
          input.whereClause,
          input.conditions,
          queryParams,
        );

        const result = await adapter.executeReadQuery(sql, queryParams);
        return {
          success: true,
          count: Number(result.rows?.[0]?.["count"] ?? 0),
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Execute an exists query
 */
export function createExistsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_exists",
    description:
      "Check whether rows exist in a table, optionally filtered by a WHERE clause.",
    group: "core",
    inputSchema: ExistsSchema,
    outputSchema: ExistsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Check Existence"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input: z.infer<typeof ExistsDirectPostPreprocessSchema>;
      try {
        // [INVARIANT] Gate Code Mode container/swapped-schema/where-as-table
        // heuristics behind context.isCodeMode === true so Direct MCP validates literally.
        const candidateParams = isCodeMode
          ? await resolveSwappedTableSchemaPair(
              params,
              EXISTS_ALIAS_MAP,
              () => getDatabaseSchemas(adapter),
            )
          : params;
        input = isCodeMode
          ? ExistsCodeModeValidationSchema.parse(candidateParams)
          : ExistsValidationSchema.parse(candidateParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error) };
      }

      let validationError = await validateConvenienceTableExists(
        adapter,
        input.table,
        isCodeMode,
      );
      if (
        isCodeMode &&
        input.whereClause !== undefined &&
        input.conditions === undefined &&
        parseTableReference(input.table.trim()).schema === undefined &&
        !/[=<>!;]|--|\/\*|\b(?:is|not|in|like|glob|between|and|or|null)\b/i.test(
          input.whereClause,
        )
      ) {
        const rawFirst = unquoteIdentifier(input.table.trim()).trim();
        const rawSecond = unquoteIdentifier(input.whereClause.trim()).trim();
        if (
          rawFirst !== "" &&
          rawSecond !== "" &&
          parseTableReference(input.whereClause.trim()).schema === undefined
        ) {
          const schemas = await getDatabaseSchemas(adapter).catch(() => [
            "main",
            "temp",
          ]);
          const firstAsSchema =
            validationError?.code === "TABLE_NOT_FOUND"
              ? schemas.find((s) => s.toLowerCase() === rawFirst.toLowerCase())
              : undefined;
          const secondAsSchema =
            firstAsSchema === undefined
              ? schemas.find((s) => s.toLowerCase() === rawSecond.toLowerCase())
              : undefined;
          const matchedSchema = firstAsSchema ?? secondAsSchema;
          const matchedTable =
            firstAsSchema !== undefined ? rawSecond : rawFirst;
          if (matchedSchema !== undefined) {
            const combinedTable = formatQualifiedTableCandidate(
              matchedSchema,
              matchedTable,
            );
            if (
              (await validateConvenienceTableExists(
                adapter,
                combinedTable,
                isCodeMode,
              )) === null
            ) {
              const restInput: typeof input = {
                ...input,
                table: combinedTable,
              };
              Reflect.deleteProperty(restInput, "whereClause");
              input = restInput;
              validationError = null;
            }
          }
        }
      }
      if (validationError) return validationError;

      try {
        const target = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        let sql = `SELECT 1 FROM ${target.safeTable}`;
        sql += await buildConvenienceWhereFilter(
          adapter,
          input.table,
          target,
          input.whereClause,
          input.conditions,
          queryParams,
        );
        sql += " LIMIT 1";

        const result = await adapter.executeReadQuery(sql, queryParams);
        return {
          success: true,
          exists: (result.rows?.length ?? 0) > 0,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Execute a truncate equivalent (DELETE FROM)
 */
export function createTruncateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_truncate",
    description: "Truncate a table (executes DELETE FROM table).",
    group: "core",
    inputSchema: TruncateSchema,
    outputSchema: WriteQueryOutputSchema,
    requiredScopes: ["write"],
    annotations: destructive("Truncate Table"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input: z.infer<typeof TruncateDirectPostPreprocessSchema>;
      try {
        // [INVARIANT] Gate Code Mode container/swapped-schema/scalar-boolean coercions
        // behind context.isCodeMode === true so Direct MCP validates literally.
        const candidateParams = isCodeMode
          ? await resolveSwappedTableSchemaPair(
              params,
              TRUNCATE_ALIAS_MAP,
              () => getDatabaseSchemas(adapter),
            )
          : params;
        input = isCodeMode
          ? TruncateCodeModeValidationSchema.parse(candidateParams)
          : TruncateValidationSchema.parse(candidateParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const validationError = await validateConvenienceTableExists(
        adapter,
        input.table,
        isCodeMode,
      );
      if (validationError && validationError.code !== "TABLE_NOT_FOUND") {
        return { ...validationError, rowsAffected: 0 };
      }

      try {
        const parsedRef = parseTableReference(input.table);
        const candidateTable = parsedRef.schema === "" ? unquoteIdentifier(input.table) : unquoteIdentifier(parsedRef.table);
        const innerCandidate = unquoteIdentifier(parseTableReference(candidateTable).table);
        if ([candidateTable, innerCandidate].some((c) => isSpatialiteSystemTable(c) || c.toLowerCase().startsWith("sqlite_"))) {
          return {
            ...formatHandlerError(new ValidationError(`Cannot truncate system table '${input.table}'`, "SYSTEM_TABLE_PROTECTED")),
            rowsAffected: 0,
          };
        }
      } catch {
        // Fall through to validationError or resolveConvenienceTableTarget
      }

      if (validationError) return { ...validationError, rowsAffected: 0 };

      try {
        const target = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        if (isSpatialiteSystemTable(target.table) || target.table.toLowerCase().startsWith("sqlite_")) {
          return {
            ...formatHandlerError(new ValidationError(`Cannot truncate system table '${input.table}'`, "SYSTEM_TABLE_PROTECTED")),
            rowsAffected: 0,
          };
        }
        const result = await adapter.executeWriteQuery(`DELETE FROM ${target.safeTable}`, queryParams);
        if (input.restartIdentity) {
          await adapter
            .executeWriteQuery(
              `DELETE FROM ${quoteSingleIdentifier(target.schema)}.sqlite_sequence WHERE name = ? COLLATE NOCASE`,
              [target.table],
            )
            .catch(() => undefined);
        }
        return { success: true, rowsAffected: result.rowsAffected, executionTimeMs: result.executionTimeMs };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
    },
  };
}
