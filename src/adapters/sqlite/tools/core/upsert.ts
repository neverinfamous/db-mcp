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
import { validateConvenienceTableExists } from "./convenience-schemas.js";
import { sanitizeIdentifier } from "../../../../utils/identifiers.js";

/**
 * Normalize JS values for SQLite parameter binding.
 */
function normalizeValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    if (isNaN(v.getTime())) throw new ValidationError("Invalid Date provided to normalizeValue");
    return v.toISOString();
  }
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array || Object.prototype.toString.call(v) === '[object Uint8Array]') return Buffer.from(v as unknown as Uint8Array);
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (typeof v === 'object' && v !== null && 'buffer' in v && 'byteLength' in v && 'byteOffset' in v) {
    const view = v;
    if (view.buffer instanceof ArrayBuffer || Object.prototype.toString.call(view.buffer) === '[object ArrayBuffer]') {
      return Buffer.from(view.buffer as ArrayBuffer, Number(view.byteOffset), Number(view.byteLength));
    }
  }
  if (v instanceof ArrayBuffer || Object.prototype.toString.call(v) === '[object ArrayBuffer]') return Buffer.from(v as unknown as ArrayBuffer);
  
  if (typeof v === 'object') {
    // Handle JSON-serialized Buffers
    if ('type' in v && (v as Record<string, unknown>)['type'] === 'Buffer' && 'data' in v) {
      const data = (v as Record<string, unknown>)['data'];
      if (Array.isArray(data)) {
        const isValid = data.every(n => typeof n === 'number' && n >= 0 && n <= 255 && Number.isInteger(n));
        if (!isValid) throw new ValidationError("Malformed buffer object: 'data' array contains invalid integers (must be 0-255).");
        try {
          return Buffer.from(data as number[]);
        } catch {
          throw new ValidationError("Malformed buffer data array provided.");
        }
      } else {
         throw new ValidationError("Malformed buffer object: 'data' must be an array of integers.");
      }
    }

    try {
      return JSON.stringify(v);
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("circular")) {
        throw new ValidationError("Cannot stringify circular objects to JSON.");
      }
      throw new ValidationError(err instanceof Error ? err.message : String(err));
    }
  }
  return v;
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
        });
        const parsed = UpsertSchema.parse(aliasedParams);
        input = {
          ...parsed,
          data: parsed.data ?? parsed.values ?? {},
          conflictColumns:
            parsed.conflictColumns !== undefined
              ? Array.isArray(parsed.conflictColumns)
                ? parsed.conflictColumns
                : [parsed.conflictColumns]
              : [],
        };
        if (Object.keys(input.data).length === 0)
          throw new ValidationError("data (or values alias) is required");
        const hasVersionKey = Object.keys(input.data).some(k => k.toLowerCase() === "_version");
        if (hasVersionKey) {
          throw new ValidationError("Cannot manually update _version column. It is managed automatically by OCC triggers.");
        }
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return { ...validationError, rowsAffected: 0 };

      const columns = Object.keys(input.data);
      const explicitUpdateCols = input.updateColumns !== undefined
        ? Array.isArray(input.updateColumns)
          ? input.updateColumns
          : [input.updateColumns]
        : undefined;

      const conflictColsLower = input.conflictColumns.map((c: string) => c.toLowerCase());
      const colsToUpdate =
        explicitUpdateCols ??
        columns.filter((c) => !conflictColsLower.includes(c.toLowerCase()));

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
        savepointName = `upsert_occ_${Date.now()}`;
        try {
          await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);
        } catch {
          savepointName = "";
        }
      }

      try {
        const safeTable = sanitizeIdentifier(input.table);
        const safeColumns = columns.map(sanitizeIdentifier);

        let sql = `INSERT INTO ${safeTable} (${safeColumns.join(", ")}) VALUES (${placeholders})`;
        queryParams.push(...values);

        if (input.conflictColumns.length > 0) {
          const conflictCols = input.conflictColumns
            .map(sanitizeIdentifier)
            .join(", ");

          if (explicitUpdateCols !== undefined) {
            const missingCols = explicitUpdateCols.filter((c) => !columns.includes(c));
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
                  `${sanitizeIdentifier(c)} = EXCLUDED.${sanitizeIdentifier(c)}`,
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

        if (input.returning !== undefined && input.returning !== false) {
          if (input.returning === true) {
            sql += ` RETURNING *`;
          } else if (
            Array.isArray(input.returning) &&
            input.returning.length > 0
          ) {
            const safeReturning = input.returning.map(c => c === "*" ? "*" : sanitizeIdentifier(c));
            if (input.expectedVersion !== undefined && savepointName && !safeReturning.includes(`"_version"`) && !safeReturning.includes("*")) {
              safeReturning.push(`"_version"`);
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
          response.rows = result.rows ?? [];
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
