/**
 * FTS5 Create Tool
 *
 * Creates standalone or external-content FTS5 virtual tables with optional sync triggers.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  type ErrorResponse,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { validateIdentifierReference } from "../column-validation.js";
import {
  FtsCreateCodeModeValidationSchema,
  FtsCreateOutputSchema,
  FtsCreateSchema,
  FtsCreateValidationSchema,
} from "../../schemas/fts.js";
import {
  isFts5Available,
  isFts5UnavailableError,
  createFts5UnavailableError,
} from "./fts-utils.js";
import { createSyncTriggers } from "./fts-create-helpers.js";
import {
  prepareFtsCreateConfig,
  type FtsCreateValidationInput,
  type PreparedFtsCreateConfig,
  type ValidatedFtsCreateInputs,
} from "./fts-create-validation.js";

function validateFtsCreateInputs(
  input: FtsCreateValidationInput,
): ValidatedFtsCreateInputs {
  const initialTargetTableName = input.tableName?.trim();
  if (!initialTargetTableName || initialTargetTableName.length === 0) {
    throw new ValidationError("Must provide either tableName or ftsTable");
  }
  validateIdentifierReference(initialTargetTableName);

  if (input.prefix !== undefined) {
    const trimmedPrefix = input.prefix.trim();
    if (
      trimmedPrefix.length === 0 ||
      !/^\d+(?:\s+\d+)*$/.test(trimmedPrefix) ||
      trimmedPrefix.split(/\s+/).some((tok) => {
        const n = Number(tok);
        return !Number.isInteger(n) || n < 1 || n > 999;
      })
    ) {
      throw new ValidationError(
        "Invalid prefix parameter: must be one or more positive integers between 1 and 999 (e.g. '2' or '2 3')",
      );
    }
  }

  const trimmedSourceTable = input.sourceTable?.trim();
  const trimmedContentTable = input.contentTable?.trim();
  if (trimmedSourceTable !== undefined) {
    validateIdentifierReference(trimmedSourceTable);
  }
  if (trimmedContentTable !== undefined) {
    validateIdentifierReference(trimmedContentTable);
  }
  if (
    trimmedSourceTable !== undefined &&
    trimmedContentTable !== undefined &&
    trimmedSourceTable.toLowerCase() !== trimmedContentTable.toLowerCase()
  ) {
    throw new ValidationError(
      `Invalid conflicting sourceTable ('${trimmedSourceTable}') and contentTable ('${trimmedContentTable}') parameters; specify only one matching source table.`,
    );
  }

  const initialContentTable = trimmedContentTable ?? trimmedSourceTable;
  const trimmedInputColumns = input.columns.map((c) => c.trim());

  if (
    initialContentTable?.toLowerCase() === initialTargetTableName.toLowerCase()
  ) {
    throw new ValidationError(
      "FTS table name cannot be the same as the source table or content table",
    );
  }

  return {
    initialTargetTableName,
    initialContentTable,
    trimmedInputColumns,
  };
}

function validateCleanFtsColumns(
  cleanColumns: string[],
  targetTableBaseName: string,
): void {
  const lowerColumns = cleanColumns.map((c) => c.toLowerCase());
  if (new Set(lowerColumns).size !== cleanColumns.length) {
    throw new ValidationError(
      "Duplicate column names are not allowed in 'columns'",
    );
  }

  const lowerTargetBase = targetTableBaseName.toLowerCase();
  for (const col of cleanColumns) {
    const lowerCol = col.toLowerCase();
    if (lowerCol === "rowid" || lowerCol === "rank") {
      throw new ValidationError(
        `Column name '${col}' is reserved by FTS5 and cannot be indexed directly.`,
      );
    }
    if (lowerCol === lowerTargetBase) {
      throw new ValidationError(
        `Column name '${col}' cannot be the same as the FTS5 table name '${targetTableBaseName}'.`,
      );
    }
  }
}

async function dropExistingFtsTargetAndTriggers(
  adapter: SqliteAdapter,
  config: PreparedFtsCreateConfig,
): Promise<void> {
  if (!config.targetExistsAsFts5) {
    return;
  }
  const dropSchemaStr = `${quoteSingleIdentifier(config.effectiveTSchema)}.`;
  const dropBaseName = config.targetTableBaseName;
  await adapter.executeQuery(
    `DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_ai`)}`,
  );
  await adapter.executeQuery(
    `DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_ad`)}`,
  );
  await adapter.executeQuery(
    `DROP TRIGGER IF EXISTS ${dropSchemaStr}${quoteSingleIdentifier(`${dropBaseName}_au`)}`,
  );
  await adapter.executeQuery(`DROP TABLE ${config.safeTargetTable}`);
}

let ftsCreateSavepointCounter = 0;

async function executeFtsCreate(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown> | ErrorResponse> {
  const input = (
    isCodeMode ? FtsCreateCodeModeValidationSchema : FtsCreateValidationSchema
  ).parse(params);

  if (!isFts5Available(adapter)) {
    return formatHandlerError(createFts5UnavailableError());
  }

  const validatedInputs = validateFtsCreateInputs(input);
  const config = await prepareFtsCreateConfig(
    adapter,
    input,
    validatedInputs,
    isCodeMode,
  );
  validateCleanFtsColumns(config.cleanColumns, config.targetTableBaseName);
  const savepointName = `fts_create_${String(Date.now())}_${String(++ftsCreateSavepointCounter)}`;
  await adapter.executeQuery(`SAVEPOINT ${savepointName}`);
  let triggersCreated: string[] = [];
  try {
    await dropExistingFtsTargetAndTriggers(adapter, config);

    const safeColumns = config.cleanColumns.map((c) => quoteSingleIdentifier(c));
    const columnList = safeColumns.join(", ");
    const sql = `CREATE VIRTUAL TABLE IF NOT EXISTS ${config.safeTargetTable} USING fts5(${columnList}, ${config.options})`;
    await adapter.executeQuery(sql);

    if (config.effectiveContentTable && config.resolvedContentTable) {
      // Create sync triggers for external content FTS tables
      if (input.createTriggers) {
        triggersCreated = await createSyncTriggers(
          adapter,
          config.targetTableName,
          config.resolvedContentTable,
          config.cleanColumns,
          config.tSchema,
          config.targetTableBaseName,
          config.safeContentTable,
          config.safeContentRowidExpr,
        );
      }

      // Populate the FTS index with existing data
      await adapter.executeQuery(
        `INSERT INTO ${config.safeTargetTable}(${quoteSingleIdentifier(config.targetTableBaseName)}) VALUES('rebuild')`,
      );
    }
    await adapter.executeQuery(`RELEASE SAVEPOINT ${savepointName}`);
  } catch (error: unknown) {
    await adapter
      .executeQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`)
      .catch(() => undefined);
    await adapter
      .executeQuery(`RELEASE SAVEPOINT ${savepointName}`)
      .catch(() => undefined);
    throw error;
  }

  const message = !config.effectiveContentTable
    ? `Standalone FTS5 table '${config.targetTableName}' created`
    : triggersCreated.length
      ? `FTS5 table '${config.targetTableName}' created with ${triggersCreated.length} sync triggers`
      : `FTS5 table '${config.targetTableName}' created`;

  return {
    success: true,
    message,
    tableName: config.targetTableName,
    triggersCreated: triggersCreated.length ? triggersCreated : undefined,
  };
}

/**
 * Create an FTS5 table
 */
export function createFtsCreateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fts_create",
    description: "Create an FTS5 full-text search virtual table.",
    group: "text",
    inputSchema: FtsCreateSchema,
    outputSchema: FtsCreateOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("FTS Create"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        return await executeFtsCreate(
          adapter,
          params,
          context.isCodeMode === true,
        );
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          return formatHandlerError(createFts5UnavailableError());
        }
        return formatHandlerError(error);
      }
    },
  };
}
