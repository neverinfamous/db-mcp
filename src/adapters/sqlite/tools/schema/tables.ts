import {
  CreateTableSchema,
  ListTablesSchema,
  DescribeTableSchema,
} from "../../schemas/schema.js";
/**
 * Core Table Management Tools
 *
 * Create, list, describe, and drop tables.
 * Includes SpatiaLite system table/view/index filtering.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import {
  readOnly,
  idempotent,
} from "../../../../utils/annotations.js";
import { validateColumnType, quoteIdentifier, parseTableReference, quoteSingleIdentifier, needsQuoting } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { isArrayBuffer } from "../../../../utils/type-guards.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  CreateTableOutputSchema,
  ListTablesOutputSchema,
  DescribeTableOutputSchema,
} from "../../schemas/schema.js";
import { validateQuery } from "../../../query-validation.js";

import {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
  isSpatialiteSystemView,
} from "./system-filters.js";
import {
  SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL,
  SQLITE_PRAGMA_COLUMN_HIDDEN_STORED,
  SQLITE_PRAGMA_NULLABLE,
  SQLITE_PRAGMA_IS_PK,
} from "../../../../constants/sqlite-pragmas.js";

export {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
  isSpatialiteSystemView,
};

// =============================================================================
// Tool Creators
// =============================================================================

/**
 * Create a new table
 */
export function createCreateTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_table",
    description:
      "Create a new table in the database with specified columns and constraints. Idempotent if ifNotExists is set to true.",
    group: "schema",
    inputSchema: CreateTableSchema,
    outputSchema: CreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = CreateTableSchema.parse(
          resolveAliases(params, { tableName: "table" }),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      // Validate table name
      let safeTable: string;
      try {
        safeTable = quoteIdentifier(input.table);
      } catch (err: unknown) {
        const truncatedTable = input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid table name '${truncatedTable}': ${err instanceof Error ? err.message : String(err)}`,
            ),
          ),
          sql: "",
        };
      }



      // Check if table already exists (when using IF NOT EXISTS)
      let tableExisted = false;
      if (input.ifNotExists) {
        let parsed = parseTableReference(input.table);
        if (parsed.schema && parsed.schema !== "main") {
          try {
            const mainCheck = await adapter.executeQuery(
              "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE",
              [input.table],
            );
            if ((mainCheck.rows?.length ?? 0) > 0) {
              parsed = { table: input.table };
            }
          } catch {
            // ignore
          }
        }
        let checkQuery = `SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`;
        const tableNameToCheck = parsed.table;
        
        if (parsed.schema) {
          checkQuery = `SELECT 1 FROM ${quoteSingleIdentifier(parsed.schema)}.sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`;
        }
        
        try {
          const existsResult = await adapter.executeQuery(checkQuery, [tableNameToCheck]);
          tableExisted = (existsResult.rows?.length ?? 0) > 0;
        } catch {
          // If querying sqlite_master fails (e.g. unknown schema), assume it doesn't exist
        }
      }

      // Build column definitions
      let columnDefs: string[];
      try {
        columnDefs = await Promise.all(input.columns.map(async (col) => {
          let safeType: string;
          try {
            safeType = validateColumnType(col.type);
          } catch (error: unknown) {
            throw new ValidationError(
              `Invalid type '${col.type}' for column '${col.name}': ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          if (col.autoIncrement) {
            if (!col.primaryKey) {
              throw new ValidationError(`AUTOINCREMENT requires PRIMARY KEY for column '${col.name}'`);
            }
            if (safeType.trim().toUpperCase() !== "INTEGER") {
              throw new ValidationError(`AUTOINCREMENT requires INTEGER type for column '${col.name}'`);
            }
          }
          const parts = [`${quoteIdentifier(col.name)} ${safeType}`];
          if (col.primaryKey) parts.push("PRIMARY KEY");
          if (col.autoIncrement) parts.push("AUTOINCREMENT");
          if (col.unique && !col.primaryKey) parts.push("UNIQUE");
          if (!col.nullable) parts.push("NOT NULL");
          
          if (col.generatedAs && col.defaultValue !== undefined) {
            throw new ValidationError(`Column '${col.name}' cannot have both generatedAs and defaultValue`);
          }
          if (col.generatedType && !col.generatedAs) {
            throw new ValidationError(`Column '${col.name}' cannot have generatedType without generatedAs`);
          }
          
          if (col.generatedAs) {
            const type = col.generatedType === "STORED" ? "STORED" : "VIRTUAL";
            parts.push(`GENERATED ALWAYS AS (${col.generatedAs}) ${type}`);
          } else if (col.defaultValue !== undefined) {
            let defaultVal: string;
            if (typeof col.defaultValue === "string") {
              // Check if it's a SQL expression (contains function call or keywords)
              const normalized = col.defaultValue.toUpperCase().trim();
              const isSqlExpression =
                normalized === "DATETIME('NOW')" ||
                normalized === "(DATETIME('NOW'))" ||
                /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NULL)$/.test(normalized);
              
              if (isSqlExpression) {
                defaultVal = normalized.startsWith("(") ? col.defaultValue : `(${col.defaultValue})`;
              } else if (normalized.startsWith("(") && normalized.endsWith(")")) {
                // If it starts and ends with parentheses, assume it's an expression like (strftime('%s','now'))
                try {
                   validateQuery(`SELECT 1 WHERE ${col.defaultValue}`, true);
                   await adapter.executeReadQuery(`EXPLAIN SELECT 1 WHERE ${col.defaultValue}`);
                   defaultVal = col.defaultValue;
                } catch {
                   // Fallback to literal string if it doesn't validate as an expression
                   defaultVal = `'${col.defaultValue.replace(/'/g, "''")}'`;
                }
              } else {
                // Literal string value - quote it
                defaultVal = `'${col.defaultValue.replace(/'/g, "''")}'`;
              }
            } else if (
              typeof col.defaultValue === "number" ||
              typeof col.defaultValue === "boolean"
            ) {
              defaultVal = String(col.defaultValue);
            } else if (col.defaultValue === null) {
              defaultVal = "NULL";
            } else if (ArrayBuffer.isView(col.defaultValue)) {
              // Covers Node.js Buffers, TypedArrays and DataViews (realm-independent)
              const view = col.defaultValue;
              const hex = Buffer.from(view.buffer, view.byteOffset, view.byteLength)
                .toString("hex")
                .toUpperCase();
              defaultVal = `X'${hex}'`;
            } else if (isArrayBuffer(col.defaultValue)) {
              const hex = Buffer.from(col.defaultValue).toString("hex").toUpperCase();
              defaultVal = `X'${hex}'`;
            } else if (col.defaultValue instanceof Date) {
              if (isNaN(col.defaultValue.getTime())) {
                throw new ValidationError(`Invalid Date provided for defaultValue of column '${col.name}'`);
              }
              defaultVal = `'${col.defaultValue.toISOString()}'`;
            } else {
              defaultVal = `'${JSON.stringify(col.defaultValue).replace(/'/g, "''")}'`;
            }
            parts.push(`DEFAULT ${defaultVal}`);
          }
          if (col.check !== undefined) parts.push(`CHECK (${col.check})`);
          return parts.join(" ");
        }));
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      // Build table-level constraints
      const tableConstraints: string[] = [];

      if (input.foreignKeys && input.foreignKeys.length > 0) {
        for (const fk of input.foreignKeys) {
          const safeColumn = quoteIdentifier(fk.column);
          const safeTargetTable = quoteIdentifier(fk.targetTable);
          let fkStr = `FOREIGN KEY (${safeColumn}) REFERENCES ${safeTargetTable}`;
          if (fk.targetColumn) {
            const safeTargetColumn = quoteIdentifier(fk.targetColumn);
            fkStr += `(${safeTargetColumn})`;
          }
          if (fk.onDelete) fkStr += ` ON DELETE ${fk.onDelete}`;
          if (fk.onUpdate) fkStr += ` ON UPDATE ${fk.onUpdate}`;
          tableConstraints.push(fkStr);
        }
      }

      if (input.primaryKey && input.primaryKey.length > 0) {
        const pkCols = input.primaryKey.map(col => quoteIdentifier(col)).join(", ");
        tableConstraints.push(`PRIMARY KEY (${pkCols})`);
      }

      if (input.checkConstraints && input.checkConstraints.length > 0) {
        for (const chk of input.checkConstraints) {
          tableConstraints.push(`CHECK (${chk})`);
        }
      }

      const allDefs = [...columnDefs, ...tableConstraints];
      const ifNotExists = input.ifNotExists ? "IF NOT EXISTS " : "";
      
      const tableOptions: string[] = [];
      if (input.withoutRowid) tableOptions.push("WITHOUT ROWID");
      if (input.strict) tableOptions.push("STRICT");
      const optionsSuffix = tableOptions.length > 0 ? ` ${tableOptions.join(", ")}` : "";

      const sql = `CREATE TABLE ${ifNotExists}${safeTable} (\n  ${allDefs.join(",\n  ")}\n)${optionsSuffix}`;

      try {
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: tableExisted
            ? `Table '${input.table}' already exists (no changes made)`
            : `Table '${input.table}' created successfully`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql };
      }
    },
  };
}

/**
 * List all tables in the database
 */
export function createListTablesTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_tables",
    description:
      "List all tables and views in the database with their column counts.",
    group: "schema",
    inputSchema: ListTablesSchema,
    outputSchema: ListTablesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Tables"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = ListTablesSchema.parse(params);
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          count: 0,
          tables: [],
        };
      }

      let tables = await adapter.listTables();

      // Filter out SpatiaLite system tables, internal db-mcp tables, and SQLite shadow tables
      if (input.excludeSystemTables) {
        tables = tables.filter(
          (t) => {
            if (isSpatialiteSystemTable(t.name) || t.name.startsWith("_mcp_")) {
              return false;
            }
            // Exclude SQLite shadow tables for FTS and R-Tree
            const shadowSuffixes = ["_node", "_parent", "_rowid", "_data", "_idx", "_content", "_docsize", "_config"];
            for (const suffix of shadowSuffixes) {
              if (t.name.endsWith(suffix)) {
                const base = t.name.slice(0, -suffix.length);
                if (tables.some(baseTable => baseTable.name === base || baseTable.name === t.name.substring(0, t.name.lastIndexOf("_")))) {
                  return false;
                }
              }
            }
            return true;
          }
        );
      }
      
      if (input.search) {
        if (input.search.includes("%") || input.search.includes("*")) {
          const regexStr = "^" + input.search
            .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
            .replace(/[%*]/g, '[\\s\\S]*') + "$";
          const regex = new RegExp(regexStr, "i");
          tables = tables.filter((t) => regex.test(t.name));
        } else {
          const term = input.search.toLowerCase();
          tables = tables.filter((t) => t.name.toLowerCase().includes(term));
        }
      }
      
      const totalCount = tables.length;
      
      if (input.limit !== undefined || input.offset !== undefined) {
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 100;
        tables = tables.slice(offset, offset + limit);
      }

      return {
        success: true,
        count: totalCount,
        tables: tables.map((t) => ({
          name: needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name,
          type: t.type,
          rowCount: t.rowCount,
          columnCount: t.columns?.length ?? 0,
        })),
      };
    },
  };
}

/**
 * Extract generated column expression from SQLite table DDL.
 * Supports:
 * - Both `GENERATED ALWAYS AS (...)` and shorthand `AS (...)`
 * - Parameterized types with commas like `DECIMAL(10, 2)` or untyped columns
 * - Column names quoted with quotes, backticks, brackets, or unquoted
 * - Balanced nested parentheses and quoted string literals
 */
export function extractGeneratedExpression(
  ddl: string,
  colName: string,
): string | undefined {
  if (!ddl || !colName) return undefined;

  const doubleQuoted = colName.replace(/"/g, '""').replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const backticked = colName.replace(/`/g, '``').replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bracketed = colName.replace(/]/g, ']]').replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedRaw = colName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const colPattern = new RegExp(
    `(?:^|[,(])\\s*(?:"${doubleQuoted}"|\`${backticked}\`|\\[${bracketed}\\]|\\b${escapedRaw}\\b)(?:[^,()'"\`]|"[^"]*"|'[^']*'|\`[^\`]*\`|\\([^)]*\\))*?\\s+(?:GENERATED\\s+ALWAYS\\s+)?AS\\s*\\(`,
    "i",
  );

  const match = colPattern.exec(ddl);
  if (!match) return undefined;

  const startIndex = match.index + match[0].length;
  let depth = 1;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let i = startIndex;

  while (i < ddl.length && depth > 0) {
    const char = ddl[i];
    const nextChar = i + 1 < ddl.length ? (ddl[i + 1] ?? "") : "";

    if (inSingleQuote) {
      if (char === "'") {
        if (nextChar === "'") {
          i++;
        } else {
          inSingleQuote = false;
        }
      }
    } else if (inDoubleQuote) {
      if (char === '"') {
        if (nextChar === '"') {
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
    } else if (inBacktick) {
      if (char === "`") {
        inBacktick = false;
      }
    } else if (inBracket) {
      if (char === "]") {
        inBracket = false;
      }
    } else {
      if (char === "'") inSingleQuote = true;
      else if (char === '"') inDoubleQuote = true;
      else if (char === "`") inBacktick = true;
      else if (char === "[") inBracket = true;
      else if (char === "(") depth++;
      else if (char === ")") {
        depth--;
        if (depth === 0) {
          return ddl.substring(startIndex, i).trim();
        }
      }
    }
    i++;
  }

  return undefined;
}

/**
 * Describe a table's structure
 */
export function createDescribeTableTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_describe_table",
    description:
      "Get detailed schema information for a table including columns, types, and constraints.",
    group: "schema",
    inputSchema: DescribeTableSchema,
    outputSchema: DescribeTableOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Describe Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DescribeTableSchema.parse(
          resolveAliases(params, { tableName: "table" }),
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          table: "",
          columns: [],
        };
      }

      try {
        quoteIdentifier(input.table);
      } catch (err: unknown) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid table name: ${err instanceof Error ? err.message : String(err)}`
            )
          ),
          table: input.table.substring(0, 50) + (input.table.length > 50 ? "..." : ""),
          columns: [],
        };
      }



      try {
        const tableInfo = await adapter.describeTable(input.table);
        const rawColumns = tableInfo.columns ?? [];

        // Build enriched column list with optional generated column info
        // Using a typed enriched structure to avoid unsafe Record casts
        interface EnrichedColumn {
          name: string;
          type: string;
          nullable?: boolean | undefined;
          primaryKey?: boolean | undefined;
          defaultValue?: unknown;
          isGenerated?: boolean | undefined;
          generatedExpression?: string | undefined;
          generatedType?: "VIRTUAL" | "STORED" | undefined;
        }

        const enrichedColumns: EnrichedColumn[] = rawColumns.map((c) => ({
          name: c.name,
          type: c.type,
          nullable: c.nullable,
          primaryKey: c.primaryKey,
          defaultValue: c.defaultValue,
        }));

        // Enrich with generated column info from PRAGMA table_xinfo
        // table_xinfo returns 'hidden' field: 0=normal, 2=virtual generated, 3=stored generated
        try {
          let parsed = parseTableReference(input.table);
          if (parsed.schema && parsed.schema !== "main") {
            try {
              const mainCheck = await adapter.executeReadQuery(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
                [input.table],
              );
              if ((mainCheck.rows?.length ?? 0) > 0) {
                parsed = { table: input.table };
              }
            } catch {
              // ignore
            }
          }
          let pragmaQuery = `PRAGMA table_xinfo(${quoteSingleIdentifier(parsed.table)})`;
          if (parsed.schema) {
            pragmaQuery = `PRAGMA ${quoteSingleIdentifier(parsed.schema)}.table_xinfo(${quoteSingleIdentifier(parsed.table)})`;
          }
          const xinfoResult = await adapter.executeReadQuery(pragmaQuery);

          if (xinfoResult.rows && xinfoResult.rows.length > 0) {
            const xinfoMap = new Map<string, number>();
            for (const row of xinfoResult.rows) {
              xinfoMap.set(rowString(row, "name"), rowNumber(row, "hidden"));
            }

            // Check if there are any generated columns
            const hasGenerated = [...xinfoMap.values()].some(
              (v) => v === 2 || v === 3,
            );

            if (hasGenerated) {
              // Parse DDL to extract generated column expressions
              const schemaName = parsed.schema ? parsed.schema : null;
              const baseName = parsed.table;
              const safeLiteral = `'${baseName.replace(/'/g, "''")}'`;
              
              let ddlQuery = `SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ${safeLiteral} COLLATE NOCASE`;
              if (schemaName) {
                ddlQuery = `SELECT sql FROM ${quoteSingleIdentifier(schemaName)}.sqlite_master WHERE type IN ('table', 'view') AND name = ${safeLiteral} COLLATE NOCASE`;
              }
              const ddlResult = await adapter.executeReadQuery(ddlQuery);
              const ddl = rowString(ddlResult.rows?.[0], "sql");

              // Add columns from xinfoResult that are missing in enrichedColumns (e.g. generated columns hidden by table_info)
              for (const row of xinfoResult.rows) {
                const colName = rowString(row, "name");
                const hidden = rowNumber(row, "hidden");

                if (hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL || hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_STORED) {
                  let enriched = enrichedColumns.find(
                    (c) => c.name === colName,
                  );
                  if (!enriched) {
                    enriched = {
                      name: colName,
                      type: rowString(row, "type"),
                      nullable: row["notnull"] === SQLITE_PRAGMA_NULLABLE,
                      primaryKey: row["pk"] === SQLITE_PRAGMA_IS_PK,
                      defaultValue: row["dflt_value"],
                    };
                    enrichedColumns.push(enriched);
                  }

                  enriched.isGenerated = true;
                  enriched.generatedType = hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_STORED ? "STORED" : "VIRTUAL";

                  // Extract expression from DDL using column name
                  const expr = extractGeneratedExpression(ddl, colName);
                  if (expr) {
                    enriched.generatedExpression = expr;
                  }
                }
              }
            }
          }
        } catch {
          // table_xinfo may not be available in older SQLite — silently skip enrichment
        }

        const output: {
          success: boolean;
          table: string;
          strict?: boolean;
          withoutRowid?: boolean;
          rowCount?: number;
          columns: EnrichedColumn[];
        } = {
          success: true,
          table: tableInfo.name,
          columns: enrichedColumns,
        };
        if (tableInfo.strict !== undefined) {
          output.strict = tableInfo.strict;
        }
        if (tableInfo.withoutRowid !== undefined) {
          output.withoutRowid = tableInfo.withoutRowid;
        }
        if (tableInfo.rowCount !== undefined) {
          output.rowCount = tableInfo.rowCount;
        }
        return output;
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          table: input.table,
          columns: [],
        };
      }
    },
  };
}

export { createDropTableTool } from "./tables-drop.js";
