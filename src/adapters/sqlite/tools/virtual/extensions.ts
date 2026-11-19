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
import {
  formatHandlerError,
  ExtensionNotAvailableError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isModuleAvailable } from "./analysis.js";
import {
  CreateRtreeTableCodeModeValidationSchema,
  CreateRtreeTableSchema,
  CreateRtreeTableValidationSchema,
  CreateSeriesTableCodeModeValidationSchema,
  CreateSeriesTableSchema,
  CreateSeriesTableValidationSchema,
  CreateRtreeTableOutputSchema,
  CreateSeriesTableOutputSchema,
} from "../../schemas/virtual.js";
import {
  validateSingleColumnIdentifier,
  resolveTargetTableName,
} from "./extensions-helpers.js";

export * from "./extensions-helpers.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        // [INVARIANT] Gate Code Mode container/quote/snake_case/coercion/swapping/
        // outer-quoted splitting/dotted-column derivation heuristics behind context.isCodeMode === true.
        const input = isCodeMode
          ? CreateRtreeTableCodeModeValidationSchema.parse(params)
          : CreateRtreeTableValidationSchema.parse(params);

        // Pre-validate basic column syntax before schema lookup
        validateSingleColumnIdentifier(input.idColumn);

        const {
          safeTableName,
          displayTable,
          actualTableName,
          effectiveSchema,
          shiftedIdColumn,
        } = await resolveTargetTableName(adapter, input, {
          rawParams: params,
          isRtree: true,
          isCodeMode,
        });

        // Validate and sanitize identifiers with resolved table context
        const {
          rawColumnName: rawIdColumn,
          safeColumnName: idColumn,
        } = validateSingleColumnIdentifier(
          shiftedIdColumn ?? input.idColumn,
          { actualTableName, effectiveSchema },
        );

        // Build column list based on dimensions and check for duplicate column names
        const sqlColumns = [idColumn];
        const resultColumns = [rawIdColumn];
        const dimNames = ["X", "Y", "Z", "W", "V"];
        for (let i = 0; i < input.dimensions; i++) {
          const dim = dimNames[i] ?? `D${i}`;
          const minCol = `min${dim}`;
          const maxCol = `max${dim}`;
          if (
            rawIdColumn.toLowerCase() === minCol.toLowerCase() ||
            rawIdColumn.toLowerCase() === maxCol.toLowerCase()
          ) {
            throw new ValidationError(
              `Write query failed: duplicate column name: ${rawIdColumn}`,
              "DUPLICATE_COLUMN",
              {
                suggestion:
                  "A column with this name already exists in the table definition. Ensure all column names are unique.",
              },
            );
          }
          sqlColumns.push(minCol, maxCol);
          resultColumns.push(minCol, maxCol);
        }

        // Check if rtree module is available
        const rtreeAvailable = await isModuleAvailable(adapter, "rtree");
        if (!rtreeAvailable) {
          throw new ExtensionNotAvailableError("rtree", {
            suggestion:
              "R-Tree extension not available. Use a SQLite build with R-Tree support.",
            wasmLimitation: true,
          });
        }

        const sql = `CREATE VIRTUAL TABLE ${safeTableName} USING rtree(${sqlColumns.join(", ")})`;
        await adapter.executeWriteQuery(sql);

        return {
          success: true,
          message: `Created R-Tree table '${displayTable}' with ${input.dimensions} dimensions`,
          sql,
          columns: resultColumns,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        // [INVARIANT] Gate Code Mode container/quote/snake_case/coercion/swapping/
        // outer-quoted splitting/dotted-column derivation heuristics behind context.isCodeMode === true.
        const input = isCodeMode
          ? CreateSeriesTableCodeModeValidationSchema.parse(params)
          : CreateSeriesTableValidationSchema.parse(params);

        // Pre-validate basic column syntax before schema lookup
        validateSingleColumnIdentifier(input.columnName);

        const {
          safeTableName,
          qualifiedTableName,
          displayTable,
          actualTableName,
          effectiveSchema,
          shiftedColumnName,
        } = await resolveTargetTableName(adapter, input, {
          rawParams: params,
          isRtree: false,
          isCodeMode,
        });

        // Validate and quote identifiers with resolved table context
        const { safeColumnName: columnName } = validateSingleColumnIdentifier(
          shiftedColumnName ?? input.columnName,
          { actualTableName, effectiveSchema },
        );

        const MAX_SERIES_LENGTH = 100000;
        const diff = BigInt(input.stop) - BigInt(input.start);
        const stepBig = BigInt(input.step);
        const sameDirection =
          (diff >= 0n && stepBig > 0n) || (diff <= 0n && stepBig < 0n);
        const estimatedLength = sameDirection
          ? Number(diff / stepBig + 1n)
          : 0;
        if (estimatedLength > MAX_SERIES_LENGTH) {
          throw new ValidationError(
            `Series length ${estimatedLength} exceeds maximum allowed of ${MAX_SERIES_LENGTH}`,
            "VALIDATION_ERROR",
            { suggestion: `Reduce the range between start and stop, or increase the step size to keep the series under ${MAX_SERIES_LENGTH} rows.` }
          );
        }

        // Create table
        await adapter.executeWriteQuery(
          `CREATE TABLE ${safeTableName} (${columnName} INTEGER PRIMARY KEY) STRICT`,
        );

        // Insert values using a recursive CTE for optimal performance
        // This avoids the AST explosion and parsing overhead of massive VALUES clauses
        const operator = input.step > 0 ? "<=" : ">=";
        try {
          await adapter.executeWriteQuery(
            `
            WITH RECURSIVE
              cnt(x) AS (
                 SELECT ${input.start} WHERE ${input.start} ${operator} ${input.stop}
                 UNION ALL
                 SELECT x + (${input.step}) FROM cnt
                  WHERE x + (${input.step}) ${operator} ${input.stop}
              )
            INSERT OR IGNORE INTO ${qualifiedTableName} (${columnName})
            SELECT x FROM cnt;
            `
          );
        } catch (error) {
          // If insertion fails, drop the table we just created to rollback
          try {
            await adapter.executeWriteQuery(`DROP TABLE IF EXISTS ${qualifiedTableName}`);
          } catch {
            // Ignore rollback errors to ensure we throw the original insertion error
          }
          throw error;
        }

        // Count rows
        const countSql = `SELECT COUNT(*) as cnt FROM ${qualifiedTableName}`;
        let countResult: { rows?: Record<string, unknown>[] } | undefined;
        try {
          countResult = await adapter.executeReadQuery(countSql);
          if (!countResult?.rows || countResult.rows.length === 0) {
            countResult = await adapter.executeWriteQuery(countSql);
          }
        } catch {
          countResult = await adapter.executeWriteQuery(countSql);
        }
        const rowCount =
          typeof countResult.rows?.[0]?.["cnt"] === "number"
            ? countResult.rows[0]["cnt"]
            : 0;

        return {
          success: true,
          message: `Created series table '${displayTable}' with ${rowCount} rows`,
          rowCount,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
        };
      }
    },
  };
}
