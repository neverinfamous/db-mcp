/**
 * FTS5 Headline Tool Target & Column Resolution Helpers
 *
 * Extracted input parsing, swapped positional argument recovery, and column
 * index resolution for sqlite_fts_headline.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { unwrapFtsHeadlineCodeModeContainer } from "../../schemas/text/search-headline-unwrap.js";
import {
  FtsHeadlineValidationSchema,
  FtsHeadlineCodeModeValidationSchema,
} from "../../schemas/text.js";
import {
  resolveFtsTableTarget,
  verifyFts5Table,
  isFtsAllColumnsWildcard,
  resolveFtsColumn,
} from "./fts-utils.js";
import {
  isPlainRecord,
  isPositionalFtsMatchOrHeadlineInput,
  resolveFtsTableOrQualifiedColumn,
  type loadFtsTableTargetContext,
  trySwapSecondArgAsFtsSchema,
  resolveSwappedSchemaFallbackContext,
} from "./fts-search-helpers.js";
import { shiftPositionalFtsHeadlineParseFailure } from "./fts-match-headline-helpers.js";

export type HeadlineParsed = ReturnType<typeof FtsHeadlineValidationSchema.parse>;

export interface HeadlineErrorState {
  rawTableName: string;
  createSql: string;
  resolvedTarget?: { schema: string; table: string };
}

export interface HeadlineResolvedTarget {
  effectiveColumn: string | undefined;
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
}

function applyHeadlineShiftedColumn(
  input: HeadlineParsed,
  normalizedRaw: unknown,
  derivedColumn: string | undefined,
): string | undefined {
  if (
    isPlainRecord(normalizedRaw) &&
    typeof normalizedRaw["startSel"] === "string" &&
    normalizedRaw["stopSel"] === undefined
  ) {
    input.startSel = "<b>";
    return normalizedRaw["startSel"];
  }
  return derivedColumn;
}

export async function parseHeadlineInput(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{
  input: HeadlineParsed;
  normalizedRaw: unknown;
  isPositionalFts: boolean;
}> {
  const validationSchema = isCodeMode
    ? FtsHeadlineCodeModeValidationSchema
    : FtsHeadlineValidationSchema;
  const isPositionalFts =
    isCodeMode && isPositionalFtsMatchOrHeadlineInput(params);
  const normalizedRaw =
    isPositionalFts && !isPlainRecord(params)
      ? unwrapFtsHeadlineCodeModeContainer(params)
      : params;

  try {
    return {
      input: validationSchema.parse(normalizedRaw),
      normalizedRaw,
      isPositionalFts,
    };
  } catch (parseErr: unknown) {
    if (!isPositionalFts) {
      throw parseErr;
    }
    const input = await shiftPositionalFtsHeadlineParseFailure(
      adapter,
      normalizedRaw,
      (val) => validationSchema.parse(val),
      parseErr,
    );
    return { input, normalizedRaw, isPositionalFts };
  }
}

async function tryRecoverHeadlineShiftedPositional(
  adapter: SqliteAdapter,
  input: HeadlineParsed,
  normalizedRaw: unknown,
  isPositionalFts: boolean,
  err: unknown,
): Promise<HeadlineResolvedTarget | undefined> {
  if (
    !isPositionalFts ||
    input.schema !== undefined ||
    typeof input.column !== "string" ||
    input.column.trim() === ""
  ) {
    return undefined;
  }
  try {
    const shiftedRes = await resolveFtsTableOrQualifiedColumn(
      adapter,
      input.query,
      input.table,
      true,
    );
    input.schema = shiftedRes.resolved.schema;
    input.table = shiftedRes.resolved.table;
    input.query = input.column;
    return {
      effectiveColumn: applyHeadlineShiftedColumn(
        input,
        normalizedRaw,
        shiftedRes.derivedColumn,
      ),
      resolved: shiftedRes.resolved,
      createSql: shiftedRes.createSql,
    };
  } catch {
    throw err;
  }
}

export async function resolveHeadlineTargetWithFallback(
  adapter: SqliteAdapter,
  input: HeadlineParsed,
  normalizedRaw: unknown,
  isCodeMode: boolean,
  isPositionalFts: boolean,
): Promise<HeadlineResolvedTarget> {
  try {
    const resolved = await resolveFtsTableTarget(
      adapter,
      input.table,
      input.schema,
      isCodeMode,
    );
    const createSql = await verifyFts5Table(
      adapter,
      resolved.displayTable,
      resolved,
    );
    return { effectiveColumn: input.column, resolved, createSql };
  } catch (err: unknown) {
    const shifted = await tryRecoverHeadlineShiftedPositional(
      adapter,
      input,
      normalizedRaw,
      isPositionalFts,
      err,
    );
    if (shifted !== undefined) {
      return shifted;
    }
    const canDeriveQualified =
      isCodeMode &&
      err instanceof ResourceNotFoundError &&
      input.column === undefined &&
      (input.table.includes(".") || (input.schema?.includes(".") ?? false));
    if (!canDeriveQualified) {
      throw err;
    }
    try {
      const derivedRes = await resolveFtsTableOrQualifiedColumn(
        adapter,
        input.table,
        input.schema,
        true,
      );
      if (derivedRes.derivedColumn === undefined) {
        throw err;
      }
      input.schema = derivedRes.resolved.schema;
      input.table = derivedRes.resolved.table;
      return {
        effectiveColumn: derivedRes.derivedColumn,
        resolved: derivedRes.resolved,
        createSql: derivedRes.createSql,
      };
    } catch {
      throw err;
    }
  }
}

interface HeadlineColumnResolutionResult {
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>;
  columnIndex: number;
  snippetColumnIndex: number;
}

async function applyPreColumnSwappedSchema(
  adapter: SqliteAdapter,
  input: HeadlineParsed,
  normalizedRaw: unknown,
  initialCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  initialColumn: string | undefined,
  errState: HeadlineErrorState,
): Promise<{
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>;
  effectiveColumn: string | undefined;
}> {
  if (initialColumn === undefined || input.schema !== undefined) {
    return { targetCtx: initialCtx, effectiveColumn: initialColumn };
  }
  const swappedCtx = await trySwapSecondArgAsFtsSchema(
    adapter,
    input.table,
    input.query,
  );
  if (swappedCtx === undefined) {
    return { targetCtx: initialCtx, effectiveColumn: initialColumn };
  }
  errState.resolvedTarget = {
    schema: swappedCtx.resolved.schema,
    table: swappedCtx.resolved.table,
  };
  errState.rawTableName = swappedCtx.resolved.displayTable;
  errState.createSql = swappedCtx.createSql;
  input.schema = swappedCtx.resolved.schema;
  input.table = swappedCtx.resolved.table;
  input.query = initialColumn;
  return {
    targetCtx: swappedCtx,
    effectiveColumn: applyHeadlineShiftedColumn(
      input,
      normalizedRaw,
      swappedCtx.derivedColumn,
    ),
  };
}

async function recoverHeadlineColumnSwappedFallback(
  adapter: SqliteAdapter,
  input: HeadlineParsed,
  normalizedRaw: unknown,
  effectiveColumn: string,
  errState: HeadlineErrorState,
  colErr: unknown,
): Promise<HeadlineColumnResolutionResult> {
  const targetCtx = await resolveSwappedSchemaFallbackContext(
    adapter,
    input.table,
    input.query,
    true,
    colErr,
  );
  errState.resolvedTarget = {
    schema: targetCtx.resolved.schema,
    table: targetCtx.resolved.table,
  };
  errState.rawTableName = targetCtx.resolved.displayTable;
  errState.createSql = targetCtx.createSql;
  input.schema = targetCtx.resolved.schema;
  input.table = targetCtx.resolved.table;
  input.query = effectiveColumn;
  const nextCol = applyHeadlineShiftedColumn(
    input,
    normalizedRaw,
    targetCtx.derivedColumn,
  );
  if (
    nextCol !== undefined &&
    !isFtsAllColumnsWildcard(
      nextCol,
      targetCtx.validColumnsSearch,
      targetCtx.resolved.table,
      targetCtx.resolved.schema || "main",
    )
  ) {
    const resolvedCol = resolveFtsColumn(
      nextCol,
      targetCtx.validColumnsSearch,
      targetCtx.resolved.table,
      targetCtx.resolved.schema || "main",
    );
    return {
      targetCtx,
      columnIndex: resolvedCol.colIdx,
      snippetColumnIndex: resolvedCol.colIdx,
    };
  }
  return { targetCtx, columnIndex: 0, snippetColumnIndex: -1 };
}

export async function resolveHeadlineColumnIndices(
  adapter: SqliteAdapter,
  input: HeadlineParsed,
  normalizedRaw: unknown,
  initialCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  initialColumn: string | undefined,
  isPositionalFts: boolean,
  errState: HeadlineErrorState,
): Promise<HeadlineColumnResolutionResult> {
  const preSwapped = isPositionalFts
    ? await applyPreColumnSwappedSchema(
        adapter,
        input,
        normalizedRaw,
        initialCtx,
        initialColumn,
        errState,
      )
    : { targetCtx: initialCtx, effectiveColumn: initialColumn };
  const { targetCtx, effectiveColumn } = preSwapped;

  const isTargetColumn =
    effectiveColumn !== undefined &&
    effectiveColumn !== "" &&
    !isFtsAllColumnsWildcard(
      effectiveColumn,
      targetCtx.validColumnsSearch,
      targetCtx.resolved.table,
      targetCtx.resolved.schema || "main",
    );
  if (!isTargetColumn || effectiveColumn === undefined) {
    return { targetCtx, columnIndex: 0, snippetColumnIndex: -1 };
  }

  try {
    const resolvedCol = resolveFtsColumn(
      effectiveColumn,
      targetCtx.validColumnsSearch,
      targetCtx.resolved.table,
      targetCtx.resolved.schema || "main",
    );
    return {
      targetCtx,
      columnIndex: resolvedCol.colIdx,
      snippetColumnIndex: resolvedCol.colIdx,
    };
  } catch (colErr: unknown) {
    if (
      !isPositionalFts ||
      !(colErr instanceof ResourceNotFoundError) ||
      input.schema !== undefined
    ) {
      throw colErr;
    }
    return await recoverHeadlineColumnSwappedFallback(
      adapter,
      input,
      normalizedRaw,
      effectiveColumn,
      errState,
      colErr,
    );
  }
}
