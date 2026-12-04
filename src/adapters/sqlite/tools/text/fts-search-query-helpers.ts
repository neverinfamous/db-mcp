/**
 * FTS5 Search Tool Query, Column & Facet Helpers
 *
 * Extracted input parsing, swapped positional argument recovery, column
 * resolution, cursor parsing, and facet extraction for sqlite_fts_search.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  FtsSearchValidationSchema,
  FtsSearchCodeModeValidationSchema,
} from "../../schemas/fts.js";
import {
  resolveFtsTableTarget,
  verifyFts5Table,
  isFtsAllColumnsWildcard,
  resolveFtsColumn,
} from "./fts-utils.js";
import {
  isPlainRecord,
  isPositionalFtsSearchInput,
  resolveFtsTableOrQualifiedColumn,
  type loadFtsTableTargetContext,
  trySwapSecondArgAsFtsSchema,
  resolveSwappedSchemaFallbackContext,
} from "./fts-search-helpers.js";

export type FtsSearchParsed = ReturnType<typeof FtsSearchValidationSchema.parse>;

export interface SearchErrorState {
  rawTableName: string;
  createSql: string;
  resolvedTarget?: { schema: string; table: string };
}

export async function parseFtsSearchInput(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{ input: FtsSearchParsed; isPositionalFts: boolean }> {
  const validationSchema = isCodeMode
    ? FtsSearchCodeModeValidationSchema
    : FtsSearchValidationSchema;
  const isPositionalFts = isCodeMode && isPositionalFtsSearchInput(params);
  try {
    return { input: validationSchema.parse(params), isPositionalFts };
  } catch (parseErr: unknown) {
    if (
      !isPositionalFts ||
      !isPlainRecord(params) ||
      params["schema"] !== undefined ||
      typeof params["table"] !== "string" ||
      typeof params["query"] !== "string" ||
      typeof params["columns"] !== "string"
    ) {
      throw parseErr;
    }
    try {
      await resolveFtsTableTarget(
        adapter,
        params["query"],
        params["table"],
        true,
      );
    } catch {
      throw parseErr;
    }
    const shifted: Record<string, unknown> = {
      ...params,
      schema: params["table"],
      table: params["query"],
      query: params["columns"],
    };
    Reflect.deleteProperty(shifted, "columns");
    return { input: validationSchema.parse(shifted), isPositionalFts };
  }
}

async function tryRecoverSearchShiftedPositional(
  adapter: SqliteAdapter,
  params: unknown,
  input: FtsSearchParsed,
  isPositionalFts: boolean,
  validationParse: (val: unknown) => FtsSearchParsed,
  err: unknown,
): Promise<{
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
} | undefined> {
  const rawColsParam =
    isPlainRecord(params) && typeof params["columns"] === "string"
      ? params["columns"]
      : input.columns?.length === 1 && typeof input.columns[0] === "string"
        ? input.columns[0]
        : undefined;
  if (
    !isPositionalFts ||
    input.schema !== undefined ||
    rawColsParam === undefined ||
    rawColsParam.trim() === ""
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
    const shiftedInput = validationParse({
      ...input,
      schema: shiftedRes.resolved.schema,
      table: shiftedRes.resolved.table,
      query: rawColsParam,
      columns:
        shiftedRes.derivedColumn !== undefined
          ? [shiftedRes.derivedColumn]
          : undefined,
    });
    input.schema = shiftedInput.schema;
    input.table = shiftedInput.table;
    input.query = shiftedInput.query;
    input.columns = shiftedInput.columns;
    return { resolved: shiftedRes.resolved, createSql: shiftedRes.createSql };
  } catch {
    throw err;
  }
}

export async function resolveFtsSearchTargetWithFallback(
  adapter: SqliteAdapter,
  params: unknown,
  input: FtsSearchParsed,
  isCodeMode: boolean,
  isPositionalFts: boolean,
  validationParse: (val: unknown) => FtsSearchParsed,
): Promise<{
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
}> {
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
    return { resolved, createSql };
  } catch (err: unknown) {
    const shifted = await tryRecoverSearchShiftedPositional(
      adapter,
      params,
      input,
      isPositionalFts,
      validationParse,
      err,
    );
    if (shifted !== undefined) {
      return shifted;
    }
    const canDeriveQualified =
      isCodeMode &&
      err instanceof ResourceNotFoundError &&
      input.columns === undefined &&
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
      if (derivedRes.derivedColumn === undefined) throw err;
      input.schema = derivedRes.resolved.schema;
      input.table = derivedRes.resolved.table;
      input.columns = [derivedRes.derivedColumn];
      return { resolved: derivedRes.resolved, createSql: derivedRes.createSql };
    } catch {
      throw err;
    }
  }
}

function assertFtsColumnDetailSupported(
  input: FtsSearchParsed,
  createSql: string,
  displayTable: string,
): void {
  if (
    input.query.trim() !== "*" &&
    /\bdetail\s*=\s*['"]?none['"]?(?:\s*,|\s*\))/i.test(createSql)
  ) {
    throw new ValidationError(
      `FTS5 column queries are not supported on table '${displayTable}' because it was created with detail=none`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Omit the 'columns' filter or recreate the FTS5 table with detail='full' or detail='column'.",
      },
    );
  }
}

async function resolveSingleSearchColumn(
  adapter: SqliteAdapter,
  input: FtsSearchParsed,
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  col: string | undefined,
  isPositionalFts: boolean,
  errState: SearchErrorState,
): Promise<{
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>;
  canonicalColumns: string[] | undefined;
}> {
  const effectiveTableSchema = targetCtx.resolved.schema || "main";
  if (
    col === undefined ||
    isFtsAllColumnsWildcard(
      col,
      targetCtx.validColumnsSearch,
      targetCtx.resolved.table,
      effectiveTableSchema,
    )
  ) {
    return { targetCtx, canonicalColumns: undefined };
  }
  try {
    const bare = resolveFtsColumn(
      col,
      targetCtx.validColumnsSearch,
      targetCtx.resolved.table,
      effectiveTableSchema,
    ).bareCol;
    assertFtsColumnDetailSupported(
      input,
      errState.createSql,
      targetCtx.resolved.displayTable,
    );
    return { targetCtx, canonicalColumns: [bare] };
  } catch (colErr: unknown) {
    if (
      !isPositionalFts ||
      !(colErr instanceof ResourceNotFoundError) ||
      input.schema !== undefined
    ) {
      throw colErr;
    }
    const nextCtx = await resolveSwappedSchemaFallbackContext(
      adapter,
      input.table,
      input.query,
      false,
      colErr,
    );
    errState.resolvedTarget = {
      schema: nextCtx.resolved.schema,
      table: nextCtx.resolved.table,
    };
    errState.rawTableName = nextCtx.resolved.displayTable;
    errState.createSql = nextCtx.createSql;
    input.schema = nextCtx.resolved.schema;
    input.table = nextCtx.resolved.table;
    input.query = col;
    input.columns = undefined;
    return { targetCtx: nextCtx, canonicalColumns: undefined };
  }
}

async function applySingleSearchColumnSwap(
  adapter: SqliteAdapter,
  input: FtsSearchParsed,
  initialCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  errState: SearchErrorState,
): Promise<Awaited<ReturnType<typeof loadFtsTableTargetContext>>> {
  if (input.columns?.length !== 1 || input.schema !== undefined) {
    return initialCtx;
  }
  const swappedCtx = await trySwapSecondArgAsFtsSchema(
    adapter,
    input.table,
    input.query,
  );
  if (swappedCtx === undefined) {
    return initialCtx;
  }
  errState.resolvedTarget = {
    schema: swappedCtx.resolved.schema,
    table: swappedCtx.resolved.table,
  };
  errState.rawTableName = swappedCtx.resolved.displayTable;
  errState.createSql = swappedCtx.createSql;
  input.schema = swappedCtx.resolved.schema;
  input.table = swappedCtx.resolved.table;
  input.query = input.columns[0] ?? input.query;
  input.columns =
    swappedCtx.derivedColumn !== undefined
      ? [swappedCtx.derivedColumn]
      : undefined;
  return swappedCtx;
}

export async function resolveFtsSearchColumns(
  adapter: SqliteAdapter,
  input: FtsSearchParsed,
  initialCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  isPositionalFts: boolean,
  errState: SearchErrorState,
): Promise<{
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>;
  canonicalColumns: string[] | undefined;
  emptyEarly: boolean;
}> {
  const targetCtx = isPositionalFts
    ? await applySingleSearchColumnSwap(adapter, input, initialCtx, errState)
    : initialCtx;

  if (!input.columns) {
    return { targetCtx, canonicalColumns: undefined, emptyEarly: false };
  }
  if (input.columns.length === 0) {
    return { targetCtx, canonicalColumns: undefined, emptyEarly: true };
  }
  if (input.columns.length === 1) {
    const single = await resolveSingleSearchColumn(
      adapter,
      input,
      targetCtx,
      input.columns[0],
      isPositionalFts,
      errState,
    );
    return { ...single, emptyEarly: false };
  }

  const effectiveTableSchema = targetCtx.resolved.schema || "main";
  let hasWildcardAll = false;
  const resolvedCols: string[] = [];
  for (const col of input.columns) {
    if (
      isFtsAllColumnsWildcard(
        col,
        targetCtx.validColumnsSearch,
        targetCtx.resolved.table,
        effectiveTableSchema,
      )
    ) {
      hasWildcardAll = true;
    } else {
      resolvedCols.push(
        resolveFtsColumn(
          col,
          targetCtx.validColumnsSearch,
          targetCtx.resolved.table,
          effectiveTableSchema,
        ).bareCol,
      );
    }
  }
  if (hasWildcardAll) {
    return { targetCtx, canonicalColumns: undefined, emptyEarly: false };
  }
  assertFtsColumnDetailSupported(
    input,
    errState.createSql,
    targetCtx.resolved.displayTable,
  );
  return { targetCtx, canonicalColumns: resolvedCols, emptyEarly: false };
}
