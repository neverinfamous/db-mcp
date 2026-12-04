/**
 * Text Search Table Resolution Helpers
 *
 * Attached-database candidate table building, shifted positional argument
 * fallback extraction, and fuzzy/phonetic table resolution.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "./helpers-preprocess-core.js";
import { validateTableExists, getTableColumnSet } from "./helpers-columns.js";
import {
  buildAttachedCandidateTable,
  extractFuzzyShiftedFallback,
  extractPhoneticShiftedFallback,
  finishSearchTableCheck,
  resolveDottedSearchFallback,
  resolveUnparsedSearchFallback,
  trySwappedSearchSchemaShift,
  type SearchShiftState,
  type SearchTableInput,
  type ShiftedSearchFallback,
} from "./helpers-search-fallback.js";

export { buildAttachedCandidateTable, type ShiftedSearchFallback };

export function extractShiftedSearchFallback(
  rawParams: unknown,
  toolKind: "fuzzy" | "phonetic",
): ShiftedSearchFallback | undefined {
  const params = unwrapTextTupleOrMapParams(
    rawParams,
    toolKind === "fuzzy" ? "fuzzyMatch" : "phoneticMatch",
  );
  if (!isRecord(params)) return undefined;
  const hasRawWhereString =
    (typeof params["whereClause"] === "string" ||
      typeof params["where"] === "string") &&
    params["conditions"] === undefined &&
    params["condition"] === undefined &&
    params["filter"] === undefined;
  const keys = Object.keys(params);
  return toolKind === "fuzzy"
    ? extractFuzzyShiftedFallback(params, keys, hasRawWhereString)
    : extractPhoneticShiftedFallback(params, keys, hasRawWhereString);
}

export function parseSearchInputWithFallback<T>(
  schema: { parse: (data: unknown) => T },
  preprocessed: unknown,
  shiftedFallback: ShiftedSearchFallback | undefined,
): { input: T; deferredError?: Error | undefined } {
  try {
    return { input: schema.parse(preprocessed) };
  } catch (err: unknown) {
    const inRange = (n: number | undefined, min: number, max: number): boolean =>
      n === undefined || (Number.isInteger(n) && n >= min && n <= max);
    if (
      err instanceof Error &&
      shiftedFallback !== undefined &&
      shiftedFallback.candidate.length <= 1000 &&
      isRecord(preprocessed)
    ) {
      if (
        shiftedFallback.field === "maxDistance" &&
        inRange(shiftedFallback.secondNumber, 0, 100) &&
        inRange(shiftedFallback.thirdNumber, 1, 1000)
      ) {
        return {
          input: schema.parse({
            ...preprocessed,
            maxDistance: 3,
            limit: 10,
            offset: undefined,
          }),
          deferredError: err,
        };
      }
      if (
        shiftedFallback.field === "limit" &&
        inRange(shiftedFallback.secondNumber, 1, 1000)
      ) {
        return {
          input: schema.parse({
            ...preprocessed,
            limit: 100,
            offset: undefined,
          }),
          deferredError: err,
        };
      }
    }
    throw err;
  }
}

export async function resolveSearchTableExists(
  adapter: SqliteAdapter,
  input: SearchTableInput,
  shiftedFallback?: ShiftedSearchFallback,
  deferredError?: Error,
): Promise<{ schema: string; table: string }> {
  const state: SearchShiftState = {
    input,
    shiftedFallback,
    deferredError,
    didShift: false,
  };
  const canShiftFourArg =
    (input.whereClause !== undefined && input.conditions === undefined) ||
    shiftedFallback !== undefined;

  try {
    const tableCheck = await validateTableExists(adapter, input.table);
    if (
      parseTableReference(input.table).schema === undefined &&
      canShiftFourArg
    ) {
      const existingCols = await getTableColumnSet(adapter, tableCheck);
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      if (!existingCols.has(cleanColSchema.toLowerCase())) {
        const swapped = await trySwappedSearchSchemaShift(
          adapter,
          state,
          cleanColSchema,
          input.table,
        );
        if (swapped !== undefined) return swapped;
      }
    }
    return finishSearchTableCheck(tableCheck, state);
  } catch (err: unknown) {
    let parsedTbl = parseTableReference(input.table);
    if (
      parsedTbl.schema === undefined &&
      input.table.includes(".") &&
      unquoteIdentifier(input.table.trim()) !== input.table.trim()
    ) {
      parsedTbl = parseTableReference(unquoteIdentifier(input.table.trim()));
    }
    if (parsedTbl.schema === undefined) {
      const check = await resolveUnparsedSearchFallback(
        adapter,
        state,
        canShiftFourArg,
      );
      if (check !== undefined) return check;
    } else if (parsedTbl.schema !== "") {
      const check = await resolveDottedSearchFallback(
        adapter,
        state,
        { schema: parsedTbl.schema, table: parsedTbl.table },
        canShiftFourArg,
      );
      if (check !== undefined) return check;
    }
    throw err;
  }
}
