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
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";

import {
  UpsertSchema,
  WriteQueryOutputSchema,
} from "../../schemas/core.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import { quoteTableColumn } from "./convenience.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { normalizeBindValue as normalizeValue } from "./bind-values.js";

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
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          values: "data",
          row: "data",
          record: "data",
          item: "data",
          conflictColumn: "conflictColumns",
          onConflict: "conflictColumns",
          updateColumn: "updateColumns",
          version: "expectedVersion",
        });
        const parsed = UpsertSchema.parse(aliasedParams);
        const rawData = parsed.data ?? parsed.values ?? {};
        const definedData: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawData)) {
          if (v !== undefined) {
            definedData[k] = v;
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
      if (validationError) return { ...validationError, rowsAffected: 0 };

      let target: { safeTable: string; schema: string; table: string };
      try {
        target = await resolveConvenienceTableTarget(adapter, input.table);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
      const { safeTable, schema, table } = target;

      const rawColumns = Object.keys(input.data);
      const safeColumns: string[] = [];
      const columnsLowerMap = new Map<string, string>();
      const safeColumnByLower = new Map<string, string>();

      try {
        for (const k of rawColumns) {
          const safeCol = quoteTableColumn(k, table);
          const unquotedLower = unquoteIdentifier(safeCol).toLowerCase();
          if (unquotedLower === "_version") {
            throw new ValidationError(
              "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            );
          }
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
          const safeConflictCol = quoteTableColumn(c, table);
          const lower = unquoteIdentifier(safeConflictCol).toLowerCase();
          if (!conflictColsLower.has(lower)) {
            conflictColsLower.add(lower);
            conflictColsSafe.push(safeConflictCol);
          }
        }

        if (explicitUpdateCols !== undefined) {
          for (const c of explicitUpdateCols) {
            const safeUpdCol = quoteTableColumn(c, table);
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

      if (!isDoNothing || input.expectedVersion !== undefined) {
        try {
          const pragmaCheck = await adapter.executeReadQuery(
            `SELECT * FROM pragma_table_info(?, ?)`,
            [table, schema],
          );
          const pragmaRows = pragmaCheck.rows ?? [];
          const versionColObj = pragmaRows.find(
            (col: Record<string, unknown>) =>
              String(col["name"]).toLowerCase() === "_version",
          );
          const isVersioned = versionColObj !== undefined;
          if (versionColObj) {
            const colType =
              typeof versionColObj["type"] === "string"
                ? versionColObj["type"].toUpperCase()
                : "";
            if (
              colType !== "" &&
              !colType.includes("INT") &&
              colType !== "NUMERIC"
            ) {
              return {
                ...formatHandlerError(
                  new ConfigurationError(
                    `Table '${input.table}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`,
                  ),
                ),
                rowsAffected: 0,
              };
            }
          }
          if (isVersioned && input.expectedVersion === undefined && !isDoNothing) {
            return {
              ...formatHandlerError(
                new ConflictError(
                  `expectedVersion is required when updating versioned table '${input.table}'`,
                  "CONFLICT_ERROR",
                  {
                    conflictType: "missing_expected_version",
                    suggestion:
                      "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                  },
                ),
              ),
              rowsAffected: 0,
            };
          }
          if (!isVersioned && input.expectedVersion !== undefined) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`
                )
              ),
              rowsAffected: 0,
            };
          }
        } catch {
          // Ignore
        }
      }

      let values: unknown[];
      try {
        values = Object.values(input.data).map(normalizeValue);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
      const placeholders = rawColumns.map(() => "?").join(", ");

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
        let sql = `INSERT INTO ${safeTable} (${safeColumns.join(", ")}) VALUES (${placeholders})`;
        queryParams.push(...values);

        if (input.conflictColumns.length > 0) {
          const conflictCols = conflictColsSafe.join(", ");

          if (explicitUpdateCols !== undefined) {
            const missingCols = explicitUpdateCols.filter((c) => {
              const lower = unquoteIdentifier(quoteTableColumn(c, table)).toLowerCase();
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
                const safeCol = safeColumnByLower.get(lower) ?? quoteTableColumn(lower, table);
                return `${safeCol} = EXCLUDED.${safeCol}`;
              })
              .join(", ");

            if (input.expectedVersion !== undefined) {
              updateSets += `, _version = _version + 1`;
            }

            let updateClause = ` ON CONFLICT (${conflictCols}) DO UPDATE SET ${updateSets}`;
            if (input.expectedVersion !== undefined) {
              // OCC Guard: expectedVersion === 0 expects a new row insert (never update existing row).
              updateClause +=
                input.expectedVersion === 0
                  ? ` WHERE 0`
                  : ` WHERE _version = ${input.expectedVersion}`;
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
          sql = `INSERT OR REPLACE INTO ${safeTable} (${safeColumns.join(", ")}) VALUES (${placeholders})`;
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
              c === "*" ? "*" : quoteTableColumn(c, table),
            );
            const hasExplicitVersion = input.returning.some(
              (c) =>
                c === "*" ||
                unquoteIdentifier(quoteTableColumn(c, table)).toLowerCase() === "_version",
            );
            if (
              input.expectedVersion !== undefined &&
              savepointName &&
              !hasExplicitVersion
            ) {
              safeReturning.push(`"_version"`);
              stripVersionFromReturning = true;
            }
            sql += ` RETURNING ${safeReturning.join(", ")}`;
          } else if (input.expectedVersion !== undefined && savepointName) {
            sql += ` RETURNING _version`;
          }
        } else if (input.expectedVersion !== undefined && savepointName) {
          sql += ` RETURNING _version`;
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (input.expectedVersion !== undefined) {
          let conflict = false;
          if (result.rowsAffected === 0) {
            conflict = true;
          } else if (savepointName && result.rows && result.rows.length > 0 && result.rows[0]) {
            const returnedVersion = Number(result.rows[0]["_version"]);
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
