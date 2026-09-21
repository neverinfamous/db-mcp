import fs from "node:fs";
import type { Database as BetterSqliteDb } from "better-sqlite3";

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  PermissionError,
} from "../../../../../utils/errors/index.js";
import nodePath from "node:path";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteIdentifier,
} from "../../../../../utils/index.js";
import { SqlDumpSchema, SqlDumpOutputSchema } from "../../../schemas/admin.js";
import {
  sendProgress,
  buildProgressContext,
} from "../../../../../utils/progress-utils.js";

function escapeString(str: string): string {
  return "'" + str.replace(/'/g, "''") + "'";
}

/**
 * Dump database to SQL text file
 */
export function createDumpTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_dump",
    description: "Export the database schema and data as a SQL text dump",
    group: "admin",
    inputSchema: SqlDumpSchema,
    outputSchema: SqlDumpOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("Dump Database to SQL Text"),
    handler: async (params: unknown, context: RequestContext) => {
      let input;
      try {
        input = SqlDumpSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (!adapter.isNativeBackend()) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "SQL Dump is not available in WASM mode (no file system access).",
            ),
          ),
          success: false,
          wasmLimitation: true,
          path: input.outputPath,
        };
      }



      let resolvedPath: string;
      const allowedIoRoots = adapter.getAllowedIoRoots();

      if (allowedIoRoots !== undefined) {
        try {
          assertSafeIoPath(input.outputPath, allowedIoRoots);
          resolvedPath = nodePath.resolve(input.outputPath);
        } catch (error: unknown) {
          return {
            ...formatHandlerError(
              new PermissionError(
                error instanceof Error ? error.message : "Security error",
                "SECURITY_ERROR"
              )
            ),
            path: input.outputPath,
          };
        }
      } else {
        // Security: validate outputPath is within the same directory as the primary DB
        const pathCheck = validateSameDirPath(
          input.outputPath,
          adapter.getConfiguredPath(),
        );

        // Hard reject any path traversal attempts (F04 defense in depth)
        if (!pathCheck.valid) {
          return {
            ...formatHandlerError(
              new PermissionError(pathCheck.error, "SECURITY_ERROR")
            ),
            path: input.outputPath,
          };
        }
        resolvedPath = pathCheck.resolvedPath;
      }

      const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
      const isSamePath = process.platform === "win32" 
        ? resolvedPath.toLowerCase() === configuredPath.toLowerCase()
        : resolvedPath === configuredPath;
      if (isSamePath) {
        return {
          ...formatHandlerError(new ValidationError("Cannot dump to the currently active database file.")),
          path: input.outputPath,
        };
      }

      if (fs.existsSync(resolvedPath)) {
        return {
          ...formatHandlerError(
            new ValidationError("Output file already exists", "FILE_ALREADY_EXISTS", {
              suggestion: "The specified output file already exists. Specify a different file path or remove the existing file."
            })
          ),
          path: input.outputPath,
        };
      }

      const progress = buildProgressContext(context);
      const start = Date.now();

      await sendProgress(progress, 1, 4, "Preparing dump file...");

      const stream = fs.createWriteStream(resolvedPath, { encoding: "utf8" });
      
      let streamError: Error | null = null;
      stream.on("error", (err) => {
        streamError = err;
      });

      try {
        await new Promise<void>((resolve, reject): void => {
          if (streamError) {
            reject(streamError);
            return;
          }
          const onReady = (): void => {
            stream.removeListener("error", onError);
            resolve();
          };
          const onError = (err: Error): void => {
            stream.removeListener("ready", onReady);
            reject(err);
          };
          stream.once("ready", onReady);
          stream.once("error", onError);
        });

        stream.write("PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n");

        await sendProgress(progress, 2, 4, "Exporting schema...");

        const tables: { name: string; isWithoutRowid: boolean }[] = [];

        const tableListResult = await adapter.executeReadQuery("PRAGMA table_list");
        const shadowTables = new Set<string>();
        for (const r of tableListResult.rows ?? []) {
          if (r["type"] === "shadow") shadowTables.add(r["name"] as string);
        }

        const schemaResult = await adapter.executeReadQuery(
          `SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'view', 'trigger') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'view' THEN 3 WHEN 'trigger' THEN 4 END, name`,
        );

        const rows = schemaResult.rows ?? [];
        const n = rows.length;
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const name = row["name"] as string;
            if (shadowTables.has(name)) continue;

            const sqlStr = String(row["sql"]);
            const type = row["type"] as string;
            stream.write(`${sqlStr};\n`);
            if (type === "table") {
              const isVirtual = sqlStr.toUpperCase().includes("VIRTUAL TABLE");
              let shouldDumpData = !isVirtual;
              
              if (isVirtual) {
                const upperSql = sqlStr.toUpperCase();
                if (upperSql.includes("USING FTS") || upperSql.includes("USING RTREE") || upperSql.includes("USING GEOPOLY")) {
                  shouldDumpData = true;
                }
              }

              if (shouldDumpData) {
                tables.push({
                  name,
                  isWithoutRowid: sqlStr.toUpperCase().includes("WITHOUT ROWID"),
                });
              }
            }
          }
        }

        // Include system tables that contain user/schema state data
        const systemTablesResult = await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND (name = 'sqlite_sequence' OR name LIKE 'sqlite_stat%') ORDER BY name`
        );
        for (const r of systemTablesResult.rows ?? []) {
          tables.push({
            name: r["name"] as string,
            isWithoutRowid: false,
          });
        }

        const withoutRowidTables: string[] = [];
        for (const t of tables) {
          if (t.isWithoutRowid) withoutRowidTables.push(t.name);
        }
        const pkColumnsByTable = new Map<string, string[]>();
        
        if (withoutRowidTables.length > 0) {
          const BATCH_SIZE = 50;
          for (let i = 0; i < withoutRowidTables.length; i += BATCH_SIZE) {
            const batch = withoutRowidTables.slice(i, i + BATCH_SIZE);
            const placeholders = batch.map(() => "?").join(",");
            try {
              const pkResult = await adapter.executeReadQuery(
                `SELECT m.name as tableName, p.name as columnName, p.pk
                 FROM sqlite_master m
                 JOIN pragma_table_info(m.name) p
                 WHERE m.type = 'table' AND m.name IN (${placeholders}) AND p.pk > 0`,
                batch
              );
              
              const rawMap = new Map<string, { name: string; pk: number }[]>();
              for (const row of pkResult.rows ?? []) {
                const tName = row["tableName"] as string;
                const colName = row["columnName"] as string;
                const pk = Number(row["pk"]);
                const existing = rawMap.get(tName) ?? [];
                existing.push({ name: colName, pk });
                rawMap.set(tName, existing);
              }
              
              for (const [tName, cols] of rawMap.entries()) {
                cols.sort((a, b) => a.pk - b.pk);
                pkColumnsByTable.set(tName, cols.map((c) => c.name));
              }
            } catch {
              // Fallback to sequential if JOIN table-valued function fails (older SQLite)
              for (const tName of batch) {
                try {
                  const ti = await adapter.executeReadQuery(
                    `PRAGMA table_info(${quoteIdentifier(tName)})`
                  );
                  const rows = ti.rows ?? [];
                  const filteredRows: Record<string, unknown>[] = [];
                  for (const r of rows) {
                    if (Number(r["pk"]) > 0) filteredRows.push(r);
                  }
                  filteredRows.sort((a, b) => Number(a["pk"]) - Number(b["pk"]));
                  
                  const pks: string[] = [];
                  for (const r of filteredRows) {
                    pks.push(r["name"] as string);
                  }
                  pkColumnsByTable.set(tName, pks);
                } catch {
                  // Ignore
                }
              }
            }
          }
        }

        await sendProgress(progress, 3, 4, "Exporting data...");

        for (const tableObj of tables) {
          const table = tableObj.name;
          const quotedTable = quoteIdentifier(table);
          
          if (table === "sqlite_sequence" || table.startsWith("sqlite_stat")) {
            const canWrite = stream.write(`DELETE FROM ${quotedTable};\n`);
            if (!canWrite) {
              await new Promise<void>((resolve, reject): void => {
                if (streamError) {
                  reject(streamError);
                  return;
                }
                const cleanup = (): void => {
                  stream.removeListener("drain", onDrain);
                  stream.removeListener("error", onError);
                };
                const onDrain = (): void => { cleanup(); resolve(); };
                const onError = (e: Error): void => { cleanup(); reject(e); };
                
                stream.once("drain", onDrain);
                stream.once("error", onError);
              });
            }
          }

          const useRowid = !tableObj.isWithoutRowid;
          let pkCols: string[] = [];
          
          if (!useRowid) {
            // WITHOUT ROWID table, fallback to keyset pagination if possible
            pkCols = pkColumnsByTable.get(table) ?? [];
          }

          let lastRowid: number | bigint | null = null;
          let lastPkVals: unknown[] | null = null;
          let offset = 0;
          const limit = 5000;
          let hasMore = true;

          const rowidAlias = `__sys_rowid_${Math.floor(Math.random() * 100000000)}`;

          while (hasMore) {
            let query: string;
            const params: unknown[] = [];
            
            if (useRowid) {
              query = `SELECT rowid as ${rowidAlias}, * FROM ${quotedTable}`;
              if (lastRowid !== null) {
                query += ` WHERE rowid > ?`;
                params.push(lastRowid);
              }
              query += ` ORDER BY rowid ASC LIMIT ${limit}`;
            } else if (pkCols.length > 0) {
              query = `SELECT * FROM ${quotedTable}`;
              if (lastPkVals?.length === pkCols.length) {
                const cols = pkCols.map(c => quoteIdentifier(c)).join(", ");
                const qs = pkCols.map(() => "?").join(", ");
                query += ` WHERE (${cols}) > (${qs})`;
                params.push(...lastPkVals);
              }
              const order = pkCols.map(c => `${quoteIdentifier(c)} ASC`).join(", ");
              query += ` ORDER BY ${order} LIMIT ${limit}`;
            } else {
              query = `SELECT * FROM ${quotedTable} LIMIT ${limit} OFFSET ${offset}`;
            }

            let tableRows: Record<string, unknown>[] = [];
            
            if ("getDatabase" in adapter && typeof adapter.getDatabase === "function") {
              const db = adapter.getDatabase() as unknown as BetterSqliteDb;
              const stmt = db.prepare(query);
              stmt.safeIntegers(true);
              tableRows = (params !== undefined && params.length > 0 ? stmt.all(...params) : stmt.all()) as Record<string, unknown>[];
            } else {
              const tableResult = await adapter.executeReadQuery(query, params);
              tableRows = tableResult.rows ?? [];
            }

            if (tableRows.length === 0) {
              hasMore = false;
              break;
            }

            let insertKeys: string | null = null;
            let valuesInBatch = 0;
            let cachedKeys: string[] | null = null;

            if (tableRows.length > 0) {
              const lastRow = tableRows[tableRows.length - 1];
              if (lastRow) {
                if (useRowid && typeof lastRow[rowidAlias] !== "undefined") {
                  lastRowid = lastRow[rowidAlias] as number | bigint;
                } else if (!useRowid && pkCols.length > 0) {
                  lastPkVals = pkCols.map((c) => lastRow[c]);
                }
              }
            }

            for (const row of tableRows) {
              cachedKeys ??= Object.keys(row).filter((k) => k !== rowidAlias);
              
              const keys = cachedKeys;
              if (keys.length === 0) continue;

              if (!insertKeys) {
                insertKeys = keys.map((k) => quoteIdentifier(k)).join(", ");
              }

              if (valuesInBatch === 0) {
                const canWrite = stream.write(
                  `INSERT INTO ${quotedTable} (${insertKeys}) VALUES `
                );
                if (!canWrite) {
                  await new Promise<void>((resolve, reject): void => {
                    if (streamError) {
                      reject(streamError);
                      return;
                    }
                    const cleanup = (): void => {
                      stream.removeListener("drain", onDrain);
                      stream.removeListener("error", onError);
                    };
                    const onDrain = (): void => { cleanup(); resolve(); };
                    const onError = (e: Error): void => { cleanup(); reject(e); };
                    
                    stream.once("drain", onDrain);
                    stream.once("error", onError);
                  });
                }
              } else {
                stream.write(", ");
              }

              let valStr = "(";
              for (let i = 0; i < keys.length; i++) {
                if (i > 0) valStr += ", ";
                const k = keys[i];
                if (k === undefined) continue;
                const val = row[k];
                if (val === null || val === undefined) {
                  valStr += "NULL";
                } else if (typeof val === "number") {
                  if (Number.isNaN(val)) valStr += "NULL";
                  else if (val === Infinity) valStr += "1e999";
                  else if (val === -Infinity) valStr += "-1e999";
                  else valStr += val.toString();
                } else if (typeof val === "bigint") {
                  valStr += val.toString();
                } else if (typeof val === "boolean") {
                  valStr += val ? "1" : "0";
                } else if (typeof val === "string") {
                  valStr += escapeString(val);
                } else if (typeof val === "object") {
                  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
                    valStr += `x'${Buffer.from(val).toString("hex")}'`;
                  } else {
                    valStr += escapeString(JSON.stringify(val));
                  }
                } else {
                  valStr += escapeString("");
                }
              }
              valStr += ")";

              stream.write(valStr);
              valuesInBatch++;

              if (valuesInBatch >= 500) {
                const canWrite = stream.write(";\n");
                
                if (!canWrite) {
                  await new Promise<void>((resolve, reject): void => {
                    if (streamError) {
                      reject(streamError);
                      return;
                    }
                    const cleanup = (): void => {
                      stream.removeListener("drain", onDrain);
                      stream.removeListener("error", onError);
                    };
                    const onDrain = (): void => { cleanup(); resolve(); };
                    const onError = (e: Error): void => { cleanup(); reject(e); };
                    
                    stream.once("drain", onDrain);
                    stream.once("error", onError);
                  });
                }
                valuesInBatch = 0;
              }
            }
            
            if (valuesInBatch > 0) {
              const canWrite = stream.write(";\n");
              if (!canWrite) {
                await new Promise<void>((resolve, reject): void => {
                  if (streamError) {
                    reject(streamError);
                    return;
                  }
                  const cleanup = (): void => {
                    stream.removeListener("drain", onDrain);
                    stream.removeListener("error", onError);
                  };
                  const onDrain = (): void => { cleanup(); resolve(); };
                  const onError = (e: Error): void => { cleanup(); reject(e); };
                  
                  stream.once("drain", onDrain);
                  stream.once("error", onError);
                });
              }
            }

            if (tableRows.length < limit) {
              hasMore = false;
            } else {
              offset += limit;
            }
          }
        }

        stream.write("COMMIT;\n");

        await new Promise<void>((resolve, reject): void => {
          stream.end((err: Error | null | undefined): void => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      } catch (err) {
        stream.end();
        const error = err instanceof Error ? err : new Error(String(err));
        return {
          ...formatHandlerError(error),
          path: input.outputPath,
        };
      }

      await sendProgress(progress, 4, 4, "Dump complete");

      return {
        success: true,
        message: `Database successfully dumped to ${input.outputPath}`,
        path: input.outputPath,
        durationMs: Date.now() - start,
      };
    },
  };
}
