/**
 * JSON Group Array Table & Column Resolution
 *
 * Positional shift and dotted table/column resolution for sqlite_json_group_array.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { validateConvenienceTableExists } from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveConditionsPolymorphism } from "./helpers.js";
import {
  splitLastUnquotedDotInRef,
  formatSchemaTableCombo,
  isWhereLikeSqlString,
  isKnownSchemaName,
  isActualTableColumn,
  resolveDottedTablePrefixSplit,
  resolveOmittedTableFromDottedCol,
  tryResolveDottedColumnShift,
} from "./aggregation-helpers.js";

function applyGroupArraySchemaTableShift(
  params: Record<string, unknown>,
  combinedTable: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...params,
    table: combinedTable,
    valueColumn: params["groupByColumn"],
  };
  if (
    typeof params["whereClause"] === "string" &&
    params["conditions"] === undefined &&
    !isWhereLikeSqlString(params["whereClause"])
  ) {
    next["groupByColumn"] = params["whereClause"];
    delete next["whereClause"];
  } else {
    delete next["groupByColumn"];
  }
  return next;
}

async function tryDirectTableSchemaSwapForGroupArray(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
  trimmedRawTable: string,
): Promise<Record<string, unknown>> {
  const rawValCol = params["valueColumn"];
  if (
    typeof rawValCol !== "string" ||
    rawValCol.trim() === "" ||
    params["groupByColumn"] === undefined ||
    splitLastUnquotedDotInRef(trimmedRawTable) !== null ||
    !(await isKnownSchemaName(adapter, rawValCol))
  ) {
    return params;
  }
  const swappedTable = formatSchemaTableCombo(rawValCol, rawTable);
  if (
    (await validateConvenienceTableExists(adapter, swappedTable)) === null &&
    !(await isActualTableColumn(adapter, rawTable, rawValCol))
  ) {
    return applyGroupArraySchemaTableShift(params, swappedTable);
  }
  return params;
}

async function trySchemaPrefixOnDottedSplitForGroupArray(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  resolvedPrefix: string,
  resolvedSuffix: string,
  prefixExists: unknown,
): Promise<Record<string, unknown> | null> {
  const rawValCol = params["valueColumn"];
  if (
    typeof rawValCol !== "string" ||
    rawValCol.trim() === "" ||
    splitLastUnquotedDotInRef(resolvedPrefix) !== null ||
    !(await isKnownSchemaName(adapter, rawValCol))
  ) {
    return null;
  }
  const schemaQualifiedPrefix = formatSchemaTableCombo(
    rawValCol,
    resolvedPrefix,
  );
  if (
    (await validateConvenienceTableExists(adapter, schemaQualifiedPrefix)) ===
      null &&
    (prefixExists !== null ||
      params["groupByColumn"] !== undefined ||
      !(await isActualTableColumn(adapter, resolvedPrefix, rawValCol)))
  ) {
    return {
      ...params,
      table: schemaQualifiedPrefix,
      valueColumn: resolvedSuffix,
    };
  }
  return null;
}

function resolveValidPrefixShiftForGroupArray(
  params: Record<string, unknown>,
  resolvedPrefix: string,
  resolvedSuffix: string,
): Record<string, unknown> {
  const rawValCol = params["valueColumn"];
  if (rawValCol === undefined) {
    return { ...params, table: resolvedPrefix, valueColumn: resolvedSuffix };
  }
  if (params["groupByColumn"] !== undefined) {
    return params;
  }
  const next: Record<string, unknown> = {
    ...params,
    table: resolvedPrefix,
    valueColumn: resolvedSuffix,
  };
  if (typeof rawValCol === "boolean") {
    next["allowExpressions"] ??= rawValCol;
    return next;
  }
  if (typeof rawValCol === "number" || typeof rawValCol === "bigint") {
    if (params["limit"] === undefined) {
      next["limit"] = rawValCol;
    } else if (params["offset"] === undefined) {
      next["offset"] = params["limit"];
      next["limit"] = rawValCol;
    }
    return next;
  }
  if (isRecord(rawValCol) || Array.isArray(rawValCol)) {
    next["conditions"] ??= rawValCol;
    const resolved = resolveConditionsPolymorphism(next);
    return isRecord(resolved) ? resolved : next;
  }
  if (typeof rawValCol === "string" && isWhereLikeSqlString(rawValCol)) {
    next["whereClause"] ??= rawValCol;
    const resolved = resolveConditionsPolymorphism(next);
    return isRecord(resolved) ? resolved : next;
  }
  next["groupByColumn"] = rawValCol;
  return next;
}

async function tryFallbackSchemaOrDottedGroupArray(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
): Promise<Record<string, unknown>> {
  const rawValCol = params["valueColumn"];
  if (typeof rawValCol !== "string" || rawValCol.trim() === "") {
    return params;
  }
  const combinedTable = formatSchemaTableCombo(rawTable, rawValCol);
  if (
    (await validateConvenienceTableExists(adapter, combinedTable)) === null &&
    params["groupByColumn"] !== undefined
  ) {
    return applyGroupArraySchemaTableShift(params, combinedTable);
  }
  const dottedShift = await tryResolveDottedColumnShift(
    adapter,
    params,
    rawTable,
    rawValCol,
    "valueColumn",
  );
  return dottedShift ?? params;
}

export async function resolveGroupArrayTableAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  if (typeof rawTable !== "string" || rawTable.trim() === "") {
    return resolveOmittedTableFromDottedCol(adapter, params, [
      "valueColumn",
      "groupByColumn",
    ]);
  }

  const trimmedRawTable = rawTable.trim();
  const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
  const directExists = await validateConvenienceTableExists(adapter, rawTable);
  if (directExists === null) {
    return tryDirectTableSchemaSwapForGroupArray(
      adapter,
      params,
      rawTable,
      trimmedRawTable,
    );
  }

  const split =
    splitLastUnquotedDotInRef(trimmedRawTable) ??
    (unquotedRawTable !== trimmedRawTable
      ? splitLastUnquotedDotInRef(unquotedRawTable)
      : null);
  if (split !== null) {
    const { resolvedPrefix, resolvedSuffix, prefixExists } =
      await resolveDottedTablePrefixSplit(adapter, split);
    const schemaPrefixMatch = await trySchemaPrefixOnDottedSplitForGroupArray(
      adapter,
      params,
      resolvedPrefix,
      resolvedSuffix,
      prefixExists,
    );
    if (schemaPrefixMatch !== null) return schemaPrefixMatch;
    if (prefixExists === null) {
      return resolveValidPrefixShiftForGroupArray(
        params,
        resolvedPrefix,
        resolvedSuffix,
      );
    }
    return params;
  }

  return tryFallbackSchemaOrDottedGroupArray(adapter, params, rawTable);
}
