/**
 * Index Statistics Tool
 *
 * Detailed statistics and column metadata for SQLite database indexes.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
} from "../core/index.js";
import {
  IndexStatsCodeModeValidationSchema,
  IndexStatsOutputSchema,
  IndexStatsSchema,
  IndexStatsValidationSchema,
} from "../../schemas/admin.js";
import { resolveIndexStatsTarget } from "./index-stats-target.js";

/**
 * Get index statistics
 */
export function createIndexStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_index_stats",
    description: "Get detailed statistics for database indexes.",
    group: "admin",
    inputSchema: IndexStatsSchema,
    outputSchema: IndexStatsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Index Statistics"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        const queryParams: unknown[] = [];
        // [INVARIANT] Gate Code Mode container/swapping/snake_case/coercion heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        const input = isCodeMode
          ? IndexStatsCodeModeValidationSchema.parse(params)
          : IndexStatsValidationSchema.parse(params);
        const targetTable =
          input.table ??
          input.tableName ??
          input.tbl ??
          input.target ??
          input.name;
        const targetSchema =
          input.schema ?? input.database ?? input.db ?? input.alias;

        const { schemas, tableNameStr } = await resolveIndexStatsTarget(
          adapter,
          targetTable,
          targetSchema,
          isCodeMode,
        );

        let sql = "";
        if (tableNameStr !== undefined) {
          const sch = schemas[0] ?? "";
          const master =
            sch.toLowerCase() === "temp"
              ? "sqlite_temp_master"
              : "sqlite_master";
          sql = `SELECT '${sch.replace(/'/g, "''")}' as schema, name, tbl_name as "table", sql FROM ${quoteSingleIdentifier(sch)}.${master} WHERE type = 'index' AND "tbl_name" = ? COLLATE NOCASE ORDER BY tbl_name, name`;
          queryParams.push(tableNameStr);
        } else {
          const queries = schemas.map((sch) => {
            const master =
              sch.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : "sqlite_master";
            return `SELECT '${sch.replace(/'/g, "''")}' as schema, name, tbl_name as "table", sql FROM ${quoteSingleIdentifier(sch)}.${master} WHERE type = 'index'`;
          });
          sql = `SELECT schema, name, "table", sql FROM (${queries.join(" UNION ALL ")}) ORDER BY "table", name`;
        }

        const result = await adapter.executeQuery(sql, queryParams);

        const indexes: {
          schema: string;
          name: string;
          table: string;
          unique: boolean;
          partial: boolean;
          columns: { name: string; seqno: number }[];
        }[] = [];

        const rawIndexes = [...(result.rows ?? [])];
        const columnsByIndex = new Map<
          string,
          { name: string; seqno: number }[]
        >();
        const BATCH_SIZE = 50;
        const toIndexKey = (schema: string, name: string): string =>
          JSON.stringify([schema.toLowerCase(), name.toLowerCase()]);

        if (!input.excludeSystemIndexes) {
          const existingKeys = new Set(
            rawIndexes.map((r) =>
              toIndexKey(rowString(r, "schema"), rowString(r, "name")),
            ),
          );
          const candidateTables: { schema: string; table: string }[] = [];
          if (tableNameStr !== undefined) {
            candidateTables.push({
              schema: schemas[0] ?? "main",
              table: tableNameStr,
            });
          } else {
            try {
              const wrQueries = schemas.map((sch) => {
                const master =
                  sch.toLowerCase() === "temp"
                    ? "sqlite_temp_master"
                    : "sqlite_master";
                return `SELECT '${sch.replace(/'/g, "''")}' as schema, name as "table" FROM ${quoteSingleIdentifier(sch)}.${master} WHERE type = 'table' AND UPPER(sql) LIKE '%WITHOUT%ROWID%'`;
              });
              if (wrQueries.length > 0) {
                const wrRes = await adapter.executeQuery(
                  wrQueries.join("\nUNION ALL\n"),
                );
                for (const wrRow of wrRes.rows ?? []) {
                  const wrSchema = rowString(wrRow, "schema");
                  const wrTable = rowString(wrRow, "table");
                  if (wrSchema && wrTable) {
                    candidateTables.push({ schema: wrSchema, table: wrTable });
                  }
                }
              }
            } catch {
              // Ignore if WITHOUT ROWID discovery query fails
            }
          }

          let addedAutoIndex = false;
          for (const { schema: sch, table: tbl } of candidateTables) {
            try {
              const escapedTable = tbl.replace(/'/g, "''");
              const escapedSch = sch.replace(/'/g, "''");
              const listRes = await adapter.executeQuery(
                `SELECT name FROM pragma_index_list('${escapedTable}', '${escapedSch}')`,
              );
              for (const lRow of listRes.rows ?? []) {
                const idxName = rowString(lRow, "name");
                if (idxName && !existingKeys.has(toIndexKey(sch, idxName))) {
                  existingKeys.add(toIndexKey(sch, idxName));
                  rawIndexes.push({
                    schema: sch,
                    name: idxName,
                    table: tbl,
                    sql: null,
                  });
                  addedAutoIndex = true;
                }
              }
            } catch {
              // Ignore when pragma_index_list is unavailable
            }
          }

          if (addedAutoIndex && tableNameStr === undefined) {
            rawIndexes.sort(
              (a, b) =>
                rowString(a, "table").localeCompare(rowString(b, "table")) ||
                rowString(a, "name").localeCompare(rowString(b, "name")),
            );
          }
        }

        // Filter out system indexes first to avoid unnecessary queries
        const validIndexes = rawIndexes.filter((row) => {
          const indexName = rowString(row, "name");
          const rowTable = rowString(row, "table");
          return !(
            input.excludeSystemIndexes &&
            (isSpatialiteSystemIndex(indexName) ||
              isSpatialiteSystemTable(rowTable) ||
              indexName.toLowerCase().startsWith("sqlite_autoindex_") ||
              (tableNameStr === undefined &&
                rowTable.toLowerCase().startsWith("_mcp_")))
          );
        });

        for (let i = 0; i < validIndexes.length; i += BATCH_SIZE) {
          const batch = validIndexes.slice(i, i + BATCH_SIZE);
          const queryParts = batch.map((row) => {
            const idxName = rowString(row, "name").replace(/'/g, "''");
            const idxSchema = rowString(row, "schema");
            const escapedSchema = idxSchema.replace(/'/g, "''");
            return `SELECT '${escapedSchema}' as schemaName, '${idxName}' as idxName, seqno, name as colName FROM pragma_index_info('${idxName}', '${escapedSchema}')`;
          });

          if (queryParts.length === 0) continue;

          try {
            const colResult = await adapter.executeQuery(
              queryParts.join(" UNION ALL "),
            );
            for (const cRow of colResult.rows ?? []) {
              const key = toIndexKey(
                rowString(cRow, "schemaName"),
                rowString(cRow, "idxName"),
              );
              const cols = columnsByIndex.get(key) ?? [];
              columnsByIndex.set(key, cols);
              const colName = cRow["colName"];
              cols.push({
                name:
                  typeof colName === "string" && colName !== ""
                    ? colName
                    : "<expression>",
                seqno: Number(cRow["seqno"] ?? 0),
              });
            }
          } catch {
            // Fallback to sequential if UNION ALL table-valued functions fail on older SQLite
            for (const row of batch) {
              const idxName = rowString(row, "name");
              const idxSchema = rowString(row, "schema");
              try {
                const infoRes = await adapter.executeQuery(
                  `PRAGMA ${quoteSingleIdentifier(idxSchema)}.index_info(${quoteSingleIdentifier(idxName)})`,
                );
                columnsByIndex.set(
                  toIndexKey(idxSchema, idxName),
                  (infoRes.rows ?? []).map((col) => {
                    const cName = col["name"];
                    return {
                      name:
                        typeof cName === "string" && cName !== ""
                          ? cName
                          : "<expression>",
                      seqno: Number(col["seqno"] ?? 0),
                    };
                  }),
                );
              } catch {
                // Ignore errors for individual indexes
              }
            }
          }
        }

        const tablesMap = new Map<string, [string, string]>();
        for (const row of validIndexes) {
          const tblSchema = rowString(row, "schema");
          const tblName = rowString(row, "table");
          tablesMap.set(
            JSON.stringify([tblSchema.toLowerCase(), tblName.toLowerCase()]),
            [tblSchema, tblName],
          );
        }
        const tableEntries = Array.from(tablesMap.values());

        const indexMetadata = new Map<
          string,
          { unique: boolean; partial: boolean }
        >();
        for (let i = 0; i < tableEntries.length; i += BATCH_SIZE) {
          const batch = tableEntries.slice(i, i + BATCH_SIZE);
          const queryParts = batch.map(([tblSchema, tableName]) => {
            const tName = tableName.replace(/'/g, "''");
            const escapedSchema = tblSchema.replace(/'/g, "''");
            return `SELECT '${escapedSchema}' as schemaName, name, "unique", partial FROM pragma_index_list('${tName}', '${escapedSchema}')`;
          });

          if (queryParts.length === 0) continue;

          try {
            const listResult = await adapter.executeQuery(
              queryParts.join(" UNION ALL "),
            );
            for (const lRow of listResult.rows ?? []) {
              const key = toIndexKey(
                rowString(lRow, "schemaName"),
                rowString(lRow, "name"),
              );
              indexMetadata.set(key, {
                unique: Boolean(lRow["unique"]),
                partial: Boolean(lRow["partial"]),
              });
            }
          } catch {
            // Fallback to sequential if UNION ALL table-valued functions fail
            for (const [tblSchema, tableName] of batch) {
              try {
                const res = await adapter.executeQuery(
                  `PRAGMA ${quoteSingleIdentifier(tblSchema)}.index_list(${quoteSingleIdentifier(tableName)})`,
                );
                for (const lRow of res.rows ?? []) {
                  indexMetadata.set(
                    toIndexKey(tblSchema, rowString(lRow, "name")),
                    {
                      unique: Boolean(lRow["unique"]),
                      partial: Boolean(lRow["partial"]),
                    },
                  );
                }
              } catch {
                // Ignore errors
              }
            }
          }
        }

        for (const row of validIndexes) {
          const indexName = rowString(row, "name");
          const tableName = rowString(row, "table");
          const schemaName = rowString(row, "schema");
          const key = toIndexKey(schemaName, indexName);
          const meta = indexMetadata.get(key) ?? {
            unique: false,
            partial: false,
          };

          indexes.push({
            schema: schemaName,
            name: indexName,
            table: tableName,
            unique: meta.unique,
            partial: meta.partial,
            columns: (columnsByIndex.get(key) ?? []).sort(
              (a, b) => a.seqno - b.seqno,
            ),
          });
        }

        return {
          success: true,
          indexes,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
