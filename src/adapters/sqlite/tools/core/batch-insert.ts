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
import { validateTableExists } from "./convenience-schemas.js";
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
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return v;
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (v instanceof ArrayBuffer) return Buffer.from(v);
  if (typeof v === 'object') {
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
      const queryParams: unknown[] = [];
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

      const validationError = await validateTableExists(adapter, input.table);
      if (validationError) return { ...validationError, rowsAffected: 0 };

      if (input.rows.length === 0) {
        return { success: true, rowsAffected: 0 };
      }

      // Collect all unique columns across all rows to ensure consistent structure
      const columnSet = new Set<string>();
      for (const row of input.rows) {
        for (const k in row) {
          columnSet.add(k);
        }
      }
      const columns = Array.from(columnSet);

      try {
        const safeTable = sanitizeIdentifier(input.table);
        const safeColumns = columns.map(sanitizeIdentifier);

        const valueGroups: string[] = [];
        const placeholderGroup = `(${columns.map(() => "?").join(", ")})`;

        for (const row of input.rows) {
          for (const col of columns) {
            queryParams.push(normalizeValue(row[col] ?? null));
          }
          valueGroups.push(placeholderGroup);
        }

        let sql = `INSERT INTO ${safeTable} (${safeColumns.join(", ")}) VALUES ${valueGroups.join(", ")}`;

        if (input.returning !== undefined && input.returning !== false) {
          if (input.returning === true) {
            sql += ` RETURNING *`;
          } else if (
            Array.isArray(input.returning) &&
            input.returning.length > 0
          ) {
            const safeReturning = input.returning.map(sanitizeIdentifier);
            sql += ` RETURNING ${safeReturning.join(", ")}`;
          }
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);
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
        return { ...formatHandlerError(error), rowsAffected: 0 };
      }
    },
  };
}
