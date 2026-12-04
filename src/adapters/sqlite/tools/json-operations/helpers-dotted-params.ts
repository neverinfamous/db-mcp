/**
 * JSON Operations Dotted Table/Column Parameter Resolution
 *
 * Resolves dotted `table.column` references and positional arguments when
 * callers pass combined table and column names.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import { validateConvenienceTableExists } from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import { resolveConditionsPolymorphism } from "./helpers.js";
import {
  unwrapSinglePathParam,
  splitLastUnquotedDot,
} from "./helpers-validator-columns.js";
import {
  classifyRawColPayload,
  resolveSecondaryDottedSchemaSwaps,
  type PathsTargetKey,
  type RawColPayloadClassification,
} from "./helpers-schema-shift.js";
import { applyDottedColumnShift } from "./helpers-dotted-shift.js";

function shouldTryDottedTableSplit(
  rawTable: unknown,
  rawCol: unknown,
  classification: RawColPayloadClassification,
  pathsTargetKey: PathsTargetKey,
): rawTable is string {
  if (typeof rawTable !== "string") return false;
  if (
    rawCol === undefined ||
    rawCol === null ||
    (typeof rawCol === "string" && rawCol.trim().startsWith("$")) ||
    classification.isRawColSetsPayload ||
    classification.isRawColCondArray ||
    classification.isRawColPathsLike ||
    classification.isRawColFilterOrCondObj ||
    classification.isRawColWhereClauseStr ||
    classification.isRawColOutputFormatStr ||
    typeof rawCol === "number" ||
    typeof rawCol === "bigint" ||
    pathsTargetKey === "value" ||
    pathsTargetKey === "mergeData"
  ) {
    return true;
  }
  return (
    typeof rawCol === "string" &&
    /^-?\d+$/.test(rawCol.trim().replace(/^["'`]|["'`]$/g, "").trim())
  );
}

async function resolveDottedSplitPrefixSuffix(
  adapter: SqliteAdapter,
  split: { prefix: string; suffix: string },
): Promise<{
  resolvedPrefix: string;
  resolvedSuffix: string;
  prefixExists: ErrorResponse | null;
}> {
  let resolvedPrefix = split.prefix;
  let resolvedSuffix = split.suffix;
  let prefixExists = await validateConvenienceTableExists(
    adapter,
    resolvedPrefix,
  );
  if (prefixExists === null) {
    return { resolvedPrefix, resolvedSuffix, prefixExists };
  }

  const unquotedSuffix = unquoteIdentifier(split.suffix.trim());
  if (unquotedSuffix !== split.suffix.trim()) {
    const innerSplit = splitLastUnquotedDot(unquotedSuffix);
    if (innerSplit !== null) {
      const candidatePrefix = `${split.prefix}.${innerSplit.prefix}`;
      if (
        (await validateConvenienceTableExists(adapter, candidatePrefix)) ===
        null
      ) {
        return {
          resolvedPrefix: candidatePrefix,
          resolvedSuffix: innerSplit.suffix,
          prefixExists: null,
        };
      }
    }
  }

  const prefixSplit = splitLastUnquotedDot(split.prefix);
  if (prefixSplit === null) {
    return { resolvedPrefix, resolvedSuffix, prefixExists };
  }
  const candidateTable = prefixSplit.prefix;
  const candidateColumn = `${unquoteIdentifier(prefixSplit.suffix)}.${unquoteIdentifier(split.suffix)}`;
  if (
    (await validateConvenienceTableExists(adapter, candidateTable)) === null
  ) {
    try {
      const matchedCol = await validateColumnExists(
        adapter,
        candidateTable,
        quoteSingleIdentifier(candidateColumn),
      );
      if (matchedCol.toLowerCase() === candidateColumn.toLowerCase()) {
        resolvedPrefix = candidateTable;
        resolvedSuffix = quoteSingleIdentifier(matchedCol);
        prefixExists = null;
      }
    } catch {
      // Ignore if dotted column does not exist on candidateTable
    }
  }
  return { resolvedPrefix, resolvedSuffix, prefixExists };
}

async function isSwappedSchemaOrPathArg(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  resolvedPrefix: string,
  resolvedSuffix: string,
  prefixExists: ErrorResponse | null,
  rawCol: unknown,
  pathsTargetKey: PathsTargetKey,
): Promise<boolean> {
  if (pathsTargetKey === "value") {
    return (
      typeof rawCol === "string" &&
      !rawCol.trim().startsWith("$") &&
      splitLastUnquotedDot(rawCol.trim()) === null &&
      ((typeof params["path"] === "string" &&
        params["path"].trim().startsWith("$") &&
        params["value"] !== undefined) ||
        (["main", "temp"].includes(
          unquoteIdentifier(rawCol.trim()).trim().toLowerCase(),
        ) &&
          params["value"] !== undefined &&
          !isRecord(params["value"]) &&
          !Array.isArray(params["value"])))
    );
  }
  if (pathsTargetKey !== "mergeData") return false;

  let isValidDottedMergeCol = false;
  if (
    prefixExists === null &&
    typeof rawCol === "string" &&
    !["main", "temp"].includes(
      unquoteIdentifier(rawCol.trim()).trim().toLowerCase(),
    )
  ) {
    try {
      await validateColumnExists(adapter, resolvedPrefix, resolvedSuffix);
      isValidDottedMergeCol = true;
    } catch {
      isValidDottedMergeCol = false;
    }
  }
  return (
    !isValidDottedMergeCol &&
    typeof rawCol === "string" &&
    !rawCol.trim().startsWith("{") &&
    splitLastUnquotedDot(rawCol.trim()) === null &&
    params["mergeData"] !== undefined
  );
}

async function tryResolveDottedTableOnParams(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
  rawCol: unknown,
  classification: RawColPayloadClassification,
  pathsTargetKey: PathsTargetKey,
): Promise<{ matched: true; value: unknown } | null> {
  const trimmedRawTable = rawTable.trim();
  const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
  const split =
    splitLastUnquotedDot(trimmedRawTable) ??
    (unquotedRawTable !== trimmedRawTable
      ? splitLastUnquotedDot(unquotedRawTable)
      : null);
  if (split === null) return null;
  if ((await validateConvenienceTableExists(adapter, rawTable)) === null) {
    return null;
  }

  const { resolvedPrefix, resolvedSuffix, prefixExists } =
    await resolveDottedSplitPrefixSuffix(adapter, split);

  const isSwapped = await isSwappedSchemaOrPathArg(
    adapter,
    params,
    resolvedPrefix,
    resolvedSuffix,
    prefixExists,
    rawCol,
    pathsTargetKey,
  );
  const isUnquotedDottedTableColumnFallback =
    splitLastUnquotedDot(trimmedRawTable) !== null &&
    (rawCol === undefined ||
      rawCol === null ||
      (typeof rawCol === "string" && rawCol.trim().startsWith("$")) ||
      classification.isRawColPathsLike) &&
    !/^(?:main|temp)$/i.test(unquoteIdentifier(resolvedPrefix.trim()).trim());

  if ((prefixExists !== null && !isUnquotedDottedTableColumnFallback) || isSwapped) {
    return null;
  }

  const nextParams: Record<string, unknown> = {
    ...params,
    table: resolvedPrefix,
    column: resolvedSuffix,
  };
  applyDottedColumnShift(
    params,
    nextParams,
    rawCol,
    classification,
    pathsTargetKey,
  );

  const resolvedNext: unknown =
    pathsTargetKey === "value" ||
    pathsTargetKey === "mergeData" ||
    nextParams["conditions"] !== params["conditions"] ||
    nextParams["whereClause"] !== params["whereClause"]
      ? resolveConditionsPolymorphism(nextParams)
      : nextParams;
  const unwrapped =
    pathsTargetKey === "path" || pathsTargetKey === "value"
      ? unwrapSinglePathParam(resolvedNext)
      : resolvedNext;
  return unwrapped === null ? null : { matched: true, value: unwrapped };
}

export async function resolveDottedTableColumnParam(
  adapter: SqliteAdapter,
  params: unknown,
  pathsTargetKey: PathsTargetKey = "path",
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  const rawCol = params["column"];
  const classification = classifyRawColPayload(rawCol, pathsTargetKey);

  if (shouldTryDottedTableSplit(rawTable, rawCol, classification, pathsTargetKey)) {
    const resolved = await tryResolveDottedTableOnParams(
      adapter,
      params,
      rawTable,
      rawCol,
      classification,
      pathsTargetKey,
    );
    if (resolved !== null) return resolved.value;
  }
  return resolveSecondaryDottedSchemaSwaps(adapter, params, rawTable, rawCol);
}
