import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { quoteIdentifier } from "../../../../utils/identifiers.js";
import { buildWhereClause } from "../../../../utils/where-clause.js";
import { preprocessTableParams, validateConvenienceTableExists } from "./convenience-schemas.js";
import {
  EnableVersioningSchema,
  EnableVersioningOutputSchema,
  DisableVersioningSchema,
  DisableVersioningOutputSchema,
  CheckVersionSchema,
  CheckVersionOutputSchema,
  ConditionalUpdateSchema,
  ConditionalUpdateOutputSchema,
} from "../../schemas/core.js";

/**
 * Enable Optimistic Concurrency Control on a table.
 */
export function createEnableVersioningTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_enable_versioning",
    description:
      "Enable optimistic concurrency control (OCC) on a table. Adds a _version column and an auto-increment trigger.",
    group: "core",
    inputSchema: EnableVersioningSchema,
    outputSchema: EnableVersioningOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Enable Versioning"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = EnableVersioningSchema.parse(preprocessTableParams(params));
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return { ...validationError, sql: "" };
      
      let schema: string | null = null;
      let table = input.table;
      const parts = input.table.split(".");
      if (parts.length === 2 && parts[0] && parts[1]) {
        schema = parts[0];
        table = parts[1];
      }
      const pragmaListQuery = schema ? `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1` : `SELECT type FROM pragma_table_list(?) LIMIT 1`;
      const pragmaListParams = schema ? [table, schema] : [table];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return {
            ...formatHandlerError(
              new ValidationError(`Cannot enable versioning on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
            ),
            sql: "",
          };
        }
      }

      try {
        const safeTable = quoteIdentifier(input.table);
        const triggerName = quoteIdentifier(`_mcp_version_${input.table.replace('.', '_')}`);
        
        // Check if _version already exists
        const pragmaQuery = schema 
          ? `SELECT * FROM pragma_table_info(?, ?)` 
          : `SELECT * FROM pragma_table_info(?)`;
        const pragmaParams = schema ? [table, schema] : [table];
        
        const pragmaCheck = await adapter.executeReadQuery(
          pragmaQuery, pragmaParams
        );
        const versionCol = (pragmaCheck.rows ?? []).find(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );
        const hasVersionColumn = !!versionCol;
        
        if (hasVersionColumn) {
          const colType = String(versionCol["type"]).toUpperCase();
          if (colType !== "INTEGER" && colType !== "INT" && colType !== "NUMERIC") {
            return formatHandlerError(
              new ValidationError(
                `Table '${input.table}' already has a '_version' column, but its type is '${colType}' instead of 'INTEGER'. OCC requires an integer version column.`
              )
            );
          }
        }

        const pkColumns = (pragmaCheck.rows ?? [])
          .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
          .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a["pk"]) - Number(b["pk"]))
          .map((col: Record<string, unknown>) => String(col["name"]));

        const whereClause = pkColumns.length > 0
          ? pkColumns.map((col: string) => `${quoteIdentifier(col)} = NEW.${quoteIdentifier(col)}`).join(" AND ")
          : `rowid = NEW.rowid`;

        if (!hasVersionColumn) {
          await adapter.executeWriteQuery(
            `ALTER TABLE ${safeTable} ADD COLUMN _version INTEGER NOT NULL DEFAULT 1;`
          );
        }

        const triggerSql = `
CREATE TRIGGER IF NOT EXISTS ${triggerName}
AFTER UPDATE ON ${safeTable}
FOR EACH ROW
WHEN NEW._version = OLD._version
BEGIN
  UPDATE ${quoteIdentifier(table)} SET _version = OLD._version + 1 WHERE ${whereClause};
END;`;
        await adapter.executeWriteQuery(triggerSql.trim());

        const sql = !hasVersionColumn ? 
          `ALTER TABLE ${safeTable} ADD COLUMN _version INTEGER NOT NULL DEFAULT 1;\n${triggerSql.trim()}` : 
          triggerSql.trim();

        return {
          success: true,
          message: hasVersionColumn
            ? `Versioning already active on '${input.table}', trigger ensured.`
            : `Versioning enabled on '${input.table}'. Added _version column and trigger.`,
          sql,
          alreadyEnabled: hasVersionColumn,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
    },
  };
}

/**
 * Disable Optimistic Concurrency Control on a table.
 */
export function createDisableVersioningTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_disable_versioning",
    description:
      "Disable optimistic concurrency control (OCC) on a table. Drops the _version column and its trigger.",
    group: "core",
    inputSchema: DisableVersioningSchema,
    outputSchema: DisableVersioningOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Disable Versioning"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DisableVersioningSchema.parse(preprocessTableParams(params));
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      try {
        const validationError = await validateConvenienceTableExists(adapter, input.table);
        if (validationError) {
          if (input.ifExists && validationError.code === "TABLE_NOT_FOUND") {
            return {
              success: true,
              message: `Table '${input.table}' does not exist (no changes made).`,
              sql: "",
            };
          }
          return { ...validationError, sql: "" };
        }

        const safeTable = quoteIdentifier(input.table);
        const triggerName = quoteIdentifier(`_mcp_version_${input.table.replace('.', '_')}`);

        let schema: string | null = null;
      let table = input.table;
      const parts = input.table.split(".");
      if (parts.length === 2 && parts[0] && parts[1]) {
        schema = parts[0];
        table = parts[1];
      }
      const pragmaListQuery = schema ? `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1` : `SELECT type FROM pragma_table_list(?) LIMIT 1`;
      const pragmaListParams = schema ? [table, schema] : [table];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
        
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return {
            ...formatHandlerError(
              new ValidationError(`Cannot disable versioning on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
            ),
            sql: "",
          };
        }
      }

        const pragmaQuery = schema ? `SELECT * FROM pragma_table_info(?, ?)` : `SELECT * FROM pragma_table_info(?)`;
        const pragmaParams = schema ? [table, schema] : [table];
        const pragmaCheck = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
        const hasVersionColumn = (pragmaCheck.rows ?? []).some(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );

        await adapter.executeWriteQuery(`DROP TRIGGER IF EXISTS ${triggerName};`);

        if (hasVersionColumn) {
          await adapter.executeWriteQuery(`ALTER TABLE ${safeTable} DROP COLUMN _version;`);
        }

        const sql = hasVersionColumn ? 
          `DROP TRIGGER IF EXISTS ${triggerName};\nALTER TABLE ${safeTable} DROP COLUMN _version;` :
          `DROP TRIGGER IF EXISTS ${triggerName};`;

        return {
          success: true,
          message: hasVersionColumn
            ? `Versioning disabled on '${input.table}'. Dropped _version column and trigger.`
            : `Versioning already disabled on '${input.table}', trigger dropped if existed.`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
    },
  };
}

/**
 * Check current version of a row.
 */
export function createCheckVersionTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_check_version",
    description:
      "Read the current _version of a specific row for optimistic concurrency control.",
    group: "core",
    inputSchema: CheckVersionSchema,
    outputSchema: CheckVersionOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Check Version"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = CheckVersionSchema.parse(preprocessTableParams(params));
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return validationError;

      let schema: string | null = null;
      let table = input.table;
      const parts = input.table.split(".");
      if (parts.length === 2 && parts[0] && parts[1]) {
        schema = parts[0];
        table = parts[1];
      }
      const pragmaListQuery = schema ? `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1` : `SELECT type FROM pragma_table_list(?) LIMIT 1`;
      const pragmaListParams = schema ? [table, schema] : [table];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return formatHandlerError(
            new ValidationError(`Cannot check version on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
          );
        }
      }

      try {
        const safeTable = quoteIdentifier(input.table);
        
        let whereSql = "";
        let queryParams: unknown[] = [];
        
        if (input.conditions && input.conditions.length > 0) {
          const clause = buildWhereClause(input.conditions);
          whereSql = clause.sql;
          queryParams = clause.params.map(normalizeValue);
        } else {
          const safeIdCol = quoteIdentifier(input.idColumn ?? "rowid");
          whereSql = `${safeIdCol} = ?`;
          queryParams = [input.rowId];
        }

        const sql = `SELECT * FROM ${safeTable} WHERE ${whereSql} LIMIT 1`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        if (!result.rows || result.rows.length === 0) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `Row not found in table '${input.table}' matching the provided conditions`,
            ),
          );
        }

        const row = result.rows[0];
        if (row) {
          const versionKey = Object.keys(row).find(k => k.toLowerCase() === "_version");
          if (versionKey) {
            if (typeof row[versionKey] === "number") {
              return { success: true, version: row[versionKey], row };
            } else {
              return formatHandlerError(
                new ValidationError(
                  `Table '${input.table}' has a corrupted _version column (expected number, got ${typeof row[versionKey]}).`,
                )
              );
            }
          } else {
            return formatHandlerError(
              new ValidationError(
                `Table '${input.table}' does not appear to have versioning enabled (missing _version column). Debug: row keys = ${JSON.stringify(Object.keys(row))}, row = ${JSON.stringify(row)}`,
              ),
            );
          }
        } else {
          return formatHandlerError(
            new ValidationError(
              `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
            ),
          );
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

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
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("circular")) {
        throw new ValidationError("Cannot stringify circular objects to JSON.");
      }
      throw new ValidationError(msg);
    }
  }
  return v;
}

/**
 * Conditionally update a row if the version matches.
 */
export function createConditionalUpdateTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_conditional_update",
    description:
      "Update a row only if its _version matches expectedVersion. Prevents lost updates in multi-agent environments.",
    group: "core",
    inputSchema: ConditionalUpdateSchema,
    outputSchema: ConditionalUpdateOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Conditional Update"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = ConditionalUpdateSchema.parse(preprocessTableParams(params));
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return validationError;

      let schema: string | null = null;
      let table = input.table;
      const parts = input.table.split(".");
      if (parts.length === 2 && parts[0] && parts[1]) {
        schema = parts[0];
        table = parts[1];
      }
      const pragmaListQuery = schema ? `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1` : `SELECT type FROM pragma_table_list(?) LIMIT 1`;
      const pragmaListParams = schema ? [table, schema] : [table];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return formatHandlerError(
            new ValidationError(`Cannot conditionally update a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
          );
        }
      }

      const hasVersionKey = Object.keys(input.data).some(k => k.toLowerCase() === "_version");
      if (hasVersionKey) {
        return formatHandlerError(
          new ValidationError("Cannot manually update _version column. It is managed automatically by OCC triggers.")
        );
      }

      const columns = Object.keys(input.data);
      if (columns.length === 0) {
        return formatHandlerError(
          new ValidationError("Update data cannot be empty"),
        );
      }

      if (input.conditions.length === 0) {
        return formatHandlerError(
          new ValidationError("Conditions are required to identify the row"),
        );
      }

      try {
        const safeTable = quoteIdentifier(input.table);
        const queryParams: unknown[] = [];
        const setClauses = columns.map((c) => `${quoteIdentifier(c)} = ?`).join(", ");
        queryParams.push(...Object.values(input.data).map(normalizeValue));

        const { sql: whereSql, params: whereParams } = buildWhereClause(
          input.conditions,
        );
        const normalizedWhereParams = whereParams.map(normalizeValue);
        queryParams.push(...normalizedWhereParams);

        // Append version guard
        queryParams.push(input.expectedVersion);

        // Determine primary key columns or fallback to rowid
        const pragmaQuery = schema ? `SELECT * FROM pragma_table_info(?, ?)` : `SELECT * FROM pragma_table_info(?)`;
        const pragmaParams = schema ? [table, schema] : [table];
        const pragmaCheck = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
        const hasVersionCol = (pragmaCheck.rows ?? []).some(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version"
        );
        
        if (!hasVersionCol) {
          return formatHandlerError(
            new ValidationError(
              `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
            ),
          );
        }

        const pkColumns = (pragmaCheck.rows ?? [])
          .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
          .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a["pk"]) - Number(b["pk"]))
          .map((col: Record<string, unknown>) => String(col["name"]));

        const returningCols = pkColumns.length > 0 ? pkColumns.map(quoteIdentifier).join(", ") : "rowid";
        
        const updateSql = `UPDATE ${safeTable} SET ${setClauses} WHERE (${whereSql}) AND _version = ? RETURNING ${returningCols}`;
        const result = await adapter.executeWriteQuery(updateSql, queryParams);

        if (result.rowsAffected === 0) {
          // Check if row exists at all to differentiate NotFound from Conflict
          const checkSql = `SELECT _version FROM ${safeTable} WHERE ${whereSql}`;
          const checkResult = await adapter.executeReadQuery(
            checkSql,
            normalizedWhereParams,
          );

          if (!checkResult.rows || checkResult.rows.length === 0) {
            return formatHandlerError(
              new ResourceNotFoundError(
                "Row not found matching the provided conditions",
              ),
            );
          }

          const checkRow = checkResult.rows[0];
          const checkVersionKey = checkRow ? Object.keys(checkRow).find(k => k.toLowerCase() === "_version") : undefined;
          const currentVersionRaw = checkVersionKey && checkRow ? checkRow[checkVersionKey] : undefined;
          if (currentVersionRaw === undefined || currentVersionRaw === null) {
            return formatHandlerError(
              new ValidationError(
                `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
              ),
            );
          }

          const currentVersion = Number(currentVersionRaw);
          return formatHandlerError(
            new ConflictError(
              `Version conflict: expected version ${input.expectedVersion} but row has version ${currentVersion}. Re-read the row and retry.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch",
                suggestion:
                  "Re-read the row to get the current version, then retry the update.",
                details: {
                  table: input.table,
                  expectedVersion: input.expectedVersion,
                  currentVersion,
                },
              },
            ),
          );
        }

        // Fetch the updated rows to get the version after triggers fire
        let updatedRows: Record<string, unknown>[] = [];
        let currentVersion: number | undefined;

        if (result.rows && result.rows.length > 0) {
          const fetchConditions = [];
          const fetchParams = [];
          
          for (const row of result.rows) {
            if (pkColumns.length > 0) {
              const rowConditions = pkColumns.map(pk => `${quoteIdentifier(pk)} = ?`);
              fetchConditions.push(`(${rowConditions.join(" AND ")})`);
              fetchParams.push(...pkColumns.map(pk => row[pk]));
            } else {
              fetchConditions.push(`rowid = ?`);
              fetchParams.push(row["rowid"]);
            }
          }
          
          const fetchSql = `SELECT * FROM ${safeTable} WHERE ${fetchConditions.join(" OR ")}`;
          const fetchResult = await adapter.executeReadQuery(fetchSql, fetchParams);
          
          if (fetchResult.rows && fetchResult.rows.length > 0) {
            updatedRows = fetchResult.rows;
            const updatedRow = updatedRows[0];
            const updatedVersionKey = updatedRow ? Object.keys(updatedRow).find(k => k.toLowerCase() === "_version") : undefined;
            const currentVersionRaw = updatedVersionKey && updatedRow ? updatedRow[updatedVersionKey] : undefined;
            if (currentVersionRaw !== undefined && currentVersionRaw !== null) {
              currentVersion = Number(currentVersionRaw);
            }
          }
        }

        return {
          success: true,
          rowsAffected: result.rowsAffected,
          currentVersion,
          rows: updatedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
