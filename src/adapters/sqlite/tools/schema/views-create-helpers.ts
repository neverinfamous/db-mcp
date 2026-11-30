/**
 * Create View Validation & Replacement Helpers
 *
 * Extracted from views.ts to keep files under 500 lines and functions
 * concise with shallow nesting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  extractMainStatementAfterWith,
  hasBalancedParentheses,
  validateQuery,
} from "../../../query-validation.js";
import {
  isSpatialiteSystemView,
  validateTargetIdentifier,
} from "./system-filters.js";
import { getMasterTableForSchema } from "./views-list-drop.js";
import {
  backupAndDropExistingView,
  checkViewResolves,
  findStaleViewTriggerReference,
  stripSqlComments,
  type TriggerBackup,
} from "./view-definition.js";

export interface CreateViewInputShape {
  viewName: string;
  selectQuery: string;
  schema?: string | undefined;
  temporary: boolean;
  replace: boolean;
  ifNotExists: boolean;
}

export function validateCreateViewInputsAndSelect(
  input: CreateViewInputShape,
  effectiveViewInput: string,
): void {
  if (effectiveViewInput !== input.viewName) {
    try {
      validateTargetIdentifier(effectiveViewInput, "View");
    } catch (err: unknown) {
      const truncatedName =
        effectiveViewInput.substring(0, 50) +
        (effectiveViewInput.length > 50 ? "..." : "");
      throw new ValidationError(
        `Invalid view name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else if (input.schema !== undefined) {
    try {
      validateTargetIdentifier(input.schema, "Schema");
    } catch (err: unknown) {
      const truncatedSchema =
        input.schema.substring(0, 50) + (input.schema.length > 50 ? "..." : "");
      throw new ValidationError(
        `Invalid schema name '${truncatedSchema}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (input.selectQuery.includes("\0")) {
    throw new ValidationError(
      "View definition cannot contain null bytes",
      "VALIDATION_ERROR",
    );
  }

  const cleanedQuery = stripSqlComments(input.selectQuery);
  if (!hasBalancedParentheses(cleanedQuery)) {
    throw new ValidationError(
      "Unbalanced parentheses or quotes in view definition",
      "VALIDATION_ERROR",
    );
  }
  const effectiveStmt = /^WITH\b/i.test(cleanedQuery)
    ? extractMainStatementAfterWith(cleanedQuery)
    : cleanedQuery;
  const isValid =
    effectiveStmt !== null &&
    /^(?:SELECT(?:\s+\S|\s*[*('"[`])|VALUES\s*\()/i.test(effectiveStmt);
  if (!isValid) {
    throw new ValidationError(
      "View definition must be a SELECT, WITH, or VALUES query",
      "VALIDATION_ERROR",
    );
  }
  if (input.replace && input.ifNotExists) {
    throw new ValidationError(
      "Cannot use both 'replace' and 'ifNotExists' flags together",
      "VALIDATION_ERROR",
    );
  }
}

function assertViewNameNotSystem(
  actualViewName: string,
  rawUnquotedView: string,
  effectiveViewInput: string,
): void {
  const unquotedRawTable = unquoteIdentifier(
    parseTableReference(rawUnquotedView).table.trim(),
  ).trim();
  if (
    isSpatialiteSystemView(actualViewName) ||
    isSpatialiteSystemView(rawUnquotedView) ||
    isSpatialiteSystemView(unquotedRawTable) ||
    actualViewName.toLowerCase().startsWith("sqlite_") ||
    rawUnquotedView.toLowerCase().startsWith("sqlite_") ||
    unquotedRawTable.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(
      `Cannot create or replace system view '${effectiveViewInput}'`,
      "SYSTEM_VIEW_PROTECTED",
    );
  }
}

export function resolveCreateViewTargetScope(
  input: CreateViewInputShape,
  effectiveViewInput: string,
  rawUnquotedView: string,
  normalizedExplicitSchema: string | undefined,
  parsed: { schema?: string; table: string },
  initialViewName: string,
  dbNamesLower: string[],
): {
  schemaPrefix: string | null;
  actualViewName: string;
  viewName: string;
  targetDb: string;
  targetMaster: string;
} {
  let schemaPrefix = parsed.schema ?? null;
  let actualViewName = parsed.table;
  let viewName = initialViewName;

  if (
    normalizedExplicitSchema !== undefined &&
    !dbNamesLower.includes(normalizedExplicitSchema.toLowerCase())
  ) {
    throw new ResourceNotFoundError(
      `unknown database "${normalizedExplicitSchema}"`,
      "DATABASE_NOT_FOUND",
      {
        resourceType: "database",
        resourceName: normalizedExplicitSchema,
        suggestion: "Database alias not found. Check if the database was attached.",
      },
    );
  }

  if (
    input.temporary &&
    schemaPrefix &&
    schemaPrefix.toLowerCase() !== "temp"
  ) {
    if (
      normalizedExplicitSchema !== undefined ||
      dbNamesLower.includes(schemaPrefix.toLowerCase())
    ) {
      throw new ValidationError(
        "Temporary views cannot have a schema prefix other than 'temp'",
        "VALIDATION_ERROR",
      );
    }
    schemaPrefix = null;
    actualViewName = rawUnquotedView;
    viewName = quoteSingleIdentifier(rawUnquotedView);
  }

  if (schemaPrefix && !dbNamesLower.includes(schemaPrefix.toLowerCase())) {
    throw new ResourceNotFoundError(
      `unknown database "${schemaPrefix}"`,
      "DATABASE_NOT_FOUND",
      {
        resourceType: "database",
        resourceName: schemaPrefix,
        suggestion: "Database alias not found. Check if the database was attached.",
      },
    );
  }

  assertViewNameNotSystem(actualViewName, rawUnquotedView, effectiveViewInput);

  const targetDb = schemaPrefix ?? (input.temporary ? "temp" : "main");
  return {
    schemaPrefix,
    actualViewName,
    viewName,
    targetDb,
    targetMaster: getMasterTableForSchema(targetDb),
  };
}

export async function checkCreateViewExistence(
  adapter: SqliteAdapter,
  targetDb: string,
  targetMaster: string,
  parsedHasSchema: boolean,
  initialActualViewName: string,
  rawUnquotedView: string,
  initialViewName: string,
  replace: boolean,
  ifNotExists: boolean,
): Promise<{
  actualViewName: string;
  viewName: string;
  viewExisted: boolean;
}> {
  let actualViewName = initialActualViewName;
  let viewName = initialViewName;
  let viewExisted = false;

  try {
    let existsRes = await adapter.executeQuery(
      `SELECT type FROM ${targetMaster} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
      [actualViewName],
    );
    if (
      (existsRes.rows?.length ?? 0) === 0 &&
      parsedHasSchema &&
      actualViewName !== rawUnquotedView &&
      (replace || ifNotExists)
    ) {
      const litRes = await adapter.executeQuery(
        `SELECT type FROM ${targetMaster} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
        [rawUnquotedView],
      );
      if ((litRes.rows?.length ?? 0) > 0) {
        existsRes = litRes;
        actualViewName = rawUnquotedView;
        viewName = `${quoteSingleIdentifier(targetDb)}.${quoteSingleIdentifier(rawUnquotedView)}`;
      }
    }
    const existingType = existsRes.rows?.[0]?.["type"];
    if (existingType === "table") {
      throw new ResourceNotFoundError(
        `table "${actualViewName}" already exists`,
        "TABLE_ALREADY_EXISTS",
        {
          suggestion:
            "Cannot create or replace a view because a table with that name already exists.",
          resourceType: "table",
          resourceName: actualViewName,
        },
      );
    }
    if (existingType === "view" && ifNotExists) {
      viewExisted = true;
    }
  } catch (err: unknown) {
    if (err instanceof ResourceNotFoundError) throw err;
  }

  return { actualViewName, viewName, viewExisted };
}

async function restoreTriggersSequentially(
  adapter: SqliteAdapter,
  triggers: readonly TriggerBackup[],
): Promise<void> {
  await triggers.reduce<Promise<void>>(async (prev, trigger) => {
    await prev;
    try {
      await adapter.executeQuery(trigger.sql);
    } catch {
      // Ignore individual trigger restoration errors in case schema changed incompatibly
    }
  }, Promise.resolve());
}

let viewReplaceSavepointCounter = 0;

async function rollbackViewReplacement(
  adapter: SqliteAdapter,
  hasSavepoint: boolean,
  savepointName: string,
  didDrop: boolean,
  originalSql: string | null,
  originalTriggers: TriggerBackup[],
): Promise<void> {
  if (hasSavepoint) {
    await adapter
      .executeQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`)
      .catch(() => undefined);
    await adapter
      .executeQuery(`RELEASE SAVEPOINT ${savepointName}`)
      .catch(() => undefined);
    return;
  }
  if (didDrop && originalSql) {
    try {
      await adapter.executeQuery(originalSql);
      await restoreTriggersSequentially(adapter, originalTriggers);
    } catch {
      // Ignore rollback errors, we want to throw the original error
    }
  }
}

export async function executeCreateOrReplaceView(
  adapter: SqliteAdapter,
  sql: string,
  targetDb: string,
  targetMaster: string,
  actualViewName: string,
  qualifiedTarget: string,
  replace: boolean,
  viewExisted: boolean,
): Promise<void> {
  validateQuery(sql, false);

  let originalSql: string | null = null;
  let originalTriggers: TriggerBackup[] = [];
  let didDrop = false;
  const savepointName = `view_replace_${String(Date.now())}_${String(++viewReplaceSavepointCounter)}`;
  let hasSavepoint = false;
  try {
    await adapter.executeQuery(`SAVEPOINT ${savepointName}`);
    hasSavepoint = true;
  } catch {
    // Fall back to explicit view/trigger restore when savepoints are unavailable
  }

  try {
    if (replace) {
      const backup = await backupAndDropExistingView(
        adapter,
        targetDb,
        targetMaster,
        actualViewName,
        qualifiedTarget,
      );
      originalSql = backup.originalSql;
      originalTriggers = backup.originalTriggers;
      didDrop = backup.didDrop;
    }

    await adapter.executeQuery(sql);

    if (!viewExisted) {
      const resolveError = await checkViewResolves(adapter, qualifiedTarget);
      if (resolveError !== null) {
        await adapter.executeQuery(`DROP VIEW IF EXISTS ${qualifiedTarget}`);
        throw resolveError;
      }
    }

    if (didDrop && originalTriggers.length > 0) {
      const staleError = await findStaleViewTriggerReference(
        adapter,
        targetDb,
        actualViewName,
        originalTriggers,
      );
      if (staleError !== null) {
        await adapter.executeQuery(`DROP VIEW IF EXISTS ${qualifiedTarget}`);
        throw staleError;
      }
      await restoreTriggersSequentially(adapter, originalTriggers);
    }

    if (hasSavepoint) {
      await adapter.executeQuery(`RELEASE SAVEPOINT ${savepointName}`);
    }
  } catch (error: unknown) {
    await rollbackViewReplacement(
      adapter,
      hasSavepoint,
      savepointName,
      didDrop,
      originalSql,
      originalTriggers,
    );
    throw error;
  }
}
