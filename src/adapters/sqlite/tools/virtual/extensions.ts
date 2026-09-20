/**
 * Virtual Table Extension Tools
 *
 * R*Tree and series table creation.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import { sanitizeIdentifier, quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ExtensionNotAvailableError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isModuleAvailable } from "./analysis.js";
import {
  CreateRtreeTableSchema,
  CreateSeriesTableSchema,
} from "../../schemas/virtual.js";
import {
  CreateRtreeTableOutputSchema,
  CreateSeriesTableOutputSchema,
} from "../../schemas/virtual.js";

export function createRtreeTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_rtree_table",
    description:
      "Create an R-Tree virtual table for spatial indexing. Supports 1-5 dimensions.",
    group: "admin",
    inputSchema: CreateRtreeTableSchema,
    outputSchema: CreateRtreeTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create R-Tree Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = CreateRtreeTableSchema.parse(params);

        // Validate and sanitize identifiers
        const tableName = sanitizeIdentifier(input.tableName);
        const idColumn = quoteSingleIdentifier(input.idColumn);

        // Check if rtree module is available
        const rtreeAvailable = await isModuleAvailable(adapter, "rtree");
        if (!rtreeAvailable) {
          throw new ExtensionNotAvailableError("rtree", {
            suggestion:
              "R-Tree extension not available. Use a SQLite build with R-Tree support.",
            wasmLimitation: true,
          });
        }

        // Build column list based on dimensions
        const columns = [idColumn];
        const dimNames = ["X", "Y", "Z", "W", "V"];
        for (let i = 0; i < input.dimensions; i++) {
          const dim = dimNames[i] ?? `D${i}`;
          columns.push(`min${dim}`, `max${dim}`);
        }

        const sql = `CREATE VIRTUAL TABLE ${tableName} USING rtree(${columns.join(", ")})`;
        await adapter.executeWriteQuery(sql);

        return {
          success: true,
          message: `Created R-Tree table '${input.tableName}' with ${input.dimensions} dimensions`,
          sql,
          columns,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          message: "",
          sql: "",
          columns: [],
        };
      }
    },
  };
}

/**
 * Create persistent series table
 */
export function createSeriesTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_series_table",
    description:
      "Create a table populated with a series of numbers. Unlike generate_series, this creates a persistent table.",
    group: "admin",
    inputSchema: CreateSeriesTableSchema,
    outputSchema: CreateSeriesTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Series Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = CreateSeriesTableSchema.parse(params);

        // Validate and quote identifiers
        const tableName = sanitizeIdentifier(input.tableName);
        const columnName = quoteSingleIdentifier(input.columnName);

        const MAX_SERIES_LENGTH = 100000;
        const estimatedLength = Math.max(
          0,
          Math.floor((input.stop - input.start) / input.step) + 1
        );
        if (estimatedLength > MAX_SERIES_LENGTH) {
          throw new ValidationError(
            `Series length ${estimatedLength} exceeds maximum allowed of ${MAX_SERIES_LENGTH}`,
            "VALIDATION_ERROR",
            { suggestion: `Reduce the range between start and stop, or increase the step size to keep the series under ${MAX_SERIES_LENGTH} rows.` }
          );
        }

        await adapter.executeWriteQuery("SAVEPOINT create_series_table");

        try {
          // Create table
          await adapter.executeWriteQuery(
            `CREATE TABLE ${tableName} (${columnName} INTEGER PRIMARY KEY) STRICT`,
          );

          // Insert values using a recursive CTE for optimal performance
          // This avoids the AST explosion and parsing overhead of massive VALUES clauses
          const operator = input.step > 0 ? "<=" : ">=";
          await adapter.executeWriteQuery(
            `
            WITH RECURSIVE
              cnt(x) AS (
                 SELECT ${input.start} WHERE ${input.start} ${operator} ${input.stop}
                 UNION ALL
                 SELECT x + (${input.step}) FROM cnt
                  WHERE x + (${input.step}) ${operator} ${input.stop}
              )
            INSERT OR IGNORE INTO ${tableName} (${columnName})
            SELECT x FROM cnt;
            `
          );
          
          await adapter.executeWriteQuery("RELEASE SAVEPOINT create_series_table");
        } catch (error) {
          await adapter.executeWriteQuery("ROLLBACK TO SAVEPOINT create_series_table");
          await adapter.executeWriteQuery("RELEASE SAVEPOINT create_series_table");
          throw error;
        }

        // Count rows
        const countResult = await adapter.executeReadQuery(
          `SELECT COUNT(*) as cnt FROM ${tableName}`,
        );
        const rowCount =
          typeof countResult.rows?.[0]?.["cnt"] === "number"
            ? countResult.rows[0]["cnt"]
            : 0;

        return {
          success: true,
          message: `Created series table '${input.tableName}' with ${rowCount} rows`,
          rowCount,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          message: "",
          rowCount: 0,
        };
      }
    },
  };
}
