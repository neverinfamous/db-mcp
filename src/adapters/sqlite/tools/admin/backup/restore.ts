import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";

import {
  formatHandlerError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../../utils/progress-utils.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { RestoreOutputSchema, RestoreSchema } from "../../../schemas/admin.js";
import {
  stripSqlCommentsAndLiterals,
  validateDdl,
  qualifyMainDdl,
  assertNoActiveTransaction,
  setNativeUnsafeMode,
  resolveRestoreSourcePath,
  restoreSystemTables,
  copyContentlessFts5ShadowTables,
  quoteColumnIdentifier,
  hasTrailingLineComment,
} from "./restore-helpers.js";

/**
 * Restore database from backup
 */
export function createRestoreTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_restore",
    description:
      "Restore database from a backup file. WARNING: This replaces the current database.",
    group: "admin",
    inputSchema: RestoreSchema,
    outputSchema: RestoreOutputSchema,
    requiredScopes: ["admin"],
    annotations: {
      title: "Restore Backup",
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
      sensitiveHint: true,
    },
    handler: async (params: unknown, context: RequestContext) => {
      let input;

      try {
        input = RestoreSchema.parse(params);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sourcePath: "" };
      }
      const progress = buildProgressContext(context);
      const start = Date.now();

      await sendProgress(progress, 1, 5, "Preparing restore...");

      if (!adapter.isNativeBackend()) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Restore not available: file system access is not supported in WASM mode.",
            ),
          ),
          wasmLimitation: true,
          sourcePath: input.sourcePath,
        };
      }

      let escapedPath: string;
      try {
        escapedPath = resolveRestoreSourcePath(input.sourcePath, adapter);
        assertNoActiveTransaction(adapter, "restore");
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sourcePath: input.sourcePath };
      }

      await sendProgress(progress, 2, 5, "Attaching backup database...");

      const alias = `backup_source_${crypto.randomUUID().replace(/-/g, "")}`;

      try {
        await adapter.rawQuery(
          `ATTACH DATABASE '${escapedPath}' AS ${alias}`,
          undefined,
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(
            new ValidationError(
              error instanceof Error ? error.message : String(error),
              "ATTACH_FAILED",
            ),
          ),
          sourcePath: input.sourcePath,
        };
      }

      try {
        let messages: string[] = [];
        try {
          const integrityResult = await adapter.executeQuery(
            `PRAGMA ${alias}.integrity_check(1)`,
          );
          messages = (integrityResult.rows ?? []).map((r) =>
            rowString(r, "integrity_check"),
          );
        } catch (e: unknown) {
          messages = [e instanceof Error ? e.message : String(e)];
        }
        if (messages.length === 0 || messages[0] !== "ok") {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Backup database integrity check failed: ${messages[0] ?? "unknown error"}`,
                "CORRUPT_BACKUP",
              ),
            ),
            sourcePath: input.sourcePath,
          };
        }

        await sendProgress(progress, 3, 5, "Cleaning up existing database...");

        await adapter.rawQuery("PRAGMA foreign_keys = OFF", undefined);
        setNativeUnsafeMode(adapter, true);
        await adapter.rawQuery("PRAGMA defensive = OFF", undefined).catch(() => {
          /* ignore */
        });
        await adapter.rawQuery("PRAGMA writable_schema = ON", undefined);

        const skippedTables: string[] = [];
        let allBackupTables: { rows?: Record<string, unknown>[] } = { rows: [] };
        let transactionActive = false;

        try {
          await adapter.rawQuery("BEGIN TRANSACTION", undefined);
          transactionActive = true;

          const allMainObjects = await adapter.executeQuery(
            `SELECT type, name FROM sqlite_master
             WHERE type IN ('table', 'view', 'index', 'trigger')
             AND name NOT LIKE 'sqlite_%'`,
          );

          for (const row of allMainObjects.rows ?? []) {
            const type = rowString(row, "type");
            const name = rowString(row, "name");
            if (type !== "table") {
              await adapter
                .rawQuery(
                  `DROP ${type.toUpperCase()} IF EXISTS main.${quoteSingleIdentifier(name)}`,
                  undefined,
                )
                .catch(() => {
                  /* ignore */
                });
            }
          }

          for (const row of allMainObjects.rows ?? []) {
            const type = rowString(row, "type");
            const name = rowString(row, "name");
            if (type === "table") {
              await adapter
                .rawQuery(
                  `DROP TABLE IF EXISTS main.${quoteSingleIdentifier(name)}`,
                  undefined,
                )
                .catch(() => {
                  /* ignore */
                });
            }
          }

          await sendProgress(progress, 4, 5, "Restoring tables from backup...");

          allBackupTables = await adapter.executeQuery(
            `SELECT name, sql FROM ${alias}.sqlite_master
             WHERE type='table'
             AND name NOT LIKE 'sqlite_%'
             ORDER BY name`,
          );

          const backupVirtualTables: { rows: Record<string, unknown>[] } = {
            rows: [],
          };
          const tablesResult: { rows: Record<string, unknown>[] } = { rows: [] };

          const virtualTableNames = new Set<string>();
          for (const row of allBackupTables.rows ?? []) {
            const sql = rowString(row, "sql");
            const cleanSql = sql
              ? stripSqlCommentsAndLiterals(sql, true).trim()
              : "";
            if (/^CREATE\s+VIRTUAL\s+TABLE/i.test(cleanSql)) {
              virtualTableNames.add(rowString(row, "name"));
            }
          }

          const shadowSuffixes = [
            "_data",
            "_idx",
            "_content",
            "_docsize",
            "_config",
            "_node",
            "_rowid",
            "_parent",
            "_segments",
            "_segdir",
            "_stat",
          ];
          const isShadowTable = (name: string): boolean => {
            for (const vt of virtualTableNames) {
              if (shadowSuffixes.some((sfx) => name === `${vt}${sfx}`)) {
                return true;
              }
            }
            return false;
          };

          for (const row of allBackupTables.rows ?? []) {
            const name = rowString(row, "name");
            if (virtualTableNames.has(name)) {
              backupVirtualTables.rows.push(row);
            } else if (!isShadowTable(name)) {
              tablesResult.rows.push(row);
            }
          }

          for (const row of backupVirtualTables.rows) {
            const tableName = rowString(row, "name");
            const createSql = rowString(row, "sql");
            const quotedName = quoteSingleIdentifier(tableName);
            const cleanVtSql = stripSqlCommentsAndLiterals(createSql, false);
            const rawModuleName =
              /\bUSING\s+(\w+)/i.exec(cleanVtSql)?.[1] ?? "unknown";
            const moduleName = rawModuleName.toLowerCase();

            try {
              validateDdl(createSql, "table", tableName);
              await adapter
                .rawQuery(`DROP TABLE IF EXISTS main.${quotedName}`, undefined)
                .catch(() => {
                  /* ignore */
                });

              await adapter.rawQuery(createSql, undefined);

              // Read-only virtual tables (like csv) do not support or need data insertion
              if (moduleName !== "csv") {
                const isContentFts5 =
                  moduleName === "fts5" && /\bcontent\s*=/i.test(cleanVtSql);

                if (isContentFts5) {
                  await copyContentlessFts5ShadowTables(
                    adapter,
                    alias,
                    tableName,
                  );
                } else {
                  const escapedTableName = tableName.replace(/'/g, "''");
                  const xinfoResult = await adapter.executeQuery(
                    `PRAGMA ${alias}.table_xinfo('${escapedTableName}')`,
                  );
                  const validColumns = (xinfoResult.rows ?? [])
                    .filter((col) => col["hidden"] === 0)
                    .map((col) => quoteColumnIdentifier(rowString(col, "name")));

                  if (validColumns.length > 0) {
                    const cols = validColumns.join(", ");
                    await adapter.rawQuery(
                      `INSERT INTO main.${quotedName} (rowid, ${cols}) SELECT rowid, ${cols} FROM ${alias}.${quotedName}`,
                    );
                  } else {
                    await adapter.rawQuery(
                      `INSERT INTO main.${quotedName} SELECT * FROM ${alias}.${quotedName}`,
                    );
                  }
                }
              }
            } catch (error: unknown) {
              const errMsg =
                error instanceof Error ? error.message : String(error);
              skippedTables.push(
                `${tableName} (${rawModuleName}: ${errMsg.substring(0, 50)})`,
              );
            }
          }

          let tablesScript = "";
          for (const row of tablesResult.rows) {
            const tableName = rowString(row, "name");
            const createSql = rowString(row, "sql");
            const quotedName = quoteSingleIdentifier(tableName);

            if (!createSql) continue;

            try {
              validateDdl(createSql, "table", tableName);
            } catch (error: unknown) {
              skippedTables.push(
                `${tableName} (DDL Validation: ${error instanceof Error ? error.message : String(error)})`,
              );
              continue;
            }

            const tableTerm = hasTrailingLineComment(createSql) ? "\n;" : ";";
            tablesScript += `DROP TABLE IF EXISTS main.${quotedName};\n`;
            tablesScript += `${createSql}${tableTerm}\n`;

            const escapedTableName = tableName.replace(/'/g, "''");
            const xinfoResult = await adapter.executeQuery(
              `PRAGMA ${alias}.table_xinfo('${escapedTableName}')`,
            );
            const rawColumnNames = (xinfoResult.rows ?? [])
              .filter((col) => col["hidden"] === 0)
              .map((col) => rowString(col, "name"));
            const validColumns = rawColumnNames.map((name) =>
              quoteColumnIdentifier(name),
            );

            const cleanSql = stripSqlCommentsAndLiterals(createSql, false);
            const hasWithoutRowid = /\bWITHOUT\s+ROWID\b/i.test(cleanSql);

            const lowerColNames = new Set(
              rawColumnNames.map((c) => c.toLowerCase()),
            );
            const rowidAlias = !lowerColNames.has("rowid")
              ? "rowid"
              : !lowerColNames.has("_rowid_")
                ? "_rowid_"
                : !lowerColNames.has("oid")
                  ? "oid"
                  : null;

            if (validColumns.length > 0) {
              const cols = validColumns.join(", ");
              if (hasWithoutRowid || rowidAlias === null) {
                tablesScript += `INSERT INTO main.${quotedName} (${cols}) SELECT ${cols} FROM ${alias}.${quotedName};\n`;
              } else {
                tablesScript += `INSERT INTO main.${quotedName} (${rowidAlias}, ${cols}) SELECT ${rowidAlias}, ${cols} FROM ${alias}.${quotedName};\n`;
              }
            } else {
              tablesScript += `INSERT INTO main.${quotedName} SELECT * FROM ${alias}.${quotedName};\n`;
            }
          }

          if (tablesScript.trim() !== "") {
            await adapter.executeScript(tablesScript);
          }

          // Restore user-created indexes before restoring sqlite_stat1/sqlite_sequence
          const indexesResult = await adapter.executeQuery(
            `SELECT name, sql FROM ${alias}.sqlite_master
             WHERE type='index'
             AND sql IS NOT NULL
             AND name NOT LIKE 'sqlite_%'
             ORDER BY name`,
          );

          for (const row of indexesResult.rows ?? []) {
            const createSql = rowString(row, "sql");
            const name = rowString(row, "name");
            if (!createSql) continue;
            try {
              validateDdl(createSql, "index", name);
              const quotedIdxName = quoteSingleIdentifier(name);
              const idxTerm = hasTrailingLineComment(createSql) ? "\n;" : ";";
              await adapter.executeScript(
                `DROP INDEX IF EXISTS main.${quotedIdxName};\n${qualifyMainDdl(createSql)}${idxTerm}`,
              );
            } catch (e: unknown) {
              skippedTables.push(
                `${name} (Index error: ${e instanceof Error ? e.message : String(e).substring(0, 50)})`,
              );
            }
          }

          // Restore system tables (sqlite_sequence, sqlite_stat1, sqlite_stat4)
          await restoreSystemTables(adapter, alias);

          // Restore views
          const viewsResult = await adapter.executeQuery(
            `SELECT name, sql FROM ${alias}.sqlite_master
             WHERE type='view'
             AND name NOT LIKE 'sqlite_%'
             ORDER BY name`,
          );

          for (const row of viewsResult.rows ?? []) {
            const viewName = rowString(row, "name");
            const createSql = rowString(row, "sql");
            if (!createSql) continue;
            const quotedViewName = quoteSingleIdentifier(viewName);
            try {
              validateDdl(createSql, "view", viewName);
              const viewTerm = hasTrailingLineComment(createSql) ? "\n;" : ";";
              await adapter.executeScript(
                `DROP VIEW IF EXISTS main.${quotedViewName};\n${qualifyMainDdl(createSql)}${viewTerm}`,
              );
            } catch (e: unknown) {
              skippedTables.push(
                `${viewName} (View error: ${e instanceof Error ? e.message : String(e).substring(0, 50)})`,
              );
            }
          }

          // Restore triggers
          const triggersResult = await adapter.executeQuery(
            `SELECT name, sql FROM ${alias}.sqlite_master
             WHERE type='trigger'
             AND name NOT LIKE 'sqlite_%'
             ORDER BY name`,
          );

          for (const row of triggersResult.rows ?? []) {
            const createSql = rowString(row, "sql");
            const name = rowString(row, "name");
            if (!createSql) continue;
            try {
              validateDdl(createSql, "trigger", name, input.allowTriggers);
              const quotedTriggerName = quoteSingleIdentifier(name);
              const trigTerm = hasTrailingLineComment(createSql) ? "\n;" : ";";
              await adapter.executeScript(
                `DROP TRIGGER IF EXISTS main.${quotedTriggerName};\n${qualifyMainDdl(createSql)}${trigTerm}`,
              );
            } catch (e: unknown) {
              skippedTables.push(
                `${name} (Trigger error: ${e instanceof Error ? e.message : String(e).substring(0, 50)})`,
              );
            }
          }

          if (transactionActive) {
            await adapter.rawQuery("COMMIT", undefined);
            transactionActive = false;
          }
        } catch (err) {
          if (transactionActive) {
            await adapter.rawQuery("ROLLBACK", undefined).catch(() => {
              /* ignore */
            });
          }
          throw err;
        }

        await adapter.rawQuery("PRAGMA foreign_keys = ON", undefined);

        const duration = Date.now() - start;

        await sendProgress(progress, 5, 5, "Restore complete");

        return {
          success: true,
          message:
            skippedTables.length > 0
              ? `Database restored from '${input.sourcePath}' with ${skippedTables.length} item(s) skipped.`
              : `Database restored from '${input.sourcePath}'.`,
          sourcePath: input.sourcePath,
          durationMs: duration,
          skippedTables: skippedTables.length > 0 ? skippedTables : undefined,
          note:
            skippedTables.length > 0
              ? "Some items could not be restored due to missing modules (e.g., FTS5, R-Tree in WASM mode) or security validation rules."
              : undefined,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sourcePath: input.sourcePath };
      } finally {
        await adapter
          .rawQuery("PRAGMA writable_schema = OFF", undefined)
          .catch(() => {
            /* ignore */
          });
        await adapter
          .rawQuery("PRAGMA defensive = ON", undefined)
          .catch(() => {
            /* ignore */
          });
        setNativeUnsafeMode(adapter, false);
        await adapter
          .rawQuery("PRAGMA foreign_keys = ON", undefined)
          .catch(() => {
            /* ignore */
          });
        await adapter
          .rawQuery(`DETACH DATABASE ${alias}`, undefined)
          .catch(() => {
            /* ignore */
          });
      }
    },
  };
}
