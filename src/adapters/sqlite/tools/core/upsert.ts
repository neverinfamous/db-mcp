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
  UpsertSchema,
  WriteQueryOutputSchema,
} from "../../schemas/core.js";
import {
  checkUpsertVersionCorruption,
  inspectUpsertVersionColumn,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  getDatabaseSchemas,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";

import { parseTableReference, unquoteIdentifier } from "../../../../utils/identifiers.js";
import { normalizeBindValue as normalizeValue, getTableColumnMap, quoteWriteColumn, formatReturningColumn } from "./bind-values.js";

let upsertSavepointCounter = 0;

/**
 * Execute an upsert (INSERT ... ON CONFLICT DO UPDATE)
 */
export function createUpsertTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_upsert",
    description:
      "Insert a row or update it if it already exists (INSERT ON CONFLICT DO UPDATE / INSERT OR REPLACE).",
    group: "core",
    inputSchema: UpsertSchema,
    outputSchema: WriteQueryOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Upsert Data"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      let rawDataKeys: string[];
      try {
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          table_name: "table",
          name: "table",
          tbl: "table",
          database: "schema",
          db: "schema",
          alias: "schema",
          values: "data",
          row: "data",
          record: "data",
          item: "data",
          conflictColumn: "conflictColumns",
          onConflict: "conflictColumns",
          updateColumn: "updateColumns",
          version: "expectedVersion",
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
        const parsed = UpsertSchema.parse(aliasedParams);
        const rawData = parsed.data ?? parsed.values ?? {};
        rawDataKeys = Object.keys(rawData);
        const definedData: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawData)) {
          if (v !== undefined) {
            Object.defineProperty(definedData, k, { value: v, enumerable: true, configurable: true, writable: true });
          }
        }
        if (Object.keys(definedData).length === 0) {
          throw new ValidationError("data (or values alias) is required");
        }
        input = {
          ...parsed,
          data: definedData,
          conflictColumns:
            parsed.conflictColumns !== undefined
              ? Array.isArray(parsed.conflictColumns)
                ? parsed.conflictColumns
                : [parsed.conflictColumns]
              : [],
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

      if (
        rawDataKeys.length === 1 &&
        existingCols.size > 0 &&
        /^(?:data|values|row|record|item)$/i.test(rawDataKeys[0] ?? "") &&
        !existingCols.has((rawDataKeys[0] ?? "").toLowerCase())
      ) {
        const innerVal = input.data[rawDataKeys[0] ?? ""];
        const unpackedInner: unknown =
          innerVal instanceof Map ||
          Object.prototype.toString.call(innerVal) === "[object Map]"
            ? Object.fromEntries(innerVal as Iterable<[unknown, unknown]>)
            : innerVal;
        if (
          typeof unpackedInner === "object" &&
          unpackedInner !== null &&
          !Array.isArray(unpackedInner) &&
          !Buffer.isBuffer(unpackedInner) &&
          !ArrayBuffer.isView(unpackedInner) &&
          !(unpackedInner instanceof ArrayBuffer) &&
          !(unpackedInner instanceof Date)
        ) {
          const innerEntries = Object.entries(
            unpackedInner as Record<string, unknown>,
          );
          if (innerEntries.length > 0) {
            rawDataKeys = innerEntries.map(([k]) => k);
            const unwrappedData: Record<string, unknown> = {};
            for (const [k, v] of innerEntries) {
              if (v !== undefined) {
                Object.defineProperty(unwrappedData, k, {
                  value: v,
                  enumerable: true,
                  configurable: true,
                  writable: true,
                });
              }
            }
            if (Object.keys(unwrappedData).length === 0) {
              return {
                ...formatHandlerError(
                  new ValidationError("data (or values alias) is required"),
                ),
                rowsAffected: 0,
              };
            }
            input = { ...input, data: unwrappedData };
          }
        }
      }

      const rawColumns = Object.keys(input.data);
      const safeColumns: string[] = [];
      const columnsLowerMap = new Map<string, string>();
      const safeColumnByLower = new Map<string, string>();

      try {
        for (const k of rawDataKeys) {
          const safeCol = quoteWriteColumn(k, table, schema, existingCols);
          const unquotedLower = unquoteIdentifier(safeCol).toLowerCase();
          if (unquotedLower === "_version") {
            throw new ValidationError(
              "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            );
          }
        }
        for (const k of rawColumns) {
          const safeCol = quoteWriteColumn(k, table, schema, existingCols);
          const unquotedLower = unquoteIdentifier(safeCol).toLowerCase();
          if (columnsLowerMap.has(unquotedLower)) {
            throw new ValidationError(
              `Duplicate column '${k}' in data (conflicts with '${columnsLowerMap.get(unquotedLower) ?? k}')`,
            );
          }
          columnsLowerMap.set(unquotedLower, k);
          safeColumnByLower.set(unquotedLower, safeCol);
          safeColumns.push(safeCol);
        }
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const explicitUpdateCols = input.updateColumns !== undefined
        ? Array.isArray(input.updateColumns)
          ? input.updateColumns
          : [input.updateColumns]
        : undefined;

      const conflictColsSafe: string[] = [];
      const conflictColsLower = new Set<string>();
      let colsToUpdateLower: string[] = [];

      try {
        for (const c of input.conflictColumns) {
          const safeConflictCol = quoteWriteColumn(c, table, schema, existingCols);
          const lower = unquoteIdentifier(safeConflictCol).toLowerCase();
          if (!conflictColsLower.has(lower)) {
            conflictColsLower.add(lower);
            conflictColsSafe.push(safeConflictCol);
          }
        }

        if (explicitUpdateCols !== undefined) {
          for (const c of explicitUpdateCols) {
            const safeUpdCol = quoteWriteColumn(c, table, schema, existingCols);
            const lower = unquoteIdentifier(safeUpdCol).toLowerCase();
            if (lower === "_version") {
              throw new ValidationError(
                "Cannot manually update _version column. It is managed automatically by OCC triggers.",
              );
            }
            if (!colsToUpdateLower.includes(lower)) {
              colsToUpdateLower.push(lower);
            }
          }
        } else {
          colsToUpdateLower = Array.from(columnsLowerMap.keys()).filter(
            (lower) => !conflictColsLower.has(lower),
          );
        }
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const isDoNothing = input.conflictColumns.length > 0 && colsToUpdateLower.length === 0;

      const versionInfo = await inspectUpsertVersionColumn(
        adapter,
        input.table,
        table,
        schema,
        isDoNothing,
        input.expectedVersion,
      );
      if (versionInfo.error) return versionInfo.error;
      const { safeVersionCol, missingDefault: versionColMissingDefault } =
        versionInfo;

      let values: unknown[];
      try {
        values = Object.values(input.data).map(normalizeValue);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const insertSafeColumns = [...safeColumns];
      if (versionColMissingDefault && input.expectedVersion !== undefined) {
        insertSafeColumns.push(safeVersionCol);
        values.push(1);
      }
      const placeholders = insertSafeColumns.map(() => "?").join(", ");

      let savepointName = "";
      if (input.expectedVersion !== undefined) {
        savepointName = `upsert_occ_${Date.now()}_${++upsertSavepointCounter}`;
        try {
          await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);
        } catch {
          savepointName = "";
        }
      }

      try {
        let sql = `INSERT INTO ${safeTable} (${insertSafeColumns.join(", ")}) VALUES (${placeholders})`;
        queryParams.push(...values);

        if (input.conflictColumns.length > 0) {
          const conflictCols = conflictColsSafe.join(", ");

          if (explicitUpdateCols !== undefined) {
            const missingCols = explicitUpdateCols.filter((c) => {
              const lower = unquoteIdentifier(quoteWriteColumn(c, table, schema, existingCols)).toLowerCase();
              return !columnsLowerMap.has(lower);
            });
            if (missingCols.length > 0) {
              if (savepointName) {
                await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
                await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
              }
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `updateColumns contains columns not present in data: ${missingCols.join(", ")}`
                  )
                ),
                rowsAffected: 0,
              };
            }
          }

          if (colsToUpdateLower.length > 0) {
            let updateSets = colsToUpdateLower
              .map((lower: string) => {
                const safeCol = safeColumnByLower.get(lower) ?? quoteWriteColumn(lower, table, schema, existingCols);
                return `${safeCol} = EXCLUDED.${safeCol}`;
              })
              .join(", ");

            if (input.expectedVersion !== undefined) {
              updateSets += `, ${safeVersionCol} = ${safeVersionCol} + 1`;
            }

            let updateClause = ` ON CONFLICT (${conflictCols}) DO UPDATE SET ${updateSets}`;
            if (input.expectedVersion !== undefined) {
              // OCC Guard: expectedVersion === 0 expects a new row insert (never update existing row).
              updateClause +=
                input.expectedVersion === 0
                  ? ` WHERE 0`
                  : ` WHERE ${safeVersionCol} = ${input.expectedVersion} AND typeof(${safeVersionCol}) = 'integer'`;
            }
            sql += updateClause;
          } else {
            if (input.expectedVersion !== undefined) {
              if (savepointName) {
                await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
                await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
              }
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "expectedVersion requires colsToUpdate (cannot use with DO NOTHING)",
                  ),
                ),
                rowsAffected: 0,
              };
            }
            sql += ` ON CONFLICT (${conflictCols}) DO NOTHING`;
          }
        } else {
          if (input.expectedVersion !== undefined) {
            if (savepointName) {
              await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
              await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
            }
            return {
              ...formatHandlerError(
                new ValidationError(
                  "expectedVersion requires explicit conflictColumns for OCC",
                ),
              ),
              rowsAffected: 0,
            };
          }

          if (explicitUpdateCols !== undefined) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  "updateColumns cannot be used without conflictColumns (REPLACE does not support partial updates)"
                )
              ),
              rowsAffected: 0,
            };
          }

          // Fallback to INSERT OR REPLACE if no conflict columns are provided
          sql = `INSERT OR REPLACE INTO ${safeTable} (${insertSafeColumns.join(", ")}) VALUES (${placeholders})`;
        }

        const isEmptyReturning =
          Array.isArray(input.returning) && input.returning.length === 0;
        let stripVersionFromReturning = false;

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
            const hasExplicitVersion = input.returning.some(
              (c) =>
                c.trim() === "*" ||
                formatReturningColumn(c, table, schema, existingCols) === "*" || unquoteIdentifier(quoteWriteColumn(c, table, schema, existingCols)).toLowerCase() === "_version",
            );
            if (
              input.expectedVersion !== undefined &&
              savepointName &&
              !hasExplicitVersion
            ) {
              safeReturning.push(safeVersionCol);
              stripVersionFromReturning = true;
            }
            sql += ` RETURNING ${safeReturning.join(", ")}`;
          } else if (input.expectedVersion !== undefined && savepointName) {
            sql += ` RETURNING ${safeVersionCol}`;
          }
        } else if (input.expectedVersion !== undefined && savepointName) {
          sql += ` RETURNING ${safeVersionCol}`;
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (input.expectedVersion !== undefined) {
          const corruptionError = await checkUpsertVersionCorruption(
            adapter,
            input.table,
            safeTable,
            safeVersionCol,
            conflictColsLower,
            columnsLowerMap,
            safeColumnByLower,
            input.data,
            result.rowsAffected === 0 ? undefined : result.rows?.[0],
          );
          if (corruptionError) {
            if (savepointName) {
              await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
              await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
            }
            return {
              ...formatHandlerError(corruptionError),
              rowsAffected: 0,
            };
          }

          let conflict = false;
          if (result.rowsAffected === 0) {
            conflict = true;
          } else if (savepointName && result.rows && result.rows.length > 0 && result.rows[0]) {
            const firstRow = result.rows[0];
            const vKey = Object.keys(firstRow).find(
              (k) => k.toLowerCase() === "_version",
            );
            const returnedVersion =
              vKey !== undefined ? Number(firstRow[vKey]) : NaN;
            const expectedNext = input.expectedVersion === 0 ? 1 : input.expectedVersion + 1;
            if (returnedVersion !== expectedNext) {
              conflict = true;
            }
          }
          
          if (conflict) {
            if (savepointName) {
              await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
              await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
            }
            return {
              ...formatHandlerError(
                new ConflictError(
                  `Version conflict during upsert: expected version ${input.expectedVersion}. Re-read the row and retry.`,
                  "CONFLICT_ERROR",
                  {
                    conflictType: "version_mismatch",
                    suggestion:
                      "Re-read the row to get the current version, then retry the update.",
                  },
                ),
              ),
              rowsAffected: 0,
            };
          }
        }

        if (savepointName) {
           await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
        }

        const response: {
          success: boolean;
          rowsAffected?: number | undefined;
          rows?: Record<string, unknown>[] | undefined;
          executionTimeMs?: number | undefined;
        } = {
          success: true,
          rowsAffected: result.rowsAffected,
          executionTimeMs: result.executionTimeMs,
        };
        if (input.returning !== undefined && input.returning !== false) {
          if (isEmptyReturning) {
            response.rows = [];
          } else if (stripVersionFromReturning) {
            response.rows = (result.rows ?? []).map((row) => {
              const filtered: Record<string, unknown> = {};
              for (const [k, v] of Object.entries(row)) {
                if (k.toLowerCase() !== "_version") {
                  filtered[k] = v;
                }
              }
              return filtered;
            });
          } else {
            response.rows = result.rows ?? [];
          }
        }
        return response;
      } catch (error: unknown) {
        if (savepointName) {
           try {
              await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
              await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
           } catch {
             // Ignore rollback failures
           }
        }
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
    },
  };
}
