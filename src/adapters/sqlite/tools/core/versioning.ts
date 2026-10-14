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
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  normalizeConvenienceConditions,
  quoteTableColumn,
} from "./convenience.js";
import { normalizeBindValue as normalizeValue } from "./bind-values.js";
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

      let target: { safeTable: string; schema: string; table: string };
      try {
        target = await resolveConvenienceTableTarget(adapter, input.table);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
      const { safeTable, schema, table } = target;

      const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
      const pragmaListParams = [table, schema];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return {
            ...formatHandlerError(
              new ConfigurationError(`Cannot enable versioning on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
            ),
            sql: "",
          };
        }
      }

      try {
        const safeUnqualifiedTable = quoteSingleIdentifier(table);
        const triggerName = quoteSingleIdentifier(`_mcp_version_${table.replace(/\./g, "_")}`);
        const isSchemaQualified =
          safeTable === `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(table)}`;
        const safeTriggerName = isSchemaQualified
          ? `${quoteSingleIdentifier(schema)}.${triggerName}`
          : triggerName;

        // Check if _version already exists
        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_info(?, ?)`,
          [table, schema],
        );
        const versionCol = (pragmaCheck.rows ?? []).find(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );
        const hasVersionColumn = !!versionCol;

        if (hasVersionColumn) {
          const colType = String(versionCol["type"]).toUpperCase();
          if (!colType.includes("INT") && colType !== "NUMERIC") {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' already has a '_version' column, but its type is '${colType}' instead of 'INTEGER'. OCC requires an integer version column.`,
                ),
              ),
              sql: "",
            };
          }
        }

        const pkColumns = (pragmaCheck.rows ?? [])
          .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
          .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a["pk"]) - Number(b["pk"]))
          .map((col: Record<string, unknown>) => String(col["name"]));

        const whereClause =
          pkColumns.length > 0
            ? pkColumns
                .map(
                  (col: string) =>
                    `${quoteSingleIdentifier(col)} = NEW.${quoteSingleIdentifier(col)}`,
                )
                .join(" AND ")
            : `rowid = NEW.rowid`;

        if (!hasVersionColumn) {
          await adapter.executeWriteQuery(
            `ALTER TABLE ${safeTable} ADD COLUMN _version INTEGER NOT NULL DEFAULT 1;`,
          );
        } else {
          await adapter.executeWriteQuery(
            `UPDATE ${safeTable} SET _version = 1 WHERE _version IS NULL;`,
          );
        }

        const triggerSql = `
CREATE TRIGGER IF NOT EXISTS ${safeTriggerName}
AFTER UPDATE ON ${safeTable}
FOR EACH ROW
WHEN NEW._version = OLD._version
BEGIN
  UPDATE ${safeUnqualifiedTable} SET _version = OLD._version + 1 WHERE ${whereClause};
END;`;
        await adapter.executeWriteQuery(triggerSql.trim());
        adapter.clearSchemaCache();

        const sql = !hasVersionColumn
          ? `ALTER TABLE ${safeTable} ADD COLUMN _version INTEGER NOT NULL DEFAULT 1;\n${triggerSql.trim()}`
          : triggerSql.trim();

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

        const { safeTable, schema, table } = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );

        const triggerName = quoteSingleIdentifier(`_mcp_version_${table.replace(/\./g, "_")}`);

        const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
        const pragmaListParams = [table, schema];
        const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);

        if (tableCheck.rows && tableCheck.rows.length > 0) {
          const tableType = tableCheck.rows[0]?.["type"];
          if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
            return {
              ...formatHandlerError(
                new ConfigurationError(`Cannot disable versioning on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
              ),
              sql: "",
            };
          }
        }

        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_info(?, ?)`,
          [table, schema],
        );
        const hasVersionColumn = (pragmaCheck.rows ?? []).some(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );

        if (!hasVersionColumn && !input.ifExists) {
          return {
            ...formatHandlerError(
              new ConfigurationError(`Table '${input.table}' does not appear to have versioning enabled (missing _version column).`),
            ),
            sql: "",
          };
        }

        const isSchemaQualified =
          safeTable === `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(table)}`;
        const safeTriggerName = isSchemaQualified
          ? `${quoteSingleIdentifier(schema)}.${triggerName}`
          : triggerName;

        await adapter.executeWriteQuery(`DROP TRIGGER IF EXISTS ${safeTriggerName};`);

        if (hasVersionColumn) {
          await adapter.executeWriteQuery(`ALTER TABLE ${safeTable} DROP COLUMN _version;`);
        }
        adapter.clearSchemaCache();

        const sql = hasVersionColumn
          ? `DROP TRIGGER IF EXISTS ${safeTriggerName};\nALTER TABLE ${safeTable} DROP COLUMN _version;`
          : `DROP TRIGGER IF EXISTS ${safeTriggerName};`;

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

      let target: { safeTable: string; schema: string; table: string };
      try {
        target = await resolveConvenienceTableTarget(adapter, input.table);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      const { safeTable, schema, table } = target;

      const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
      const pragmaListParams = [table, schema];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return formatHandlerError(
            new ConfigurationError(`Cannot check version on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
          );
        }
      }

      try {
        // 1. Verify _version column exists first
        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_info(?, ?)`,
          [table, schema],
        );
        const pragmaRows = pragmaCheck.rows ?? [];
        const hasVersionCol = pragmaRows.some(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );

        if (!hasVersionCol) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
            ),
          );
        }

        let whereSql = "";
        let queryParams: unknown[] = [];

        if (input.conditions && input.conditions.length > 0) {
          const normalizedConditions = normalizeConvenienceConditions(
            input.conditions,
            table,
          );
          const clause = buildWhereClause(normalizedConditions);
          whereSql = clause.sql;
          queryParams = clause.params.map(normalizeValue);
        } else {
          let defaultIdColumn = "rowid";
          if (!input.idColumn) {
            const pkColumns = pragmaRows
              .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
              .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a["pk"]) - Number(b["pk"]))
              .map((col: Record<string, unknown>) => String(col["name"]));

            if (pkColumns.length > 1) {
              return formatHandlerError(
                new ValidationError(
                  `Table '${input.table}' has a composite primary key. You must use 'conditions' instead of 'rowId' to specify the row, or explicitly provide 'idColumn'.`,
                ),
              );
            }
            if (pkColumns.length === 1 && pkColumns[0] !== undefined) {
              defaultIdColumn = pkColumns[0];
            }
          }
          const idCol = quoteTableColumn(input.idColumn || defaultIdColumn, table);
          whereSql = `${idCol} = ?`;
          queryParams = [input.rowId];
        }

        const sql = `SELECT * FROM ${safeTable} WHERE ${whereSql} LIMIT 1`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        if (!result.rows || result.rows.length === 0) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `Row not found in table '${input.table}' matching the provided conditions`,
              "RESOURCE_NOT_FOUND",
              {
                resourceType: "row",
                resourceName: input.rowId !== undefined ? String(input.rowId) : "unknown",
              },
            ),
          );
        }

        const row = result.rows[0];
        if (!row) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `Row not found in table '${input.table}' matching the provided conditions`,
              "RESOURCE_NOT_FOUND",
              {
                resourceType: "row",
                resourceName: input.rowId !== undefined ? String(input.rowId) : "unknown",
              },
            ),
          );
        }
        const versionKey = Object.keys(row).find((k) => k.toLowerCase() === "_version");

        if (versionKey && typeof row[versionKey] === "number") {
          return { success: true, version: row[versionKey], row };
        } else {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' has a corrupted _version column (expected number).`,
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

      let target: { safeTable: string; schema: string; table: string };
      try {
        target = await resolveConvenienceTableTarget(adapter, input.table);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      const { safeTable, schema, table } = target;

      const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
      const pragmaListParams = [table, schema];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return formatHandlerError(
            new ConfigurationError(`Cannot conditionally update a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
          );
        }
      }

      const hasVersionKey = Object.keys(input.data).some((k) => k.toLowerCase() === "_version");
      if (hasVersionKey) {
        return formatHandlerError(
          new ValidationError("Cannot manually update _version column. It is managed automatically by OCC triggers."),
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
        // Check for version column first
        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_info(?, ?)`,
          [table, schema],
        );
        const versionColObj = (pragmaCheck.rows ?? []).find(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );

        if (!versionColObj) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
            ),
          );
        }

        const colType = String(versionColObj["type"]).toUpperCase();
        if (!colType.includes("INT") && colType !== "NUMERIC") {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`,
            ),
          );
        }

        const versionColName = String(versionColObj["name"]);
        const safeVersionCol = quoteSingleIdentifier(versionColName);

        const queryParams: unknown[] = [];
        const setClauses =
          columns.map((c) => `${quoteTableColumn(c, table)} = ?`).join(", ") +
          `, ${safeVersionCol} = ?`;
        queryParams.push(...Object.values(input.data).map(normalizeValue));

        // Append new version for the SET clause
        queryParams.push(input.expectedVersion + 1);

        const normalizedConditions = normalizeConvenienceConditions(
          input.conditions,
          table,
        );
        const { sql: whereSql, params: whereParams } = buildWhereClause(
          normalizedConditions,
        );
        const normalizedWhereParams = whereParams.map(normalizeValue);
        queryParams.push(...normalizedWhereParams);

        // Append version guard for the WHERE clause
        queryParams.push(input.expectedVersion);

        // Append params for the NOT EXISTS check to prevent partial updates
        queryParams.push(...normalizedWhereParams);
        queryParams.push(input.expectedVersion);

        const updateSql = `UPDATE ${safeTable} SET ${setClauses} WHERE (${whereSql}) AND ${safeVersionCol} = ? AND NOT EXISTS (SELECT 1 FROM ${safeTable} WHERE (${whereSql}) AND ${safeVersionCol} != ?) RETURNING *`;
        const result = await adapter.executeWriteQuery(updateSql, queryParams);

        if (result.rowsAffected === 0) {
          // Check if row exists at all to differentiate NotFound from Conflict
          const checkSql = `SELECT ${safeVersionCol} FROM ${safeTable} WHERE ${whereSql}`;
          const checkResult = await adapter.executeReadQuery(
            checkSql,
            normalizedWhereParams,
          );

          if (!checkResult.rows || checkResult.rows.length === 0) {
            return formatHandlerError(
              new ResourceNotFoundError(
                `Row not found in table '${input.table}' matching the provided conditions`,
                "ROW_NOT_FOUND",
                {
                  resourceType: "row",
                  resourceName: input.conditions.map(c => `${c.column}${c.operator}${String(c.value)}`).join(' AND ')
                }
              ),
            );
          }

          let checkRow = checkResult.rows[0];
          if (checkResult.rows.length > 1) {
            const conflictingRow = checkResult.rows.find((r: Record<string, unknown>) => {
              const vk = Object.keys(r).find(k => k.toLowerCase() === "_version");
              return vk !== undefined && Number(r[vk]) !== input.expectedVersion;
            });
            if (conflictingRow) {
              checkRow = conflictingRow;
            }
          }
          
          const checkVersionKey = checkRow ? Object.keys(checkRow).find(k => k.toLowerCase() === "_version") : undefined;
          const currentVersionRaw = checkVersionKey && checkRow ? checkRow[checkVersionKey] : undefined;
          if (currentVersionRaw === undefined) {
            return formatHandlerError(
              new ConfigurationError(
                `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
              ),
            );
          }
          if (currentVersionRaw === null) {
            return formatHandlerError(
              new ConfigurationError(
                `Table '${input.table}' has a corrupted _version column (value is NULL).`,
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

        const updatedRows = result.rows ?? [];
        
        let currentVersion: number | undefined;
        if (updatedRows.length > 0) {
          const firstRow = updatedRows[0];
          const versionKey = firstRow ? Object.keys(firstRow).find(k => k.toLowerCase() === "_version") : undefined;
          if (versionKey && firstRow) {
            currentVersion = Number(firstRow[versionKey]);
          }
        }

        return {
          success: true,
          rowsAffected: result.rowsAffected,
          currentVersion,
          newVersion: currentVersion,
          rows: updatedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
