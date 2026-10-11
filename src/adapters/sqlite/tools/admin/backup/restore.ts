import fs from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";

import {
  formatHandlerError,
  ValidationError,
  PermissionError,
} from "../../../../../utils/errors/index.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteSingleIdentifier,
} from "../../../../../utils/index.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../../utils/progress-utils.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { RestoreOutputSchema } from "../../../schemas/admin.js";
import { RestoreSchema } from "../../../schemas/admin.js";

/**
 * Validate DDL to prevent execution of unauthorized or destructive statements
 * during restore operations.
 */
function validateDdl(
  sql: string,
  type: string,
  name: string,
  allowTriggers = false,
): void {
  // Remove block comments, line comments, and string literals
  const cleanSql = sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--.*$/gm, "")
    .replace(/'[^']*'/g, "''");

  if (type === "trigger") {
    if (!allowTriggers) {
      throw new ValidationError(
        `DDL validation failed: trigger restoration is disabled for security reasons. Pass allowTriggers=true if you trust the backup file.`,
      );
    }
    // Ensure triggers do not attempt to target other databases explicitly
    if (/\bON\s+["'`[]?(?:MAIN|TEMP)["'`\]]?\s*\./i.test(cleanSql)) {
      throw new ValidationError(
        `DDL validation failed: trigger '${name}' attempts to target a specific database`,
      );
    }
  }

  // Reject potentially destructive or unauthorized statements
  if (
    /\bLOAD_EXTENSION\s*\(/i.test(cleanSql) ||
    /(?:^|;|\bBEGIN\s+)\s*ATTACH\b/i.test(cleanSql) ||
    /(?:^|;|\bBEGIN\s+)\s*DETACH\b/i.test(cleanSql) ||
    /(?:^|;)\s*PRAGMA\b/i.test(cleanSql) ||
    /\b(?:writefile|readfile)\s*\(/i.test(cleanSql) ||
    /\bsqlite_exec\s*\(/i.test(cleanSql) ||
    (type !== "trigger" &&
      /\b(?:BEGIN|COMMIT|ROLLBACK)(?:\s+TRANSACTION)?\b/i.test(cleanSql)) ||
    (type === "trigger" &&
      /\b(?:BEGIN|ROLLBACK)\s+TRANSACTION\b/i.test(cleanSql)) ||
    (type === "trigger" && /\bCOMMIT(?:\s+TRANSACTION)?\b/i.test(cleanSql))
  ) {
    throw new ValidationError(
      `DDL validation failed: unauthorized command or function call in ${type} '${name}'`,
    );
  }
}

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
      const allowedIoRoots = adapter.getAllowedIoRoots();

      if (allowedIoRoots !== undefined) {
        try {
          assertSafeIoPath(input.sourcePath, allowedIoRoots);
          const resolvedPath = nodePath.resolve(input.sourcePath);
          const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
          const isSamePath = process.platform === "win32" 
            ? resolvedPath.toLowerCase() === configuredPath.toLowerCase()
            : resolvedPath === configuredPath;
          if (isSamePath) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  "Source path cannot be the same as the active database.",
                  "INVALID_SOURCE",
                ),
              ),
              sourcePath: input.sourcePath,
            };
          }
          if (!fs.existsSync(resolvedPath)) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Source file not found: ${input.sourcePath}`,
                  "FILE_NOT_FOUND"
                ),
              ),
              sourcePath: input.sourcePath,
            };
          }
          if (!fs.statSync(resolvedPath).isFile()) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Source path must be a file, not a directory: ${input.sourcePath}`,
                  "FILE_NOT_FOUND",
                ),
              ),
              sourcePath: input.sourcePath,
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
            sourcePath: input.sourcePath,
          };
        }
      } else {
        const resolvedPath = nodePath.resolve(input.sourcePath);

        const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
        const isSamePath = process.platform === "win32" 
          ? resolvedPath.toLowerCase() === configuredPath.toLowerCase()
          : resolvedPath === configuredPath;
        if (isSamePath) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Source path cannot be the same as the active database.",
                "INVALID_SOURCE",
              ),
            ),
            sourcePath: input.sourcePath,
          };
        }

        // Security: validate sourcePath is within the same directory as the primary DB
        const pathCheck = validateSameDirPath(
          input.sourcePath,
          adapter.getConfiguredPath(),
        );
        if (!pathCheck.valid) {
          return {
            ...formatHandlerError(new ValidationError(pathCheck.error)),
            sourcePath: input.sourcePath,
          };
        }

        if (!fs.existsSync(resolvedPath)) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Source file not found: ${input.sourcePath}`,
                "FILE_NOT_FOUND"
              ),
            ),
            sourcePath: input.sourcePath,
          };
        }

        if (!fs.statSync(resolvedPath).isFile()) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Source path must be a file, not a directory: ${input.sourcePath}`,
                "FILE_NOT_FOUND",
              ),
            ),
            sourcePath: input.sourcePath,
          };
        }

        escapedPath = pathCheck.resolvedPath.replace(/'/g, "''");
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
          const integrityResult = await adapter.executeQuery(`PRAGMA ${alias}.integrity_check(1)`);
          messages = (integrityResult.rows ?? []).map((r) => rowString(r, "integrity_check"));
        } catch (e: unknown) {
          messages = [e instanceof Error ? e.message : String(e)];
        }
        if (messages.length === 0 || messages[0] !== "ok") {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Backup database integrity check failed: ${messages[0] ?? "unknown error"}`,
                "CORRUPT_BACKUP"
              )
            ),
            sourcePath: input.sourcePath,
          };
        }

        await sendProgress(progress, 3, 5, "Cleaning up existing database...");

        await adapter.rawQuery("PRAGMA foreign_keys = OFF", undefined);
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
             AND name NOT LIKE 'sqlite_%'`
          );

          for (const row of allMainObjects.rows ?? []) {
            const type = rowString(row, "type");
            const name = rowString(row, "name");
            if (type !== 'table') {
              await adapter.rawQuery(`DROP ${type.toUpperCase()} IF EXISTS main.${quoteSingleIdentifier(name)}`, undefined).catch(() => { /* ignore */ });
            }
          }

          for (const row of allMainObjects.rows ?? []) {
            const type = rowString(row, "type");
            const name = rowString(row, "name");
            if (type === 'table') {
              await adapter.rawQuery(`DROP TABLE IF EXISTS main.${quoteSingleIdentifier(name)}`, undefined).catch(() => { /* ignore */ });
            }
          }

          await sendProgress(progress, 4, 5, "Restoring tables from backup...");

          allBackupTables = (await adapter.executeQuery(
            `SELECT name, sql FROM ${alias}.sqlite_master
             WHERE type='table'
             AND name NOT LIKE 'sqlite_%'
             ORDER BY name`,
          ));

          const backupVirtualTables: { rows: Record<string, unknown>[] } = { rows: [] };
          const tablesResult: { rows: Record<string, unknown>[] } = { rows: [] };

          const virtualTableNames = new Set<string>();
          for (const row of allBackupTables.rows ?? []) {
            const sql = rowString(row, "sql");
            const cleanSql = sql ? sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "").trim() : "";
            if (/^CREATE\s+VIRTUAL\s+TABLE/i.test(cleanSql)) {
              virtualTableNames.add(rowString(row, "name"));
            }
          }

          const isShadowTable = (name: string): boolean => {
            for (const vt of virtualTableNames) {
              if (
                name === `${vt}_data` ||
                name === `${vt}_idx` ||
                name === `${vt}_content` ||
                name === `${vt}_docsize` ||
                name === `${vt}_config` ||
                name === `${vt}_node` ||
                name === `${vt}_rowid` ||
                name === `${vt}_parent`
              ) {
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

          if (adapter.isNativeBackend()) {
            for (const row of backupVirtualTables.rows ?? []) {
              const tableName = rowString(row, "name");
              const createSql = rowString(row, "sql");
              const quotedName = quoteSingleIdentifier(tableName);

              try {
                validateDdl(createSql, "table", tableName);
                await adapter
                  .rawQuery(`DROP TABLE IF EXISTS main.${quotedName}`, undefined)
                  .catch(() => {
                    /* ignore */
                  });

                await adapter.rawQuery(createSql, undefined);
                
                const moduleMatch = /USING\s+(\w+)/i.exec(createSql);
                const moduleName = moduleMatch?.[1]?.toLowerCase() ?? "unknown";

                // Read-only virtual tables (like csv) do not support or need data insertion
                if (moduleName !== "csv") {
                  // Copy data directly into the virtual table
                  const escapedTableName = tableName.replace(/'/g, "''");
                  const xinfoResult = await adapter.executeQuery(`PRAGMA ${alias}.table_xinfo('${escapedTableName}')`);
                  const validColumns = (xinfoResult.rows ?? [])
                    .filter((col) => col["hidden"] === 0)
                    .map((col) => quoteSingleIdentifier(rowString(col, "name")));

                  if (validColumns.length > 0) {
                    // Explicitly include rowid if possible to maintain stable rowids
                    const cols = validColumns.join(", ");
                    await adapter.rawQuery(`INSERT INTO main.${quotedName} (rowid, ${cols}) SELECT rowid, ${cols} FROM ${alias}.${quotedName}`);
                  } else {
                    // Fallback if table_xinfo fails or returns no columns
                    await adapter.rawQuery(`INSERT INTO main.${quotedName} SELECT * FROM ${alias}.${quotedName}`);
                  }
                }
              } catch (error: unknown) {
                const moduleMatch = /USING\s+(\w+)/i.exec(createSql);
                const moduleName = moduleMatch?.[1] ?? "unknown";
                const errMsg =
                  error instanceof Error ? error.message : String(error);
                skippedTables.push(
                  `${tableName} (${moduleName}: ${errMsg.substring(0, 50)})`,
                );
              }
            }
          } else {
            for (const row of backupVirtualTables.rows ?? []) {
              const tableName = rowString(row, "name");
              const createSql = rowString(row, "sql");
              const moduleMatch = /USING\s+(\w+)/i.exec(createSql);
              const moduleName = moduleMatch?.[1] ?? "unknown";
              skippedTables.push(
                `${tableName} (${moduleName} module unavailable in WASM)`,
              );
            }
          }

          let tablesScript = "";
          for (const row of tablesResult.rows ?? []) {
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

            tablesScript += `DROP TABLE IF EXISTS main.${quotedName};\n`;
            tablesScript += `${createSql};\n`;
            
            const escapedTableName = tableName.replace(/'/g, "''");
            const xinfoResult = await adapter.executeQuery(`PRAGMA ${alias}.table_xinfo('${escapedTableName}')`);
            const validColumns = (xinfoResult.rows ?? [])
              .filter((col) => col["hidden"] === 0)
              .map((col) => quoteSingleIdentifier(rowString(col, "name")));

            const cleanSql = createSql ? createSql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "").replace(/'[^']*'/g, "''") : "";
            const hasWithoutRowid = /\bWITHOUT\s+ROWID\b/i.test(cleanSql);

            if (validColumns.length > 0) {
              const cols = validColumns.join(", ");
              if (hasWithoutRowid) {
                tablesScript += `INSERT INTO main.${quotedName} (${cols}) SELECT ${cols} FROM ${alias}.${quotedName};\n`;
              } else {
                tablesScript += `INSERT INTO main.${quotedName} (rowid, ${cols}) SELECT rowid, ${cols} FROM ${alias}.${quotedName};\n`;
              }
            } else {
              tablesScript += `INSERT INTO main.${quotedName} SELECT * FROM ${alias}.${quotedName};\n`;
            }
          }

          if (tablesScript.trim() !== "") {
            await adapter.executeScript(tablesScript);
          }

        // Restore system tables manually if they exist (they were filtered out by name NOT LIKE 'sqlite_%')
        const systemTablesResult = await adapter.executeQuery(
          `SELECT name, sql FROM ${alias}.sqlite_master 
           WHERE type='table' 
           AND name IN ('sqlite_sequence', 'sqlite_stat1', 'sqlite_stat4')`
        );
        for (const row of systemTablesResult.rows ?? []) {
          const sysTable = rowString(row, "name");
          const createSql = rowString(row, "sql");
          try {
            if (createSql) {
              await adapter.executeScript(createSql).catch(() => { /* ignore if already exists */ });
            }
            // Delete existing data to avoid conflicts, then insert from backup
            await adapter.executeScript(`
              DELETE FROM main.${sysTable};
              INSERT INTO main.${sysTable} SELECT * FROM ${alias}.${sysTable};
            `);
          } catch {
            // Ignore errors (e.g. table doesn't exist in main yet, or lacks columns)
          }
        }

        // Restore user-created indexes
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
            await adapter.executeScript(`${createSql};`);
          } catch (e: unknown) {
            skippedTables.push(`${name} (Index error: ${e instanceof Error ? e.message : String(e).substring(0, 50)})`);
          }
        }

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
            await adapter.executeScript(`DROP VIEW IF EXISTS main.${quotedViewName};\n${createSql};`);
          } catch (e: unknown) {
            skippedTables.push(`${viewName} (View error: ${e instanceof Error ? e.message : String(e).substring(0, 50)})`);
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
            await adapter.executeScript(
              `DROP TRIGGER IF EXISTS main.${quotedTriggerName};\n${createSql};`,
            );
          } catch (e: unknown) {
            skippedTables.push(`${name} (Trigger error: ${e instanceof Error ? e.message : String(e).substring(0, 50)})`);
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
