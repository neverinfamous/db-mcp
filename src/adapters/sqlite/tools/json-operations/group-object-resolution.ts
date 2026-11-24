/**
 * JSON Group Object Table & Column Resolution
 *
 * Positional shift and dotted table/column resolution for sqlite_json_group_object.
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
  resolveOmittedTableFromDottedCol,
  resolveDottedTablePrefixSplit,
  tryResolveDottedColumnShift,
} from "./aggregation-helpers.js";

export { resolveOmittedTableFromDottedCol } from "./aggregation-helpers.js";

export function applyGroupObjectSchemaTableShift(
  params: Record<string, unknown>,
  combinedTable: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...params,
    table: combinedTable,
  };
  if (
    params["valueColumn"] !== undefined &&
    params["aggregateFunction"] !== undefined
  ) {
    next["keyColumn"] = params["valueColumn"];
    delete next["valueColumn"];
  } else if (
    params["groupByColumn"] !== undefined &&
    params["aggregateFunction"] === undefined
  ) {
    next["keyColumn"] = params["valueColumn"];
    next["valueColumn"] = params["groupByColumn"];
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
  } else {
    delete next["keyColumn"];
  }
  return next;
}

async function tryDirectTableSchemaSwapForGroupObject(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
  trimmedRawTable: string,
): Promise<Record<string, unknown>> {
  const rawKeyCol = params["keyColumn"];
  if (
    typeof rawKeyCol !== "string" ||
    rawKeyCol.trim() === "" ||
    (params["valueColumn"] === undefined &&
      params["aggregateFunction"] === undefined) ||
    splitLastUnquotedDotInRef(trimmedRawTable) !== null ||
    !(await isKnownSchemaName(adapter, rawKeyCol))
  ) {
    return params;
  }
  const swappedTable = formatSchemaTableCombo(rawKeyCol, rawTable);
  if (
    (await validateConvenienceTableExists(adapter, swappedTable)) === null &&
    !(await isActualTableColumn(adapter, rawTable, rawKeyCol))
  ) {
    return applyGroupObjectSchemaTableShift(params, swappedTable);
  }
  return params;
}

async function trySchemaPrefixOnDottedSplitForGroupObject(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  resolvedPrefix: string,
  resolvedSuffix: string,
  prefixExists: unknown,
): Promise<Record<string, unknown> | null> {
  if (splitLastUnquotedDotInRef(resolvedPrefix) !== null) return null;
  const rawKeyCol = params["keyColumn"];
  const rawValCol = params["valueColumn"];

  if (
    typeof rawKeyCol === "string" &&
    rawKeyCol.trim() !== "" &&
    (await isKnownSchemaName(adapter, rawKeyCol))
  ) {
    const schemaQualifiedPrefix = formatSchemaTableCombo(
      rawKeyCol,
      resolvedPrefix,
    );
    if (
      (await validateConvenienceTableExists(adapter, schemaQualifiedPrefix)) ===
        null &&
      (prefixExists !== null ||
        params["groupByColumn"] !== undefined ||
        !(await isActualTableColumn(adapter, resolvedPrefix, rawKeyCol)))
    ) {
      return {
        ...params,
        table: schemaQualifiedPrefix,
        keyColumn: resolvedSuffix,
      };
    }
  }

  if (
    rawKeyCol === undefined &&
    typeof rawValCol === "string" &&
    rawValCol.trim() !== "" &&
    params["aggregateFunction"] === undefined &&
    (await isKnownSchemaName(adapter, rawValCol))
  ) {
    const schemaQualifiedPrefix = formatSchemaTableCombo(
      rawValCol,
      resolvedPrefix,
    );
    if (
      (await validateConvenienceTableExists(adapter, schemaQualifiedPrefix)) ===
        null &&
      (prefixExists !== null ||
        !(await isActualTableColumn(adapter, resolvedPrefix, rawValCol)))
    ) {
      return {
        ...params,
        table: schemaQualifiedPrefix,
        valueColumn: resolvedSuffix,
      };
    }
  }
  return null;
}

function shiftGroupObjectPolymorphicValueCol(
  params: Record<string, unknown>,
  resolvedPrefix: string,
  resolvedSuffix: string,
  rawValCol: unknown,
): Record<string, unknown> {
  if (params["aggregateFunction"] === undefined) {
    if (typeof rawValCol === "boolean") {
      return {
        ...params,
        table: resolvedPrefix,
        valueColumn: resolvedSuffix,
        allowExpressions: params["allowExpressions"] ?? rawValCol,
      };
    }
    if (typeof rawValCol === "number" || typeof rawValCol === "bigint") {
      const next: Record<string, unknown> = {
        ...params,
        table: resolvedPrefix,
        valueColumn: resolvedSuffix,
      };
      if (params["limit"] === undefined) {
        next["limit"] = rawValCol;
      } else if (params["offset"] === undefined) {
        next["offset"] = params["limit"];
        next["limit"] = rawValCol;
      }
      return next;
    }
    if (isRecord(rawValCol) || Array.isArray(rawValCol)) {
      const candidate: Record<string, unknown> = {
        ...params,
        table: resolvedPrefix,
        valueColumn: resolvedSuffix,
        conditions: params["conditions"] ?? rawValCol,
      };
      const resolved = resolveConditionsPolymorphism(candidate);
      return isRecord(resolved) ? resolved : candidate;
    }
    if (typeof rawValCol === "string" && isWhereLikeSqlString(rawValCol)) {
      const candidate: Record<string, unknown> = {
        ...params,
        table: resolvedPrefix,
        valueColumn: resolvedSuffix,
        whereClause: params["whereClause"] ?? rawValCol,
      };
      const resolved = resolveConditionsPolymorphism(candidate);
      return isRecord(resolved) ? resolved : candidate;
    }
  }
  return { ...params, table: resolvedPrefix, keyColumn: resolvedSuffix };
}

function resolveValidPrefixShiftForGroupObject(
  params: Record<string, unknown>,
  resolvedPrefix: string,
  resolvedSuffix: string,
): Record<string, unknown> {
  const rawKeyCol = params["keyColumn"];
  const rawValCol = params["valueColumn"];
  if (
    rawKeyCol === undefined &&
    rawValCol === undefined &&
    params["aggregateFunction"] === undefined
  ) {
    return { ...params, table: resolvedPrefix, valueColumn: resolvedSuffix };
  }
  if (
    rawKeyCol === undefined &&
    (rawValCol !== undefined || params["aggregateFunction"] !== undefined)
  ) {
    return shiftGroupObjectPolymorphicValueCol(
      params,
      resolvedPrefix,
      resolvedSuffix,
      rawValCol,
    );
  }
  if (
    rawKeyCol !== undefined &&
    (rawValCol !== undefined || params["aggregateFunction"] !== undefined) &&
    params["groupByColumn"] === undefined &&
    (params["aggregateFunction"] === undefined || rawValCol !== undefined)
  ) {
    return {
      ...params,
      table: resolvedPrefix,
      keyColumn: resolvedSuffix,
      valueColumn: rawKeyCol,
      groupByColumn: rawValCol,
    };
  }
  return params;
}

async function tryFallbackSchemaOrDottedGroupObject(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
): Promise<Record<string, unknown>> {
  const rawKeyCol = params["keyColumn"];
  if (typeof rawKeyCol === "string" && rawKeyCol.trim() !== "") {
    const combinedTable = formatSchemaTableCombo(rawTable, rawKeyCol);
    if ((await validateConvenienceTableExists(adapter, combinedTable)) === null) {
      return applyGroupObjectSchemaTableShift(params, combinedTable);
    }
    if (await isKnownSchemaName(adapter, rawKeyCol)) {
      const swappedTable = formatSchemaTableCombo(rawKeyCol, rawTable);
      if ((await validateConvenienceTableExists(adapter, swappedTable)) === null) {
        return applyGroupObjectSchemaTableShift(params, swappedTable);
      }
    }
    const dottedKeyShift = await tryResolveDottedColumnShift(
      adapter,
      params,
      rawTable,
      rawKeyCol,
      "keyColumn",
    );
    if (dottedKeyShift !== null) return dottedKeyShift;
  }

  const rawValCol = params["valueColumn"];
  if (
    rawKeyCol === undefined &&
    typeof rawValCol === "string" &&
    rawValCol.trim() !== ""
  ) {
    const dottedValShift = await tryResolveDottedColumnShift(
      adapter,
      params,
      rawTable,
      rawValCol,
      "valueColumn",
    );
    if (dottedValShift !== null) return dottedValShift;
  }
  return params;
}

export async function resolveGroupObjectTableAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  if (typeof rawTable !== "string" || rawTable.trim() === "") {
    return resolveOmittedTableFromDottedCol(adapter, params, [
      "keyColumn",
      "valueColumn",
      "groupByColumn",
    ]);
  }

  const trimmedRawTable = rawTable.trim();
  const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
  const directExists = await validateConvenienceTableExists(adapter, rawTable);
  if (directExists === null) {
    return tryDirectTableSchemaSwapForGroupObject(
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
    const schemaPrefixMatch = await trySchemaPrefixOnDottedSplitForGroupObject(
      adapter,
      params,
      resolvedPrefix,
      resolvedSuffix,
      prefixExists,
    );
    if (schemaPrefixMatch !== null) return schemaPrefixMatch;
    if (prefixExists === null) {
      return resolveValidPrefixShiftForGroupObject(
        params,
        resolvedPrefix,
        resolvedSuffix,
      );
    }
    return params;
  }

  return tryFallbackSchemaOrDottedGroupObject(adapter, params, rawTable);
}
