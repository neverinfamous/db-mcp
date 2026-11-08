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
import { resolveConditionsPolymorphism } from "./helpers.js";
import {
  unwrapSinglePathParam,
  splitLastUnquotedDot,
} from "./helpers-validator-columns.js";
import {
  classifyRawColPayload,
  resolveSecondaryDottedSchemaSwaps,
  type PathsTargetKey,
} from "./helpers-schema-shift.js";

export async function resolveDottedTableColumnParam(
  adapter: SqliteAdapter,
  params: unknown,
  pathsTargetKey: PathsTargetKey = "path",
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  const rawCol = params["column"];
  const {
    isRawColSetsPayload,
    isRawColCondArray,
    isRawColPathsLike,
    isRawColWhereCondition,
    isRawColFilterOrCondObj,
    isRawColWhereClauseStr,
    isRawColOutputFormatStr,
  } = classifyRawColPayload(rawCol, pathsTargetKey);

  if (
    typeof rawTable === "string" &&
    (rawCol === undefined ||
      rawCol === null ||
      (typeof rawCol === "string" && rawCol.trim().startsWith("$")) ||
      isRawColSetsPayload ||
      isRawColCondArray ||
      isRawColPathsLike ||
      isRawColFilterOrCondObj ||
      isRawColWhereClauseStr ||
      isRawColOutputFormatStr ||
      typeof rawCol === "number" ||
      typeof rawCol === "bigint" ||
      (typeof rawCol === "string" &&
        /^-?\d+$/.test(
          rawCol
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim(),
        )) ||
      pathsTargetKey === "value" ||
      pathsTargetKey === "mergeData")
  ) {
    const trimmedRawTable = rawTable.trim();
    const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
    const split =
      splitLastUnquotedDot(trimmedRawTable) ??
      (unquotedRawTable !== trimmedRawTable
        ? splitLastUnquotedDot(unquotedRawTable)
        : null);
    if (split !== null) {
      const directExists = await validateConvenienceTableExists(
        adapter,
        rawTable,
      );
      if (directExists !== null) {
        let resolvedPrefix = split.prefix;
        let resolvedSuffix = split.suffix;
        let prefixExists = await validateConvenienceTableExists(
          adapter,
          resolvedPrefix,
        );
        if (prefixExists !== null) {
          const unquotedSuffix = unquoteIdentifier(split.suffix.trim());
          if (unquotedSuffix !== split.suffix.trim()) {
            const innerSplit = splitLastUnquotedDot(unquotedSuffix);
            if (innerSplit !== null) {
              const candidatePrefix = `${split.prefix}.${innerSplit.prefix}`;
              const candidateExists = await validateConvenienceTableExists(
                adapter,
                candidatePrefix,
              );
              if (candidateExists === null) {
                resolvedPrefix = candidatePrefix;
                resolvedSuffix = innerSplit.suffix;
                prefixExists = null;
              }
            }
          }
          if (prefixExists !== null) {
            const prefixSplit = splitLastUnquotedDot(split.prefix);
            if (prefixSplit !== null) {
              const candidateTable = prefixSplit.prefix;
              const candidateColumn = `${unquoteIdentifier(prefixSplit.suffix)}.${unquoteIdentifier(split.suffix)}`;
              const candidateTableExists = await validateConvenienceTableExists(
                adapter,
                candidateTable,
              );
              if (candidateTableExists === null) {
                try {
                  const matchedCol = await validateColumnExists(
                    adapter,
                    candidateTable,
                    quoteSingleIdentifier(candidateColumn),
                  );
                  if (
                    matchedCol.toLowerCase() === candidateColumn.toLowerCase()
                  ) {
                    resolvedPrefix = candidateTable;
                    resolvedSuffix = quoteSingleIdentifier(matchedCol);
                    prefixExists = null;
                  }
                } catch {
                  // Ignore if dotted column does not exist on candidateTable
                }
              }
            }
          }
        }
        let isValidDottedMergeCol = false;
        if (
          pathsTargetKey === "mergeData" &&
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
        const isSwappedMainOrPathSchema =
          (pathsTargetKey === "value" &&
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
                !Array.isArray(params["value"])))) ||
          (pathsTargetKey === "mergeData" &&
            !isValidDottedMergeCol &&
            typeof rawCol === "string" &&
            !rawCol.trim().startsWith("{") &&
            splitLastUnquotedDot(rawCol.trim()) === null &&
            params["mergeData"] !== undefined);
        const isUnquotedDottedTableColumnFallback =
          splitLastUnquotedDot(trimmedRawTable) !== null &&
          (rawCol === undefined ||
            rawCol === null ||
            (typeof rawCol === "string" && rawCol.trim().startsWith("$")) ||
            isRawColPathsLike) &&
          !/^(?:main|temp)$/i.test(
            unquoteIdentifier(resolvedPrefix.trim()).trim(),
          );
        if (
          (prefixExists === null || isUnquotedDottedTableColumnFallback) &&
          !isSwappedMainOrPathSchema
        ) {
          const nextParams: Record<string, unknown> = {
            ...params,
            table: resolvedPrefix,
            column: resolvedSuffix,
          };
          if (isRawColSetsPayload) {
            if (params["sets"] === undefined) {
              nextParams["sets"] = rawCol;
              if (params["path"] !== undefined) {
                if (params["conditions"] === undefined) {
                  nextParams["conditions"] = params["path"];
                } else if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = params["conditions"];
                  nextParams["conditions"] = params["path"];
                }
                delete nextParams["path"];
              }
            }
          } else if (typeof rawCol === "string" && rawCol.trim().startsWith("$")) {
            if (pathsTargetKey === "paths") {
              if (
                typeof params["path"] === "string" &&
                params["path"].trim().startsWith("$")
              ) {
                nextParams["paths"] = [rawCol, params["path"]];
                delete nextParams["path"];
              } else if (Array.isArray(params["paths"])) {
                nextParams["paths"] = [
                  rawCol,
                  ...(params["paths"] as unknown[]),
                ];
              } else if (
                params["paths"] === undefined &&
                params["path"] === undefined
              ) {
                nextParams["paths"] = rawCol;
              } else if (params["path"] !== undefined) {
                nextParams["path"] = rawCol;
                if (params["conditions"] === undefined) {
                  nextParams["conditions"] = params["path"];
                } else if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = params["conditions"];
                  nextParams["conditions"] = params["path"];
                }
              }
            } else if (
              pathsTargetKey === "selectPaths" &&
              params["selectPaths"] === undefined
            ) {
              nextParams["selectPaths"] = rawCol;
            } else if (
              params["path1"] !== undefined &&
              params["path2"] === undefined
            ) {
              nextParams["path1"] = rawCol;
              nextParams["path2"] = params["path1"];
            } else if (
              params["path1"] === undefined &&
              params["path2"] !== undefined
            ) {
              nextParams["path1"] = rawCol;
            } else if (params["path"] === undefined) {
              nextParams["path"] = rawCol;
            } else if (params["value"] === undefined) {
              nextParams["path"] = rawCol;
              nextParams["value"] = params["path"];
            } else {
              nextParams["path"] = rawCol;
              nextParams["value"] = params["path"];
              if (
                typeof params["value"] === "number" ||
                typeof params["value"] === "bigint" ||
                (typeof params["value"] === "string" &&
                  /^\s*-?\d+\s*$/.test(params["value"]))
              ) {
                if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = params["value"];
                }
              } else if (params["conditions"] === undefined) {
                nextParams["conditions"] = params["value"];
              } else if (params["expectedVersion"] === undefined) {
                nextParams["expectedVersion"] = params["conditions"];
                nextParams["conditions"] = params["value"];
              }
            }
          } else if (pathsTargetKey === "value" && rawCol !== undefined) {
            const shiftedAfterVal =
              params["value"] !== undefined ? params["value"] : params["path"];
            nextParams["value"] = rawCol;
            if (params["path"] !== undefined && params["value"] === undefined) {
              delete nextParams["path"];
            }
            if (shiftedAfterVal !== undefined) {
              if (
                typeof shiftedAfterVal === "number" ||
                typeof shiftedAfterVal === "bigint" ||
                (typeof shiftedAfterVal === "string" &&
                  /^\s*-?\d+\s*$/.test(shiftedAfterVal))
              ) {
                if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = shiftedAfterVal;
                }
              } else if (
                params["conditions"] === undefined &&
                params["whereClause"] === undefined
              ) {
                nextParams["conditions"] = shiftedAfterVal;
              } else if (params["expectedVersion"] === undefined) {
                nextParams["expectedVersion"] = params["conditions"];
                nextParams["conditions"] = shiftedAfterVal;
              }
            }
          } else if (pathsTargetKey === "mergeData" && rawCol !== undefined) {
            const shiftedAfterMerge = params["mergeData"];
            nextParams["mergeData"] = rawCol;
            if (shiftedAfterMerge !== undefined) {
              if (typeof shiftedAfterMerge === "boolean") {
                if (params["deep"] === undefined) {
                  nextParams["deep"] = shiftedAfterMerge;
                }
              } else if (
                typeof shiftedAfterMerge === "number" ||
                typeof shiftedAfterMerge === "bigint" ||
                (typeof shiftedAfterMerge === "string" &&
                  /^\s*-?\d+\s*$/.test(shiftedAfterMerge))
              ) {
                if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = shiftedAfterMerge;
                }
              } else if (
                params["conditions"] === undefined &&
                params["whereClause"] === undefined
              ) {
                nextParams["conditions"] = shiftedAfterMerge;
              } else if (params["expectedVersion"] === undefined) {
                nextParams["expectedVersion"] = params["conditions"];
                nextParams["conditions"] = shiftedAfterMerge;
              }
            }
          } else if (isRawColPathsLike) {
            const targetKey =
              pathsTargetKey === "selectPaths"
                ? "selectPaths"
                : pathsTargetKey === "path"
                  ? "path"
                  : "paths";
            if (params[targetKey] === undefined) {
              nextParams[targetKey] = rawCol;
            }
          } else if (isRawColWhereCondition || isRawColCondArray) {
            if (params["conditions"] === undefined) {
              nextParams["conditions"] = rawCol;
            }
          } else if (isRawColFilterOrCondObj) {
            if (
              pathsTargetKey === "selectPaths" &&
              params["filterPaths"] === undefined
            ) {
              nextParams["filterPaths"] = rawCol;
            } else if (params["conditions"] === undefined) {
              nextParams["conditions"] = rawCol;
            }
          } else if (isRawColWhereClauseStr) {
            if (params["whereClause"] === undefined) {
              nextParams["whereClause"] = rawCol;
            }
          } else if (isRawColOutputFormatStr) {
            if (params["outputFormat"] === undefined) {
              nextParams["outputFormat"] = rawCol;
            }
          } else if (
            rawCol !== undefined &&
            rawCol !== null &&
            (typeof rawCol !== "string" ||
              /^-?\d+$/.test(
                rawCol
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim(),
              ))
          ) {
            if (pathsTargetKey === "sampleSize") {
              if (params["sampleSize"] === undefined) {
                nextParams["sampleSize"] = rawCol;
              }
            } else if (
              pathsTargetKey === "expectedVersion" ||
              pathsTargetKey === "outputFormat"
            ) {
              if (params["expectedVersion"] === undefined) {
                nextParams["expectedVersion"] = rawCol;
              }
            } else if (params["limit"] === undefined) {
              nextParams["limit"] = rawCol;
            } else if (params["offset"] === undefined) {
              nextParams["offset"] = params["limit"];
              nextParams["limit"] = rawCol;
            }
          }
          const resolvedNext =
            pathsTargetKey === "value" ||
            pathsTargetKey === "mergeData" ||
            nextParams["conditions"] !== params["conditions"] ||
            nextParams["whereClause"] !== params["whereClause"]
              ? (resolveConditionsPolymorphism(nextParams) as Record<
                  string,
                  unknown
                >)
              : nextParams;
          return pathsTargetKey === "path" || pathsTargetKey === "value"
            ? unwrapSinglePathParam(resolvedNext)
            : resolvedNext;
        }
      }
    }
  }
  return resolveSecondaryDottedSchemaSwaps(adapter, params, rawTable, rawCol);
}
