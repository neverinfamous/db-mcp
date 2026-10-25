/**
 * Verification and Index Tools
 *
 * Backup verification and index statistics.
 */

import fs from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { adminFs, readOnly } from "../../../../utils/annotations.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  PermissionError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
} from "../core/index.js";
import { validateTableExists } from "../column-validation.js";
import {
  VerifyBackupOutputSchema,
  IndexStatsOutputSchema,
  VerifyBackupSchema,
  IndexStatsSchema,
} from "../../schemas/admin.js";
import { assertNoActiveTransaction } from "./backup/restore-helpers.js";
import {
  getAttachedDatabaseNames,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

export function createVerifyBackupTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_verify_backup",
    description: "Verify a backup file's integrity without restoring it.",
    group: "admin",
    inputSchema: VerifyBackupSchema,
    outputSchema: VerifyBackupOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("Verify Backup"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = VerifyBackupSchema.parse(params);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), backupPath: "" };
      }

      try {
        // WASM mode: backup/restore/verify are not available since file system
        // ATTACH succeeds silently in WASM (creates empty DB), giving false positives.
        if (!adapter.isNativeBackend()) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Verify backup not available: file system access is not supported in WASM mode.",
              ),
            ),
            wasmLimitation: true,
            backupPath: input.backupPath,
          };
        }



        let escapedPath: string;
        let resolvedPath: string;
        let fileStat: fs.Stats | undefined;
        const allowedIoRoots = adapter.getAllowedIoRoots();

        if (allowedIoRoots !== undefined) {
          try {
            assertSafeIoPath(input.backupPath, allowedIoRoots);
            resolvedPath = nodePath.resolve(input.backupPath);
            if (!fs.existsSync(resolvedPath)) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Backup file not found: ${input.backupPath}`,
                    "FILE_NOT_FOUND",
                  ),
                ),
                backupPath: input.backupPath,
              };
            }
            fileStat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
            if (fileStat?.isDirectory()) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Backup path must be a file, not a directory: ${input.backupPath}`,
                    "FILE_NOT_FOUND",
                  ),
                ),
                backupPath: input.backupPath,
              };
            }
            escapedPath = resolvedPath.replace(/'/g, "''");
          } catch (error: unknown) {
            return {
              ...formatHandlerError(
                new PermissionError(
                  error instanceof Error ? error.message : "Security error",
                  "SECURITY_ERROR"
                )
              ),
              backupPath: input.backupPath,
            };
          }
        } else {
          // Pre-validate file exists (ATTACH silently creates empty DB for nonexistent files)
          resolvedPath = nodePath.resolve(input.backupPath);

          // Security: validate backupPath is within the same directory as the primary DB
          const pathCheck = validateSameDirPath(
            input.backupPath,
            adapter.getConfiguredPath(),
          );
          if (!pathCheck.valid) {
            return {
              ...formatHandlerError(new ValidationError(pathCheck.error)),
              backupPath: input.backupPath,
            };
          }

          if (!fs.existsSync(resolvedPath)) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Backup file not found: ${input.backupPath}`,
                  "FILE_NOT_FOUND",
                ),
              ),
              backupPath: input.backupPath,
            };
          }

          fileStat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
          if (fileStat?.isDirectory()) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Backup path must be a file, not a directory: ${input.backupPath}`,
                  "FILE_NOT_FOUND",
                ),
              ),
              backupPath: input.backupPath,
            };
          }

          escapedPath = resolvedPath.replace(/'/g, "''");
        }

        const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
        const isSamePath = process.platform === "win32" 
          ? resolvedPath.toLowerCase() === configuredPath.toLowerCase()
          : resolvedPath === configuredPath;
        
        if (isSamePath) {
          return {
            ...formatHandlerError(new ValidationError("Cannot verify the currently active database file as a backup. Use sqlite_integrity_check instead.", "INVALID_SOURCE")),
            backupPath: input.backupPath,
          };
        }

        assertNoActiveTransaction(adapter, "verify");

        if (fileStat?.size === 0) {
          return {
            success: true,
            valid: false,
            pageCount: 0,
            pageSize: 0,
            integrity: "errors_found" as const,
            messages: ["Backup database file is empty (0 bytes)"],
            backupPath: input.backupPath,
          };
        }

        const alias = `backup_verify_${crypto.randomUUID().replace(/-/g, "")}`;
        
        // Attach backup database temporarily
        try {
          await adapter.rawQuery(
            `ATTACH DATABASE '${escapedPath}' AS ${alias}`,
          );
        } catch (error: unknown) {
          return {
            ...formatHandlerError(
              new ValidationError(
                error instanceof Error ? error.message : String(error),
                "ATTACH_FAILED",
              ),
            ),
            backupPath: input.backupPath,
          };
        }

        try {
          // Get page info (guard against corrupt page 1 throwing before integrity_check)
          let pageCount = 0;
          let pageSize = 0;
          try {
            const pageCountResult = await adapter.executeQuery(
              `PRAGMA ${alias}.page_count`,
            );
            const pageSizeResult = await adapter.executeQuery(
              `PRAGMA ${alias}.page_size`,
            );
            pageCount = rowNumber(pageCountResult.rows?.[0], "page_count");
            pageSize = rowNumber(pageSizeResult.rows?.[0], "page_size");
          } catch {
            // Corrupt page 1 or unreadable header; integrity_check below will capture the error
          }

          let isOk = false;
          let messages: string[] = [];
          try {
            const integrityResult = await adapter.executeQuery(
              `PRAGMA ${alias}.integrity_check(10)`,
            );
            messages = (integrityResult.rows ?? []).map((r) =>
              rowString(r, "integrity_check"),
            );
            isOk = messages.length === 1 && messages[0] === "ok";
          } catch (e: unknown) {
            messages = [e instanceof Error ? e.message : String(e)];
            isOk = false;
          }

          return {
            success: true,
            valid: isOk,
            pageCount,
            pageSize,
            integrity: isOk ? "ok" : "errors_found",
            messages: isOk ? undefined : messages,
            backupPath: input.backupPath,
          };
        } finally {
          // Always detach; swallow errors to avoid overriding verification result
          try {
            await adapter.rawQuery(`DETACH DATABASE ${alias}`);
          } catch {
            // Intentionally ignore detach errors
          }
        }
      } catch (error: unknown) {
        return { ...formatHandlerError(error), backupPath: input.backupPath };
      }
    },
  };
}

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const queryParams: unknown[] = [];
        const input = IndexStatsSchema.parse(params);
        const targetTable =
          input.table ??
          input.tableName ??
          input.tbl ??
          input.target ??
          input.name;
        const targetSchema =
          input.schema ?? input.database ?? input.db ?? input.alias;

        let schemas = ["main"];
        let tableNameStr: string | undefined = targetTable;

        if (targetTable !== undefined) {
          if (targetSchema !== undefined) {
            const {
              targetSchema: resolvedSchema,
              actualTarget,
              displayTarget,
              dbNames,
            } = await resolveAdminTarget(adapter, targetTable, targetSchema);
            const rawSchema =
              resolvedSchema ?? validateAdminSchemaIdentifier(targetSchema);
            const matchedDb = dbNames.find(
              (n) => n.toLowerCase() === rawSchema.toLowerCase(),
            );
            if (!matchedDb) {
              throw new ResourceNotFoundError(
                `Database schema '${rawSchema}' does not exist`,
                "DATABASE_NOT_FOUND",
                {
                  suggestion:
                    "Run sqlite_pragma_database_list to see attached databases.",
                  resourceType: "database",
                  resourceName: rawSchema,
                },
              );
            }
            const qualifiedLookup = `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(actualTarget)}`;
            try {
              const resolved = await validateTableExists(
                adapter,
                qualifiedLookup,
              );
              schemas = [resolved.schema];
              tableNameStr = resolved.table;
            } catch {
              throw new ResourceNotFoundError(
                `Table '${displayTarget}' does not exist`,
                "TABLE_NOT_FOUND",
                {
                  suggestion:
                    "Table not found. Run sqlite_list_tables to see available tables.",
                  resourceType: "table",
                  resourceName: displayTarget,
                },
              );
            }
          } else {
            try {
              const resolved = await validateTableExists(adapter, targetTable);
              schemas = [resolved.schema];
              tableNameStr = resolved.table;
            } catch (err: unknown) {
              const cleanTarget = unquoteIdentifier(targetTable.trim()).trim();
              const dbNames = await getAttachedDatabaseNames(adapter);
              const matchedAttachedDb = dbNames.find(
                (n) =>
                  n.toLowerCase() === cleanTarget.toLowerCase() &&
                  n.toLowerCase() !== "main" &&
                  n.toLowerCase() !== "temp",
              );
              if (matchedAttachedDb !== undefined) {
                schemas = [matchedAttachedDb];
                tableNameStr = undefined;
              } else {
                throw err;
              }
            }
          }
        } else if (targetSchema !== undefined) {
          const rawSchema = validateAdminSchemaIdentifier(targetSchema);
          const dbNames = await getAttachedDatabaseNames(adapter);
          const matchedDb = dbNames.find(
            (n) => n.toLowerCase() === rawSchema.toLowerCase(),
          );
          if (!matchedDb) {
            throw new ResourceNotFoundError(
              `Database schema '${rawSchema}' does not exist`,
              "DATABASE_NOT_FOUND",
              {
                suggestion:
                  "Run sqlite_pragma_database_list to see attached databases.",
                resourceType: "database",
                resourceName: rawSchema,
              },
            );
          }
          schemas = [matchedDb];
        } else {
          const dbsResult = await adapter.executeQuery("pragma database_list");
          schemas = (dbsResult.rows ?? []).map((row) => rowString(row, "name"));
        }

        let sql = "";
        if (tableNameStr !== undefined) {
          const sch = schemas[0] ?? "";
          const master = sch.toLowerCase() === "temp" ? "sqlite_temp_master" : "sqlite_master";
          sql = `
            SELECT '${sch.replace(/'/g, "''")}' as schema, name, tbl_name as "table", sql
            FROM ${quoteSingleIdentifier(sch)}.${master}
            WHERE type = 'index' AND "tbl_name" = ? COLLATE NOCASE
            ORDER BY tbl_name, name
          `;
          queryParams.push(tableNameStr);
        } else {
          const queries = schemas.map((sch) => {
            const master = sch.toLowerCase() === "temp" ? "sqlite_temp_master" : "sqlite_master";
            return `SELECT '${sch.replace(/'/g, "''")}' as schema, name, tbl_name as "table", sql FROM ${quoteSingleIdentifier(sch)}.${master} WHERE type = 'index'`;
          });
          sql = `
            SELECT schema, name, "table", sql FROM (
              ${queries.join("\n              UNION ALL\n              ")}
            ) ORDER BY "table", name
          `;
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
        const columnsByIndex = new Map<string, { name: string; seqno: number }[]>();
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
                return `SELECT '${sch.replace(/'/g, "''")}' as schema, name as "table" FROM ${quoteSingleIdentifier(sch)}.${master} WHERE type = 'table' AND sql LIKE '%WITHOUT%ROWID%'`;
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
            rawIndexes.sort((a, b) => {
              const cmpTbl = rowString(a, "table").localeCompare(
                rowString(b, "table"),
              );
              return cmpTbl !== 0
                ? cmpTbl
                : rowString(a, "name").localeCompare(rowString(b, "name"));
            });
          }
        }

        // Filter out system indexes first to avoid unnecessary queries
        const validIndexes = [];
        for (const row of rawIndexes) {
          const indexName = rowString(row, "name");
          const rowTable = rowString(row, "table");
          if (
            input.excludeSystemIndexes &&
            (isSpatialiteSystemIndex(indexName) ||
              isSpatialiteSystemTable(rowTable) ||
              indexName.toLowerCase().startsWith("sqlite_autoindex_") ||
              (tableNameStr === undefined &&
                rowTable.toLowerCase().startsWith("_mcp_")))
          ) {
            continue;
          }
          validIndexes.push(row);
        }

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
            const colResult = await adapter.executeQuery(queryParts.join(" UNION ALL "));
            for (const cRow of colResult.rows ?? []) {
              const idxName = rowString(cRow, "idxName");
              const schemaName = rowString(cRow, "schemaName");
              const key = toIndexKey(schemaName, idxName);
              let cols = columnsByIndex.get(key);
              if (!cols) {
                cols = [];
                columnsByIndex.set(key, cols);
              }
              const colName = cRow["colName"];
              const finalColName = (typeof colName === "string" && colName !== "") ? colName : "<expression>";
              cols.push({
                name: finalColName,
                seqno: Number(cRow["seqno"] ?? 0)
              });
            }
          } catch {
            // Fallback to sequential if UNION ALL table-valued functions fail on older SQLite
            for (const row of batch) {
              const idxName = rowString(row, "name");
              const idxSchema = rowString(row, "schema");
              try {
                const infoRes = await adapter.executeQuery(
                  `PRAGMA ${quoteSingleIdentifier(idxSchema)}.index_info(${quoteSingleIdentifier(idxName)})`
                );
                const key = toIndexKey(idxSchema, idxName);
                const cols = (infoRes.rows ?? []).map((col) => {
                  const cName = col["name"];
                  return {
                    name: (typeof cName === "string" && cName !== "") ? cName : "<expression>",
                    seqno: Number(col["seqno"] ?? 0),
                  };
                });
                columnsByIndex.set(key, cols);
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

        const indexMetadata = new Map<string, { unique: boolean; partial: boolean }>();
        for (let i = 0; i < tableEntries.length; i += BATCH_SIZE) {
          const batch = tableEntries.slice(i, i + BATCH_SIZE);
          const queryParts = batch.map(([tblSchema, tableName]) => {
            const tName = tableName.replace(/'/g, "''");
            const escapedSchema = tblSchema.replace(/'/g, "''");
            return `SELECT '${escapedSchema}' as schemaName, name, "unique", partial FROM pragma_index_list('${tName}', '${escapedSchema}')`;
          });
          
          if (queryParts.length === 0) continue;
          
          try {
            const listResult = await adapter.executeQuery(queryParts.join(" UNION ALL "));
            for (const lRow of listResult.rows ?? []) {
              const schemaName = rowString(lRow, "schemaName");
              const key = toIndexKey(schemaName, rowString(lRow, "name"));
              indexMetadata.set(key, {
                unique: Boolean(lRow["unique"]),
                partial: Boolean(lRow["partial"])
              });
            }
          } catch {
            // Fallback to sequential if UNION ALL table-valued functions fail
            for (const [tblSchema, tableName] of batch) {
              try {
                const res = await adapter.executeQuery(`PRAGMA ${quoteSingleIdentifier(tblSchema)}.index_list(${quoteSingleIdentifier(tableName)})`);
                for (const lRow of res.rows ?? []) {
                  const key = toIndexKey(tblSchema, rowString(lRow, "name"));
                  indexMetadata.set(key, {
                    unique: Boolean(lRow["unique"]),
                    partial: Boolean(lRow["partial"])
                  });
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
          
          const meta = indexMetadata.get(key) ?? { unique: false, partial: false };

          indexes.push({
            schema: schemaName,
            name: indexName,
            table: tableName,
            unique: meta.unique,
            partial: meta.partial,
            columns: (columnsByIndex.get(key) ?? []).sort((a, b) => a.seqno - b.seqno),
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
