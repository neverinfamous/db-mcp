/**
 * Legacy / Shared Input Preprocessing & Alias Normalization for statsFrequency, statsTopN, and statsDistinct
 *
 * Delegates `preprocessTopNInput` and `preprocessDistinctInput` to the cycle-free
 * Code Mode preprocessors while retaining `preprocessFrequencyInput` for Part 5.
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  splitDottedRef,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import {
  DISTINCT_ALIAS_MAP,
  DISTINCT_SNAKE_ALIAS_MAP,
  TOP_N_ALIAS_MAP,
  TOP_N_SNAKE_ALIAS_MAP,
  coerceSelectColumns,
  coerceStatsNumber,
  coerceTopNOrderDirection,
  splitCsvOutsideQuotes,
} from "./topn-distinct-coercion.js";
import {
  preprocessDistinctCodeModeInput,
  preprocessTopNCodeModeInput,
} from "./topn-distinct-codemode-preprocess.js";

export {
  DISTINCT_ALIAS_MAP,
  DISTINCT_SNAKE_ALIAS_MAP,
  TOP_N_ALIAS_MAP,
  TOP_N_SNAKE_ALIAS_MAP,
  coerceSelectColumns,
  coerceStatsNumber,
  coerceTopNOrderDirection,
  splitCsvOutsideQuotes,
};

const COLUMN_CANDIDATE_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
] as const;

const DISTINCT_NON_SCALAR_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "where",
]);

function normalizeTwoElementTableField(preObj: Record<string, unknown>): void {
  const hasExplicitColumn = COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  if (hasExplicitColumn) {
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

function normalizeFrequencyObject(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "statsFrequency");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, DISTINCT_SNAKE_ALIAS_MAP);
  normalizeTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!DISTINCT_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  const moved = resolveAliasesMoved(preObj, DISTINCT_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, DISTINCT_ALIAS_MAP);

  if (typeof obj["table"] === "string" && isUnsetIdent(obj["column"])) {
    const split =
      splitDottedRef(obj["table"]) ??
      splitDottedRef(unquoteIdentifier(obj["table"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  } else if (typeof obj["column"] === "string" && isUnsetIdent(obj["table"])) {
    const split =
      splitDottedRef(obj["column"]) ??
      splitDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  return obj;
}

export function preprocessTopNInput(raw: unknown): unknown {
  return preprocessTopNCodeModeInput(raw);
}

export function preprocessDistinctInput(raw: unknown): unknown {
  return preprocessDistinctCodeModeInput(raw);
}

export function preprocessFrequencyInput(raw: unknown): unknown {
  return normalizeFrequencyObject(raw);
}
