import fs from "node:fs";
import fsPromises from "node:fs/promises";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  SqlDumpCodeModeValidationSchema,
  SqlDumpSchema,
  SqlDumpValidationSchema,
  SqlDumpOutputSchema,
} from "../../../schemas/admin.js";
import {
  resolveSafeOutputPath,
  isSameFileOrRealpath,
} from "./vacuum-into.js";
import { sendProgress, buildProgressContext } from "../../../../../utils/progress-utils.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { getErrnoCode } from "../../../../../utils/type-guards.js";
import { stripSqlCommentsAndLiterals } from "./restore-helpers.js";
import { assertWriteAllowedInContext } from "../../../../../codemode/readonly-context.js";
import {
  writeToStream,
  hasTrailingLineComment,
  collectDumpTableMetadata,
  validateCleanSchemaIdentifier,
  dumpSingleTableData,
  type DumpTableDescriptor,
} from "./dump-helpers.js";

const INVALID_DUMP_SCHEMA_SUGGESTION =
  "Specify a valid schema name (e.g., 'main', 'temp', or an attached database name).";

function dumpValidationError(
  message: string,
  outputPath: string,
  code?: string,
  suggestion?: string,
): Record<string, unknown> {
  const err = new ValidationError(
    message,
    code,
    suggestion !== undefined ? { suggestion } : undefined,
  );
  return { ...formatHandlerError(err), path: outputPath };
}

async function validateDumpSchema(
  adapter: SqliteAdapter,
  outputPath: string,
  schema: string | undefined,
): Promise<
  | { ok: true; targetSchema: string }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  if (schema === undefined) return { ok: true, targetSchema: "main" };

  let cleanSchema: string;
  try {
    cleanSchema = validateCleanSchemaIdentifier(schema, INVALID_DUMP_SCHEMA_SUGGESTION);
  } catch (e: unknown) {
    return { ok: false, errorResponse: { ...formatHandlerError(e), path: outputPath } };
  }

  const lowerSchema = cleanSchema.toLowerCase();
  if (lowerSchema !== "main" && lowerSchema !== "temp") {
    const dbList = await adapter.executeQuery("PRAGMA database_list");
    if (!(dbList.rows ?? []).some((r) => rowString(r, "name").toLowerCase() === lowerSchema)) {
      return {
        ok: false,
        errorResponse: {
          ...formatHandlerError(
            new ResourceNotFoundError(
              `Database schema '${cleanSchema}' is not attached or does not exist`,
              "DATABASE_NOT_FOUND",
              { resourceType: "database", resourceName: cleanSchema },
            ),
          ),
          path: outputPath,
        },
      };
    }
  }
  return { ok: true, targetSchema: cleanSchema };
}

async function checkDumpTargetPathAvailable(
  resolvedPath: string,
  outputPath: string,
): Promise<Record<string, unknown> | undefined> {
  const dir = nodePath.dirname(resolvedPath);
  try {
    if (!(await fsPromises.stat(dir)).isDirectory()) {
      throw new Error("Parent is not a directory");
    }
  } catch {
    return dumpValidationError(
      "Target parent directory does not exist",
      outputPath,
      "DIRECTORY_NOT_FOUND",
      "Create the target directory before initiating SQL dump.",
    );
  }
  let targetStats: fs.Stats | undefined;
  try {
    targetStats = await fsPromises.stat(resolvedPath);
  } catch {
    return undefined;
  }
  if (targetStats.isDirectory()) {
    return dumpValidationError(
      "Output path is a directory. SQL Dump requires a file path.",
      outputPath,
      "IS_DIRECTORY",
    );
  }
  if (!targetStats.isFile()) {
    return dumpValidationError(
      "Output path must be a regular file.",
      outputPath,
      "VALIDATION_ERROR",
    );
  }
  return dumpValidationError(
    "Output file already exists",
    outputPath,
    "FILE_ALREADY_EXISTS",
    "The specified output file already exists. Specify a different file path or remove the existing file.",
  );
}

async function validateDumpTarget(
  adapter: SqliteAdapter,
  outputPath: string,
  schema: string | undefined,
): Promise<
  | { ok: true; resolvedPath: string; targetSchema: string }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  const pathOutcome = resolveSafeOutputPath(adapter, outputPath);
  if ("error" in pathOutcome) {
    return { ok: false, errorResponse: { ...pathOutcome.error, path: outputPath } };
  }
  const { resolvedPath } = pathOutcome;
  if (isSameFileOrRealpath(resolvedPath, nodePath.resolve(adapter.getConfiguredPath()))) {
    return {
      ok: false,
      errorResponse: dumpValidationError("Cannot dump to the currently active database file.", outputPath),
    };
  }
  if (/\.(db|sqlite|sqlite3|csv|tsv)$/i.test(resolvedPath)) {
    return {
      ok: false,
      errorResponse: dumpValidationError(
        "Output file must be a SQL dump file (.sql), not a binary database or CSV file.",
        outputPath,
        "INVALID_DUMP_FILE",
        "Specify an output path ending in '.sql' for SQL text dumps, or use sqlite_backup / sqlite_vacuum_into for binary database backups.",
      ),
    };
  }
  const targetErr = await checkDumpTargetPathAvailable(resolvedPath, outputPath);
  if (targetErr !== undefined) return { ok: false, errorResponse: targetErr };

  const schemaCheck = await validateDumpSchema(adapter, outputPath, schema);
  if (!schemaCheck.ok) return schemaCheck;
  return { ok: true, resolvedPath, targetSchema: schemaCheck.targetSchema };
}

async function waitForStreamReady(
  stream: fs.WriteStream,
  getStreamError: () => Error | null,
): Promise<void> {
  await new Promise<void>((resolve, reject): void => {
    const existingErr = getStreamError();
    if (existingErr) {
      reject(existingErr);
      return;
    }
    if (!stream.pending) {
      resolve();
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
}

async function finishDumpStream(
  stream: fs.WriteStream,
  getStreamError: () => Error | null,
): Promise<void> {
  await new Promise<void>((resolve, reject): void => {
    const existingErr = getStreamError();
    if (existingErr) {
      reject(existingErr);
      return;
    }
    stream.end((err: Error | null | undefined): void => {
      const activeErr = err ?? getStreamError();
      if (activeErr) {
        reject(activeErr);
        return;
      }
      resolve();
    });
  });
}

async function cleanupFailedDump(
  stream: fs.WriteStream,
  resolvedPath: string,
  unlinkCreatedFile: boolean,
): Promise<void> {
  await new Promise<void>((resolve) => {
    if (stream.closed || stream.destroyed) {
      resolve();
      return;
    }
    stream.once("close", () => resolve());
    stream.destroy();
  });
  if (!unlinkCreatedFile) return;
  try {
    await fsPromises.unlink(resolvedPath);
  } catch {
    // Ignore cleanup errors
  }
}

async function exportSchemaObjects(
  targetSchema: string,
  runSchemaQuery: (sql: string, qParams?: unknown[]) => ReturnType<SqliteAdapter["executeQuery"]>,
): Promise<{ tables: DumpTableDescriptor[]; deferredTriggerDdl: string[]; schemaDdl: string }> {
  const lowerTargetSchema = targetSchema.toLowerCase();
  const isMainSchema = lowerTargetSchema === "main";
  const masterTable = isMainSchema
    ? "sqlite_master"
    : lowerTargetSchema === "temp"
      ? "sqlite_temp_master"
      : `${quoteSingleIdentifier(targetSchema)}.sqlite_master`;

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

  const tables: DumpTableDescriptor[] = [];
  const ddlStatements: string[] = [];
  const deferredTriggerDdl: string[] = [];
  for (const row of schemaResult.rows ?? []) {
    const name = rowString(row, "name");
    if (shadowTables.has(name)) continue;

    const sqlStr = String(row["sql"]);
    const type = rowString(row, "type");
    const terminator = hasTrailingLineComment(sqlStr) ? "\n;\n" : ";\n";
    if (type === "trigger") {
      deferredTriggerDdl.push(`${sqlStr}${terminator}`);
      continue;
    }
    ddlStatements.push(`${sqlStr}${terminator}`);
    if (type !== "table") continue;

    const cleanSql = stripSqlCommentsAndLiterals(sqlStr, false);
    const isVirtual = /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(cleanSql);
    let shouldDumpData = !isVirtual;
    if (isVirtual && /\bUSING\s+(FTS[345]?\b|RTREE\b|GEOPOLY\b|VEC0\b)/.test(cleanSql.toUpperCase())) {
      shouldDumpData = !(/\bUSING\s+FTS[45]\b/i.test(cleanSql) && /\bCONTENT\s*=\s*(?:''|"")/i.test(sqlStr));
    }
    if (shouldDumpData) {
      const isFts = isVirtual && /\bUSING\s+FTS[345]?\b/i.test(cleanSql);
      tables.push({ name, isWithoutRowid: /\bWITHOUT\s+ROWID\b/i.test(cleanSql), isVirtual, isFts });
    }
  }

  const systemTablesResult = await runSchemaQuery(
    `SELECT name FROM ${masterTable} WHERE type = 'table' AND (name = 'sqlite_sequence' OR name LIKE 'sqlite\\_stat%' ESCAPE '\\') ORDER BY name`,
  );
  for (const r of systemTablesResult.rows ?? []) {
    tables.push({ name: rowString(r, "name"), isWithoutRowid: false });
  }
  return { tables, deferredTriggerDdl, schemaDdl: ddlStatements.join("") };
}

async function writeFullDumpToStream(
  adapter: SqliteAdapter,
  stream: fs.WriteStream,
  getStreamError: () => Error | null,
  targetSchema: string,
  progress: ReturnType<typeof buildProgressContext>,
): Promise<void> {
  await waitForStreamReady(stream, getStreamError);
  await writeToStream(
    stream,
    "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n",
    getStreamError,
  );
  await sendProgress(progress, 2, 4, "Exporting schema...");

  const isMainSchema = targetSchema.toLowerCase() === "main";
  const quotedTargetSchema = quoteSingleIdentifier(targetSchema);
  const runSchemaQuery = (sql: string, qParams?: unknown[]): ReturnType<SqliteAdapter["executeQuery"]> =>
    isMainSchema ? adapter.executeReadQuery(sql, qParams) : adapter.executeQuery(sql, qParams);

  const { tables, deferredTriggerDdl, schemaDdl } = await exportSchemaObjects(targetSchema, runSchemaQuery);
  if (schemaDdl.length > 0) {
    await writeToStream(stream, schemaDdl, getStreamError);
  }
  const metadata =
    tables.length > 0
      ? await collectDumpTableMetadata(adapter, tables, targetSchema)
      : {
          pkColumnsByTable: new Map<string, string[]>(),
          allColumnsByTable: new Map<string, string[]>(),
          allColNamesLowerByTable: new Map<string, Set<string>>(),
        };

  await sendProgress(progress, 3, 4, "Exporting data...");
  await tables.reduce<Promise<void>>(async (prev, tableObj) => {
    await prev;
    await dumpSingleTableData(adapter, stream, getStreamError, runSchemaQuery, tableObj, quotedTargetSchema, metadata);
  }, Promise.resolve());

  await deferredTriggerDdl.reduce<Promise<void>>(async (prev, triggerDdl) => {
    await prev;
    await writeToStream(stream, triggerDdl, getStreamError);
  }, Promise.resolve());

  await writeToStream(stream, "COMMIT;\n", getStreamError);
  await finishDumpStream(stream, getStreamError);
}

async function handleDump(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input;
  try {
    // [INVARIANT] Gate Code Mode container/quote/snake_case/blank-canonical
    // heuristics behind context.isCodeMode === true so direct MCP calls
    // validate literally.
    input = isCodeMode
      ? SqlDumpCodeModeValidationSchema.parse(params)
      : SqlDumpValidationSchema.parse(params);
    assertWriteAllowedInContext("sqlite_dump", context.readonly);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  if (!adapter.isNativeBackend()) {
    return {
      ...dumpValidationError("SQL Dump is not available in WASM mode (no file system access).", input.outputPath),
      success: false,
      wasmLimitation: true,
    };
  }

  let targetResult: Awaited<ReturnType<typeof validateDumpTarget>>;
  try {
    targetResult = await validateDumpTarget(adapter, input.outputPath, input.schema);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), path: input.outputPath };
  }
  if (!targetResult.ok) return targetResult.errorResponse;

  const progress = buildProgressContext(context);
  const start = Date.now();
  await sendProgress(progress, 1, 4, "Preparing dump file...");

  let openedForWrite = false;
  const stream = fs.createWriteStream(targetResult.resolvedPath, {
    flags: "wx",
    encoding: "utf8",
    mode: 0o600,
  });
  stream.once("open", () => {
    openedForWrite = true;
  });
  let streamError: Error | null = null;
  stream.on("error", (err) => {
    streamError = err;
  });
  const getStreamError = (): Error | null => streamError;

  try {
    await writeFullDumpToStream(adapter, stream, getStreamError, targetResult.targetSchema, progress);
  } catch (err) {
    await cleanupFailedDump(stream, targetResult.resolvedPath, openedForWrite);
    if (getErrnoCode(err) === "EEXIST") {
      return dumpValidationError(
        "Output file already exists",
        input.outputPath,
        "FILE_ALREADY_EXISTS",
        "The specified output file already exists. Specify a different file path or remove the existing file.",
      );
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
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleDump(adapter, params, context),
  };
}
