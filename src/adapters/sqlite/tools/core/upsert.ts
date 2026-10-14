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
  quoteConvenienceTable,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { normalizeBindValue as normalizeValue } from "./bind-values.js";

let upsertSavepointCounter = 0;

function quoteColumn(col: string): string {
  return quoteSingleIdentifier(unquoteIdentifier(col));
}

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
          values: "data",
          conflictColumn: "conflictColumns",
          updateColumn: "updateColumns",
        });
        const parsed = UpsertSchema.parse(aliasedParams);
        const rawData = parsed.data ?? parsed.values ?? {};
        const hasVersionKey = Object.keys(rawData).some(
          (k) => k.toLowerCase() === "_version",
        );
        if (hasVersionKey) {
          throw new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
          );
        }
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

      const columns = Object.keys(input.data);
      const columnsLowerMap = new Map(columns.map((c) => [c.toLowerCase(), c]));
      const explicitUpdateCols = input.updateColumns !== undefined
        ? Array.isArray(input.updateColumns)
          ? input.updateColumns
          : [input.updateColumns]
        : undefined;

      const conflictColsLower = input.conflictColumns.map((c: string) => c.toLowerCase());
      const colsToUpdate =
        explicitUpdateCols !== undefined
          ? explicitUpdateCols.map((c) => columnsLowerMap.get(c.toLowerCase()) ?? c)
          : columns.filter((c) => !conflictColsLower.includes(c.toLowerCase()));

      const isDoNothing = input.conflictColumns.length > 0 && colsToUpdate.length === 0;

      if (!isDoNothing || input.expectedVersion !== undefined) {
        try {
          const tableInfo = await adapter.describeTable(input.table);
          const isVersioned = (tableInfo.columns ?? []).some(
            (col) => col.name.toLowerCase() === "_version",
          );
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
      const placeholders = columns.map(() => "?").join(", ");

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
        const safeTable = await quoteConvenienceTable(adapter, input.table);
        const safeColumns = columns.map(quoteColumn);

        let sql = `INSERT INTO ${safeTable} (${safeColumns.join(", ")}) VALUES (${placeholders})`;
        queryParams.push(...values);

        if (input.conflictColumns.length > 0) {
          const conflictCols = input.conflictColumns
            .map(quoteColumn)
            .join(", ");

          if (explicitUpdateCols !== undefined) {
            const missingCols = explicitUpdateCols.filter(
              (c) => !columnsLowerMap.has(c.toLowerCase()),
            );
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

          if (colsToUpdate.length > 0) {
            let updateSets = colsToUpdate
              .map(
                (c: string) =>
                  `${quoteColumn(c)} = EXCLUDED.${quoteColumn(c)}`,
              )
              .join(", ");

            if (input.expectedVersion !== undefined) {
              updateSets += `, _version = _version + 1`;
            }

            let updateClause = ` ON CONFLICT (${conflictCols}) DO UPDATE SET ${updateSets}`;
            if (input.expectedVersion !== undefined) {
              // OCC Guard: only update if the existing version matches expectedVersion.
              updateClause += ` WHERE _version = ${input.expectedVersion}`;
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
              c === "*" ? "*" : quoteColumn(c),
            );
            const hasExplicitVersion = input.returning.some(
              (c) => c === "*" || unquoteIdentifier(c).toLowerCase() === "_version",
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
