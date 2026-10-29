import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";

import {
  BatchInsertSchema,
  WriteQueryOutputSchema,
} from "../../schemas/core.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  getDatabaseSchemas,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";

import { parseTableReference, unquoteIdentifier } from "../../../../utils/identifiers.js";
import { normalizeBindValue as normalizeValue, getTableColumnMap, quoteWriteColumn, formatReturningColumn } from "./bind-values.js";

let batchSavepointCounter = 0;

/**
 * Execute a batch insert
 */
export function createBatchInsertTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_batch_insert",
    description: "Insert multiple rows in a single statement.",
    group: "core",
    inputSchema: BatchInsertSchema,
    outputSchema: WriteQueryOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Batch Insert Data"),
    handler: async (params: unknown, _context: RequestContext) => {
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
          data: "rows",
          values: "rows",
          items: "rows",
          records: "rows",
          conflictAction: "onConflict",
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
        const parsed = BatchInsertSchema.parse(aliasedParams);
        input = {
          ...parsed,
          rows: parsed.rows ?? [],
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError && validationError.code !== "TABLE_NOT_FOUND") {
        return { ...validationError, rowsAffected: 0 };
      }

      try {
        const parsedRef = parseTableReference(input.table);
        const candidateTable =
          parsedRef.schema === ""
            ? unquoteIdentifier(input.table)
            : unquoteIdentifier(parsedRef.table);
        const innerCandidate = unquoteIdentifier(
          parseTableReference(candidateTable).table,
        );
        if (
          [candidateTable, innerCandidate].some(
            (c) =>
              isSpatialiteSystemTable(c) || c.toLowerCase().startsWith("sqlite_"),
          )
        ) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Cannot modify system table '${input.table}'`,
                "SYSTEM_TABLE_PROTECTED",
              ),
            ),
            rowsAffected: 0,
          };
        }
      } catch {
        // Fall through to validationError or resolveConvenienceTableTarget
      }

      if (validationError) return { ...validationError, rowsAffected: 0 };

      let target: { safeTable: string; schema: string; table: string };
      try {
        target = await resolveConvenienceTableTarget(adapter, input.table);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
      const { safeTable, schema, table } = target;
      if (
        isSpatialiteSystemTable(table) ||
        table.toLowerCase().startsWith("sqlite_")
      ) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Cannot modify system table '${input.table}'`,
              "SYSTEM_TABLE_PROTECTED",
            ),
          ),
          rowsAffected: 0,
        };
      }
      const existingCols = await getTableColumnMap(adapter, table, schema);

      if (input.onConflict === "REPLACE") {
        try {
          const pragmaCheck = await adapter.executeReadQuery(
            `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
            [table, schema],
          );
          const isVersioned = (pragmaCheck.rows ?? []).some(
            (col: Record<string, unknown>) =>
              String(col["name"]).toLowerCase() === "_version",
          );
          if (isVersioned) {
            return {
              ...formatHandlerError(
                new ConflictError(
                  `onConflict: 'REPLACE' cannot be used on versioned table '${input.table}' because REPLACE overwrites rows without OCC validation. Use sqlite_upsert with expectedVersion instead.`,
                  "CONFLICT_ERROR",
                  {
                    conflictType: "missing_expected_version",
                    suggestion:
                      "Use sqlite_upsert with conflictColumns and expectedVersion to safely update versioned tables.",
                  },
                ),
              ),
              rowsAffected: 0,
            };
          }
        } catch {
          // Ignore pragma errors
        }
      }

      if (input.rows.length === 0) {
        const response: { success: boolean; rowsAffected: number; rows?: Record<string, unknown>[] } = { success: true, rowsAffected: 0 };
        if (input.returning !== undefined && input.returning !== false) {
          response.rows = [];
        }
        return response;
      }

      const rowGroups = new Map<
        string,
        {
          columnsLower: string[];
          safeColumns: string[];
          rows: Map<string, unknown>[];
        }
      >();

      try {
        for (const row of input.rows) {
          const normalizedRow = new Map<string, unknown>();
          const colMeta: { lower: string; safeCol: string }[] = [];
          const seenLower = new Set<string>();

          for (const k of Object.keys(row)) {
            const safeCol = quoteWriteColumn(k, table, schema, existingCols);
            const canonicalLower = unquoteIdentifier(safeCol).toLowerCase();
            if (canonicalLower === "_version") {
              throw new ValidationError(
                "Cannot manually insert _version column. It is managed automatically by OCC triggers.",
              );
            }
            if (row[k] === undefined) {
              continue;
            }
            if (seenLower.has(canonicalLower)) {
              throw new ValidationError(
                `Duplicate column '${k}' in batch insert row`,
              );
            }
            seenLower.add(canonicalLower);
            normalizedRow.set(canonicalLower, row[k]);
            colMeta.push({ lower: canonicalLower, safeCol });
          }

          if (colMeta.length === 0) {
            throw new ValidationError(
              "Rows must contain at least one column to insert.",
            );
          }

          colMeta.sort((a, b) => a.lower.localeCompare(b.lower));
          const columnsLower = colMeta.map((m) => m.lower);
          const safeColumns = colMeta.map((m) => m.safeCol);
          const signature = JSON.stringify(columnsLower);

          if (!rowGroups.has(signature)) {
            rowGroups.set(signature, {
              columnsLower,
              safeColumns,
              rows: [],
            });
          }
          const group = rowGroups.get(signature);
          if (group) {
            group.rows.push(normalizedRow);
          }
        }
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      let totalRowsAffected = 0;
      let executionTimeMs = 0;
      const allRows: Record<string, unknown>[] = [];
      const savepointName = `batch_insert_${Date.now()}_${++batchSavepointCounter}`;

      try {
        await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);

        const conflictClause =
          input.onConflict !== undefined ? ` OR ${input.onConflict}` : "";

        for (const group of rowGroups.values()) {
          const { columnsLower, safeColumns, rows } = group;

          const MAX_VARIABLES = 30000;
          const chunkSize = Math.max(
            1,
            Math.floor(MAX_VARIABLES / columnsLower.length),
          );

          for (let i = 0; i < rows.length; i += chunkSize) {
            const chunk = rows.slice(i, i + chunkSize);
            const chunkQueryParams: unknown[] = [];
            const valueGroups: string[] = [];

            for (const row of chunk) {
              const rowValueGroup: string[] = [];
              for (const colLower of columnsLower) {
                rowValueGroup.push("?");
                chunkQueryParams.push(normalizeValue(row.get(colLower)));
              }
              valueGroups.push(`(${rowValueGroup.join(", ")})`);
            }

            let sql = `INSERT${conflictClause} INTO ${safeTable} (${safeColumns.join(", ")}) VALUES ${valueGroups.join(", ")}`;

            if (input.returning !== undefined && input.returning !== false) {
              if (input.returning === true) {
                sql += ` RETURNING *`;
              } else if (
                Array.isArray(input.returning) &&
                input.returning.length > 0
              ) {
                const safeReturning = input.returning.map((c) =>
                  formatReturningColumn(c, table, schema, existingCols),
                );
                sql += ` RETURNING ${safeReturning.join(", ")}`;
              }
            }

            const result = await adapter.executeWriteQuery(sql, chunkQueryParams);
            totalRowsAffected += result.rowsAffected ?? 0;
            if (result.rows) allRows.push(...result.rows);
            executionTimeMs += result.executionTimeMs ?? 0;
          }
        }

        await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);

        const response: {
          success: boolean;
          rowsAffected?: number | undefined;
          rows?: Record<string, unknown>[] | undefined;
          executionTimeMs?: number | undefined;
        } = {
          success: true,
          rowsAffected: totalRowsAffected,
          executionTimeMs,
        };
        if (input.returning !== undefined && input.returning !== false) {
          response.rows = allRows;
        }
        return response;
      } catch (error: unknown) {
        try {
          await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
        } catch {
          // Ignore rollback errors
        }
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
    },
  };
}
