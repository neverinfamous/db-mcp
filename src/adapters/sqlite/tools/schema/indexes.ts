/**
 * Core Index Management Tools — Get, create, and drop indexes.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly, idempotent, destructive } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { validateSafeExpression } from "../../../../utils/validate-json-path.js";
import {
  GetIndexesSchema,
  CreateIndexSchema,
  DropIndexSchema,
  GetIndexesOutputSchema,
  CreateIndexOutputSchema,
  DropIndexOutputSchema,
} from "../../schemas/schema.js";
import {
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
  validateTargetIdentifier,
  formatIndexColumn,
  getDatabaseSchemas,
  loadIndexTableMetadata,
  resolveExplicitSchema,
  resolveScopedTableRef,
  validateExistingIndexTarget,
} from "./system-filters.js";
import { isUniqueIndexSql, isPartialIndexSql } from "../introspection/diagnostics/helpers.js";
import { rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";
import { assertDeterministicIndexExpression } from "./index-determinism.js";

export function createGetIndexesTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_get_indexes",
    description: "List all indexes in the database, optionally filtered by table.",
    group: "schema",
    inputSchema: GetIndexesSchema,
    outputSchema: GetIndexesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Get Indexes"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = GetIndexesSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      let schemaPrefix: string | null = null;
      let actualTableName: string | undefined = undefined;

      if (input.schema !== undefined) {
        try {
          schemaPrefix = await resolveExplicitSchema(adapter, input.schema);
        } catch (error: unknown) {
          if (
            error instanceof ResourceNotFoundError &&
            input.table !== undefined
          ) {
            try {
              const swappedSchema = await resolveExplicitSchema(
                adapter,
                input.table,
              );
              schemaPrefix = swappedSchema;
              input = {
                ...input,
                table: input.schema,
                schema: swappedSchema,
              };
            } catch {
              return formatHandlerError(error);
            }
          } else {
            return formatHandlerError(error);
          }
        }
      }

      if (input.table !== undefined) {
        try {
          validateTargetIdentifier(input.table, "Table");
        } catch (err: unknown) {
          const errorMsg =
            err instanceof Error
              ? err.message
              : `Invalid table name '${input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table}': must be a non-empty string without null bytes`;
          return formatHandlerError(new ValidationError(errorMsg));
        }

        try {
          const resolved = await resolveScopedTableRef(adapter, input.table, schemaPrefix);
          schemaPrefix = resolved.schema;
          actualTableName = resolved.table;
        } catch (error: unknown) {
          if (
            error instanceof ResourceNotFoundError &&
            schemaPrefix === null
          ) {
            const parsedTbl = parseTableReference(input.table);
            if (parsedTbl.schema === undefined) {
              const cleanTarget = unquoteIdentifier(input.table.trim()).trim();
              const schemas = await getDatabaseSchemas(adapter);
              const matchedDb = schemas.find(
                (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
              );
              if (matchedDb !== undefined) {
                schemaPrefix = matchedDb;
                actualTableName = undefined;
              } else {
                return formatHandlerError(error);
              }
            } else {
              return formatHandlerError(error);
            }
          } else {
            return formatHandlerError(error);
          }
        }
      }

      let sql: string;
      const queryParams: unknown[] = [];

      if (schemaPrefix) {
        sql =
          schemaPrefix.toLowerCase() === "temp"
            ? `SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'index'`
            : `SELECT '${schemaPrefix.replace(/'/g, "''")}' AS schema_name, name, tbl_name, sql FROM ${quoteSingleIdentifier(schemaPrefix)}.sqlite_master WHERE type = 'index'`;
        if (actualTableName !== undefined) {
          sql += ` AND tbl_name = ? COLLATE NOCASE`;
          queryParams.push(actualTableName);
        }
      } else {
        const schemas = await getDatabaseSchemas(adapter);
        const queries = schemas.map((schema) =>
          schema.toLowerCase() === "temp"
            ? `SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'index'`
            : `SELECT '${schema.replace(/'/g, "''")}' AS schema_name, name, tbl_name, sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type = 'index'`,
        );
        sql = `SELECT schema_name, name, tbl_name, sql FROM (${queries.join(" UNION ALL ")}) WHERE 1=1`;
      }

      let result;
      try {
        result = await adapter.executeReadQuery(sql, queryParams.length > 0 ? queryParams : undefined);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const rows = result.rows ?? [];
      let indexes: { name: string; table: string; unique: boolean; partial?: boolean; sql: string }[] = [];
      const seen = new Set<string>();

      for (const row of rows) {
        const schema_name = rowString(row, "schema_name");
        const idxSql = rowStringOrNull(row, "sql");
        const name = rowString(row, "name");
        const table = rowString(row, "tbl_name");

        const key = `${schema_name}|${name}|${table}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const unique =
          name.startsWith("sqlite_autoindex_") ||
          (idxSql !== null && idxSql !== "" && isUniqueIndexSql(idxSql));
        const partial = idxSql !== null && idxSql !== "" ? isPartialIndexSql(idxSql) : false;

        indexes.push({ name, table, unique, partial, sql: idxSql ?? "" });
      }

      if (input.excludeSystemIndexes) {
        indexes = indexes.filter(
          (idx) =>
            !isSpatialiteSystemIndex(idx.name) &&
            !isSpatialiteSystemTable(idx.table) &&
            (actualTableName !== undefined || !idx.table.toLowerCase().startsWith("_mcp_")),
        );
      }

      return { success: true, count: indexes.length, indexes };
    },
  };
}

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
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = CreateIndexSchema.parse(params);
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

      let explicitSchema: string | undefined = undefined;
      if (input.schema !== undefined) {
        const rawInputSchema = input.schema;
        try {
          explicitSchema = await resolveExplicitSchema(adapter, rawInputSchema);
        } catch (error: unknown) {
          if (error instanceof ResourceNotFoundError) {
            let recoveredSchemaSwap = false;
            try {
              const tblAsSchema = await resolveExplicitSchema(
                adapter,
                input.table,
              );
              const cands = [
                rawInputSchema,
                input.indexName,
                ...(input.columns.length === 1 && input.columns[0] !== undefined
                  ? [input.columns[0]]
                  : []),
              ];
              for (const cand of cands) {
                try {
                  await resolveScopedTableRef(adapter, cand, tblAsSchema);
                  recoveredSchemaSwap = true;
                  break;
                } catch {
                  // continue
                }
              }
              if (recoveredSchemaSwap) {
                explicitSchema = tblAsSchema;
                input = {
                  ...input,
                  table: rawInputSchema,
                  schema: tblAsSchema,
                };
              }
            } catch {
              // input.table is not a schema
            }
            if (!recoveredSchemaSwap) {
              try {
                const idxAsSchema = await resolveExplicitSchema(
                  adapter,
                  input.indexName,
                );
                const cands = [
                  rawInputSchema,
                  input.table,
                  ...(input.columns.length === 1 &&
                  input.columns[0] !== undefined
                    ? [input.columns[0]]
                    : []),
                ];
                for (const cand of cands) {
                  try {
                    await resolveScopedTableRef(adapter, cand, idxAsSchema);
                    recoveredSchemaSwap = true;
                    break;
                  } catch {
                    // continue
                  }
                }
                if (recoveredSchemaSwap) {
                  explicitSchema = idxAsSchema;
                  input = {
                    ...input,
                    indexName: rawInputSchema,
                    schema: idxAsSchema,
                  };
                }
              } catch {
                // input.indexName is not a schema
              }
            }
            if (!recoveredSchemaSwap && input.condition === undefined) {
              try {
                await resolveScopedTableRef(adapter, rawInputSchema, undefined);
                const prevTableAsCondition = input.table;
                input = {
                  ...input,
                  table: rawInputSchema,
                  condition: prevTableAsCondition,
                };
                delete input.schema;
                recoveredSchemaSwap = true;
              } catch {
                // input.schema is not a table either
              }
            }
            if (!recoveredSchemaSwap) {
              return formatHandlerError(error);
            }
          } else {
            return formatHandlerError(error);
          }
        }
      } else if (input.condition !== undefined) {
        const rawInputCondition = input.condition;
        const cleanCond = unquoteIdentifier(rawInputCondition.trim()).trim();
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanCond)) {
          try {
            const condAsSchema = await resolveExplicitSchema(
              adapter,
              rawInputCondition,
            );
            const tableCands = [
              input.table,
              input.indexName,
              ...(input.columns.length === 1 && input.columns[0] !== undefined
                ? [input.columns[0]]
                : []),
            ];
            let matchedTable = false;
            for (const cand of tableCands) {
              try {
                await resolveScopedTableRef(adapter, cand, condAsSchema);
                matchedTable = true;
                break;
              } catch {
                // continue
              }
            }
            if (matchedTable) {
              explicitSchema = condAsSchema;
              delete input.condition;
              input.schema = condAsSchema;
            }
          } catch {
            // Not a valid attached schema; check leading schema fallback below
          }
        }
        if (
          explicitSchema === undefined &&
          input.columns.length >= 1 &&
          !/[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\b/i.test(
            rawInputCondition.trim(),
          )
        ) {
          let tableExistsDirect = false;
          try {
            await resolveScopedTableRef(adapter, input.table, undefined);
            tableExistsDirect = true;
          } catch {
            // Not an existing table
          }
          if (!tableExistsDirect) {
            try {
              const tblAsSchema = await resolveExplicitSchema(
                adapter,
                input.table,
              );
              const prevCol0 = input.columns[0];
              const col0IsExpr =
                prevCol0 !== undefined &&
                !isEntirelyQuotedIdentifier(prevCol0.trim()) &&
                /[(),]|\s+(?:ASC|DESC|COLLATE)\b/i.test(prevCol0.trim());
              explicitSchema = tblAsSchema;
              if (input.columns.length > 1 || col0IsExpr || prevCol0 === undefined) {
                input = {
                  ...input,
                  schema: tblAsSchema,
                  table: input.indexName,
                  indexName: rawInputCondition,
                };
              } else {
                input = {
                  ...input,
                  schema: tblAsSchema,
                  table: input.indexName,
                  indexName: prevCol0,
                  columns: [rawInputCondition],
                };
              }
              delete input.condition;
            } catch {
              // Keep as normal condition
            }
          }
        }
      }

      const reparseSwappedColumns = (rawCol: string): string[] => {
        const parsed = CreateIndexSchema.safeParse({
          indexName: "idx",
          table: "tbl",
          columns: rawCol,
        });
        return parsed.success ? parsed.data.columns : [rawCol];
      };

      const isCandidateTableColumn = (
        rawCand: string,
        colsLower: Set<string>,
        tblName: string,
        schemaName: string,
      ): boolean => {
        const trimmedCand = rawCand.trim();
        if (
          !isEntirelyQuotedIdentifier(trimmedCand) &&
          /[(),]|\s+(?:ASC|DESC|COLLATE)\b/i.test(trimmedCand)
        ) {
          return true;
        }
        try {
          const fmt = formatIndexColumn(rawCand, colsLower, tblName, schemaName);
          return (
            fmt.columnName !== undefined &&
            colsLower.has(fmt.columnName.toLowerCase())
          );
        } catch {
          return false;
        }
      };

      const resolveIndexNameAndSchema = async (
        idxInput: string,
      ): Promise<{ actualIndexName: string; indexSchema: string | undefined }> => {
        const trimmedIdx = idxInput.trim();
        const rawUnquoted = unquoteIdentifier(trimmedIdx);
        const parsedIdx = parseTableReference(trimmedIdx);
        let resolvedName = rawUnquoted;
        let resolvedSchema = explicitSchema;
        if (
          !isEntirelyQuotedIdentifier(trimmedIdx) &&
          parsedIdx.schema !== undefined &&
          parsedIdx.schema !== ""
        ) {
          const schemas = await getDatabaseSchemas(adapter);
          const knownSchemas = new Set(schemas.map((s) => s.toLowerCase()));
          knownSchemas.add("main");
          if (knownSchemas.has(parsedIdx.schema.toLowerCase())) {
            resolvedName = parsedIdx.table;
            resolvedSchema = parsedIdx.schema;
            if (
              explicitSchema !== undefined &&
              parsedIdx.schema.toLowerCase() !== explicitSchema.toLowerCase()
            ) {
              throw new ValidationError(
                `Schema mismatch: index schema '${parsedIdx.schema}' does not match schema '${explicitSchema}'`,
              );
            }
          }
        }
        return { actualIndexName: resolvedName, indexSchema: resolvedSchema };
      };

      let actualIndexName: string;
      let indexSchema: string | undefined;
      let targetSchema: string;
      let actualTableName: string;
      let tableRefToValidate: string;
      try {
        const idxResolved = await resolveIndexNameAndSchema(input.indexName);
        actualIndexName = idxResolved.actualIndexName;
        indexSchema = idxResolved.indexSchema;

        let resolved: { schema: string; table: string; tableRefToValidate: string };
        try {
          resolved = await resolveScopedTableRef(adapter, input.table, explicitSchema);
        } catch (tblErr: unknown) {
          const firstCol = input.columns[0];
          let recoveredResolved:
            | { schema: string; table: string; tableRefToValidate: string }
            | undefined = undefined;
          const canRecoverSwap =
            tblErr instanceof ResourceNotFoundError &&
            tblErr.code !== "DATABASE_NOT_FOUND";
          if (
            canRecoverSwap &&
            input.columns.length === 1 &&
            firstCol !== undefined
          ) {
            try {
              validateTargetIdentifier(firstCol, "Table");
              const swappedResolved = await resolveScopedTableRef(
                adapter,
                firstCol,
                explicitSchema,
              );
              const { tableColumnsLower: swappedCols } =
                await loadIndexTableMetadata(
                  adapter,
                  swappedResolved.schema,
                  swappedResolved.table,
                  swappedResolved.tableRefToValidate,
                  undefined,
                );
              const tblIsCol = isCandidateTableColumn(
                input.table,
                swappedCols,
                swappedResolved.table,
                swappedResolved.schema,
              );
              const idxIsCol = isCandidateTableColumn(
                input.indexName,
                swappedCols,
                swappedResolved.table,
                swappedResolved.schema,
              );
              const swappedIndexName =
                tblIsCol && !idxIsCol ? input.indexName : input.table;
              const swappedCol =
                tblIsCol && !idxIsCol ? input.table : input.indexName;
              const swappedIdxResolved = await resolveIndexNameAndSchema(
                swappedIndexName,
              );
              actualIndexName = swappedIdxResolved.actualIndexName;
              indexSchema = swappedIdxResolved.indexSchema;
              input = {
                ...input,
                indexName: swappedIndexName,
                table: firstCol,
                columns: reparseSwappedColumns(swappedCol),
              };
              recoveredResolved = swappedResolved;
            } catch {
              // Fall through to check (indexName, table) swap
            }
          }
          if (recoveredResolved === undefined && canRecoverSwap) {
            try {
              validateTargetIdentifier(input.indexName, "Table");
              const swappedTblResolved = await resolveScopedTableRef(
                adapter,
                input.indexName,
                explicitSchema,
              );
              let swappedIndexName = input.table;
              let swappedColumns = input.columns;
              if (input.columns.length === 1 && firstCol !== undefined) {
                const { tableColumnsLower: swappedCols } =
                  await loadIndexTableMetadata(
                    adapter,
                    swappedTblResolved.schema,
                    swappedTblResolved.table,
                    swappedTblResolved.tableRefToValidate,
                    undefined,
                  );
                const tblIsCol = isCandidateTableColumn(
                  input.table,
                  swappedCols,
                  swappedTblResolved.table,
                  swappedTblResolved.schema,
                );
                const col0IsCol = isCandidateTableColumn(
                  firstCol,
                  swappedCols,
                  swappedTblResolved.table,
                  swappedTblResolved.schema,
                );
                if (tblIsCol && !col0IsCol) {
                  swappedIndexName = firstCol;
                  swappedColumns = reparseSwappedColumns(input.table);
                }
              }
              const swappedTableName = input.indexName;
              const swappedIdxResolved = await resolveIndexNameAndSchema(
                swappedIndexName,
              );
              actualIndexName = swappedIdxResolved.actualIndexName;
              indexSchema = swappedIdxResolved.indexSchema;
              input = {
                ...input,
                indexName: swappedIndexName,
                table: swappedTableName,
                columns: swappedColumns,
              };
              recoveredResolved = swappedTblResolved;
            } catch {
              // Fall through
            }
          }
          if (recoveredResolved === undefined) {
            throw tblErr;
          }
          resolved = recoveredResolved;
        }
        targetSchema = resolved.schema;
        actualTableName = resolved.table;
        tableRefToValidate = resolved.tableRefToValidate;

        if (
          input.columns.length === 1 &&
          input.columns[0] !== undefined &&
          !input.columns[0].includes("(")
        ) {
          const { tableColumnsLower: initialCols } =
            await loadIndexTableMetadata(
              adapter,
              targetSchema,
              actualTableName,
              tableRefToValidate,
              indexSchema,
            );
          const col0Valid = isCandidateTableColumn(
            input.columns[0],
            initialCols,
            actualTableName,
            targetSchema,
          );
          const idxValidCol = isCandidateTableColumn(
            input.indexName,
            initialCols,
            actualTableName,
            targetSchema,
          );
          if (!col0Valid && idxValidCol) {
            const swappedIdxName = input.columns[0];
            const swappedColName = input.indexName;
            const swappedIdxResolved =
              await resolveIndexNameAndSchema(swappedIdxName);
            actualIndexName = swappedIdxResolved.actualIndexName;
            indexSchema = swappedIdxResolved.indexSchema;
            input = {
              ...input,
              indexName: swappedIdxName,
              columns: reparseSwappedColumns(swappedColName),
            };
          }
        }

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

/**
 * Drop an index
 */
export function createDropIndexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_index",
    description: "Drop (delete) an index from the database.",
    group: "schema",
    inputSchema: DropIndexSchema,
    outputSchema: DropIndexOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Index"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DropIndexSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (!input.indexName || typeof input.indexName !== "string") {
        return formatHandlerError(new ValidationError(`Invalid index name '${input.indexName}': must be a non-empty string`));
      }
      try {
        validateTargetIdentifier(input.indexName, "Index");
      } catch (err: unknown) {
        const truncated = input.indexName.length > 50 ? input.indexName.substring(0, 50) + "..." : input.indexName;
        const reason = err instanceof Error ? err.message : "must be a valid identifier";
        return formatHandlerError(new ValidationError(`Invalid index name '${truncated}': ${reason}`));
      }
      if (input.schema !== undefined) {
        try {
          validateTargetIdentifier(input.schema, "Schema");
        } catch (err: unknown) {
          return formatHandlerError(new ValidationError(err instanceof Error ? err.message : "Invalid schema name"));
        }
      }

      const schemas = await getDatabaseSchemas(adapter);
      const isKnownSchema = (name: string | null): boolean =>
        name !== null && schemas.some((s) => s.toLowerCase() === name.toLowerCase());
      const buildSchemaQuery = (s: string): string =>
        s.toLowerCase() === "temp"
          ? `SELECT 'temp' as schema_name, tbl_name FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`
          : `SELECT '${s.replace(/'/g, "''")}' as schema_name, tbl_name FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
      const buildAllSchemasQuery = (): string => schemas.map(buildSchemaQuery).join(" UNION ALL ");

      let trimmedIndexInput = input.indexName.trim();
      let rawUnquotedIndex = unquoteIdentifier(trimmedIndexInput);
      let entirelyQuoted = isEntirelyQuotedIdentifier(trimmedIndexInput);
      let parsed = parseTableReference(trimmedIndexInput);
      let actualIndexName = entirelyQuoted || parsed.schema === "" ? rawUnquotedIndex : parsed.table;
      let schemaPrefix =
        !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
          ? parsed.schema
          : null;

      if (input.schema !== undefined) {
        let rawSchema = unquoteIdentifier(input.schema.trim()).trim();
        if (!isKnownSchema(rawSchema) && schemaPrefix === null && rawSchema !== "") {
          const indexAsSchema = schemas.find(
            (s) => s.toLowerCase() === rawUnquotedIndex.trim().toLowerCase(),
          );
          if (indexAsSchema !== undefined) {
            const existsInSwapped = await adapter.executeReadQuery(
              buildSchemaQuery(indexAsSchema),
              [rawSchema],
            );
            const existsAsIndex = await adapter.executeReadQuery(
              buildAllSchemasQuery(),
              Array.from({ length: schemas.length }, () => rawUnquotedIndex),
            );
            if (
              (existsInSwapped.rows?.length ?? 0) > 0 ||
              (existsAsIndex.rows?.length ?? 0) === 0
            ) {
              const swappedIndexInput = input.schema;
              input = {
                ...input,
                indexName: swappedIndexInput,
                schema: indexAsSchema,
              };
              trimmedIndexInput = swappedIndexInput.trim();
              rawUnquotedIndex = unquoteIdentifier(trimmedIndexInput);
              entirelyQuoted = isEntirelyQuotedIdentifier(trimmedIndexInput);
              parsed = parseTableReference(trimmedIndexInput);
              actualIndexName =
                entirelyQuoted || parsed.schema === ""
                  ? rawUnquotedIndex
                  : parsed.table;
              schemaPrefix =
                !entirelyQuoted &&
                parsed.schema !== undefined &&
                parsed.schema !== ""
                  ? parsed.schema
                  : null;
              rawSchema = indexAsSchema;
            }
          }
        }
        if (!isKnownSchema(rawSchema)) {
          return formatHandlerError(databaseNotFoundError(rawSchema));
        }
        if (schemaPrefix !== null && schemaPrefix.toLowerCase() !== rawSchema.toLowerCase()) {
          const literalInSchema = await adapter.executeReadQuery(buildSchemaQuery(rawSchema), [rawUnquotedIndex]);
          if ((literalInSchema.rows?.length ?? 0) > 0) {
            actualIndexName = rawUnquotedIndex;
          } else if (isKnownSchema(schemaPrefix)) {
            return formatHandlerError(
              new ValidationError(`Schema mismatch: index schema '${schemaPrefix}' does not match schema '${rawSchema}'`),
            );
          } else {
            actualIndexName = rawUnquotedIndex;
          }
        }
        schemaPrefix = rawSchema;
      } else if (schemaPrefix !== null && !isKnownSchema(schemaPrefix)) {
        const literalRes = await adapter.executeReadQuery(
          buildAllSchemasQuery(),
          Array.from({ length: schemas.length }, () => rawUnquotedIndex),
        );
        if ((literalRes.rows?.length ?? 0) > 0) {
          actualIndexName = rawUnquotedIndex;
          schemaPrefix = null;
        } else {
          return formatHandlerError(databaseNotFoundError(schemaPrefix));
        }
      }

      if (isSpatialiteSystemIndex(actualIndexName) || isSpatialiteSystemIndex(rawUnquotedIndex)) {
        return formatHandlerError(new ValidationError(`Cannot drop system index '${input.indexName}'`, "SYSTEM_INDEX_PROTECTED"));
      }
      if (actualIndexName.toLowerCase().startsWith("sqlite_") || rawUnquotedIndex.toLowerCase().startsWith("sqlite_")) {
        return formatHandlerError(
          new ValidationError(
            "Names starting with 'sqlite_' are reserved for internal SQLite use and cannot be dropped.",
            "RESERVED_NAME",
          ),
        );
      }

      const checkQuery = schemaPrefix ? buildSchemaQuery(schemaPrefix) : buildAllSchemasQuery();
      const queryParams = schemaPrefix ? [actualIndexName] : Array.from({ length: schemas.length }, () => actualIndexName);

      let checkResult;
      try {
        checkResult = await adapter.executeReadQuery(checkQuery, queryParams);
      } catch (error: unknown) {
        if (error instanceof Error && error.message.includes(".sqlite_master")) {
          return formatHandlerError(databaseNotFoundError(String(schemaPrefix)));
        }
        return formatHandlerError(error);
      }
      if ((checkResult.rows?.length ?? 0) === 0 && schemaPrefix !== null) {
        const fallbackQuery = input.schema !== undefined ? buildSchemaQuery(schemaPrefix) : buildAllSchemasQuery();
        const fallbackParams =
          input.schema !== undefined ? [rawUnquotedIndex] : Array.from({ length: schemas.length }, () => rawUnquotedIndex);
        const literalRes = await adapter.executeReadQuery(fallbackQuery, fallbackParams);
        if ((literalRes.rows?.length ?? 0) > 0) {
          checkResult = literalRes;
          actualIndexName = rawUnquotedIndex;
          if (input.schema === undefined) schemaPrefix = null;
        }
      }
      if ((checkResult.rows?.length ?? 0) === 0 && entirelyQuoted) {
        const parsedUnquoted = parseTableReference(rawUnquotedIndex);
        if (
          parsedUnquoted.schema !== undefined &&
          parsedUnquoted.schema !== "" &&
          parsedUnquoted.table.trim() !== "" &&
          isKnownSchema(parsedUnquoted.schema)
        ) {
          if (
            input.schema !== undefined &&
            parsedUnquoted.schema.toLowerCase() !== schemaPrefix?.toLowerCase()
          ) {
            return formatHandlerError(
              new ValidationError(
                `Schema mismatch: index schema '${parsedUnquoted.schema}' does not match schema '${schemaPrefix}'`,
              ),
            );
          }
          if (isSpatialiteSystemIndex(parsedUnquoted.table)) {
            return formatHandlerError(
              new ValidationError(`Cannot drop system index '${input.indexName}'`, "SYSTEM_INDEX_PROTECTED"),
            );
          }
          if (parsedUnquoted.table.toLowerCase().startsWith("sqlite_")) {
            return formatHandlerError(
              new ValidationError(
                "Names starting with 'sqlite_' are reserved for internal SQLite use and cannot be dropped.",
                "RESERVED_NAME",
              ),
            );
          }
          const schemaRes = await adapter.executeReadQuery(buildSchemaQuery(parsedUnquoted.schema), [parsedUnquoted.table]);
          if ((schemaRes.rows?.length ?? 0) > 0) {
            checkResult = schemaRes;
            actualIndexName = parsedUnquoted.table;
            schemaPrefix = parsedUnquoted.schema;
          }
        }
      }

      const rows = checkResult.rows ?? [];
      const indexExists = rows.length > 0;
      const selectedRow = rows.find((r) => rowString(r, "schema_name").toLowerCase() === "temp") ?? rows[0];
      const resolvedSchema = schemaPrefix ?? (indexExists && selectedRow ? rowString(selectedRow, "schema_name") : null);

      if (
        indexExists &&
        selectedRow &&
        (isSpatialiteSystemTable(rowString(selectedRow, "tbl_name")) ||
          rowString(selectedRow, "tbl_name").toLowerCase().startsWith("sqlite_"))
      ) {
        return formatHandlerError(new ValidationError(`Cannot drop system index '${input.indexName}'`, "SYSTEM_INDEX_PROTECTED"));
      }

      if (!indexExists) {
        if (input.ifExists) {
          return { success: true, message: `Index '${input.indexName}' does not exist (no changes made)` };
        }
        return formatHandlerError(
          new ResourceNotFoundError(`Index '${input.indexName}' does not exist`, "INDEX_NOT_FOUND", {
            suggestion: "Index not found. Run sqlite_get_indexes to see available indexes.",
            resourceType: "index",
            resourceName: input.indexName,
          }),
        );
      }

      try {
        const ifExistsClause = input.ifExists ? "IF EXISTS " : "";
        const fullIndexName = resolvedSchema
          ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualIndexName)}`
          : quoteSingleIdentifier(actualIndexName);
        await adapter.executeQuery(`DROP INDEX ${ifExistsClause}${fullIndexName}`);
        return { success: true, message: `Index '${input.indexName}' dropped successfully` };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
