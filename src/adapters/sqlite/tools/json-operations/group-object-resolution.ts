/**
 * JSON Group Object Table & Column Resolution
 *
 * Positional shift and dotted table/column resolution for sqlite_json_group_object.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  preprocessTableParams,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveConditionsPolymorphism } from "./helpers.js";
import {
  splitLastUnquotedDotInRef,
  formatSchemaTableCombo,
  isWhereLikeSqlString,
  isKnownSchemaName,
  isActualTableColumn,
  resolveDottedColumnOnTable,
} from "./aggregation-helpers.js";

export async function resolveOmittedTableFromDottedCol(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  colFields: readonly string[],
): Promise<unknown> {
  for (const colField of colFields) {
    const rawCol = params[colField];
    if (typeof rawCol !== "string" || rawCol.trim() === "") continue;
    const trimmedCol = rawCol.trim();
    const unquotedCol = unquoteIdentifier(trimmedCol);
    const colSplit =
      splitLastUnquotedDotInRef(trimmedCol) ??
      (unquotedCol !== trimmedCol ? splitLastUnquotedDotInRef(unquotedCol) : null);
    if (colSplit === null) continue;
    const candidateParams = preprocessTableParams({
      ...params,
      table: colSplit.prefix,
      [colField]: colSplit.suffix,
    });
    const candidateTable =
      isRecord(candidateParams) && typeof candidateParams["table"] === "string"
        ? candidateParams["table"]
        : colSplit.prefix;
    if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
      return candidateParams;
    }
    const innerColSplit = splitLastUnquotedDotInRef(colSplit.prefix);
    if (innerColSplit !== null) {
      const innerParams = preprocessTableParams({ ...params, table: innerColSplit.prefix });
      const innerTbl =
        isRecord(innerParams) && typeof innerParams["table"] === "string"
          ? innerParams["table"]
          : innerColSplit.prefix;
      const matchedCol = await resolveDottedColumnOnTable(
        adapter,
        innerTbl,
        innerColSplit.suffix,
        colSplit.suffix,
      );
      if (matchedCol !== null && isRecord(innerParams)) {
        return { ...innerParams, [colField]: matchedCol };
      }
    }
  }
  return params;
}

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
    const rawKeyCol = params["keyColumn"];
    if (
      typeof rawKeyCol === "string" &&
      rawKeyCol.trim() !== "" &&
      (params["valueColumn"] !== undefined ||
        params["aggregateFunction"] !== undefined) &&
      splitLastUnquotedDotInRef(trimmedRawTable) === null &&
      (await isKnownSchemaName(adapter, rawKeyCol))
    ) {
      const swappedTable = formatSchemaTableCombo(rawKeyCol, rawTable);
      if (
        (await validateConvenienceTableExists(adapter, swappedTable)) ===
          null &&
        !(await isActualTableColumn(adapter, rawTable, rawKeyCol))
      ) {
        return applyGroupObjectSchemaTableShift(params, swappedTable);
      }
    }
    return params;
  }

  const split =
    splitLastUnquotedDotInRef(trimmedRawTable) ??
    (unquotedRawTable !== trimmedRawTable
      ? splitLastUnquotedDotInRef(unquotedRawTable)
      : null);
  if (split !== null) {
    let resolvedPrefix = split.prefix;
    let resolvedSuffix = split.suffix;
    let prefixExists = await validateConvenienceTableExists(
      adapter,
      resolvedPrefix,
    );
    if (prefixExists !== null) {
      const unquotedSuffix = unquoteIdentifier(split.suffix.trim());
      if (unquotedSuffix !== split.suffix.trim()) {
        const innerSplit = splitLastUnquotedDotInRef(unquotedSuffix);
        if (innerSplit !== null) {
          const candidatePrefix = `${split.prefix}.${innerSplit.prefix}`;
          if (
            (await validateConvenienceTableExists(adapter, candidatePrefix)) ===
            null
          ) {
            resolvedPrefix = candidatePrefix;
            resolvedSuffix = innerSplit.suffix;
            prefixExists = null;
          }
        }
      }
      if (prefixExists !== null) {
        const innerPrefixSplit = splitLastUnquotedDotInRef(split.prefix);
        if (innerPrefixSplit !== null) {
          const matchedCol = await resolveDottedColumnOnTable(
            adapter,
            innerPrefixSplit.prefix,
            innerPrefixSplit.suffix,
            split.suffix,
          );
          if (matchedCol !== null) {
            resolvedPrefix = innerPrefixSplit.prefix;
            resolvedSuffix = matchedCol;
            prefixExists = null;
          }
        }
      }
    }
    const rawKeyCol = params["keyColumn"];
    const rawValCol = params["valueColumn"];
    if (
      typeof rawKeyCol === "string" &&
      rawKeyCol.trim() !== "" &&
      splitLastUnquotedDotInRef(resolvedPrefix) === null &&
      (await isKnownSchemaName(adapter, rawKeyCol))
    ) {
      const schemaQualifiedPrefix = formatSchemaTableCombo(
        rawKeyCol,
        resolvedPrefix,
      );
      if (
        (await validateConvenienceTableExists(
          adapter,
          schemaQualifiedPrefix,
        )) === null &&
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
      splitLastUnquotedDotInRef(resolvedPrefix) === null &&
      (await isKnownSchemaName(adapter, rawValCol))
    ) {
      const schemaQualifiedPrefix = formatSchemaTableCombo(
        rawValCol,
        resolvedPrefix,
      );
      if (
        (await validateConvenienceTableExists(
          adapter,
          schemaQualifiedPrefix,
        )) === null &&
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
    if (prefixExists === null) {
      if (
        rawKeyCol === undefined &&
        rawValCol === undefined &&
        params["aggregateFunction"] === undefined
      ) {
        return {
          ...params,
          table: resolvedPrefix,
          valueColumn: resolvedSuffix,
        };
      }
      if (
        rawKeyCol === undefined &&
        (rawValCol !== undefined || params["aggregateFunction"] !== undefined)
      ) {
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
            return resolveConditionsPolymorphism({
              ...params,
              table: resolvedPrefix,
              valueColumn: resolvedSuffix,
              conditions: params["conditions"] ?? rawValCol,
            });
          }
          if (
            typeof rawValCol === "string" &&
            isWhereLikeSqlString(rawValCol)
          ) {
            return resolveConditionsPolymorphism({
              ...params,
              table: resolvedPrefix,
              valueColumn: resolvedSuffix,
              whereClause: params["whereClause"] ?? rawValCol,
            });
          }
        }
        return {
          ...params,
          table: resolvedPrefix,
          keyColumn: resolvedSuffix,
        };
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
    }
    return params;
  }

  const rawKeyCol = params["keyColumn"];
  if (typeof rawKeyCol === "string" && rawKeyCol.trim() !== "") {
    const combinedTable = formatSchemaTableCombo(rawTable, rawKeyCol);
    if (
      (await validateConvenienceTableExists(adapter, combinedTable)) === null
    ) {
      return applyGroupObjectSchemaTableShift(params, combinedTable);
    }
    if (await isKnownSchemaName(adapter, rawKeyCol)) {
      const swappedTable = formatSchemaTableCombo(rawKeyCol, rawTable);
      if (
        (await validateConvenienceTableExists(adapter, swappedTable)) === null
      ) {
        return applyGroupObjectSchemaTableShift(params, swappedTable);
      }
    }
    const trimmedKeyCol = rawKeyCol.trim();
    const unquotedKeyCol = unquoteIdentifier(trimmedKeyCol);
    const keySplit =
      splitLastUnquotedDotInRef(trimmedKeyCol) ??
      (unquotedKeyCol !== trimmedKeyCol
        ? splitLastUnquotedDotInRef(unquotedKeyCol)
        : null);
    if (keySplit !== null) {
      const dottedCombined = formatSchemaTableCombo(rawTable, keySplit.prefix);
      if (
        (await validateConvenienceTableExists(adapter, dottedCombined)) === null
      ) {
        return {
          ...params,
          table: dottedCombined,
          keyColumn: keySplit.suffix,
        };
      }
      const innerKeySplit = splitLastUnquotedDotInRef(keySplit.prefix);
      if (innerKeySplit !== null) {
        const candidateTbl = formatSchemaTableCombo(
          rawTable,
          innerKeySplit.prefix,
        );
        const matchedCol = await resolveDottedColumnOnTable(
          adapter,
          candidateTbl,
          innerKeySplit.suffix,
          keySplit.suffix,
        );
        if (matchedCol !== null) {
          return {
            ...params,
            table: candidateTbl,
            keyColumn: matchedCol,
          };
        }
      }
    }
  }

  const rawValCol = params["valueColumn"];
  if (
    rawKeyCol === undefined &&
    typeof rawValCol === "string" &&
    rawValCol.trim() !== ""
  ) {
    const trimmedValCol = rawValCol.trim();
    const unquotedValCol = unquoteIdentifier(trimmedValCol);
    const valSplit =
      splitLastUnquotedDotInRef(trimmedValCol) ??
      (unquotedValCol !== trimmedValCol
        ? splitLastUnquotedDotInRef(unquotedValCol)
        : null);
    if (valSplit !== null) {
      const dottedCombined = formatSchemaTableCombo(rawTable, valSplit.prefix);
      const dottedExists = await validateConvenienceTableExists(
        adapter,
        dottedCombined,
      );
      if (dottedExists === null) {
        return {
          ...params,
          table: dottedCombined,
          valueColumn: valSplit.suffix,
        };
      }
      const innerValSplit = splitLastUnquotedDotInRef(valSplit.prefix);
      if (innerValSplit !== null) {
        const candidateTbl = formatSchemaTableCombo(
          rawTable,
          innerValSplit.prefix,
        );
        const matchedCol = await resolveDottedColumnOnTable(
          adapter,
          candidateTbl,
          innerValSplit.suffix,
          valSplit.suffix,
        );
        if (matchedCol !== null) {
          return {
            ...params,
            table: candidateTbl,
            valueColumn: matchedCol,
          };
        }
      }
    }
  }

  return params;
}
