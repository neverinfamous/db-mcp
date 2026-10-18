import {
  buildWhereClause,
  sanitizeWhereClause,
} from "../../../../utils/where-clause.js";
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
import {
  formatHandlerError,
} from "../../../../utils/errors/index.js";
import { ValidationError } from "../../../../utils/errors/classes.js";
import { resolveAliases } from "../../types.js";

import {
  CountSchema,
  ExistsSchema,
  TruncateSchema,
} from "../../schemas/core.js";
import {
  quoteConvenienceTable,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
  preprocessTableParams,
} from "./convenience-schemas.js";
import {
  validateColumnExists,
  validateColumnsExist,
} from "../column-validation.js";

import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

import {
  WriteQueryOutputSchema,
  CountOutputSchema,
  ExistsOutputSchema,
} from "../../schemas/core.js";

/**
 * Quote a column reference against a resolved table name, preserving literal dotted
 * columns (e.g. "my.col") while resolving table-qualified columns (e.g. "users.id").
 */
export function quoteTableColumn(
  colRef: string,
  resolvedTableName: string,
): string {
  const trimmedRef = colRef.trim();
  const rawUnquoted = unquoteIdentifier(trimmedRef);
  if (rawUnquoted.trim() === "") {
    throw new ValidationError(
      "Column name cannot be empty",
      "INVALID_IDENTIFIER",
    );
  }
  quoteSingleIdentifier(rawUnquoted);
  const colParsed = parseTableReference(trimmedRef);
  if (colParsed.schema !== undefined && colParsed.table === "") {
    quoteSingleIdentifier("");
  }
  const prefix = `${resolvedTableName.toLowerCase()}.`;
  if (
    rawUnquoted.toLowerCase().startsWith(prefix) &&
    rawUnquoted.length > prefix.length
  ) {
    return quoteSingleIdentifier(
      unquoteIdentifier(rawUnquoted.slice(prefix.length)),
    );
  }
  if (colParsed.schema !== undefined && colParsed.schema !== "") {
    if (colParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()) {
      return quoteSingleIdentifier(colParsed.table);
    }
    const innerUnquoted = unquoteIdentifier(colParsed.table);
    if (
      innerUnquoted.toLowerCase().startsWith(prefix) &&
      innerUnquoted.length > prefix.length
    ) {
      return quoteSingleIdentifier(
        unquoteIdentifier(innerUnquoted.slice(prefix.length)),
      );
    }
    const innerParsed = parseTableReference(colParsed.table);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema !== "" &&
      innerParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()
    ) {
      if (innerParsed.table === "") {
        quoteSingleIdentifier("");
      }
      return quoteSingleIdentifier(innerParsed.table);
    }
  }
  return quoteSingleIdentifier(rawUnquoted);
}

/**
 * Normalize condition column identifiers so literal dotted columns (e.g. "my.col")
 * are preserved as single quoted identifiers while table-qualified columns (e.g. "users.id")
 * resolve to the target column.
 */
export function normalizeConvenienceConditions<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  conditions: T[],
  resolvedTableName: string,
  resolvedColumnMap?: ReadonlyMap<string, string>,
): T[] {
  return conditions.map((cond) => {
    if (cond.isExpression) return cond;
    const mappedCol = resolvedColumnMap?.get(cond.column);
    const quotedCol =
      mappedCol !== undefined
        ? quoteSingleIdentifier(mappedCol)
        : quoteTableColumn(cond.column, resolvedTableName);
    const bareCol = unquoteIdentifier(quotedCol);
    if (/^(rowid|_rowid_|oid)$/i.test(bareCol)) {
      return {
        ...cond,
        column: bareCol.toLowerCase(),
        isExpression: true,
      };
    }
    return {
      ...cond,
      column: quotedCol,
    };
  });
}

/**
 * Execute an upsert (INSERT ... ON CONFLICT DO UPDATE)
 */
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          columnName: "column",
        });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
        });
        input = CountSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error) };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return validationError;

      try {
        const safeTable = await quoteConvenienceTable(adapter, input.table);
        const resolvedTableName = parseTableReference(safeTable).table;
        let column = "*";
        if (input.column && input.column !== "*") {
          if (input.column === "1") {
            column = "1";
          } else {
            const quotedCol = quoteTableColumn(input.column, resolvedTableName);
            const bareCol = unquoteIdentifier(quotedCol);
            if (/^(rowid|_rowid_|oid)$/i.test(bareCol)) {
              column = bareCol.toLowerCase();
            } else {
              const resolvedCol = await validateColumnExists(
                adapter,
                input.table,
                input.column,
              );
              column = quoteSingleIdentifier(resolvedCol);
            }
          }
        }

        if (input.distinct && (column === "*" || column === "1")) {
          throw new ValidationError(
            "A specific column must be provided when using distinct = true. COUNT(DISTINCT *) is not supported."
          );
        }

        const resolvedColMap = new Map<string, string>();
        if (input.conditions !== undefined && input.conditions.length > 0) {
          const colsToValidate: string[] = [];
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              const quotedCondCol = quoteTableColumn(cond.column, resolvedTableName);
              const bareCondCol = unquoteIdentifier(quotedCondCol);
              if (!/^(rowid|_rowid_|oid)$/i.test(bareCondCol)) {
                colsToValidate.push(cond.column);
              }
            }
          }
          if (colsToValidate.length > 0) {
            const resolvedCols = await validateColumnsExist(
              adapter,
              input.table,
              colsToValidate,
            );
            for (let i = 0; i < colsToValidate.length; i++) {
              const orig = colsToValidate[i];
              const resolved = resolvedCols[i];
              if (orig !== undefined && resolved !== undefined) {
                resolvedColMap.set(orig, resolved);
              }
            }
          }
        }

        const distinctStr = input.distinct ? "DISTINCT " : "";
        let sql = `SELECT COUNT(${distinctStr}${column}) as count FROM ${safeTable}`;
        const clauses: string[] = [];
        if (input.whereClause && input.whereClause.trim().length > 0) {
          clauses.push(`(${sanitizeWhereClause(input.whereClause)})`);
        }
        if (input.conditions !== undefined && input.conditions.length > 0) {
          const normalizedConditions = normalizeConvenienceConditions(
            input.conditions,
            resolvedTableName,
            resolvedColMap,
          );
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
          );
          if (whereSql !== "") {
            clauses.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }
        if (clauses.length > 0) {
          sql += ` WHERE ` + clauses.join(" AND ");
        }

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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
        });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
        });
        input = ExistsSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error) };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return validationError;

      try {
        const safeTable = await quoteConvenienceTable(adapter, input.table);
        const resolvedTableName = parseTableReference(safeTable).table;
        const resolvedColMap = new Map<string, string>();
        if (input.conditions !== undefined && input.conditions.length > 0) {
          const colsToValidate: string[] = [];
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              const quotedCondCol = quoteTableColumn(cond.column, resolvedTableName);
              const bareCondCol = unquoteIdentifier(quotedCondCol);
              if (!/^(rowid|_rowid_|oid)$/i.test(bareCondCol)) {
                colsToValidate.push(cond.column);
              }
            }
          }
          if (colsToValidate.length > 0) {
            const resolvedCols = await validateColumnsExist(
              adapter,
              input.table,
              colsToValidate,
            );
            for (let i = 0; i < colsToValidate.length; i++) {
              const orig = colsToValidate[i];
              const resolved = resolvedCols[i];
              if (orig !== undefined && resolved !== undefined) {
                resolvedColMap.set(orig, resolved);
              }
            }
          }
        }
        let sql = `SELECT 1 FROM ${safeTable}`;
        const clauses: string[] = [];
        if (input.whereClause && input.whereClause.trim().length > 0) {
          clauses.push(`(${sanitizeWhereClause(input.whereClause)})`);
        }
        if (input.conditions !== undefined && input.conditions.length > 0) {
          const normalizedConditions = normalizeConvenienceConditions(
            input.conditions,
            resolvedTableName,
            resolvedColMap,
          );
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
          );
          if (whereSql !== "") {
            clauses.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }
        if (clauses.length > 0) {
          sql += ` WHERE ` + clauses.join(" AND ");
        }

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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        const aliasedParams = preprocessTableParams(params);
        input = TruncateSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return { ...validationError, rowsAffected: 0 };

      try {
        const target = await resolveConvenienceTableTarget(adapter, input.table);
        // SQLite does not have TRUNCATE TABLE. We use DELETE FROM.
        const sql = `DELETE FROM ${target.safeTable}`;
        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (input.restartIdentity) {
          try {
            await adapter.executeWriteQuery(
              `DELETE FROM ${quoteSingleIdentifier(target.schema)}.sqlite_sequence WHERE name = ? COLLATE NOCASE`,
              [target.table],
            );
          } catch {
            // Ignore error if sqlite_sequence doesn't exist
          }
        }

        return {
          success: true,
          rowsAffected: result.rowsAffected,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
    },
  };
}
