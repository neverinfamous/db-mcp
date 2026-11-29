import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { logger } from "../../../../utils/logger/index.js";
import { redactString } from "../../../../utils/redaction.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import { BATCH_INSERT_ALIAS_MAP, resolveSwappedTableSchemaPair } from "../../schemas/core/upsert-and-batch-preprocess.js";

import {
  BatchInsertSchema,
  BatchInsertCodeModeValidationSchema,
  BatchInsertValidationSchema,
  WriteQueryOutputSchema,
  type BatchInsertInput,
} from "../../schemas/core.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  getDatabaseSchemas,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";
import { assertNotShadowTableTarget } from "../table-validation.js";

import { parseTableReference, unquoteIdentifier } from "../../../../utils/identifiers.js";
import { normalizeBindValue as normalizeValue, getTableColumnMap, quoteWriteColumn, formatReturningColumn } from "./bind-values.js";
import { resolveConvenienceColumn } from "./convenience-columns.js";

let batchSavepointCounter = 0;

function batchError(error: unknown): Record<string, unknown> {
  return { ...formatHandlerError(error), rowsAffected: 0 };
}

function isProtectedBatchTable(name: string): boolean {
  return isSpatialiteSystemTable(name) || name.toLowerCase().startsWith("sqlite_");
}

function isEarlyProtectedBatchRef(tableInput: string): boolean {
  try {
    const parsedRef = parseTableReference(tableInput);
    const candidateTable =
      parsedRef.schema === ""
        ? unquoteIdentifier(tableInput)
        : unquoteIdentifier(parsedRef.table);
    const innerCandidate = unquoteIdentifier(
      parseTableReference(candidateTable).table,
    );
    return [candidateTable, innerCandidate].some(isProtectedBatchTable);
  } catch {
    return false;
  }
}

async function resolveAndValidateBatchTarget(
  adapter: SqliteAdapter,
  tableInput: string,
  isCodeMode: boolean,
): Promise<
  | { ok: true; target: { safeTable: string; schema: string; table: string } }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  const validationError = await validateConvenienceTableExists(
    adapter,
    tableInput,
    isCodeMode,
  );
  if (validationError && validationError.code !== "TABLE_NOT_FOUND") {
    return { ok: false, errorResponse: { ...validationError, rowsAffected: 0 } };
  }

  if (isEarlyProtectedBatchRef(tableInput)) {
    return {
      ok: false,
      errorResponse: batchError(
        new ValidationError(
          `Cannot modify system table '${tableInput}'`,
          "SYSTEM_TABLE_PROTECTED",
        ),
      ),
    };
  }

  if (validationError) {
    return { ok: false, errorResponse: { ...validationError, rowsAffected: 0 } };
  }

  let target: { safeTable: string; schema: string; table: string };
  try {
    target = await resolveConvenienceTableTarget(adapter, tableInput, isCodeMode);
  } catch (error: unknown) {
    return { ok: false, errorResponse: batchError(error) };
  }

  if (isProtectedBatchTable(target.table)) {
    return {
      ok: false,
      errorResponse: batchError(
        new ValidationError(
          `Cannot modify system table '${tableInput}'`,
          "SYSTEM_TABLE_PROTECTED",
        ),
      ),
    };
  }
  try {
    await assertNotShadowTableTarget(adapter, target.schema, target.table, tableInput);
  } catch (error: unknown) {
    return { ok: false, errorResponse: batchError(error) };
  }
  return { ok: true, target };
}

async function checkReplaceOnVersionedTable(
  adapter: SqliteAdapter,
  tableInput: string,
  table: string,
  schema: string,
): Promise<Record<string, unknown> | null> {
  try {
    const pragmaCheck = await adapter.executeReadQuery(
      `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
      [table, schema],
    );
    const isVersioned = (pragmaCheck.rows ?? []).some(
      (col: Record<string, unknown>) =>
        String(col["name"]).toLowerCase() === "_version",
    );
    if (isVersioned) {
      return batchError(
        new ConflictError(
          `onConflict: 'REPLACE' cannot be used on versioned table '${tableInput}' because REPLACE overwrites rows without OCC validation. Use sqlite_upsert with expectedVersion instead.`,
          "CONFLICT_ERROR",
          {
            conflictType: "missing_expected_version",
            suggestion:
              "Use sqlite_upsert with conflictColumns and expectedVersion to safely update versioned tables.",
          },
        ),
      );
    }
  } catch (error: unknown) {
    return batchError(error);
  }
  return null;
}

async function handleEmptyBatchRows(
  adapter: SqliteAdapter,
  input: BatchInsertInput,
  target: { safeTable: string; schema: string; table: string },
  existingCols: Map<string, string>,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  if (Array.isArray(input.returning) && input.returning.length > 0) {
    try {
      await input.returning.reduce<Promise<void>>(async (chain, c) => {
        await chain;
        const formatted = formatReturningColumn(
          c,
          target.table,
          target.schema,
          existingCols,
        );
        if (formatted !== "*") {
          await resolveConvenienceColumn(
            adapter,
            input.table,
            target,
            c,
            isCodeMode,
          );
        }
      }, Promise.resolve());
    } catch (error: unknown) {
      return batchError(error);
    }
  }
  const response: {
    success: boolean;
    rowsAffected: number;
    rows?: Record<string, unknown>[];
  } = { success: true, rowsAffected: 0 };
  if (input.returning !== undefined && input.returning !== false) {
    response.rows = [];
  }
  return response;
}

interface BatchRowGroup {
  columnsLower: string[];
  safeColumns: string[];
  rows: Map<string, unknown>[];
}

function normalizeBatchRow(
  row: Record<string, unknown>,
  table: string,
  schema: string,
  existingCols: Map<string, string>,
): {
  columnsLower: string[];
  safeColumns: string[];
  normalizedRow: Map<string, unknown>;
} {
  const normalizedRow = new Map<string, unknown>();
  const colMeta: { lower: string; safeCol: string }[] = [];
  const seenLower = new Set<string>();

  for (const k of Object.keys(row)) {
    const safeCol = quoteWriteColumn(k, table, schema, existingCols);
    const canonicalLower = unquoteIdentifier(safeCol).toLowerCase();
    if (canonicalLower === "_version") {
      throw new ValidationError(
        "Cannot manually insert _version column. It is managed automatically by OCC triggers.",
      );
    }
    if (row[k] === undefined) continue;
    if (seenLower.has(canonicalLower)) {
      throw new ValidationError(`Duplicate column '${k}' in batch insert row`);
    }
    seenLower.add(canonicalLower);
    normalizedRow.set(canonicalLower, row[k]);
    colMeta.push({ lower: canonicalLower, safeCol });
  }

  if (colMeta.length === 0) {
    throw new ValidationError("Rows must contain at least one column to insert.");
  }

  colMeta.sort((a, b) => a.lower.localeCompare(b.lower));
  return {
    columnsLower: colMeta.map((m) => m.lower),
    safeColumns: colMeta.map((m) => m.safeCol),
    normalizedRow,
  };
}

function groupBatchInsertRows(
  rows: Record<string, unknown>[],
  table: string,
  schema: string,
  existingCols: Map<string, string>,
): BatchRowGroup[] {
  const rowGroups = new Map<string, BatchRowGroup>();
  for (const row of rows) {
    const { columnsLower, safeColumns, normalizedRow } = normalizeBatchRow(
      row,
      table,
      schema,
      existingCols,
    );
    const signature = JSON.stringify(columnsLower);
    let group = rowGroups.get(signature);
    if (!group) {
      group = { columnsLower, safeColumns, rows: [] };
      rowGroups.set(signature, group);
    }
    group.rows.push(normalizedRow);
  }
  return Array.from(rowGroups.values());
}

function buildBatchReturningClause(
  returning: boolean | string[] | undefined,
  table: string,
  schema: string,
  existingCols: Map<string, string>,
): string {
  if (returning === true) return " RETURNING *";
  if (Array.isArray(returning) && returning.length > 0) {
    const safeReturning = returning.map((c) =>
      formatReturningColumn(c, table, schema, existingCols),
    );
    return ` RETURNING ${safeReturning.join(", ")}`;
  }
  return "";
}

interface BatchInsertChunkTask {
  columnsLower: string[];
  safeColumns: string[];
  chunk: Map<string, unknown>[];
}

function buildBatchChunkTasks(groups: BatchRowGroup[]): BatchInsertChunkTask[] {
  const MAX_VARIABLES = 30000;
  const tasks: BatchInsertChunkTask[] = [];
  for (const group of groups) {
    const chunkSize = Math.max(
      1,
      Math.floor(MAX_VARIABLES / group.columnsLower.length),
    );
    for (let i = 0; i < group.rows.length; i += chunkSize) {
      tasks.push({
        columnsLower: group.columnsLower,
        safeColumns: group.safeColumns,
        chunk: group.rows.slice(i, i + chunkSize),
      });
    }
  }
  return tasks;
}

async function executeBatchChunksInSavepoint(
  adapter: SqliteAdapter,
  input: BatchInsertInput,
  safeTable: string,
  table: string,
  schema: string,
  existingCols: Map<string, string>,
  groups: BatchRowGroup[],
): Promise<Record<string, unknown>> {
  let totalRowsAffected = 0;
  let executionTimeMs = 0;
  const allRows: Record<string, unknown>[] = [];
  const savepointName = `batch_insert_${Date.now()}_${++batchSavepointCounter}`;

  try {
    await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);
    const conflictClause =
      input.onConflict !== undefined ? ` OR ${input.onConflict}` : "";
    const returningClause = buildBatchReturningClause(
      input.returning,
      table,
      schema,
      existingCols,
    );
    const tasks = buildBatchChunkTasks(groups);

    await tasks.reduce<Promise<void>>(async (chain, task) => {
      await chain;
      const chunkQueryParams: unknown[] = [];
      const valueGroups = task.chunk.map((row) => {
        const placeholders = task.columnsLower.map((colLower) => {
          chunkQueryParams.push(normalizeValue(row.get(colLower)));
          return "?";
        });
        return `(${placeholders.join(", ")})`;
      });
      const sql = `INSERT${conflictClause} INTO ${safeTable} (${task.safeColumns.join(", ")}) VALUES ${valueGroups.join(", ")}${returningClause}`;
      const result = await adapter.executeWriteQuery(sql, chunkQueryParams);
      totalRowsAffected += result.rowsAffected ?? 0;
      if (result.rows) allRows.push(...result.rows);
      executionTimeMs += result.executionTimeMs ?? 0;
    }, Promise.resolve());

    await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);

    const response: {
      success: boolean;
      rowsAffected?: number | undefined;
      rows?: Record<string, unknown>[] | undefined;
      executionTimeMs?: number | undefined;
    } = {
      success: true,
      rowsAffected: totalRowsAffected,
      executionTimeMs,
    };
    if (input.returning !== undefined && input.returning !== false) {
      response.rows = allRows;
    }
    return response;
  } catch (error: unknown) {
    try {
      await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
      await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
    } catch (rollbackErr: unknown) {
      logger.warning(
        `Failed to rollback batch insert savepoint '${savepointName}': ${redactString(rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr))}`,
        { module: "SQLITE", operation: "batchInsert" },
      );
    }
    return batchError(error);
  }
}

async function handleBatchInsert(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: BatchInsertInput;
  try {
    const aliasedParams = isCodeMode
      ? await resolveSwappedTableSchemaPair(params, BATCH_INSERT_ALIAS_MAP, () =>
          getDatabaseSchemas(adapter),
        )
      : params;
    const parsed = isCodeMode
      ? BatchInsertCodeModeValidationSchema.parse(aliasedParams)
      : BatchInsertValidationSchema.parse(aliasedParams);
    input = { ...parsed, rows: parsed.rows ?? [] };
  } catch (error: unknown) {
    return batchError(error);
  }

  const targetRes = await resolveAndValidateBatchTarget(
    adapter,
    input.table,
    isCodeMode,
  );
  if (!targetRes.ok) return targetRes.errorResponse;

  const { target } = targetRes;
  const { safeTable, schema, table } = target;
  const existingCols = await getTableColumnMap(adapter, table, schema);

  if (input.onConflict === "REPLACE") {
    const replaceErr = await checkReplaceOnVersionedTable(
      adapter,
      input.table,
      table,
      schema,
    );
    if (replaceErr !== null) return replaceErr;
  }

  if (input.rows.length === 0) {
    return handleEmptyBatchRows(adapter, input, target, existingCols, isCodeMode);
  }

  let groups: BatchRowGroup[];
  try {
    groups = groupBatchInsertRows(input.rows, table, schema, existingCols);
  } catch (error: unknown) {
    return batchError(error);
  }

  return executeBatchChunksInSavepoint(
    adapter,
    input,
    safeTable,
    table,
    schema,
    existingCols,
    groups,
  );
}

/**
 * Execute a batch insert
 */
export function createBatchInsertTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_batch_insert",
    description: "Insert multiple rows in a single statement.",
    group: "core",
    inputSchema: BatchInsertSchema,
    outputSchema: WriteQueryOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Batch Insert Data"),
    handler: (params: unknown, context: RequestContext) =>
      handleBatchInsert(adapter, params, context),
  };
}
