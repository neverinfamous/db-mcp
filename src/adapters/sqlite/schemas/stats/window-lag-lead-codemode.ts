/**
 * Code Mode container unwrapping & preprocessing for `sqlite_window_lag_lead`
 * and `sqlite_stats_windowLagLead`. Isolated from `src/codemode/`.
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
  WINDOW_COLUMN_CANDIDATE_KEYS,
  WINDOW_ORDER_CANDIDATE_KEYS,
  WINDOW_PARTITION_CANDIDATE_KEYS,
  WINDOW_SELECT_COL_KEYS,
  deriveWindowTableFromOrderBy,
  qualifyBuiltinSchemaPrefix,
} from "./window-common-fields.js";
import { WINDOW_DIRECTION_REGEX } from "./window-row-number-direct-preprocess.js";
import {
  coerceWindowClauseField,
  splitRowNumberDottedRef,
} from "./window-row-number-codemode.js";
import {
  WINDOW_LAG_LEAD_ALIAS_MAP,
  WINDOW_LAG_LEAD_SNAKE_ALIAS_MAP,
  isLagLeadOrderModifier,
} from "./window-lag-lead-coercion.js";

const LAG_LEAD_NON_SCALAR_KEYS = new Set<string>([
  ...WINDOW_ORDER_CANDIDATE_KEYS,
  ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ...WINDOW_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

const LAG_LEAD_OPTIONS_KEY_SET = new Set<string>([
  "table",
  "tableName",
  "table_name",
  "schema",
  "database",
  "db",
  "alias",
  ...WINDOW_COLUMN_CANDIDATE_KEYS,
  "column_name",
  "target_column",
  "value_column",
  ...WINDOW_ORDER_CANDIDATE_KEYS,
  "order_by",
  "sort_by",
  "order_column",
  "sort_column",
  "direction",
  "operation",
  "type",
  "method",
  "function",
  "func",
  "mode",
  "orderDirection",
  "order_direction",
  "sortOrder",
  "sort_order",
  "dir",
  "offset",
  "lagOffset",
  "lag_offset",
  "leadOffset",
  "lead_offset",
  "step",
  "shift",
  "defaultValue",
  "default_value",
  "default",
  "fallback",
  ...WINDOW_PARTITION_CANDIDATE_KEYS,
  "partition_by",
  "partition_column",
  "group_by",
  "group_by_column",
  "group_column",
  ...WINDOW_SELECT_COL_KEYS,
  "select_columns",
  "include_columns",
  "return_columns",
  "column_names",
  "select_column",
  "limit",
  "n",
  "top",
  "max",
  "count",
  "maxResults",
  "maxRows",
  "max_results",
  "max_rows",
  "pageOffset",
  "page_offset",
  "skip",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
]);

function isLagLeadOpToken(v: unknown): boolean {
  return (
    typeof v === "string" &&
    /^(lag|lead)$/i.test(v.trim().replace(/^["'`]|["'`]$/g, "").trim())
  );
}

function isLagLeadWhereString(v: unknown): boolean {
  return (
    typeof v === "string" &&
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v)
  );
}

function isLagLeadNumericToken(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return DECIMAL_NUMBER_REGEX.test(s);
  }
  return false;
}

function isLagLeadStringArray(v: unknown): boolean {
  const arr = isSetValue(v) ? Array.from(v) : Array.isArray(v) ? v : null;
  return (
    arr !== null &&
    arr.length > 0 &&
    arr.every((item) => typeof item === "string")
  );
}

function mapWindowLagLeadPositionalTuple(
  tupleArr: unknown[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  if (tupleArr[1] !== undefined) out["column"] = tupleArr[1];
  if (tupleArr[2] !== undefined) {
    if (isRecord(tupleArr[2])) {
      Object.assign(out, copySafeOwnStatsProps(tupleArr[2]));
      return out;
    }
    out["orderBy"] = tupleArr[2];
  }

  for (let i = 3; i < tupleArr.length; i++) {
    const arg = tupleArr[i];
    if (isRecord(arg)) {
      const keys = Object.keys(arg);
      if (
        i === tupleArr.length - 1 &&
        keys.some((k) => LAG_LEAD_OPTIONS_KEY_SET.has(k))
      ) {
        Object.assign(out, copySafeOwnStatsProps(arg));
      } else if (!("conditions" in out)) {
        out["conditions"] = arg;
      }
      continue;
    }
    if (isLagLeadOpToken(arg) && !("direction" in out)) {
      out["direction"] = arg;
    } else if (isLagLeadOrderModifier(arg) && !("orderDirection" in out)) {
      out["orderDirection"] = arg;
    } else if (isLagLeadStringArray(arg) && !("selectColumns" in out)) {
      out["selectColumns"] = arg;
    } else if (
      (Array.isArray(arg) || isLagLeadWhereString(arg)) &&
      !("conditions" in out)
    ) {
      out["conditions"] = arg;
    } else if (
      (typeof arg === "boolean" || arg === null) &&
      !("defaultValue" in out)
    ) {
      out["defaultValue"] = arg;
    } else if (isLagLeadNumericToken(arg)) {
      if ("selectColumns" in out || "conditions" in out) {
        if (!("limit" in out)) out["limit"] = arg;
        else if (!("pageOffset" in out)) out["pageOffset"] = arg;
        else if (!("offset" in out)) out["offset"] = arg;
        else if (!("defaultValue" in out)) out["defaultValue"] = arg;
      } else if (!("offset" in out)) {
        out["offset"] = arg;
      } else if (!("defaultValue" in out)) {
        out["defaultValue"] = arg;
      } else if (!("limit" in out)) {
        out["limit"] = arg;
      } else if (!("pageOffset" in out)) {
        out["pageOffset"] = arg;
      }
    } else if (typeof arg === "string") {
      if ("offset" in out && !("defaultValue" in out)) {
        out["defaultValue"] = arg;
      } else if (!("partitionBy" in out)) {
        out["partitionBy"] = arg;
      } else if (!("defaultValue" in out)) {
        out["defaultValue"] = arg;
      } else if (!("selectColumns" in out)) {
        out["selectColumns"] = arg;
      } else if (!("conditions" in out)) {
        out["conditions"] = arg;
      }
    } else if (!("conditions" in out)) {
      out["conditions"] = arg;
    }
  }
  return out;
}

/** Unwrap Code Mode Map/Set/Array containers for `windowLagLead`. */
export function unwrapWindowLagLeadCodeModeContainer(raw: unknown): unknown {
  return unwrapStatsContainerGeneric(raw, mapWindowLagLeadPositionalTuple);
}

function normalizeLagLeadTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitColumn = WINDOW_COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  const hasExplicitOrder = WINDOW_ORDER_CANDIDATE_KEYS.some(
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

export function preprocessWindowLagLeadPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapWindowLagLeadCodeModeContainer(raw);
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
  moveSnakeAliases(preObj, WINDOW_LAG_LEAD_SNAKE_ALIAS_MAP);
  normalizeLagLeadTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!LAG_LEAD_NON_SCALAR_KEYS.has(key)) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  for (const clauseKey of [
    ...WINDOW_ORDER_CANDIDATE_KEYS,
    ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  if (isLagLeadOrderModifier(preObj["direction"])) {
    if (isUnsetIdent(preObj["orderDirection"])) {
      preObj["orderDirection"] = preObj["direction"];
    }
    Reflect.deleteProperty(preObj, "direction");
  }
  if (isLagLeadOrderModifier(preObj["dir"])) {
    if (
      isUnsetIdent(preObj["orderDirection"]) &&
      isUnsetIdent(preObj["sortOrder"])
    ) {
      preObj["orderDirection"] = preObj["dir"];
    }
    Reflect.deleteProperty(preObj, "dir");
  }

  const moved = resolveAliasesMoved(preObj, WINDOW_LAG_LEAD_ALIAS_MAP);
  if (!isRecord(moved)) return moved;
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, WINDOW_LAG_LEAD_ALIAS_MAP);

  let resolvedOrderDir: unknown;
  let invalidOrderDir: unknown;
  for (const orderDirKey of ["orderDirection", "sortOrder"] as const) {
    const dv = obj[orderDirKey];
    if (dv !== undefined && dv !== null) {
      if (typeof dv !== "string") {
        invalidOrderDir ??= dv;
      } else {
        const trimmed = dv.trim();
        const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
        if (trimmed !== "" && !WINDOW_DIRECTION_REGEX.test(clean)) {
          invalidOrderDir ??= trimmed;
        } else if (clean !== "") {
          resolvedOrderDir ??= clean;
        }
      }
    }
    Reflect.deleteProperty(obj, orderDirKey);
  }
  if (invalidOrderDir !== undefined) {
    obj["orderDirection"] = invalidOrderDir;
  } else if (resolvedOrderDir !== undefined) {
    if (!isUnsetIdent(obj["orderBy"])) {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], resolvedOrderDir);
    } else {
      obj["orderDirection"] = resolvedOrderDir;
    }
  }

  if (
    typeof obj["partitionBy"] === "string" &&
    obj["partitionBy"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "partitionBy");
  }
  for (const k of [
    "direction",
    "offset",
    "partitionBy",
    "selectColumns",
    "whereClause",
    "conditions",
    "limit",
    "pageOffset",
  ]) {
    if (obj[k] === null) Reflect.deleteProperty(obj, k);
  }

  return obj;
}

export function preprocessWindowLagLeadInput(raw: unknown): unknown {
  const pre = preprocessWindowLagLeadPreSplit(raw);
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
          ? qualifyBuiltinSchemaPrefix(rawTableStr, splitCol.table)
          : splitCol.table;
      obj["column"] = splitCol.column;
    }
  }

  deriveWindowTableFromOrderBy(obj);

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
    typeof obj["orderDirection"] === "string" &&
    WINDOW_DIRECTION_REGEX.test(
      obj["orderDirection"].trim().replace(/^["'`]|["'`]$/g, "").trim(),
    ) &&
    !isUnsetIdent(obj["orderBy"])
  ) {
    obj["orderBy"] = appendOrderDirection(
      obj["orderBy"],
      obj["orderDirection"],
    );
    Reflect.deleteProperty(obj, "orderDirection");
  }

  return obj;
}
