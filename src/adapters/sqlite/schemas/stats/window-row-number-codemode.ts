/**
 * Code Mode preprocessing helpers for `sqlite_window_row_number` /
 * `sqlite_stats_windowRowNumber`. Isolated from `src/codemode/`.
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  splitDottedRef,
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
import {
  ROW_NUMBER_DIRECTION_KEYS,
  ROW_NUMBER_NON_SCALAR_KEYS,
  ROW_NUMBER_ORDER_CANDIDATE_KEYS,
  ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  WINDOW_ROW_NUMBER_ALIAS_MAP,
  WINDOW_ROW_NUMBER_SNAKE_ALIAS_MAP,
  coerceWindowClauseField,
  unwrapWindowRowNumberCodeModeContainer,
} from "./window-row-number-coercion.js";

export {
  WINDOW_ROW_NUMBER_ALIAS_MAP,
  WINDOW_ROW_NUMBER_SNAKE_ALIAS_MAP,
  coerceWindowClauseField,
  unwrapWindowRowNumberCodeModeContainer,
};

export function splitRowNumberDottedRef(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedRef(val) ?? splitDottedRef(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim())
  ) {
    const inner = splitDottedRef(unquoteIdentifier(direct.column));
    if (inner !== null) {
      return {
        table: `${direct.table}.${inner.table}`,
        column: inner.column,
      };
    }
  }
  return direct;
}

function deriveRowNumberTableFromOrderBy(obj: Record<string, unknown>): void {
  const isMissingTable = isUnsetIdent(obj["table"]);
  const isSchemaOnlyTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()).trim());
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
      if (isSchemaOnlyTable && isUnsetIdent(obj["schema"])) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitOrder.table;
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
    splitDottedRef(firstColOnly) ?? splitDottedRef(unquotedFirstColOnly);
  if (
    splitFirst !== null &&
    (!isSchemaOnlyTable ||
      !/^(?:main|temp)$/i.test(
        unquoteIdentifier(splitFirst.table.trim()).trim(),
      ))
  ) {
    if (isSchemaOnlyTable && isUnsetIdent(obj["schema"])) {
      obj["schema"] = obj["table"];
    }
    obj["table"] = splitFirst.table;
    if (splitDottedRef(firstColOnly) === null) {
      const modMatch =
        /(\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
          unquotedFirstClause,
        );
      const rebuiltFirst = `${splitFirst.column}${modMatch?.[1] ?? ""}`;
      obj["orderBy"] = `${rebuiltFirst},${rawOrder.slice(commaIdx + 1)}`;
    }
  }
}

function normalizeRowNumberTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitOrder = ROW_NUMBER_ORDER_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  if (hasExplicitOrder) {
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
    preObj["table"] =
      ["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)
        ? `${t1}.${t0}`
        : `${t0}.${t1}`;
  }
}

export function preprocessWindowRowNumberPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapWindowRowNumberCodeModeContainer(raw);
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
  moveSnakeAliases(preObj, WINDOW_ROW_NUMBER_SNAKE_ALIAS_MAP);
  normalizeRowNumberTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!ROW_NUMBER_NON_SCALAR_KEYS.has(key)) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  for (const clauseKey of [
    ...ROW_NUMBER_ORDER_CANDIDATE_KEYS,
    ...ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  const moved = resolveAliasesMoved(preObj, WINDOW_ROW_NUMBER_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, WINDOW_ROW_NUMBER_ALIAS_MAP);

  let resolvedDir: unknown;
  let invalidDir: unknown;
  for (const dirKey of ROW_NUMBER_DIRECTION_KEYS) {
    const dv = obj[dirKey];
    if (dv !== undefined && dv !== null) {
      if (dv === INVALID_STATS_INPUT) {
        return INVALID_STATS_INPUT;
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
    if (isUnsetIdent(obj["orderBy"])) {
      obj["direction"] = resolvedDir;
    } else {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], resolvedDir);
    }
  }
  if (
    typeof obj["partitionBy"] === "string" &&
    obj["partitionBy"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "partitionBy");
  }

  return obj;
}

export function preprocessWindowRowNumberInput(raw: unknown): unknown {
  const pre = preprocessWindowRowNumberPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };
  deriveRowNumberTableFromOrderBy(obj);
  if (typeof obj["table"] === "string" && isUnsetIdent(obj["orderBy"])) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["orderBy"] = split.column;
    }
  }
  if (
    typeof obj["direction"] === "string" &&
    WINDOW_DIRECTION_REGEX.test(obj["direction"].trim()) &&
    typeof obj["orderBy"] === "string" &&
    obj["orderBy"].trim() !== ""
  ) {
    obj["orderBy"] = appendOrderDirection(obj["orderBy"], obj["direction"]);
    Reflect.deleteProperty(obj, "direction");
  }
  return obj;
}
