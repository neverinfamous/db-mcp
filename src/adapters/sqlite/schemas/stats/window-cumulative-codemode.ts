/**
 * Code Mode preprocessing for `sqlite_window_running_total` /
 * `sqlite_stats_windowRunningTotal` and `sqlite_window_moving_avg` /
 * `sqlite_stats_windowMovingAvg`. Isolated from `src/codemode/` and `basic-count-preprocess`.
 */

import { resolveAliasesMoved } from "../../types.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
} from "./basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import { appendOrderDirection } from "./helpers.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import { WINDOW_DIRECTION_REGEX } from "./window-row-number-direct-preprocess.js";
import { ROW_NUMBER_PARTITION_CANDIDATE_KEYS } from "./window-row-number-coercion.js";
import {
  coerceWindowClauseField,
  splitRowNumberDottedRef,
} from "./window-row-number-codemode.js";
import {
  CUMULATIVE_COLUMN_CANDIDATE_KEYS,
  CUMULATIVE_DIRECTION_KEYS,
  CUMULATIVE_NON_SCALAR_KEYS,
  CUMULATIVE_ORDER_CANDIDATE_KEYS,
  WINDOW_MOVING_AVG_ALIAS_MAP,
  WINDOW_MOVING_AVG_SNAKE_ALIAS_MAP,
  WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  unwrapCumulativeCodeModeContainer,
  wasCumulativeSelectColumnsSingleString,
} from "./window-cumulative-codemode-containers.js";

export {
  WINDOW_MOVING_AVG_ALIAS_MAP,
  WINDOW_MOVING_AVG_SNAKE_ALIAS_MAP,
  WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  unwrapCumulativeCodeModeContainer,
  wasCumulativeSelectColumnsSingleString,
};

function qualifyCumulativeBuiltinPrefix(
  rawSchemaTbl: string,
  splitTable: string,
): string {
  const cleanSchema = unquoteIdentifier(rawSchemaTbl.trim()).trim();
  const rawTbl = splitTable.trim();
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
    /^["'`[].*["'`\]]$/.test(rawTbl)
    ? `${cleanSchema}.${rawTbl}`
    : `${cleanSchema}.${quoteSingleIdentifier(unquoteIdentifier(rawTbl))}`;
}

function deriveCumulativeTableFromOrderBy(obj: Record<string, unknown>): void {
  const isMissingTable = isUnsetIdent(obj["table"]);
  const rawTableStr = typeof obj["table"] === "string" ? obj["table"] : "";
  const isSchemaOnlyTable =
    rawTableStr !== "" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(rawTableStr.trim()).trim());
  if (
    (!isMissingTable && !isSchemaOnlyTable) ||
    typeof obj["orderBy"] !== "string"
  ) {
    return;
  }
  const rawOrder = obj["orderBy"].trim();
  const maskedOrder = rawOrder.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    (m) => "x".repeat(m.length),
  );
  const commaIdx = maskedOrder.indexOf(",");
  if (commaIdx === -1) {
    const splitOrder = splitRowNumberDottedRef(rawOrder);
    if (
      splitOrder !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitOrder.table.trim()).trim(),
        ))
    ) {
      obj["table"] =
        isSchemaOnlyTable && isUnsetIdent(obj["schema"])
          ? qualifyCumulativeBuiltinPrefix(rawTableStr, splitOrder.table)
          : splitOrder.table;
      obj["orderBy"] = splitOrder.column;
    }
    return;
  }

  const firstClause = rawOrder.slice(0, commaIdx).trim();
  const firstColOnly = firstClause.replace(
    /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
    "",
  );
  const unquotedFirstClause = unquoteIdentifier(firstClause);
  const unquotedFirstColOnly = unquotedFirstClause.replace(
    /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
    "",
  );
  const splitFirst =
    splitRowNumberDottedRef(firstColOnly) ??
    splitRowNumberDottedRef(unquotedFirstColOnly);
  if (
    splitFirst !== null &&
    (!isSchemaOnlyTable ||
      !/^(?:main|temp)$/i.test(
        unquoteIdentifier(splitFirst.table.trim()).trim(),
      ))
  ) {
    obj["table"] =
      isSchemaOnlyTable && isUnsetIdent(obj["schema"])
        ? qualifyCumulativeBuiltinPrefix(rawTableStr, splitFirst.table)
        : splitFirst.table;
    if (splitRowNumberDottedRef(firstColOnly) === null) {
      const modMatch =
        /(\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
          unquotedFirstClause,
        );
      const rebuiltFirst = `${splitFirst.column}${modMatch?.[1] ?? ""}`;
      obj["orderBy"] = `${rebuiltFirst},${rawOrder.slice(commaIdx + 1)}`;
    }
  }
}

function normalizeCumulativeTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitColumn = CUMULATIVE_COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  const hasExplicitOrder = CUMULATIVE_ORDER_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(coerceWindowClauseField(preObj[k])),
  );
  if (hasExplicitColumn && hasExplicitOrder) {
    unpackTwoElementTableTuple(preObj);
    return;
  }
  const unpackedTbl = isSetValue(preObj["table"])
    ? Array.from(preObj["table"])
    : preObj["table"];
  if (
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    if (["main", "temp"].includes(u0) && !["main", "temp"].includes(u1)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t0;
      preObj["table"] = t1;
    } else if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t1;
      preObj["table"] = t0;
    } else if (!hasExplicitColumn) {
      preObj["table"] = t0;
      preObj["column"] = t1;
    } else {
      preObj["table"] = t0;
      preObj["orderBy"] = t1;
    }
  }
}

function resolveCumulativeDirectionAndNullables(
  obj: Record<string, unknown>,
  extraNullableKeys: readonly string[],
): boolean {
  let resolvedDir: unknown;
  let invalidDir: unknown;
  for (const dirKey of CUMULATIVE_DIRECTION_KEYS) {
    const dv = obj[dirKey];
    if (dv !== undefined && dv !== null) {
      if (dv === INVALID_STATS_INPUT) {
        return false;
      }
      if (typeof dv !== "string") {
        invalidDir ??= dv;
      } else {
        const trimmed = dv.trim();
        const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
        if (trimmed !== "" && !WINDOW_DIRECTION_REGEX.test(clean)) {
          invalidDir ??= trimmed;
        } else if (clean !== "") {
          resolvedDir ??= clean;
        }
      }
    }
    Reflect.deleteProperty(obj, dirKey);
  }
  if (invalidDir !== undefined) {
    obj["direction"] = invalidDir;
  } else if (resolvedDir !== undefined) {
    if (!isUnsetIdent(obj["orderBy"])) {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], resolvedDir);
    } else {
      obj["direction"] = resolvedDir;
    }
  }
  if (
    typeof obj["partitionBy"] === "string" &&
    obj["partitionBy"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "partitionBy");
  }
  for (const k of [
    "partitionBy",
    "selectColumns",
    "whereClause",
    "conditions",
    "limit",
    "offset",
    ...extraNullableKeys,
  ]) {
    if (obj[k] === null) Reflect.deleteProperty(obj, k);
  }
  return true;
}

export function preprocessCumulativeWindowPreSplit(
  raw: unknown,
  methodName: "windowRunningTotal" | "windowMovingAvg" = "windowRunningTotal",
  snakeAliasMap: Readonly<
    Record<string, string>
  > = WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  aliasMap: Readonly<Record<string, string>> = WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  extraNullableKeys: readonly string[] = [],
): unknown {
  const unwrapped = unwrapCumulativeCodeModeContainer(raw, methodName);
  if (
    unwrapped === INVALID_STATS_INPUT ||
    hasDeepDirtyStatsValue(unwrapped, true)
  ) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped) || !isPlainZeroArgObject(unwrapped)) {
    return isRecord(unwrapped) ? INVALID_STATS_INPUT : unwrapped;
  }

  const preObj: Record<string, unknown> = copySafeOwnStatsProps(unwrapped);
  moveSnakeAliases(preObj, snakeAliasMap);
  normalizeCumulativeTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!CUMULATIVE_NON_SCALAR_KEYS.has(key)) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  for (const clauseKey of [
    ...CUMULATIVE_ORDER_CANDIDATE_KEYS,
    ...ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  const moved = resolveAliasesMoved(preObj, aliasMap);
  if (!isRecord(moved)) return moved;
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, aliasMap);
  if (!resolveCumulativeDirectionAndNullables(obj, extraNullableKeys)) {
    return INVALID_STATS_INPUT;
  }
  return obj;
}

export function preprocessCumulativeWindowInput(pre: unknown): unknown {
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) return pre;
  const obj: Record<string, unknown> = { ...pre };

  const isMissingTable = isUnsetIdent(obj["table"]);
  const rawTableStr = typeof obj["table"] === "string" ? obj["table"] : "";
  const isSchemaOnlyTable =
    rawTableStr !== "" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(rawTableStr.trim()).trim());
  if (
    (isMissingTable || isSchemaOnlyTable) &&
    typeof obj["column"] === "string"
  ) {
    const splitCol = splitRowNumberDottedRef(obj["column"]);
    if (
      splitCol !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitCol.table.trim()).trim(),
        ))
    ) {
      obj["table"] =
        isSchemaOnlyTable && isUnsetIdent(obj["schema"])
          ? qualifyCumulativeBuiltinPrefix(rawTableStr, splitCol.table)
          : splitCol.table;
      obj["column"] = splitCol.column;
    }
  }

  deriveCumulativeTableFromOrderBy(obj);

  if (typeof obj["table"] === "string" && isUnsetIdent(obj["column"])) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  } else if (
    typeof obj["table"] === "string" &&
    typeof obj["column"] === "string" &&
    isUnsetIdent(obj["orderBy"])
  ) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["orderBy"] = obj["column"];
      obj["column"] = split.column;
    }
  }

  if (
    typeof obj["direction"] === "string" &&
    WINDOW_DIRECTION_REGEX.test(
      obj["direction"].trim().replace(/^["'`]|["'`]$/g, "").trim(),
    ) &&
    !isUnsetIdent(obj["orderBy"])
  ) {
    obj["orderBy"] = appendOrderDirection(obj["orderBy"], obj["direction"]);
    Reflect.deleteProperty(obj, "direction");
  }

  return obj;
}

export function preprocessWindowRunningTotalPreSplit(raw: unknown): unknown {
  return preprocessCumulativeWindowPreSplit(raw, "windowRunningTotal");
}

export function preprocessWindowRunningTotalInput(raw: unknown): unknown {
  return preprocessCumulativeWindowInput(
    preprocessWindowRunningTotalPreSplit(raw),
  );
}

const MOVING_AVG_EXTRA_NULLABLE_KEYS = [
  "windowSize",
  "preceding",
  "following",
] as const;

export function preprocessWindowMovingAvgPreSplit(raw: unknown): unknown {
  return preprocessCumulativeWindowPreSplit(
    raw,
    "windowMovingAvg",
    WINDOW_MOVING_AVG_SNAKE_ALIAS_MAP,
    WINDOW_MOVING_AVG_ALIAS_MAP,
    MOVING_AVG_EXTRA_NULLABLE_KEYS,
  );
}

export function preprocessWindowMovingAvgInput(raw: unknown): unknown {
  return preprocessCumulativeWindowInput(
    preprocessWindowMovingAvgPreSplit(raw),
  );
}
