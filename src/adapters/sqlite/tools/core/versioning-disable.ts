import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  DbMcpError,
  ValidationError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import { logger } from "../../../../utils/logger/index.js";
import { assertWriteAllowedInContext } from "../../../../codemode/readonly-context.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import type { z } from "zod";
import {
  DisableVersioningCodeModeValidationSchema,
  DisableVersioningSchema,
  DisableVersioningValidationSchema,
  DisableVersioningOutputSchema,
  type DisableVersioningDirectPostPreprocessSchema,
} from "../../schemas/core.js";
import { preprocessVersioningParams } from "./versioning-helpers.js";

function disableError(error: unknown): Record<string, unknown> {
  return { ...formatHandlerError(error), sql: "" };
}

async function checkTableEligibleForDisable(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  inputTable: string,
): Promise<Record<string, unknown> | null> {
  if (/^sqlite_/i.test(table) || isSpatialiteSystemTable(table)) {
    return disableError(
      new ConfigurationError(
        `Cannot disable versioning on a system table ('${inputTable}'). Versioning is only supported on standard tables.`,
      ),
    );
  }
  const tableCheck = await adapter.executeReadQuery(
    "SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1",
    [table, schema],
  );
  const tableType = tableCheck.rows?.[0]?.["type"];
  if (
    tableType === "view" ||
    tableType === "virtual" ||
    tableType === "shadow"
  ) {
    return disableError(
      new ConfigurationError(
        `Cannot disable versioning on a ${tableType} ('${inputTable}'). Versioning is only supported on standard tables.`,
      ),
    );
  }
  return null;
}

async function inspectDisableVersionColumn(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  inputTable: string,
  ifExists: boolean,
): Promise<
  | {
      ok: true;
      hasVersionColumn: boolean;
      dropVersionColRef: string;
    }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  const pragmaCheck = await adapter.executeReadQuery(
    "SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1",
    [table, schema],
  );
  const versionCol = (pragmaCheck.rows ?? []).find(
    (col: Record<string, unknown>) =>
      String(col["name"]).toLowerCase() === "_version",
  );
  const hasVersionColumn = versionCol !== undefined;

  if (versionCol !== undefined) {
    const hiddenFlag = Number(versionCol["hidden"]);
    if (hiddenFlag === 2 || hiddenFlag === 3) {
      return {
        ok: false,
        errorResponse: disableError(
          new ConfigurationError(
            `Table '${inputTable}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
          ),
        ),
      };
    }
    if (Number(versionCol["pk"]) > 0) {
      return {
        ok: false,
        errorResponse: disableError(
          new ConfigurationError(
            `Table '${inputTable}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
          ),
        ),
      };
    }
  }

  if (!hasVersionColumn && !ifExists) {
    return {
      ok: false,
      errorResponse: disableError(
        new ConfigurationError(
          `Table '${inputTable}' does not appear to have versioning enabled (missing _version column).`,
        ),
      ),
    };
  }

  const rawVersionColName =
    versionCol !== undefined ? String(versionCol["name"]) : "_version";
  const dropVersionColRef =
    rawVersionColName === "_version"
      ? "_version"
      : quoteSingleIdentifier(rawVersionColName);
  return { ok: true, hasVersionColumn, dropVersionColRef };
}

async function inspectVersionTriggersForDrop(
  adapter: SqliteAdapter,
  safeSchema: string,
  table: string,
): Promise<{
  rawTriggerName: string;
  triggerNamesToDrop: string[];
  savedTriggerSqls: string[];
}> {
  let rawTriggerName = `_mcp_version_${table.replace(/\./g, "_")}`;
  const savedTriggerSqls: string[] = [];
  const triggerNamesToDrop: string[] = [];
  const tableTrigCheck = await adapter.executeReadQuery(
    `SELECT name, sql FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(tbl_name) = LOWER(?) AND LOWER(name) LIKE '_mcp_version_%'`,
    [table],
  );
  const tableTrigRows = tableTrigCheck.rows ?? [];

  if (tableTrigRows.length > 0) {
    for (const row of tableTrigRows) {
      if (typeof row["name"] === "string") {
        triggerNamesToDrop.push(row["name"]);
      }
      if (typeof row["sql"] === "string" && row["sql"] !== "") {
        savedTriggerSqls.push(row["sql"]);
      }
    }
    if (triggerNamesToDrop[0] !== undefined) {
      rawTriggerName = triggerNamesToDrop[0];
    }
    return { rawTriggerName, triggerNamesToDrop, savedTriggerSqls };
  }

  const nameTrigCheck = await adapter.executeReadQuery(
    `SELECT tbl_name FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(name) = LOWER(?) LIMIT 1`,
    [rawTriggerName],
  );
  const nameTrigOwner = nameTrigCheck.rows?.[0]?.["tbl_name"];
  if (
    typeof nameTrigOwner !== "string" ||
    nameTrigOwner.toLowerCase() === table.toLowerCase()
  ) {
    triggerNamesToDrop.push(rawTriggerName);
  }
  return { rawTriggerName, triggerNamesToDrop, savedTriggerSqls };
}

function mapAndThrowDropColumnError(dropError: unknown): never {
  if (
    dropError instanceof DbMcpError &&
    dropError.code === "COLUMN_NOT_FOUND" &&
    dropError.cause instanceof Error &&
    /error in (?:index|trigger|view|table)\b/i.test(dropError.cause.message)
  ) {
    throw new ValidationError(
      `Write query failed: ${dropError.cause.message}`,
      "DROP_COLUMN_FAILED",
      {
        suggestion:
          "Cannot drop a column that is referenced by an index, CHECK constraint, foreign key, view, or trigger. Drop those dependent objects first.",
        details: dropError.details,
        cause: dropError.cause,
      },
    );
  }
  throw dropError;
}

async function restoreTriggersAndRethrow(
  adapter: SqliteAdapter,
  safeSchema: string,
  savedTriggerSqls: string[],
  dropError: unknown,
): Promise<never> {
  await savedTriggerSqls.reduce<Promise<void>>(
    async (chain, savedTriggerSql) => {
      await chain;
      try {
        const qualifiedTriggerSql = savedTriggerSql.replace(
          /^(\s*CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?)/i,
          (prefix: string) =>
            savedTriggerSql.slice(prefix.length).startsWith(`${safeSchema}.`)
              ? prefix
              : `${prefix}${safeSchema}.`,
        );
        await adapter.executeWriteQuery(qualifiedTriggerSql);
      } catch (restoreErr: unknown) {
        logger.warning("Failed to restore OCC trigger after disable failure", {
          error:
            restoreErr instanceof Error
              ? restoreErr
              : new Error(String(restoreErr)),
        });
      }
    },
    Promise.resolve(),
  );

  mapAndThrowDropColumnError(dropError);
}

let disableSavepointCounter = 0;

async function dropTriggersAndVersionColumn(
  adapter: SqliteAdapter,
  safeSchema: string,
  safeTable: string,
  triggerNamesToDrop: string[],
  savedTriggerSqls: string[],
  hasVersionColumn: boolean,
  dropVersionColRef: string,
): Promise<void> {
  const savepointName = `ver_disable_${String(Date.now())}_${String(++disableSavepointCounter)}`;
  let hasSavepoint = false;
  try {
    await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);
    hasSavepoint = true;
  } catch {
    // Fall back to explicit trigger restoration when savepoints are unavailable
  }

  try {
    await triggerNamesToDrop.reduce<Promise<void>>(async (chain, trig) => {
      await chain;
      const quotedTrig = quoteSingleIdentifier(trig);
      await adapter.executeWriteQuery(
        `DROP TRIGGER IF EXISTS ${safeSchema}.${quotedTrig};`,
      );
    }, Promise.resolve());

    if (hasVersionColumn) {
      await adapter.executeWriteQuery(
        `ALTER TABLE ${safeTable} DROP COLUMN ${dropVersionColRef};`,
      );
    }

    if (hasSavepoint) {
      await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
    }
  } catch (dropError: unknown) {
    if (hasSavepoint) {
      await adapter
        .executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`)
        .catch(() => undefined);
      await adapter
        .executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`)
        .catch(() => undefined);
      mapAndThrowDropColumnError(dropError);
    }
    await restoreTriggersAndRethrow(
      adapter,
      safeSchema,
      savedTriggerSqls,
      dropError,
    );
  }
}

async function executeDisableVersioning(
  adapter: SqliteAdapter,
  input: z.infer<typeof DisableVersioningDirectPostPreprocessSchema>,
  isCodeMode: boolean,
): Promise<unknown> {
  const { safeTable, schema, table } = await resolveConvenienceTableTarget(
    adapter,
    input.table,
    isCodeMode,
  );
  const eligibleErr = await checkTableEligibleForDisable(
    adapter,
    table,
    schema,
    input.table,
  );
  if (eligibleErr !== null) return eligibleErr;

  const colCheck = await inspectDisableVersionColumn(
    adapter,
    table,
    schema,
    input.table,
    input.ifExists,
  );
  if (!colCheck.ok) return colCheck.errorResponse;

  const safeSchema = quoteSingleIdentifier(schema);
  // Inspect existing triggers in the target schema to avoid dropping another table's trigger
  // (e.g. "dot.tbl" vs "dot_tbl") and to save trigger SQL for rollback if DROP COLUMN fails.
  const { rawTriggerName, triggerNamesToDrop, savedTriggerSqls } =
    await inspectVersionTriggersForDrop(adapter, safeSchema, table);

  const triggerName = quoteSingleIdentifier(rawTriggerName);
  const isSchemaQualified =
    safeTable === `${safeSchema}.${quoteSingleIdentifier(table)}`;
  const safeTriggerName = isSchemaQualified
    ? `${safeSchema}.${triggerName}`
    : triggerName;

  await dropTriggersAndVersionColumn(
    adapter,
    safeSchema,
    safeTable,
    triggerNamesToDrop,
    savedTriggerSqls,
    colCheck.hasVersionColumn,
    colCheck.dropVersionColRef,
  );
  adapter.clearSchemaCache();

  const sql = colCheck.hasVersionColumn
    ? `DROP TRIGGER IF EXISTS ${safeTriggerName};\nALTER TABLE ${safeTable} DROP COLUMN ${colCheck.dropVersionColRef};`
    : `DROP TRIGGER IF EXISTS ${safeTriggerName};`;

  return {
    success: true,
    message: colCheck.hasVersionColumn
      ? `Versioning disabled on '${input.table}'. Dropped _version column and trigger.`
      : `Versioning already disabled on '${input.table}', trigger dropped if existed.`,
    sql,
  };
}

async function handleDisableVersioning(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: z.infer<typeof DisableVersioningDirectPostPreprocessSchema>;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema/scalar-boolean heuristics
    // behind context.isCodeMode === true so Direct MCP validates literal inputs deterministically.
    const candidateParams = isCodeMode
      ? await preprocessVersioningParams(adapter, params, true, true)
      : params;
    input = isCodeMode
      ? DisableVersioningCodeModeValidationSchema.parse(candidateParams)
      : DisableVersioningValidationSchema.parse(candidateParams);
    assertWriteAllowedInContext("sqlite_disable_versioning", context.readonly);
  } catch (error: unknown) {
    return disableError(error);
  }

  try {
    const validationError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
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

    return await executeDisableVersioning(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return disableError(error);
  }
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
    handler: (params: unknown, context: RequestContext) =>
      handleDisableVersioning(adapter, params, context),
  };
}
