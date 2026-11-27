/**
 * Code Mode container unwrapping and preprocessing for `sqlite_window_rank` /
 * `sqlite_stats_windowRank`. Isolated from `src/codemode/`.
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  DECIMAL_NUMBER_REGEX,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
} from "./basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import { appendOrderDirection } from "./helpers.js";
import { unwrapStatsContainerGeneric } from "./outliers-reg-coercion.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import {
  WINDOW_PARTITION_CANDIDATE_KEYS,
  deriveWindowTableFromOrderBy,
} from "./window-common-fields.js";
import { WINDOW_DIRECTION_REGEX } from "./window-row-number-direct-preprocess.js";
import {
  coerceWindowClauseField,
  splitRowNumberDottedRef,
} from "./window-row-number-codemode.js";
import {
  RANK_DIRECTION_KEYS,
  RANK_NON_SCALAR_KEYS,
  RANK_OPTIONS_KEY_SET,
  RANK_ORDER_CANDIDATE_KEYS,
  WINDOW_RANK_ALIAS_MAP,
  WINDOW_RANK_SNAKE_ALIAS_MAP,
  WINDOW_RANK_TYPE_MAP,
  coerceWindowRankType,
} from "./window-rank-coercion.js";

export {
  WINDOW_RANK_ALIAS_MAP,
  WINDOW_RANK_SNAKE_ALIAS_MAP,
  WINDOW_RANK_TYPE_MAP,
  coerceWindowRankType,
};

function isRankTypeToken(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const normalized = v
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return WINDOW_RANK_TYPE_MAP.has(normalized);
}

function isRankWhereString(v: unknown): boolean {
  return (
    typeof v === "string" &&
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v)
  );
}

function isRankNumericToken(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return DECIMAL_NUMBER_REGEX.test(s);
  }
  return false;
}

function isRankStringArray(v: unknown): boolean {
  const arr = isSetValue(v) ? Array.from(v) : Array.isArray(v) ? v : null;
  return (
    arr !== null &&
    arr.length > 0 &&
    arr.every((item) => typeof item === "string")
  );
}

function mapWindowRankPositionalTuple(
  tupleArr: unknown[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  let orderCandidate: unknown;
  let partitionCandidate: unknown;

  for (let i = 1; i < tupleArr.length; i++) {
    const arg = tupleArr[i];
    if (isRecord(arg)) {
      const keys = Object.keys(arg);
      if (
        i === tupleArr.length - 1 &&
        keys.some((k) => RANK_OPTIONS_KEY_SET.has(k))
      ) {
        const opts = copySafeOwnStatsProps(arg);
        const hasExplicitOrder = RANK_ORDER_CANDIDATE_KEYS.some(
          (k) => opts[k] !== undefined,
        );
        if (
          hasExplicitOrder &&
          orderCandidate !== undefined &&
          partitionCandidate === undefined
        ) {
          partitionCandidate = orderCandidate;
          orderCandidate = undefined;
        }
        Object.assign(out, opts);
      } else if (out["conditions"] === undefined) {
        out["conditions"] = arg;
      }
      continue;
    }
    if (isRankNumericToken(arg)) {
      if (out["limit"] === undefined) out["limit"] = arg;
      else if (out["offset"] === undefined) out["offset"] = arg;
    } else if (isRankTypeToken(arg) && out["rankType"] === undefined) {
      out["rankType"] = arg;
    } else if (
      typeof arg === "string" &&
      WINDOW_DIRECTION_REGEX.test(
        arg.trim().replace(/^["'`]|["'`]$/g, "").trim(),
      ) &&
      out["direction"] === undefined
    ) {
      out["direction"] = arg;
    } else if (isRankWhereString(arg) && out["conditions"] === undefined) {
      out["conditions"] = arg;
    } else if (orderCandidate === undefined && out["orderBy"] === undefined) {
      orderCandidate = arg;
    } else if (isRankStringArray(arg) && out["selectColumns"] === undefined) {
      out["selectColumns"] = arg;
    } else if (partitionCandidate === undefined && out["partitionBy"] === undefined) {
      partitionCandidate = arg;
    } else if (out["selectColumns"] === undefined) {
      out["selectColumns"] = arg;
    }
  }

  if (orderCandidate !== undefined && out["orderBy"] === undefined) {
    out["orderBy"] = orderCandidate;
  }
  if (partitionCandidate !== undefined && out["partitionBy"] === undefined) {
    out["partitionBy"] = partitionCandidate;
  }
  return out;
}

/** Unwrap Code Mode Map/Set/Array containers for `windowRank`. */
export function unwrapWindowRankCodeModeContainer(raw: unknown): unknown {
  return unwrapStatsContainerGeneric(raw, mapWindowRankPositionalTuple);
}

function normalizeRankTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitOrder = RANK_ORDER_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(coerceWindowClauseField(preObj[k])),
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
    if (["main", "temp"].includes(u0) && !["main", "temp"].includes(u1)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t0;
      preObj["table"] = t1;
    } else if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t1;
      preObj["table"] = t0;
    } else {
      preObj["table"] = t0;
      preObj["orderBy"] = t1;
    }
  }
}

export function preprocessWindowRankPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapWindowRankCodeModeContainer(raw);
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
  moveSnakeAliases(preObj, WINDOW_RANK_SNAKE_ALIAS_MAP);
  normalizeRankTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!RANK_NON_SCALAR_KEYS.has(key)) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  for (const clauseKey of [
    ...RANK_ORDER_CANDIDATE_KEYS,
    ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  const moved = resolveAliasesMoved(preObj, WINDOW_RANK_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, WINDOW_RANK_ALIAS_MAP);

  let resolvedDir: unknown;
  let invalidDir: unknown;
  for (const dirKey of RANK_DIRECTION_KEYS) {
    const dv = obj[dirKey];
    if (dv !== undefined && dv !== null) {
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
  if (obj["rankType"] === null) {
    Reflect.deleteProperty(obj, "rankType");
  }

  return obj;
}

export function preprocessWindowRankInput(raw: unknown): unknown {
  const pre = preprocessWindowRankPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };
  deriveWindowTableFromOrderBy(obj);
  if (typeof obj["table"] === "string" && isUnsetIdent(obj["orderBy"])) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["orderBy"] = split.column;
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
