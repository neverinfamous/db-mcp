/**
 * Database Storage Statistics Tool (dbstat)
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  DbStatSchema,
  DbStatValidationSchema,
  DbstatOutputSchema,
  type DbStatInput,
} from "../../schemas/virtual.js";
import { rowString, rowNumber, rowStringOrNull } from "../../../../utils/row-accessors.js";
import { getAttachedDatabaseNames } from "../admin/helpers.js";
import {
  validateDbStatInputs,
  runDbStatCatalogQuery,
  resolveDbStatTarget,
  buildAllowedDbStatTablesSql,
} from "./dbstat-helpers.js";

export function createDbStatTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_dbstat",
    description: "Get database storage statistics using dbstat virtual table.",
    group: "admin",
    inputSchema: DbStatSchema,
    outputSchema: DbstatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Database Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input: DbStatInput;
      let normalizedSchema: string | undefined;

      try {
        input = DbStatValidationSchema.parse(params);
        normalizedSchema = validateDbStatInputs(input);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      let resolvedTarget;
      try {
        resolvedTarget = await resolveDbStatTarget(
          adapter,
          input,
          normalizedSchema,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const {
        dbName,
        dbNameEscaped,
        tableName,
        effectiveTableInput,
        displayTable,
      } = resolvedTarget;

      if (dbName !== "main" && dbName !== "temp") {
        const attachedDbs = await getAttachedDatabaseNames(adapter);
        if (
          !attachedDbs.some((d) => d.toLowerCase() === dbName.toLowerCase())
        ) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `Unknown database "${dbName}"`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: dbName,
                suggestion:
                  "Specify 'main', 'temp', or an attached database alias from sqlite_pragma_database_list.",
              },
            ),
          );
        }
      }

      try {
        let allowedTablesSql = "";
        if (tableName === undefined && input.excludeSystemTables) {
          allowedTablesSql = await buildAllowedDbStatTablesSql(adapter, dbName);
        }

        // Summarize mode: aggregate per-table stats
        if (input.summarize) {
          let sql = `SELECT
              name,
              COUNT(*) as page_count,
              SUM(payload) as total_payload,
              SUM(unused) as total_unused,
              SUM(ncell) as total_cells,
              MAX(mx_payload) as max_payload
            FROM dbstat('${dbNameEscaped}')`;

          if (tableName !== undefined) {
            let dbstatName = tableName;
            let outputName = tableName;
            if (tableName === "sqlite_master" || tableName === "sqlite_schema") {
              dbstatName = "sqlite_schema";
              outputName = "sqlite_schema";
            } else if (
              tableName === "sqlite_temp_master" ||
              tableName === "sqlite_temp_schema"
            ) {
              dbstatName = "sqlite_schema";
              outputName = "sqlite_temp_schema";
            }

            sql = `SELECT
              '${outputName.replace(/'/g, "''")}' as name,
              COUNT(*) as page_count,
              SUM(payload) as total_payload,
              SUM(unused) as total_unused,
              SUM(ncell) as total_cells,
              MAX(mx_payload) as max_payload
            FROM dbstat('${dbNameEscaped}')`;

            const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
            let vtSql: string | null = null;
            try {
              const vtCheck = await runDbStatCatalogQuery(
                adapter,
                `SELECT sql FROM ${schemaPrefix}sqlite_master WHERE type='table' AND name='${dbstatName.replace(/'/g, "''")}' COLLATE NOCASE`,
              );
              vtSql = rowStringOrNull(vtCheck?.rows?.[0], "sql");
            } catch {
              vtSql = null;
            }
            const isFts = vtSql?.toUpperCase().includes("FTS") ?? false;
            const isRtree = (vtSql?.toUpperCase().includes("RTREE") ?? false) || (vtSql?.toUpperCase().includes("GEOPOLY") ?? false);

            if (isFts) {
              const names = [dbstatName, `${dbstatName}_content`, `${dbstatName}_segments`, `${dbstatName}_segdir`, `${dbstatName}_docsize`, `${dbstatName}_stat`, `${dbstatName}_data`, `${dbstatName}_idx`, `${dbstatName}_config`, `${dbstatName}_vocab`];
              const inClause = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ");
              sql += ` WHERE name IN (${inClause}) GROUP BY 1`;
            } else if (isRtree) {
              const names = [dbstatName, `${dbstatName}_node`, `${dbstatName}_rowid`, `${dbstatName}_parent`];
              const inClause = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ");
              sql += ` WHERE name IN (${inClause}) GROUP BY 1`;
            } else {
              sql += ` WHERE name = '${dbstatName.replace(/'/g, "''")}' GROUP BY 1`;
            }
          } else if (input.excludeSystemTables) {
            sql += allowedTablesSql;
            sql += ` GROUP BY name ORDER BY name LIMIT ${input.limit}`;
          } else {
            sql += ` GROUP BY name ORDER BY name LIMIT ${input.limit}`;
          }

          const result = await adapter.executeQuery(sql);

          const rows = result.rows ?? [];
          const n = rows.length;
          const tables: { name: string; pageCount: number; totalPayload: number; totalUnused: number; totalCells: number; maxPayload: number }[] = [];
          for (let i = 0; i < n; i++) {
            const row = rows[i];
            if (row) {
              const name = rowString(row, "name");
              tables.push({
                name,
                pageCount: rowNumber(row, "page_count"),
                totalPayload: rowNumber(row, "total_payload"),
                totalUnused: rowNumber(row, "total_unused"),
                totalCells: rowNumber(row, "total_cells"),
                maxPayload: rowNumber(row, "max_payload"),
              });
            }
          }

          if (tableName !== undefined && tables.length === 0) {
            const isSys =
              ((tableName === "sqlite_master" || tableName === "sqlite_schema") &&
                dbName.toLowerCase() === "main") ||
              ((tableName === "sqlite_temp_master" ||
                tableName === "sqlite_temp_schema" ||
                tableName === "sqlite_master" ||
                tableName === "sqlite_schema") &&
                dbName.toLowerCase() === "temp");
            let exists = isSys;
            if (!exists) {
              const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
              try {
                const tableCheck = await runDbStatCatalogQuery(
                  adapter,
                  `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${tableName.replace(/'/g, "''")}' COLLATE NOCASE`,
                );
                exists = !!(tableCheck?.rows && tableCheck.rows.length > 0);
              } catch {
                exists = false;
              }
            }
            if (!exists) {
              throw new ResourceNotFoundError(
                `Table '${displayTable}' not found`,
                "TABLE_NOT_FOUND",
                {
                  suggestion: "Run sqlite_list_tables to see available tables",
                  resourceType: "table",
                  resourceName: displayTable,
                },
              );
            } else {
              tables.push({
                name: tableName,
                pageCount: 0,
                totalPayload: 0,
                totalUnused: 0,
                totalCells: 0,
                maxPayload: 0,
              });
            }
          }

          return {
            success: true,
            summarized: true,
            objectCount: tables.length,
            objects: tables,
          };
        }

        // Default mode: raw page-level stats
        let sql = `SELECT name, path, pageno, pagetype, ncell, payload, unused, mx_payload
                    FROM dbstat('${dbNameEscaped}')`;

        if (tableName !== undefined) {
          let dbstatName = tableName;
          if (
            tableName === "sqlite_master" ||
            tableName === "sqlite_schema" ||
            tableName === "sqlite_temp_master" ||
            tableName === "sqlite_temp_schema"
          ) {
            dbstatName = "sqlite_schema";
          }

          const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
          let vtSql: string | null = null;
          try {
            const vtCheck = await runDbStatCatalogQuery(
              adapter,
              `SELECT sql FROM ${schemaPrefix}sqlite_master WHERE type='table' AND name='${dbstatName.replace(/'/g, "''")}' COLLATE NOCASE`,
            );
            vtSql = rowStringOrNull(vtCheck?.rows?.[0], "sql");
          } catch {
            vtSql = null;
          }
          const isFts = vtSql?.toUpperCase().includes("FTS") ?? false;
          const isRtree = (vtSql?.toUpperCase().includes("RTREE") ?? false) || (vtSql?.toUpperCase().includes("GEOPOLY") ?? false);

          if (isFts) {
            const names = [dbstatName, `${dbstatName}_content`, `${dbstatName}_segments`, `${dbstatName}_segdir`, `${dbstatName}_docsize`, `${dbstatName}_stat`, `${dbstatName}_data`, `${dbstatName}_idx`, `${dbstatName}_config`, `${dbstatName}_vocab`];
            const inClause = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ");
            sql += ` WHERE name IN (${inClause})`;
          } else if (isRtree) {
            const names = [dbstatName, `${dbstatName}_node`, `${dbstatName}_rowid`, `${dbstatName}_parent`];
            const inClause = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ");
            sql += ` WHERE name IN (${inClause})`;
          } else {
            sql += ` WHERE name = '${dbstatName.replace(/'/g, "''")}'`;
          }
        } else if (input.excludeSystemTables) {
          sql += allowedTablesSql;
        }

        sql += ` LIMIT ${input.limit}`;

        const result = await adapter.executeQuery(sql);
        const stats = result.rows ?? [];

        if (tableName !== undefined && stats.length === 0) {
          const isSys =
            ((tableName === "sqlite_master" || tableName === "sqlite_schema") &&
              dbName.toLowerCase() === "main") ||
            ((tableName === "sqlite_temp_master" ||
              tableName === "sqlite_temp_schema" ||
              tableName === "sqlite_master" ||
              tableName === "sqlite_schema") &&
              dbName.toLowerCase() === "temp");
          let exists = isSys;
          if (!exists) {
            const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
            try {
              const tableCheck = await runDbStatCatalogQuery(
                adapter,
                `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${tableName.replace(/'/g, "''")}' COLLATE NOCASE`,
              );
              exists = !!(tableCheck?.rows && tableCheck.rows.length > 0);
            } catch {
              exists = false;
            }
          }
          if (!exists) {
            throw new ResourceNotFoundError(
              `Table '${displayTable}' not found`,
              "TABLE_NOT_FOUND",
              {
                suggestion: "Run sqlite_list_tables to see available tables",
                resourceType: "table",
                resourceName: displayTable,
              },
            );
          }
        }

        return {
          success: true,
          rowCount: stats.length,
          stats,
        };
      } catch (err: unknown) {
        if (err instanceof ResourceNotFoundError) {
          // If the missing resource is dbstat itself, fall through to fallback
          if (err.details?.["resourceName"] !== "dbstat") {
            return formatHandlerError(err);
          }
        }
        if (err instanceof Error && err.message.includes("sqlite_master")) {
          return formatHandlerError(err);
        }

        // [INTENT] Fallback to PRAGMA page_count + COUNT(*) estimates when SQLite is compiled without SQLITE_ENABLE_DBSTAT_VTAB (e.g., sql.js WASM).
        try {
          const pageCountResult = await adapter.executeReadQuery(
            dbName === "main"
              ? "PRAGMA page_count"
              : `PRAGMA ${quoteSingleIdentifier(dbName)}.page_count`,
          );
          const totalPageCount =
            pageCountResult?.rows?.[0]?.["page_count"] ??
            pageCountResult?.rows?.[0]?.[0];
          const totalPages =
            typeof totalPageCount === "number"
              ? totalPageCount
              : Number(totalPageCount);

          // If a specific table is requested, provide table-specific estimate
          if (typeof tableName === "string") {
            const escapedTable = tableName.replace(/'/g, "''");
            const schemaPrefix =
              typeof dbName === "string" && dbName !== "main"
                ? `${quoteSingleIdentifier(dbName)}.`
                : "";

            // Check if table exists
            const isSys =
              ((escapedTable === "sqlite_master" ||
                escapedTable === "sqlite_schema") &&
                dbName.toLowerCase() === "main") ||
              ((escapedTable === "sqlite_temp_master" ||
                escapedTable === "sqlite_temp_schema" ||
                escapedTable === "sqlite_master" ||
                escapedTable === "sqlite_schema") &&
                dbName.toLowerCase() === "temp");
            let exists = isSys;
            let tableCheck: { rows?: Record<string, unknown>[] } = {};
            if (!exists) {
              try {
                tableCheck = await adapter.executeReadQuery(
                  `SELECT name, type FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${escapedTable}' COLLATE NOCASE`,
                );
                exists = !!(tableCheck?.rows && tableCheck.rows.length > 0);
              } catch {
                exists = false;
              }
            } else {
              tableCheck = { rows: [{ type: "table" }] };
            }
            if (!exists) {
              throw new ResourceNotFoundError(
                `Table '${displayTable}' not found`,
                "TABLE_NOT_FOUND",
                {
                  suggestion: "Run sqlite_list_tables to see available tables",
                  resourceType: "table",
                  resourceName: displayTable,
                },
              );
            }

            const objType = rowString(tableCheck.rows?.[0], "type", "table");
            let rowCount = 0;
            if (objType === "table") {
              // Get row count for the specific table
              const countResult = await adapter.executeReadQuery(
                `SELECT COUNT(*) as count FROM ${schemaPrefix}${quoteSingleIdentifier(tableName)}`,
              );
              rowCount = Number(countResult?.rows?.[0]?.["count"] ?? 0);
            }

            // Estimate pages: ~100 rows per page for typical data
            const estimatedPages = Math.max(1, Math.ceil(rowCount / 100));

            return {
              success: true,
              table: effectiveTableInput ?? input.table,
              rowCount,
              estimatedPages,
              totalDatabasePages: totalPages,
              note: "dbstat virtual table not available; page count is estimated from row count (~100 rows/page)",
            };
          }

          // Get table count for additional context
          const countSchemaPrefix =
            dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
          const tableCountResult = await adapter.executeReadQuery(
            `SELECT COUNT(*) as cnt FROM ${countSchemaPrefix}sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
          );
          const tableCount = Number(tableCountResult?.rows?.[0]?.["cnt"] ?? 0);

          return {
            success: true,
            pageCount: totalPages,
            tableCount,
            note: "dbstat virtual table not available, showing basic stats",
          };
        } catch (fallbackErr: unknown) {
          return formatHandlerError(fallbackErr);
        }
      }
    },
  };
}
