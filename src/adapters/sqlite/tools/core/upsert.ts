import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import { logger } from "../../../../utils/logger/index.js";
import { redactString } from "../../../../utils/redaction.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";

import {
  UpsertSchema,
  WriteQueryOutputSchema,
} from "../../schemas/core.js";
import {
  checkUpsertVersionCorruption,
  inspectUpsertVersionColumn,
} from "./convenience-schemas.js";

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  normalizeBindValue as normalizeValue,
  quoteWriteColumn,
  formatReturningColumn,
  validateReturningColumns,
} from "./bind-values.js";
import {
  parseAndResolveUpsertContext,
  type UpsertNormalizedInput,
  type UpsertResolvedContext,
} from "./upsert-helpers.js";

let upsertSavepointCounter = 0;

function upsertError(error: unknown): Record<string, unknown> {
  return { ...formatHandlerError(error), rowsAffected: 0 };
}

async function rollbackUpsertSavepoint(
  adapter: SqliteAdapter,
  savepointName: string,
  ignoreErrors = false,
): Promise<void> {
  if (savepointName === "") return;
  try {
    await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
    await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
  } catch (err) {
    if (!ignoreErrors) throw err;
    const msg = redactString(err instanceof Error ? err.message : String(err));
    logger.warning(`Failed to rollback upsert savepoint ${savepointName}: ${msg}`, {
      module: "TOOLS",
    });
  }
}

function validateAndBuildConflictClause(
  ctx: UpsertResolvedContext,
  safeVersionCol: string,
): string {
  const {
    input,
    table,
    schema,
    existingCols,
    columnsLowerMap,
    safeColumnByLower,
    explicitUpdateCols,
    conflictColsSafe,
    colsToUpdateLower,
  } = ctx;

  if (input.conflictColumns.length === 0) {
    if (input.expectedVersion !== undefined) {
      throw new ValidationError(
        "expectedVersion requires explicit conflictColumns for OCC",
      );
    }
    if (explicitUpdateCols !== undefined) {
      throw new ValidationError(
        "updateColumns cannot be used without conflictColumns (REPLACE does not support partial updates)",
      );
    }
    return "";
  }

  const conflictCols = conflictColsSafe.join(", ");
  if (explicitUpdateCols !== undefined) {
    const missingCols = explicitUpdateCols.filter((c) => {
      const lower = unquoteIdentifier(
        quoteWriteColumn(c, table, schema, existingCols),
      ).toLowerCase();
      return !columnsLowerMap.has(lower);
    });
    if (missingCols.length > 0) {
      throw new ValidationError(
        `updateColumns contains columns not present in data: ${missingCols.join(", ")}`,
      );
    }
  }

  if (colsToUpdateLower.length === 0) {
    if (input.expectedVersion !== undefined) {
      throw new ValidationError(
        "expectedVersion requires colsToUpdate (cannot use with DO NOTHING)",
      );
    }
    return ` ON CONFLICT (${conflictCols}) DO NOTHING`;
  }

  let updateSets = colsToUpdateLower
    .map((lower: string) => {
      const safeCol =
        safeColumnByLower.get(lower) ??
        quoteWriteColumn(lower, table, schema, existingCols);
      return `${safeCol} = EXCLUDED.${safeCol}`;
    })
    .join(", ");

  if (input.expectedVersion !== undefined) {
    updateSets += `, ${safeVersionCol} = ${safeVersionCol} + 1`;
  }

  let updateClause = ` ON CONFLICT (${conflictCols}) DO UPDATE SET ${updateSets}`;
  if (input.expectedVersion !== undefined) {
    // OCC Guard: expectedVersion === 0 expects a new row insert (never update existing row).
    updateClause +=
      input.expectedVersion === 0
        ? ` WHERE 0`
        : ` WHERE ${safeVersionCol} = ${input.expectedVersion} AND typeof(${safeVersionCol}) = 'integer'`;
  }
  return updateClause;
}

function appendUpsertReturningClause(
  sql: string,
  ctx: UpsertResolvedContext,
  safeVersionCol: string,
  savepointName: string,
): {
  sql: string;
  isEmptyReturning: boolean;
  stripVersionFromReturning: boolean;
} {
  const { input, table, schema, existingCols } = ctx;
  const isEmptyReturning =
    Array.isArray(input.returning) && input.returning.length === 0;
  const needsOccVersion =
    input.expectedVersion !== undefined && savepointName !== "";

  if (input.returning === undefined || input.returning === false) {
    return {
      sql: needsOccVersion ? `${sql} RETURNING ${safeVersionCol}` : sql,
      isEmptyReturning,
      stripVersionFromReturning: false,
    };
  }
  if (input.returning === true) {
    return {
      sql: `${sql} RETURNING *`,
      isEmptyReturning,
      stripVersionFromReturning: false,
    };
  }
  if (Array.isArray(input.returning) && input.returning.length > 0) {
    const safeReturning = input.returning.map((c) =>
      formatReturningColumn(c, table, schema, existingCols),
    );
    const hasExplicitVersion = input.returning.some(
      (c) =>
        c.trim() === "*" ||
        formatReturningColumn(c, table, schema, existingCols) === "*" ||
        unquoteIdentifier(
          quoteWriteColumn(c, table, schema, existingCols),
        ).toLowerCase() === "_version",
    );
    let stripVersionFromReturning = false;
    if (needsOccVersion && !hasExplicitVersion) {
      safeReturning.push(safeVersionCol);
      stripVersionFromReturning = true;
    }
    return {
      sql: `${sql} RETURNING ${safeReturning.join(", ")}`,
      isEmptyReturning,
      stripVersionFromReturning,
    };
  }
  return {
    sql: needsOccVersion ? `${sql} RETURNING ${safeVersionCol}` : sql,
    isEmptyReturning,
    stripVersionFromReturning: false,
  };
}

async function verifyUpsertOccOutcome(
  adapter: SqliteAdapter,
  ctx: UpsertResolvedContext,
  safeVersionCol: string,
  savepointName: string,
  result: { rowsAffected?: number; rows?: Record<string, unknown>[] },
): Promise<Record<string, unknown> | null> {
  const { input, safeTable, conflictColsLower, columnsLowerMap, safeColumnByLower } =
    ctx;
  if (input.expectedVersion === undefined) return null;

  const corruptionError = await checkUpsertVersionCorruption(
    adapter,
    input.table,
    safeTable,
    safeVersionCol,
    conflictColsLower,
    columnsLowerMap,
    safeColumnByLower,
    input.data,
    result.rowsAffected === 0 ? undefined : result.rows?.[0],
  );
  if (corruptionError) {
    await rollbackUpsertSavepoint(adapter, savepointName);
    return upsertError(corruptionError);
  }

  let conflict = result.rowsAffected === 0;
  const firstRow = result.rows?.[0];
  if (!conflict && savepointName !== "" && firstRow !== undefined) {
    const vKey = Object.keys(firstRow).find((k) => k.toLowerCase() === "_version");
    const returnedVersion = vKey !== undefined ? Number(firstRow[vKey]) : NaN;
    const expectedNext = input.expectedVersion === 0 ? 1 : input.expectedVersion + 1;
    if (returnedVersion !== expectedNext) {
      conflict = true;
    }
  }

  if (!conflict) return null;

  await rollbackUpsertSavepoint(adapter, savepointName);
  return upsertError(
    new ConflictError(
      `Version conflict during upsert: expected version ${input.expectedVersion}. Re-read the row and retry.`,
      "CONFLICT_ERROR",
      {
        conflictType: "version_mismatch",
        suggestion:
          "Re-read the row to get the current version, then retry the update.",
      },
    ),
  );
}

function buildUpsertSuccessResponse(
  input: UpsertNormalizedInput,
  result: {
    rowsAffected?: number;
    rows?: Record<string, unknown>[];
    executionTimeMs?: number;
  },
  isEmptyReturning: boolean,
  stripVersionFromReturning: boolean,
): Record<string, unknown> {
  const response: {
    success: boolean;
    rowsAffected?: number | undefined;
    rows?: Record<string, unknown>[] | undefined;
    executionTimeMs?: number | undefined;
  } = {
    success: true,
    rowsAffected: result.rowsAffected,
    executionTimeMs: result.executionTimeMs,
  };

  if (input.returning === undefined || input.returning === false) {
    return response;
  }
  if (isEmptyReturning) {
    response.rows = [];
    return response;
  }
  if (!stripVersionFromReturning) {
    response.rows = result.rows ?? [];
    return response;
  }

  response.rows = (result.rows ?? []).map((row) => {
    const filtered: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (k.toLowerCase() !== "_version") {
        setSafeOwnProp(filtered, k, v);
      }
    }
    return filtered;
  });
  return response;
}

async function openUpsertSavepoint(
  adapter: SqliteAdapter,
  expectedVersion: number | undefined,
): Promise<string> {
  if (expectedVersion === undefined) return "";
  const savepointName = `upsert_occ_${Date.now()}_${++upsertSavepointCounter}`;
  await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);
  return savepointName;
}

async function handleUpsert(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  const resolved = await parseAndResolveUpsertContext(adapter, params, isCodeMode);
  if (!resolved.ok) return resolved.errorResponse;

  const ctx = resolved.ctx;
  const { input, safeTable, schema, table, safeColumns, isDoNothing } = ctx;

  const versionInfo = await inspectUpsertVersionColumn(
    adapter,
    input.table,
    table,
    schema,
    isDoNothing,
    input.expectedVersion,
  );
  if (versionInfo.error) return versionInfo.error;
  const { safeVersionCol, missingDefault: versionColMissingDefault } = versionInfo;

  let values: unknown[];
  try {
    values = Object.values(input.data).map(normalizeValue);
  } catch (error: unknown) {
    return upsertError(error);
  }

  const insertSafeColumns = [...safeColumns];
  if (versionColMissingDefault && input.expectedVersion !== undefined) {
    insertSafeColumns.push(safeVersionCol);
    values.push(1);
  }
  const placeholders = insertSafeColumns.map(() => "?").join(", ");

  let savepointName = "";
  try {
    savepointName = await openUpsertSavepoint(adapter, input.expectedVersion);
    let baseSql = `INSERT INTO ${safeTable} (${insertSafeColumns.join(", ")}) VALUES (${placeholders})`;
    try {
      const conflictClause = validateAndBuildConflictClause(ctx, safeVersionCol);
      baseSql =
        input.conflictColumns.length === 0
          ? `INSERT OR REPLACE INTO ${safeTable} (${insertSafeColumns.join(", ")}) VALUES (${placeholders})`
          : `${baseSql}${conflictClause}`;
    } catch (validationErr: unknown) {
      await rollbackUpsertSavepoint(adapter, savepointName);
      return upsertError(validationErr);
    }

    await validateReturningColumns(
      adapter,
      input.table,
      { safeTable, schema, table },
      input.returning,
      ctx.existingCols,
      isCodeMode,
    );

    const { sql, isEmptyReturning, stripVersionFromReturning } =
      appendUpsertReturningClause(baseSql, ctx, safeVersionCol, savepointName);

    const result = await adapter.executeWriteQuery(sql, values);
    const occErr = await verifyUpsertOccOutcome(
      adapter,
      ctx,
      safeVersionCol,
      savepointName,
      result,
    );
    if (occErr !== null) return occErr;

    if (savepointName !== "") {
      await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
    }

    return buildUpsertSuccessResponse(
      input,
      result,
      isEmptyReturning,
      stripVersionFromReturning,
    );
  } catch (error: unknown) {
    await rollbackUpsertSavepoint(adapter, savepointName, true);
    return upsertError(error);
  }
}

/**
 * Execute an upsert (INSERT ... ON CONFLICT DO UPDATE)
 */
export function createUpsertTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_upsert",
    description:
      "Insert a row or update it if it already exists (INSERT ON CONFLICT DO UPDATE / INSERT OR REPLACE).",
    group: "core",
    inputSchema: UpsertSchema,
    outputSchema: WriteQueryOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Upsert Data"),
    handler: (params: unknown, context: RequestContext) =>
      handleUpsert(adapter, params, context),
  };
}
