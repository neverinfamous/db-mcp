import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import type { z } from "zod";
import {
  EnableVersioningCodeModeValidationSchema,
  EnableVersioningSchema,
  EnableVersioningValidationSchema,
  EnableVersioningOutputSchema,
  type EnableVersioningDirectPostPreprocessSchema,
} from "../../schemas/core.js";
import { preprocessVersioningParams } from "./versioning-helpers.js";

function enableError(error: unknown): Record<string, unknown> {
  return { ...formatHandlerError(error), sql: "" };
}

async function checkTableEligibleForEnable(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  inputTable: string,
): Promise<
  | { ok: true; isWithoutRowid: boolean }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  if (/^sqlite_/i.test(table) || isSpatialiteSystemTable(table)) {
    return {
      ok: false,
      errorResponse: enableError(
        new ConfigurationError(
          `Cannot enable versioning on a system table ('${inputTable}'). Versioning is only supported on standard tables.`,
        ),
      ),
    };
  }
  const tableCheck = await adapter.executeReadQuery(
    "SELECT type, wr FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1",
    [table, schema],
  );
  const firstRow = tableCheck.rows?.[0];
  const tableType = firstRow?.["type"];
  if (
    tableType === "view" ||
    tableType === "virtual" ||
    tableType === "shadow"
  ) {
    return {
      ok: false,
      errorResponse: enableError(
        new ConfigurationError(
          `Cannot enable versioning on a ${tableType} ('${inputTable}'). Versioning is only supported on standard tables.`,
        ),
      ),
    };
  }
  return { ok: true, isWithoutRowid: Number(firstRow?.["wr"]) === 1 };
}

async function resolveVersionTriggerNames(
  adapter: SqliteAdapter,
  safeSchema: string,
  safeTable: string,
  table: string,
): Promise<{ dbTriggerName: string; safeTriggerName: string }> {
  let rawTriggerName = `_mcp_version_${table.replace(/\./g, "_")}`;

  // Prevent dotted vs underscored table trigger collision (e.g. "dot.tbl" vs "dot_tbl")
  // regardless of which table had versioning enabled first.
  const ownTrigCheck = await adapter.executeReadQuery(
    `SELECT name FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(tbl_name) = LOWER(?) AND LOWER(name) LIKE '_mcp_version_%' LIMIT 1`,
    [table],
  );
  const ownTrigName = ownTrigCheck.rows?.[0]?.["name"];
  if (typeof ownTrigName === "string" && ownTrigName !== "") {
    rawTriggerName = ownTrigName;
  } else {
    const existingTrigCheck = await adapter.executeReadQuery(
      `SELECT tbl_name FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(name) = LOWER(?) LIMIT 1`,
      [rawTriggerName],
    );
    const existingTrigOwner = existingTrigCheck.rows?.[0]?.["tbl_name"];
    if (
      typeof existingTrigOwner === "string" &&
      existingTrigOwner.toLowerCase() !== table.toLowerCase()
    ) {
      rawTriggerName = table.includes(".")
        ? `_mcp_version_${table}`
        : `_mcp_version_${table}_tbl`;
    }
  }

  const triggerName = quoteSingleIdentifier(rawTriggerName);
  const isSchemaQualified =
    safeTable === `${safeSchema}.${quoteSingleIdentifier(table)}`;
  return {
    dbTriggerName: `${safeSchema}.${triggerName}`,
    safeTriggerName: isSchemaQualified ? `${safeSchema}.${triggerName}` : triggerName,
  };
}

async function validateExistingEnableVersionColumn(
  adapter: SqliteAdapter,
  versionCol: Record<string, unknown>,
  inputTable: string,
  safeTable: string,
): Promise<Record<string, unknown> | null> {
  const hiddenFlag = Number(versionCol["hidden"]);
  if (hiddenFlag === 2 || hiddenFlag === 3) {
    return enableError(
      new ConfigurationError(
        `Table '${inputTable}' already has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
      ),
    );
  }
  if (Number(versionCol["pk"]) > 0) {
    return enableError(
      new ConfigurationError(
        `Table '${inputTable}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
      ),
    );
  }
  const colType =
    typeof versionCol["type"] === "string"
      ? versionCol["type"].toUpperCase()
      : "";
  if (colType !== "" && !colType.includes("INT") && colType !== "NUMERIC") {
    return enableError(
      new ConfigurationError(
        `Table '${inputTable}' already has a '_version' column, but its type is '${colType}' instead of 'INTEGER'. OCC requires an integer version column.`,
      ),
    );
  }
  const corruptCheck = await adapter.executeReadQuery(
    `SELECT 1 FROM ${safeTable} WHERE _version IS NOT NULL AND (typeof(_version) != 'integer' OR _version > 9007199254740991 OR _version < -9007199254740991) LIMIT 1`,
  );
  if ((corruptCheck.rows?.length ?? 0) > 0) {
    return enableError(
      new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (expected integer number).`,
      ),
    );
  }
  return null;
}

function buildEnableTriggerWhereClause(
  pragmaRows: Record<string, unknown>[],
  isWithoutRowid: boolean,
  inputTable: string,
): { ok: true; whereClause: string } | { ok: false; errorResponse: Record<string, unknown> } {
  const pkRows = pragmaRows
    .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
    .sort(
      (a: Record<string, unknown>, b: Record<string, unknown>) =>
        Number(a["pk"]) - Number(b["pk"]),
    );

  if (pkRows.length > 0) {
    const whereClause = pkRows
      .map((colObj: Record<string, unknown>) => {
        const col = String(colObj["name"]);
        const safeCol = quoteSingleIdentifier(col);
        const isSingleIntPk =
          pkRows.length === 1 &&
          String(colObj["type"]).toUpperCase() === "INTEGER";
        const isGuaranteedNonNull =
          isWithoutRowid || isSingleIntPk || Number(colObj["notnull"]) > 0;
        return isGuaranteedNonNull
          ? `${safeCol} = NEW.${safeCol}`
          : `${safeCol} IS NEW.${safeCol}`;
      })
      .join(" AND ");
    return { ok: true, whereClause };
  }

  const existingColsLower = new Set(
    pragmaRows.map((col: Record<string, unknown>) =>
      String(col["name"]).toLowerCase(),
    ),
  );
  const rowidAlias = ["rowid", "_rowid_", "oid"].find(
    (alias) => !existingColsLower.has(alias),
  );
  if (!rowidAlias) {
    return {
      ok: false,
      errorResponse: enableError(
        new ConfigurationError(
          `Cannot enable versioning on table '${inputTable}' because it has no primary key and all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns.`,
        ),
      ),
    };
  }
  return { ok: true, whereClause: `${rowidAlias} = NEW.${rowidAlias}` };
}

async function executeVersioningDdlAtomic(
  adapter: SqliteAdapter,
  safeTable: string,
  hasVersionColumn: boolean,
  dbTriggerSql: string,
): Promise<void> {
  const savepointName = `enable_ver_${String(Date.now())}_${String(Math.floor(Math.random() * 10000))}`;
  let hasSavepoint = false;
  try {
    await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);
    hasSavepoint = true;
  } catch {
    // Best-effort if savepoints are unsupported
  }

  try {
    if (!hasVersionColumn) {
      await adapter.executeWriteQuery(
        `ALTER TABLE ${safeTable} ADD COLUMN _version INTEGER NOT NULL DEFAULT 1;`,
      );
    } else {
      await adapter.executeWriteQuery(
        `UPDATE ${safeTable} SET _version = 1 WHERE _version IS NULL;`,
      );
    }
    await adapter.executeWriteQuery(dbTriggerSql.trim());
    if (hasSavepoint) {
      await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
    }
  } catch (error: unknown) {
    if (hasSavepoint) {
      try {
        await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
        await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
      } catch {
        // Ignore savepoint cleanup error
      }
    }
    throw error;
  }
}

async function applyVersioningToTable(
  adapter: SqliteAdapter,
  inputTable: string,
  target: { safeTable: string; schema: string; table: string },
  isWithoutRowid: boolean,
): Promise<unknown> {
  const { safeTable, schema, table } = target;
  const safeUnqualifiedTable = quoteSingleIdentifier(table);
  const safeSchema = quoteSingleIdentifier(schema);
  const { dbTriggerName, safeTriggerName } = await resolveVersionTriggerNames(
    adapter,
    safeSchema,
    safeTable,
    table,
  );

  // Check if _version already exists (using pragma_table_xinfo to also detect generated columns)
  const pragmaCheck = await adapter.executeReadQuery(
    `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
    [table, schema],
  );
  const pragmaRows = pragmaCheck.rows ?? [];
  const versionCol = pragmaRows.find(
    (col: Record<string, unknown>) =>
      String(col["name"]).toLowerCase() === "_version",
  );
  const hasVersionColumn = versionCol !== undefined;

  if (versionCol !== undefined) {
    const colErr = await validateExistingEnableVersionColumn(
      adapter,
      versionCol,
      inputTable,
      safeTable,
    );
    if (colErr !== null) return colErr;
  }

  const whereRes = buildEnableTriggerWhereClause(
    pragmaRows,
    isWithoutRowid,
    inputTable,
  );
  if (!whereRes.ok) return whereRes.errorResponse;

  const triggerBody = `AFTER UPDATE ON ${safeUnqualifiedTable}\nFOR EACH ROW\nWHEN NEW._version = OLD._version\nBEGIN\n  UPDATE ${safeUnqualifiedTable} SET _version = OLD._version + 1 WHERE ${whereRes.whereClause};\nEND;`;
  const dbTriggerSql = `CREATE TRIGGER IF NOT EXISTS ${dbTriggerName}\n${triggerBody}`;
  const displayTriggerSql = `CREATE TRIGGER IF NOT EXISTS ${safeTriggerName}\n${triggerBody}`;

  await executeVersioningDdlAtomic(
    adapter,
    safeTable,
    hasVersionColumn,
    dbTriggerSql,
  );
  adapter.clearSchemaCache();

  const sql = !hasVersionColumn
    ? `ALTER TABLE ${safeTable} ADD COLUMN _version INTEGER NOT NULL DEFAULT 1;\n${displayTriggerSql.trim()}`
    : displayTriggerSql.trim();

  return {
    success: true,
    message: hasVersionColumn
      ? `Versioning already active on '${inputTable}', trigger ensured.`
      : `Versioning enabled on '${inputTable}'. Added _version column and trigger.`,
    sql,
    alreadyEnabled: hasVersionColumn,
  };
}

async function handleEnableVersioning(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: z.infer<typeof EnableVersioningDirectPostPreprocessSchema>;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema heuristics behind
    // context.isCodeMode === true so Direct MCP validates literal inputs deterministically.
    const candidateParams = isCodeMode
      ? await preprocessVersioningParams(adapter, params, false, true)
      : params;
    input = isCodeMode
      ? EnableVersioningCodeModeValidationSchema.parse(candidateParams)
      : EnableVersioningValidationSchema.parse(candidateParams);
  } catch (error: unknown) {
    return enableError(error);
  }

  let target: { safeTable: string; schema: string; table: string };
  try {
    const validationError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    if (validationError) return { ...validationError, sql: "" };

    target = await resolveConvenienceTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );

    const eligibility = await checkTableEligibleForEnable(
      adapter,
      target.table,
      target.schema,
      input.table,
    );
    if (!eligibility.ok) return eligibility.errorResponse;

    return await applyVersioningToTable(
      adapter,
      input.table,
      target,
      eligibility.isWithoutRowid,
    );
  } catch (error: unknown) {
    return enableError(error);
  }
}

/**
 * Enable Optimistic Concurrency Control on a table.
 */
export function createEnableVersioningTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_enable_versioning",
    description:
      "Enable optimistic concurrency control (OCC) on a table. Adds a _version column and an auto-increment trigger.",
    group: "core",
    inputSchema: EnableVersioningSchema,
    outputSchema: EnableVersioningOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Enable Versioning"),
    handler: (params: unknown, context: RequestContext) =>
      handleEnableVersioning(adapter, params, context),
  };
}
