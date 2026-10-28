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
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
  preprocessTableParams,
} from "./convenience-schemas.js";
import { validateColumnExists } from "../column-validation.js";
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
  WriteQueryOutputSchema,
  CountOutputSchema,
  ExistsOutputSchema,
} from "../../schemas/core.js";

const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

/**
 * Quote a column reference against a resolved table name, preserving literal dotted
 * columns (e.g. "my.col") while resolving table-qualified columns (e.g. "users.id").
 */
export function quoteTableColumn(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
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
  const schemaTablePrefix = resolvedSchema
    ? `${resolvedSchema.toLowerCase()}.${prefix}`
    : "";
  if (
    schemaTablePrefix !== "" &&
    rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) &&
    rawUnquoted.length > schemaTablePrefix.length
  ) {
    return quoteSingleIdentifier(
      unquoteIdentifier(rawUnquoted.slice(schemaTablePrefix.length)),
    );
  }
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
    if (
      resolvedSchema === undefined ||
      resolvedSchema === null ||
      resolvedSchema === "" ||
      colParsed.schema.toLowerCase() === resolvedSchema.toLowerCase()
    ) {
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
  resolvedSchema?: string | null,
): T[] {
  return conditions.map((cond) => {
    if (cond.isExpression) return cond;
    const mappedCol = resolvedColumnMap?.get(cond.column);
    if (mappedCol !== undefined) {
      return {
        ...cond,
        column: quoteSingleIdentifier(mappedCol),
      };
    }
    const quotedCol = quoteTableColumn(
      cond.column,
      resolvedTableName,
      resolvedSchema,
    );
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

export async function resolveConvenienceColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  target: { safeTable: string; schema: string; table: string },
  colRef: string,
): Promise<{
  sqlExpr: string;
  resolvedCol?: string;
  isImplicitRowid: boolean;
}> {
  const quotedCandidate = quoteTableColumn(
    colRef,
    target.table,
    target.schema,
  );
  try {
    const resolvedCol = await validateColumnExists(adapter, rawTable, colRef);
    return {
      sqlExpr: quoteSingleIdentifier(resolvedCol),
      resolvedCol,
      isImplicitRowid: false,
    };
  } catch (colErr: unknown) {
    const bareCol = unquoteIdentifier(quotedCandidate);
    if (ROWID_ALIASES.has(bareCol.toLowerCase())) {
      const lowerRowid = bareCol.toLowerCase();
      try {
        await adapter.executeReadQuery(
          `SELECT ${lowerRowid} FROM ${target.safeTable} LIMIT 0`,
        );
        return {
          sqlExpr: lowerRowid,
          isImplicitRowid: true,
        };
      } catch {
        throw colErr;
      }
    }
    throw colErr;
  }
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
          table_name: "table",
          name: "table",
          tbl: "table",
          database: "schema",
          db: "schema",
          alias: "schema",
          columnName: "column",
          column_name: "column",
          col: "column",
          field: "column",
          valueColumn: "column",
          value_column: "column",
          targetColumn: "column",
          target_column: "column",
        });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
          where_clause: "whereClause",
        });
        if (typeof aliasedParams === "object" && aliasedParams !== null && !Array.isArray(aliasedParams)) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && typeof rec["schema"] === "string") {
            const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
            const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
            if (rawSchema !== "" && rawTable !== "" && parseTableReference(rec["table"].trim()).schema === undefined) {
              const schemas = await getDatabaseSchemas(adapter).catch(() => ["main", "temp"]);
              const isSchemaValid = schemas.some((s) => s.toLowerCase() === rawSchema.toLowerCase());
              const tableAsSchema = !isSchemaValid ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase()) : undefined;
              if (tableAsSchema !== undefined) {
                aliasedParams = { ...rec, table: rec["schema"], schema: tableAsSchema };
              }
            }
          }
        }
        input = CountSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error) };
      }

      let validationError = await validateConvenienceTableExists(adapter, input.table);
      if (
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
          const secondAsSchema = !firstAsSchema
            ? schemas.find((s) => s.toLowerCase() === rawSecond.toLowerCase())
            : undefined;
          const matchedSchema = firstAsSchema ?? secondAsSchema;
          const matchedTable = firstAsSchema ? rawSecond : rawFirst;
          if (matchedSchema !== undefined) {
            let shouldSwap = validationError?.code === "TABLE_NOT_FOUND";
            if (!shouldSwap && secondAsSchema !== undefined) {
              try {
                const tempTarget = await resolveConvenienceTableTarget(
                  adapter,
                  input.table,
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
              const isSimple =
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedTable);
              const combinedTable = isSimple
                ? `${matchedSchema}.${matchedTable}`
                : `"${matchedSchema.replace(/"/g, '""')}"."${matchedTable.replace(/"/g, '""')}"`;
              const recheck = await validateConvenienceTableExists(
                adapter,
                combinedTable,
              );
              if (recheck === null) {
                const restInput: typeof input = {
                  ...input,
                  table: combinedTable,
                };
                delete restInput.column;
                input = restInput;
                validationError = null;
              }
            }
          }
        }
      }
      if (validationError) return validationError;

      try {
        const target = await resolveConvenienceTableTarget(adapter, input.table);
        const safeTable = target.safeTable;
        const resolvedTableName = target.table;
        const resolvedSchema = target.schema;
        let column = "*";
        const trimmedColumn = input.column?.trim();
        if (trimmedColumn && trimmedColumn !== "*") {
          if (trimmedColumn === "1" && input.column?.trim() === "1" && !/^["'`[]/.test(input.column.trim())) {
            column = "1";
          } else if (input.column) {
            try {
              const resolved = await resolveConvenienceColumn(
                adapter,
                input.table,
                target,
                input.column,
              );
              column = resolved.sqlExpr;
            } catch (colErr: unknown) {
              if (
                !/["'`\]]\s*$/.test(trimmedColumn) &&
                unquoteIdentifier(
                  quoteTableColumn(
                    trimmedColumn,
                    resolvedTableName,
                    resolvedSchema,
                  ),
                ) === "*"
              ) {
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

        const resolvedColMap = new Map<string, string>();
        if (input.conditions !== undefined && input.conditions.length > 0) {
          for (const cond of input.conditions) {
            if (!cond.isExpression && !resolvedColMap.has(cond.column)) {
              const resolved = await resolveConvenienceColumn(
                adapter,
                input.table,
                target,
                cond.column,
              );
              if (!resolved.isImplicitRowid && resolved.resolvedCol !== undefined) {
                resolvedColMap.set(cond.column, resolved.resolvedCol);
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
            resolvedSchema,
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
          table_name: "table",
          name: "table",
          tbl: "table",
          database: "schema",
          db: "schema",
          alias: "schema",
        });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
          where_clause: "whereClause",
        });
        if (typeof aliasedParams === "object" && aliasedParams !== null && !Array.isArray(aliasedParams)) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && typeof rec["schema"] === "string") {
            const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
            const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
            if (rawSchema !== "" && rawTable !== "" && parseTableReference(rec["table"].trim()).schema === undefined) {
              const schemas = await getDatabaseSchemas(adapter).catch(() => ["main", "temp"]);
              const isSchemaValid = schemas.some((s) => s.toLowerCase() === rawSchema.toLowerCase());
              const tableAsSchema = !isSchemaValid ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase()) : undefined;
              if (tableAsSchema !== undefined) {
                aliasedParams = { ...rec, table: rec["schema"], schema: tableAsSchema };
              }
            }
          }
        }
        input = ExistsSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error) };
      }

      let validationError = await validateConvenienceTableExists(adapter, input.table);
      if (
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
          const secondAsSchema = !firstAsSchema
            ? schemas.find((s) => s.toLowerCase() === rawSecond.toLowerCase())
            : undefined;
          const matchedSchema = firstAsSchema ?? secondAsSchema;
          const matchedTable = firstAsSchema ? rawSecond : rawFirst;
          if (matchedSchema !== undefined) {
            const isSimple =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedTable);
            const combinedTable = isSimple
              ? `${matchedSchema}.${matchedTable}`
              : `"${matchedSchema.replace(/"/g, '""')}"."${matchedTable.replace(/"/g, '""')}"`;
            const recheck = await validateConvenienceTableExists(
              adapter,
              combinedTable,
            );
            if (recheck === null) {
              const restInput: typeof input = {
                ...input,
                table: combinedTable,
              };
              delete restInput.whereClause;
              input = restInput;
              validationError = null;
            }
          }
        }
      }
      if (validationError) return validationError;

      try {
        const target = await resolveConvenienceTableTarget(adapter, input.table);
        const safeTable = target.safeTable;
        const resolvedTableName = target.table;
        const resolvedSchema = target.schema;
        const resolvedColMap = new Map<string, string>();
        if (input.conditions !== undefined && input.conditions.length > 0) {
          for (const cond of input.conditions) {
            if (!cond.isExpression && !resolvedColMap.has(cond.column)) {
              const resolved = await resolveConvenienceColumn(
                adapter,
                input.table,
                target,
                cond.column,
              );
              if (!resolved.isImplicitRowid && resolved.resolvedCol !== undefined) {
                resolvedColMap.set(cond.column, resolved.resolvedCol);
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
            resolvedSchema,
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
        let normalizedParams = params;
        if (typeof params === "object" && params !== null && !Array.isArray(params)) {
          const rec = resolveAliases(params, {
            tableName: "table", table_name: "table", name: "table", tbl: "table",
            database: "schema", db: "schema", alias: "schema",
          }) as Record<string, unknown>;
          if (typeof rec["table"] === "string" && typeof rec["schema"] === "string") {
            const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
            const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
            if (rawSchema !== "" && rawTable !== "" && parseTableReference(rec["table"].trim()).schema === undefined) {
              const schemas = await getDatabaseSchemas(adapter).catch(() => ["main", "temp"]);
              const isSchemaValid = schemas.some((s) => s.toLowerCase() === rawSchema.toLowerCase());
              const tableAsSchema = !isSchemaValid ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase()) : undefined;
              if (tableAsSchema !== undefined) {
                normalizedParams = { ...rec, table: rec["schema"], schema: tableAsSchema };
              }
            }
          }
        }
        input = TruncateSchema.parse(preprocessTableParams(normalizedParams));
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError && validationError.code !== "TABLE_NOT_FOUND") {
        return { ...validationError, rowsAffected: 0 };
      }

      try {
        const parsedRef = parseTableReference(input.table);
        const candidateTable = parsedRef.schema === "" ? unquoteIdentifier(input.table) : unquoteIdentifier(parsedRef.table);
        const innerCandidate = unquoteIdentifier(parseTableReference(candidateTable).table);
        if ([candidateTable, innerCandidate].some((c) => isSpatialiteSystemTable(c) || c.toLowerCase().startsWith("sqlite_"))) {
          return { ...formatHandlerError(new ValidationError(`Cannot truncate system table '${input.table}'`, "SYSTEM_TABLE_PROTECTED")), rowsAffected: 0 };
        }
      } catch {
        // Fall through to validationError or resolveConvenienceTableTarget
      }

      if (validationError) return { ...validationError, rowsAffected: 0 };

      try {
        const target = await resolveConvenienceTableTarget(adapter, input.table);
        if (isSpatialiteSystemTable(target.table) || target.table.toLowerCase().startsWith("sqlite_")) {
          return { ...formatHandlerError(new ValidationError(`Cannot truncate system table '${input.table}'`, "SYSTEM_TABLE_PROTECTED")), rowsAffected: 0 };
        }
        const result = await adapter.executeWriteQuery(`DELETE FROM ${target.safeTable}`, queryParams);
        if (input.restartIdentity) {
          await adapter.executeWriteQuery(
            `DELETE FROM ${quoteSingleIdentifier(target.schema)}.sqlite_sequence WHERE name = ? COLLATE NOCASE`,
            [target.table],
          ).catch(() => undefined);
        }
        return { success: true, rowsAffected: result.rowsAffected, executionTimeMs: result.executionTimeMs };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
    },
  };
}
