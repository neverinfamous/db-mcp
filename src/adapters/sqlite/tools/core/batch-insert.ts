import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";

import {
  BatchInsertSchema,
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
    const view = v as { buffer: unknown; byteOffset: unknown; byteLength: unknown };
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
        const aliasedParams = resolveAliases(params, { tableName: "table" });
        const parsed = BatchInsertSchema.parse(aliasedParams);
        input = {
          ...parsed,
          rows: parsed.rows ?? [],
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return { ...validationError, rowsAffected: 0 };

      if (input.rows.length === 0) {
        const response: { success: boolean; rowsAffected: number; rows?: Record<string, unknown>[] } = { success: true, rowsAffected: 0 };
        if (input.returning !== undefined && input.returning !== false) {
          response.rows = [];
        }
        return response;
      }

      const rowGroups = new Map<string, { columns: string[], rows: Record<string, unknown>[] }>();

      for (const row of input.rows) {
        const rowCols: string[] = [];
        for (const k in row) {
          if (k.toLowerCase() === "_version") {
            return {
              ...formatHandlerError(new ValidationError("Cannot manually insert _version column. It is managed automatically by OCC triggers.")),
              rowsAffected: 0,
            };
          }
          if (row[k] !== undefined) {
            rowCols.push(k);
          }
        }
        
        if (rowCols.length === 0) {
          return {
            ...formatHandlerError(new ValidationError("Rows must contain at least one column to insert.")),
            rowsAffected: 0,
          };
        }

        rowCols.sort();
        const signature = rowCols.join("|");
        
        if (!rowGroups.has(signature)) {
          rowGroups.set(signature, { columns: rowCols, rows: [] });
        }
        const group = rowGroups.get(signature);
        if (group) {
          group.rows.push(row);
        }
      }

      let totalRowsAffected = 0;
      let executionTimeMs = 0;
      const allRows: Record<string, unknown>[] = [];
      const savepointName = `batch_insert_${Date.now()}`;

      try {
        await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);

        const safeTable = sanitizeIdentifier(input.table);

        for (const group of rowGroups.values()) {
          const { columns, rows } = group;
          const safeColumns = columns.map(sanitizeIdentifier);

          const MAX_VARIABLES = 30000;
          const chunkSize = Math.max(1, Math.floor(MAX_VARIABLES / columns.length));

          for (let i = 0; i < rows.length; i += chunkSize) {
            const chunk = rows.slice(i, i + chunkSize);
            const chunkQueryParams: unknown[] = [];
            const valueGroups: string[] = [];

            for (const row of chunk) {
              const rowValueGroup: string[] = [];
              for (const col of columns) {
                rowValueGroup.push("?");
                chunkQueryParams.push(normalizeValue(row[col]));
              }
              valueGroups.push(`(${rowValueGroup.join(", ")})`);
            }

          let sql = `INSERT INTO ${safeTable} (${safeColumns.join(", ")}) VALUES ${valueGroups.join(", ")}`;

          if (input.returning !== undefined && input.returning !== false) {
            if (input.returning === true) {
              sql += ` RETURNING *`;
            } else if (
              Array.isArray(input.returning) &&
              input.returning.length > 0
            ) {
              const safeReturning = input.returning.map(c => c === "*" ? "*" : sanitizeIdentifier(c));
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
