/**
 * Code Mode preprocessing helpers for `sqlite_stats_hypothesis`.
 * Resolves camelCase and snake_case aliases, unpacks Map/Set containers,
 * dotted `table.column` shorthands, and `columns` 1/2/3-element tuple/CSV shorthands.
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  splitDottedRef,
} from "./basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import {
  HYPOTHESIS_ALIAS_MAP,
  HYPOTHESIS_SNAKE_ALIAS_MAP,
  TEST_TYPE_MAP,
  coerceHypothesisColumnsField,
  coerceHypothesisExpectedMean,
  coerceHypothesisTestType,
  unwrapHypothesisCodeModeContainer,
} from "./hypothesis-coercion.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  parseCorrelationColumnsList,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";

export {
  HYPOTHESIS_ALIAS_MAP,
  HYPOTHESIS_SNAKE_ALIAS_MAP,
  TEST_TYPE_MAP,
  coerceHypothesisColumnsField,
  coerceHypothesisExpectedMean,
  coerceHypothesisTestType,
  unwrapHypothesisCodeModeContainer,
};

const HYPOTHESIS_COLUMN_CANDIDATE_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
  "column1",
  "col1",
  "field1",
  "columnName1",
  "columns",
  "cols",
] as const;

const HYPOTHESIS_NON_SCALAR_KEYS = new Set<string>([
  "columns",
  "cols",
  "conditions",
  "condition",
  "filter",
  "where",
]);

export function splitHypothesisDottedRef(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedRef(val) ?? splitDottedRef(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim()) &&
    ["main", "temp"].includes(
      unquoteIdentifier(direct.table.trim()).trim().toLowerCase(),
    )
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

function normalizeHypothesisTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitColumn = HYPOTHESIS_COLUMN_CANDIDATE_KEYS.some(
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

export function preprocessHypothesisPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapHypothesisCodeModeContainer(raw);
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
  moveSnakeAliases(preObj, HYPOTHESIS_SNAKE_ALIAS_MAP);
  normalizeHypothesisTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!HYPOTHESIS_NON_SCALAR_KEYS.has(key)) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  if ("cols" in preObj) {
    const colsVal = preObj["cols"];
    if (colsVal === null || colsVal === undefined) {
      Reflect.deleteProperty(preObj, "cols");
    } else if (preObj["columns"] === undefined || preObj["columns"] === null) {
      preObj["columns"] = colsVal;
      Reflect.deleteProperty(preObj, "cols");
    }
  }
  if (preObj["columns"] === null) {
    Reflect.deleteProperty(preObj, "columns");
  }

  const moved = resolveAliasesMoved(preObj, HYPOTHESIS_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, HYPOTHESIS_ALIAS_MAP);
  for (const optCol of ["column2", "groupColumn"]) {
    const val = obj[optCol];
    if (
      typeof val === "string" &&
      unquoteIdentifier(val.trim()).trim() === ""
    ) {
      Reflect.deleteProperty(obj, optCol);
    }
  }
  return obj;
}

function applyHypothesisColumnsList(
  obj: Record<string, unknown>,
  coercedType: unknown,
): void {
  if (obj["columns"] === undefined) return;
  const parsedCols = parseCorrelationColumnsList(obj["columns"]);
  const hasTbl = !isUnsetIdent(obj["table"]);
  const isSchemaOnlyTbl =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()).trim());
  const hasCol1 = !isUnsetIdent(obj["column"]);
  const hasCol2 = !isUnsetIdent(obj["column2"]);
  const hasGrp = !isUnsetIdent(obj["groupColumn"]);

  if (parsedCols === null || parsedCols.length === 0 || parsedCols.length > 3) {
    if (parsedCols !== null) obj["columns"] = parsedCols;
    return;
  }
  if ((!hasTbl || isSchemaOnlyTbl) && parsedCols.length === 3) {
    if (isSchemaOnlyTbl && isUnsetIdent(obj["schema"])) {
      obj["schema"] = obj["table"];
    }
    obj["table"] = parsedCols[0];
    if (!hasCol1) obj["column"] = parsedCols[1];
    if (coercedType === "chi_square") {
      if (!hasGrp) obj["groupColumn"] = parsedCols[2];
    } else if (!hasCol2) {
      obj["column2"] = parsedCols[2];
    }
    Reflect.deleteProperty(obj, "columns");
    return;
  }
  if (
    (!hasTbl || isSchemaOnlyTbl) &&
    parsedCols.length === 2 &&
    coercedType === "ttest_one" &&
    parsedCols[0] !== undefined &&
    !parsedCols[0].includes(".")
  ) {
    if (isSchemaOnlyTbl && isUnsetIdent(obj["schema"])) {
      obj["schema"] = obj["table"];
    }
    obj["table"] = parsedCols[0];
    if (!hasCol1) obj["column"] = parsedCols[1];
    Reflect.deleteProperty(obj, "columns");
    return;
  }
  if (parsedCols.length === 2) {
    if (coercedType === "chi_square") {
      if (!hasCol1) obj["column"] = parsedCols[0];
      if (!hasGrp) obj["groupColumn"] = parsedCols[1];
      Reflect.deleteProperty(obj, "columns");
    } else if (coercedType === "ttest_two") {
      if (!hasCol1) obj["column"] = parsedCols[0];
      if (!hasCol2) obj["column2"] = parsedCols[1];
      Reflect.deleteProperty(obj, "columns");
    } else {
      obj["columns"] = parsedCols;
    }
    return;
  }
  if (parsedCols.length === 1) {
    if (!hasCol1) obj["column"] = parsedCols[0];
    Reflect.deleteProperty(obj, "columns");
  }
}

export function preprocessHypothesisInput(raw: unknown): unknown {
  const pre = preprocessHypothesisPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };
  const coercedType = coerceHypothesisTestType(obj["testType"]);
  applyHypothesisColumnsList(obj, coercedType);

  if (coercedType === "chi_square") {
    if (isUnsetIdent(obj["groupColumn"]) && !isUnsetIdent(obj["column2"])) {
      obj["groupColumn"] = obj["column2"];
      Reflect.deleteProperty(obj, "column2");
    }
  }

  const isMissingTbl = isUnsetIdent(obj["table"]);
  const isSchemaOnlyTbl =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()).trim());
  if ((isMissingTbl || isSchemaOnlyTbl) && typeof obj["column"] === "string") {
    const splitCol = splitHypothesisDottedRef(obj["column"]);
    if (
      splitCol !== null &&
      (!isSchemaOnlyTbl ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitCol.table.trim()).trim(),
        ))
    ) {
      if (isSchemaOnlyTbl && isUnsetIdent(obj["schema"])) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitCol.table;
      obj["column"] = splitCol.column;
    }
  } else if (typeof obj["table"] === "string" && isUnsetIdent(obj["column"])) {
    const splitTbl = splitHypothesisDottedRef(obj["table"]);
    if (splitTbl !== null) {
      obj["table"] = splitTbl.table;
      obj["column"] = splitTbl.column;
    }
  }

  return obj;
}
