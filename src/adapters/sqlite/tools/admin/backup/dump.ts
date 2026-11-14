import fs from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { getNativeDatabase } from "../../../native-db.js";
import type { ToolDefinition, RequestContext } from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import { formatHandlerError, ValidationError, PermissionError, ResourceNotFoundError } from "../../../../../utils/errors/index.js";
import { validateSameDirPath, assertSafeIoPath, quoteSingleIdentifier, unquoteIdentifier } from "../../../../../utils/index.js";
import { SqlDumpSchema, SqlDumpValidationSchema, SqlDumpOutputSchema } from "../../../schemas/admin.js";
import { sendProgress, buildProgressContext } from "../../../../../utils/progress-utils.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import {
  stripSqlCommentsAndLiterals,
  quoteColumnIdentifier,
  formatSqlValue,
  writeToStream,
  hasTrailingLineComment,
  collectDumpTableMetadata,
} from "./restore-helpers.js";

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
        input = SqlDumpValidationSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (!adapter.isNativeBackend()) {
        return {
          ...formatHandlerError(
            new ValidationError("SQL Dump is not available in WASM mode (no file system access)."),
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
              new PermissionError(error instanceof Error ? error.message : "Security error", "SECURITY_ERROR"),
            ),
            path: input.outputPath,
          };
        }
      } else {
        const pathCheck = validateSameDirPath(input.outputPath, adapter.getConfiguredPath());
        if (!pathCheck.valid) {
          return {
            ...formatHandlerError(new PermissionError(pathCheck.error, "SECURITY_ERROR")),
            path: input.outputPath,
          };
        }
        resolvedPath = pathCheck.resolvedPath;
      }

      const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
      const isSamePath =
        process.platform === "win32"
          ? resolvedPath.toLowerCase() === configuredPath.toLowerCase()
          : resolvedPath === configuredPath;
      if (isSamePath) {
        return {
          ...formatHandlerError(new ValidationError("Cannot dump to the currently active database file.")),
          path: input.outputPath,
        };
      }

      if (/\.(db|sqlite|sqlite3|csv|tsv)$/i.test(resolvedPath)) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Output file must be a SQL dump file (.sql), not a binary database or CSV file.",
              "INVALID_DUMP_FILE",
              {
                suggestion:
                  "Specify an output path ending in '.sql' for SQL text dumps, or use sqlite_backup / sqlite_vacuum_into for binary database backups.",
              },
            ),
          ),
          path: input.outputPath,
        };
      }

      const dir = nodePath.dirname(resolvedPath);
      try {
        if (!fs.statSync(dir).isDirectory()) throw new Error("Parent is not a directory");
      } catch {
        return {
          ...formatHandlerError(
            new ValidationError("Target parent directory does not exist", "DIRECTORY_NOT_FOUND", {
              suggestion: "Create the target directory before initiating SQL dump.",
            }),
          ),
          path: input.outputPath,
        };
      }

      if (fs.existsSync(resolvedPath)) {
        if (fs.statSync(resolvedPath).isDirectory()) {
          return {
            ...formatHandlerError(new ValidationError("Output path is a directory. SQL Dump requires a file path.")),
            path: input.outputPath,
          };
        }
        return {
          ...formatHandlerError(
            new ValidationError("Output file already exists", "FILE_ALREADY_EXISTS", {
              suggestion: "The specified output file already exists. Specify a different file path or remove the existing file.",
            }),
          ),
          path: input.outputPath,
        };
      }

      let targetSchema = "main";
      if (input.schema !== undefined) {
        const rawTrimmed = input.schema.trim();
        const cleanSchema = unquoteIdentifier(rawTrimmed).trim();
        if (cleanSchema === rawTrimmed && rawTrimmed.includes(".")) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Invalid schema identifier '${input.schema}': unquoted dot is not allowed.`,
                "VALIDATION_ERROR",
                { suggestion: "Specify a valid schema name (e.g., 'main', 'temp', or an attached database name)." },
              ),
            ),
            path: input.outputPath,
          };
        }
        try {
          quoteSingleIdentifier(cleanSchema);
        } catch (e: unknown) {
          return {
            ...formatHandlerError(
              e instanceof ValidationError ? e : new ValidationError(e instanceof Error ? e.message : String(e), "VALIDATION_ERROR"),
            ),
            path: input.outputPath,
          };
        }
        const lowerSchema = cleanSchema.toLowerCase();
        if (lowerSchema !== "main" && lowerSchema !== "temp") {
          const dbList = await adapter.executeQuery("PRAGMA database_list");
          if (!(dbList.rows ?? []).some((r) => rowString(r, "name").toLowerCase() === lowerSchema)) {
            return {
              ...formatHandlerError(
                new ResourceNotFoundError(
                  `Database schema '${cleanSchema}' is not attached or does not exist`,
                  "DATABASE_NOT_FOUND",
                  { resourceType: "database", resourceName: cleanSchema },
                ),
              ),
              path: input.outputPath,
            };
          }
        }
        targetSchema = cleanSchema;
      }

      const progress = buildProgressContext(context);
      const start = Date.now();
      await sendProgress(progress, 1, 4, "Preparing dump file...");

      const stream = fs.createWriteStream(resolvedPath, { encoding: "utf8" });
      let streamError: Error | null = null;
      stream.on("error", (err) => {
        streamError = err;
      });
      const getStreamError = (): Error | null => streamError;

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

        const lowerTargetSchema = targetSchema.toLowerCase();
        const isMainSchema = lowerTargetSchema === "main";
        const quotedTargetSchema = quoteSingleIdentifier(targetSchema);
        const masterTable = isMainSchema
          ? "sqlite_master"
          : lowerTargetSchema === "temp"
            ? "sqlite_temp_master"
            : `${quotedTargetSchema}.sqlite_master`;
        const runSchemaQuery = (sql: string, qParams?: unknown[]): ReturnType<typeof adapter.executeQuery> =>
          isMainSchema ? adapter.executeReadQuery(sql, qParams) : adapter.executeQuery(sql, qParams);

        const tables: { name: string; isWithoutRowid: boolean; isVirtual?: boolean; isFts?: boolean }[] = [];
        const tableListResult = await runSchemaQuery("PRAGMA table_list");
        const shadowTables = new Set<string>();
        for (const r of tableListResult.rows ?? []) {
          const rowSchema = r["schema"] !== undefined ? rowString(r, "schema") : "main";
          if (((rowSchema === "" && isMainSchema) || rowSchema.toLowerCase() === lowerTargetSchema) && r["type"] === "shadow") {
            shadowTables.add(rowString(r, "name"));
          }
        }

        const schemaResult = await runSchemaQuery(
          `SELECT type, name, sql FROM ${masterTable} WHERE type IN ('table', 'index', 'view', 'trigger') AND sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'view' THEN 3 WHEN 'trigger' THEN 4 END, name`,
        );

        const rows = schemaResult.rows ?? [];
        const n = rows.length;
        const deferredTriggerDdl: string[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const name = rowString(row, "name");
            if (shadowTables.has(name)) continue;

            const sqlStr = String(row["sql"]);
            const type = rowString(row, "type");
            const terminator = hasTrailingLineComment(sqlStr) ? "\n;\n" : ";\n";
            if (type === "trigger") {
              deferredTriggerDdl.push(`${sqlStr}${terminator}`);
              continue;
            }
            stream.write(`${sqlStr}${terminator}`);
            if (type === "table") {
              const cleanSql = stripSqlCommentsAndLiterals(sqlStr, false);
              const isVirtual = /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(cleanSql);
              let shouldDumpData = !isVirtual;

              if (isVirtual) {
                const upperSql = cleanSql.toUpperCase();
                if (/\bUSING\s+(FTS[345]?\b|RTREE\b|GEOPOLY\b|VEC0\b)/.test(upperSql)) {
                  shouldDumpData = !(
                    /\bUSING\s+FTS[45]\b/i.test(cleanSql) &&
                    /\bCONTENT\s*=\s*(?:''|"")/i.test(sqlStr)
                  );
                }
              }

              if (shouldDumpData) {
                const isFts = isVirtual && /\bUSING\s+FTS[345]?\b/i.test(cleanSql);
                tables.push({ name, isWithoutRowid: /\bWITHOUT\s+ROWID\b/i.test(cleanSql), isVirtual, isFts });
              }
            }
          }
        }

        // Include system tables that contain user/schema state data
        const systemTablesResult = await runSchemaQuery(
          `SELECT name FROM ${masterTable} WHERE type = 'table' AND (name = 'sqlite_sequence' OR name LIKE 'sqlite\\_stat%' ESCAPE '\\') ORDER BY name`,
        );
        for (const r of systemTablesResult.rows ?? []) {
          tables.push({ name: rowString(r, "name"), isWithoutRowid: false });
        }

        const { pkColumnsByTable, allColumnsByTable, allColNamesLowerByTable } =
          tables.length > 0
            ? await collectDumpTableMetadata(adapter, tables, targetSchema)
            : {
                pkColumnsByTable: new Map<string, string[]>(),
                allColumnsByTable: new Map<string, string[]>(),
                allColNamesLowerByTable: new Map<string, Set<string>>(),
              };

        await sendProgress(progress, 3, 4, "Exporting data...");

        for (const tableObj of tables) {
          const table = tableObj.name;
          const quotedTable = quoteSingleIdentifier(table);
          const qualifiedMainTable = `${quotedTargetSchema}.${quotedTable}`;

          if (table === "sqlite_sequence" || table.startsWith("sqlite_stat")) {
            const prefix = table.startsWith("sqlite_stat") ? "ANALYZE sqlite_master;\n" : "";
            await writeToStream(stream, `${prefix}DELETE FROM ${quotedTable};\n`, getStreamError);
          }

          const lowerCols = allColNamesLowerByTable.get(table) ?? new Set<string>();
          const rowidCol = !tableObj.isWithoutRowid
            ? !lowerCols.has("rowid")
              ? "rowid"
              : !lowerCols.has("_rowid_")
                ? "_rowid_"
                : !lowerCols.has("oid")
                  ? "oid"
                  : null
            : null;
          let useRowid = rowidCol !== null;
          const pkCols = pkColumnsByTable.get(table) ?? [];

          const tableCols = allColumnsByTable.get(table);
          const colsSelectStr =
            tableCols && tableCols.length > 0
              ? tableCols.map((c) => quoteColumnIdentifier(c)).join(", ")
              : "*";

          let lastRowid: number | bigint | null = null;
          let lastPkVals: unknown[] | null = null;
          let offset = 0;
          const limit = 5000;
          let hasMore = true;

          const rowidAlias = `__sys_rowid_${Math.floor(Math.random() * 100000000)}`;

          while (hasMore) {
            let query: string;
            const queryParams: unknown[] = [];

            if (useRowid && rowidCol !== null) {
              query = `SELECT ${rowidCol} as ${rowidAlias}, ${colsSelectStr} FROM ${qualifiedMainTable}`;
              if (lastRowid !== null) {
                query += ` WHERE ${rowidCol} > ?`;
                queryParams.push(lastRowid);
              }
              query += ` ORDER BY ${rowidCol} ASC LIMIT ${limit}`;
            } else if (
              tableObj.isWithoutRowid &&
              pkCols.length > 0 &&
              (lastPkVals === null ||
                lastPkVals.every((v) => v !== null && v !== undefined))
            ) {
              query = `SELECT ${colsSelectStr} FROM ${qualifiedMainTable}`;
              if (lastPkVals?.length === pkCols.length) {
                const cols = pkCols.map((c) => quoteColumnIdentifier(c)).join(", ");
                const qs = pkCols.map(() => "?").join(", ");
                query += ` WHERE (${cols}) > (${qs})`;
                queryParams.push(...lastPkVals);
              }
              const order = pkCols.map((c) => `${quoteColumnIdentifier(c)} ASC`).join(", ");
              query += ` ORDER BY ${order} LIMIT ${limit}`;
            } else if (pkCols.length > 0) {
              const order = pkCols.map((c) => `${quoteColumnIdentifier(c)} ASC`).join(", ");
              query = `SELECT ${colsSelectStr} FROM ${qualifiedMainTable} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`;
            } else {
              query = `SELECT ${colsSelectStr} FROM ${qualifiedMainTable} LIMIT ${limit} OFFSET ${offset}`;
            }

            let tableRows: Record<string, unknown>[] = [];

            try {
              const nativeDb = getNativeDatabase(adapter);
              if (nativeDb) {
                const stmt = nativeDb.prepare(query);
                stmt.safeIntegers(true);
                tableRows = (
                  queryParams.length > 0 ? stmt.all(...queryParams) : stmt.all()
                ).filter(isRecord);
              } else {
                const tableResult = await runSchemaQuery(query, queryParams);
                tableRows = tableResult.rows ?? [];
              }
            } catch (queryErr) {
              if (tableObj.isVirtual) {
                hasMore = false;
                break;
              }
              throw queryErr;
            }

            if (tableRows.length === 0) {
              hasMore = false;
              break;
            }

            let insertKeys: string | null = null;
            let valuesInBatch = 0;
            let cachedKeys: string[] | null = null;

            const lastRow = tableRows[tableRows.length - 1];
            if (lastRow) {
              const lastRowidValue = lastRow[rowidAlias];
              if (useRowid && (typeof lastRowidValue === "number" || typeof lastRowidValue === "bigint")) {
                lastRowid = lastRowidValue;
              } else if (useRowid) {
                useRowid = false;
              } else if (tableObj.isWithoutRowid && pkCols.length > 0) {
                lastPkVals = pkCols.map((c) => lastRow[c]);
              }
            }

            const includeFtsRowid = Boolean(tableObj.isFts && useRowid && rowidCol === "rowid");

            for (const row of tableRows) {
              cachedKeys ??= Object.keys(row).filter((k) => k !== rowidAlias);
              const keys = cachedKeys;
              if (keys.length === 0 && !includeFtsRowid) continue;

              insertKeys ??= [
                ...(includeFtsRowid ? [quoteColumnIdentifier("rowid")] : []),
                ...keys.map((k) => quoteColumnIdentifier(k)),
              ].join(", ");

              if (valuesInBatch === 0) {
                await writeToStream(stream, `INSERT INTO ${quotedTable} (${insertKeys}) VALUES `, getStreamError);
              } else {
                stream.write(", ");
              }

              let valStr = "(";
              let valIdx = 0;
              if (includeFtsRowid) {
                valStr += formatSqlValue(row[rowidAlias]);
                valIdx++;
              }
              for (const k of keys) {
                if (valIdx > 0) valStr += ", ";
                valStr += formatSqlValue(row[k]);
                valIdx++;
              }
              valStr += ")";
              stream.write(valStr);
              valuesInBatch++;

              if (valuesInBatch >= 500) {
                await writeToStream(stream, ";\n", getStreamError);
                valuesInBatch = 0;
              }
            }

            if (valuesInBatch > 0) {
              await writeToStream(stream, ";\n", getStreamError);
            }
            if (tableRows.length < limit) {
              hasMore = false;
            } else {
              offset += limit;
            }
          }
        }

        for (const triggerDdl of deferredTriggerDdl) {
          await writeToStream(stream, triggerDdl, getStreamError);
        }
        stream.write("COMMIT;\n");

        await new Promise<void>((resolve, reject): void => {
          stream.end((err: Error | null | undefined): void => (err ? reject(err) : resolve()));
        });
      } catch (err) {
        await new Promise<void>((resolve) => {
          if (stream.closed || stream.destroyed) {
            resolve();
            return;
          }
          stream.once("close", () => resolve());
          stream.destroy();
        });
        try {
          if (fs.existsSync(resolvedPath)) fs.unlinkSync(resolvedPath);
        } catch {
          // Ignore cleanup errors
        }
        const error = err instanceof Error ? err : new Error(String(err));
        return { ...formatHandlerError(error), path: input.outputPath };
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
