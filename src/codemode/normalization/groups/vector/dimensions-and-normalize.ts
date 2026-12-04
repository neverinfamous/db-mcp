/**
 * db-mcp - Vector Dimensions and Normalize Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanVectorToken,
  getRawObjSchema,
  getRawObjTable,
  getRawObjVecCol,
  hasObjSchemaKey,
  hasVectorColOpt,
  isSqliteSchemaName,
} from "./helpers.js";

function hasDistinctDimTableInObj(firstStr: string, v: unknown): boolean {
  if (!isRecord(v)) return false;
  const rawTbl = getRawObjTable(v);
  if (rawTbl === undefined) return false;
  const firstClean = cleanVectorToken(firstStr);
  const tblClean = cleanVectorToken(rawTbl);
  if (firstClean === tblClean || firstClean.endsWith(`.${tblClean}`) || tblClean.endsWith(`.${firstClean}`)) {
    return false;
  }
  return (
    "table" in v ||
    "tableName" in v ||
    "table_name" in v ||
    "tbl" in v ||
    hasVectorColOpt(v) ||
    isSqliteSchemaName(firstClean)
  );
}

function resolveThreeDimStringArgs(
  args: unknown[],
  arg0: string,
  arg1: string,
  arg2: string,
  firstClean: string,
  isSecondSchema: boolean,
): unknown[] {
  const thirdClean = cleanVectorToken(arg2);
  const isThirdSchema =
    (thirdClean === "main" || thirdClean === "temp") &&
    firstClean !== "main" &&
    firstClean !== "temp";
  if (isThirdSchema) {
    return [`${arg2.trim()}.${arg0.trim()}`, arg1, ...args.slice(3)];
  }
  if (isSecondSchema) {
    return [`${arg1.trim()}.${arg0.trim()}`, arg2, ...args.slice(3)];
  }
  return [`${arg0.trim()}.${arg1.trim()}`, ...args.slice(2)];
}

function resolveThreeDimRecordArgs(
  args: unknown[],
  arg0: string,
  arg1: string,
  rec: Record<string, unknown>,
  firstClean: string,
  secondClean: string,
  isFirstSchema: boolean,
  isSecondSchema: boolean,
): unknown[] {
  const rawTbl2 = getRawObjTable(rec);
  const rawVecCol2 = getRawObjVecCol(rec);
  const rawSchema2 = getRawObjSchema(rec);
  const firstMatchesTable = rawTbl2 !== undefined && firstClean === cleanVectorToken(rawTbl2);
  const secondMatchesTable = rawTbl2 !== undefined && secondClean === cleanVectorToken(rawTbl2);
  const secondMatchesVecCol = rawVecCol2 !== undefined && secondClean === cleanVectorToken(rawVecCol2);
  const schemaMatchesSecond =
    !hasObjSchemaKey(rec) || (rawSchema2 !== undefined && secondClean === cleanVectorToken(rawSchema2));
  const schemaMatchesFirst =
    !hasObjSchemaKey(rec) || (rawSchema2 !== undefined && firstClean === cleanVectorToken(rawSchema2));
  if (
    (isSecondSchema || (firstMatchesTable && !secondMatchesTable && hasVectorColOpt(rec))) &&
    schemaMatchesSecond &&
    !secondMatchesVecCol
  ) {
    return [`${arg1.trim()}.${arg0.trim()}`, ...args.slice(2)];
  }
  if (!firstMatchesTable && !secondMatchesVecCol && schemaMatchesFirst && (hasVectorColOpt(rec) || isFirstSchema)) {
    return [`${arg0.trim()}.${arg1.trim()}`, ...args.slice(2)];
  }
  return args;
}

function preprocessDimensionsArgs(
  initialArgs: unknown[],
  initialMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } {
  const definedDimArgs = initialArgs.filter((a) => a !== undefined && a !== null);
  let args = definedDimArgs.length > 0 && definedDimArgs.length < initialArgs.length ? definedDimArgs : initialArgs;
  let effectiveParamMapping = initialMapping;

  if (args.length === 2 && typeof args[0] === "string" && isRecord(args[1]) && hasDistinctDimTableInObj(args[0], args[1])) {
    const rawSchema = getRawObjSchema(args[1]);
    if (!hasObjSchemaKey(args[1]) || (rawSchema !== undefined && cleanVectorToken(args[0]) === cleanVectorToken(rawSchema))) {
      effectiveParamMapping = ["schema", "vectorColumn"];
    } else if (!hasVectorColOpt(args[1])) {
      effectiveParamMapping = ["vectorColumn"];
    }
    return { args, effectiveParamMapping };
  }
  if (args.length >= 3 && typeof args[0] === "string" && typeof args[1] === "string") {
    const firstClean = cleanVectorToken(args[0]);
    const secondClean = cleanVectorToken(args[1]);
    const isFirstSchema = (firstClean === "main" || firstClean === "temp") && secondClean !== "main" && secondClean !== "temp";
    const isSecondSchema = (secondClean === "main" || secondClean === "temp") && firstClean !== "main" && firstClean !== "temp";
    if (typeof args[2] === "string") {
      args = resolveThreeDimStringArgs(args, args[0], args[1], args[2], firstClean, isSecondSchema);
    } else if (isRecord(args[2])) {
      args = resolveThreeDimRecordArgs(args, args[0], args[1], args[2], firstClean, secondClean, isFirstSchema, isSecondSchema);
    }
  }
  return { args, effectiveParamMapping };
}

function isSpreadNormalizeElem(a: unknown): boolean {
  if (typeof a === "number") return true;
  if (typeof a === "bigint" && a >= BigInt(Number.MIN_SAFE_INTEGER) && a <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return true;
  }
  if (typeof a === "string") {
    const t = a.trim();
    const unquoted =
      t.length >= 2 &&
      ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) || (t.startsWith("`") && t.endsWith("`")))
        ? t.slice(1, -1).trim()
        : t;
    return unquoted !== "" && !/^0[xbo]/i.test(unquoted) && Number.isFinite(Number(unquoted));
  }
  return false;
}

function preprocessNormalizeArgs(initialArgs: unknown[]): unknown[] {
  const definedNormArgs = initialArgs.filter((a) => a !== undefined && a !== null);
  const args = definedNormArgs.length > 0 && definedNormArgs.length < initialArgs.length ? definedNormArgs : initialArgs;
  if (args.every(isSpreadNormalizeElem)) return [args];
  if (args.length >= 3 && isRecord(args[args.length - 1]) && args.slice(0, -1).every(isSpreadNormalizeElem)) {
    return [args.slice(0, -1), args[args.length - 1]];
  }
  return args;
}

function resolveVectorDistanceResult(initialArgs: unknown[]): Record<string, unknown> {
  const nonNullArgs = initialArgs.filter((a) => a !== undefined && a !== null);
  const definedArgs = nonNullArgs.length > 0 ? nonNullArgs : initialArgs.filter((a) => a !== undefined);
  if (definedArgs.length === 0) return {};
  if (definedArgs.length === 1) return { vector1: definedArgs[0] };
  if (definedArgs.length === 2) return { vector1: definedArgs[0], vector2: definedArgs[1] };
  if (definedArgs.length === 3) {
    return { vector1: definedArgs[0], vector2: definedArgs[1], metric: definedArgs[2] };
  }
  return { vector1: definedArgs[0], vector2: definedArgs[1], metric: definedArgs[2], extraOptions: definedArgs.slice(3) };
}

export function normalizeVectorDimensionsAndNormalize(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName === "vector" && methodName === "dimensions") ||
    scopedKey === "vector.dimensions" ||
    methodName === "vectorDimensions" ||
    scopedKey === "vector.vectorDimensions"
  ) {
    const resolved = preprocessDimensionsArgs(args, effectiveParamMapping);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  if (
    ((groupName === "vector" && methodName === "normalize") ||
      scopedKey === "vector.normalize" ||
      methodName === "vectorNormalize" ||
      scopedKey === "vector.vectorNormalize") &&
    args.length >= 2
  ) {
    args = preprocessNormalizeArgs(args);
  }

  if (
    (groupName === "vector" && (methodName === "distance" || methodName === "dist")) ||
    scopedKey === "vector.distance" ||
    scopedKey === "vector.dist" ||
    methodName === "vectorDistance" ||
    scopedKey === "vector.vectorDistance"
  ) {
    return resolveVectorDistanceResult(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
