/**
 * db-mcp - Vector Count and Stats Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanVectorToken,
  getRawObjSchema,
  getRawObjTable,
  getRawObjVecCol,
  hasObjSchemaKey,
  hasVectorColOpt,
} from "./helpers.js";

function isNumericCountStatsArg(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
  }
  return false;
}

function isWhereCountStatsString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return !/[;]|--|\/\*/.test(v) && /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(v);
}

const isWhereVecCond = (v: unknown): boolean =>
  Array.isArray(v) || isRecord(v) || isWhereCountStatsString(v) || isSetOrMap(v);

const isPlainVecIdent = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "" && !isNumericCountStatsArg(v) && !isWhereCountStatsString(v);

function hasDistinctCountStatsTable(firstStr: string, v: unknown): boolean {
  if (!isRecord(v)) return false;
  const rawTbl = v["table"] ?? v["tableName"] ?? v["table_name"] ?? v["tbl"];
  if (typeof rawTbl !== "string" || rawTbl.trim() === "") return false;
  const firstClean = cleanVectorToken(firstStr);
  const tblClean = cleanVectorToken(rawTbl);
  if (firstClean === tblClean || firstClean.endsWith(`.${tblClean}`) || tblClean.endsWith(`.${firstClean}`)) {
    return false;
  }
  return (
    "tableName" in v ||
    "table_name" in v ||
    "tbl" in v ||
    Object.keys(v).length > 1 ||
    firstClean === "main" ||
    firstClean === "temp"
  );
}

function combineCountStatsSchemaTable(args: unknown[]): unknown[] {
  if (args.length < 3 || typeof args[0] !== "string" || !isPlainVecIdent(args[1])) {
    return args;
  }
  const firstClean = cleanVectorToken(args[0]);
  const secondClean = cleanVectorToken(args[1]);
  const isFirstSchema = (firstClean === "main" || firstClean === "temp") && secondClean !== "main" && secondClean !== "temp";
  const isSecondSchema = (secondClean === "main" || secondClean === "temp") && firstClean !== "main" && firstClean !== "temp";

  if (args.slice(2).some(isPlainVecIdent)) {
    if (isPlainVecIdent(args[2])) {
      const thirdClean = cleanVectorToken(args[2]);
      const isThirdSchema = (thirdClean === "main" || thirdClean === "temp") && firstClean !== "main" && firstClean !== "temp";
      if (isThirdSchema) {
        return [`${args[2].trim()}.${args[0].trim()}`, args[1], ...args.slice(3)];
      }
      if (isSecondSchema) {
        return [`${args[1].trim()}.${args[0].trim()}`, ...args.slice(2)];
      }
      return [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
    }
    return isSecondSchema
      ? [`${args[1].trim()}.${args[0].trim()}`, ...args.slice(2)]
      : [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
  }

  const optObj = args.slice(2).find(isRecord);
  const rawTbl2 = getRawObjTable(optObj);
  const rawVecCol2 = getRawObjVecCol(optObj);
  const rawSchema2 = getRawObjSchema(optObj);
  const firstMatchesTable = rawTbl2 !== undefined && firstClean === cleanVectorToken(rawTbl2);
  const secondMatchesTable = rawTbl2 !== undefined && secondClean === cleanVectorToken(rawTbl2);
  const secondMatchesVecCol = rawVecCol2 !== undefined && secondClean === cleanVectorToken(rawVecCol2);
  const schemaMatchesSecond = !hasObjSchemaKey(optObj) || (rawSchema2 !== undefined && secondClean === cleanVectorToken(rawSchema2));
  const schemaMatchesFirst = !hasObjSchemaKey(optObj) || (rawSchema2 !== undefined && firstClean === cleanVectorToken(rawSchema2));
  const hasOptVecCol = args.slice(2).some((a) => isRecord(a) && hasVectorColOpt(a, true));

  if ((isSecondSchema || (firstMatchesTable && !secondMatchesTable && hasOptVecCol)) && schemaMatchesSecond && !secondMatchesVecCol) {
    return [`${args[1].trim()}.${args[0].trim()}`, ...args.slice(2)];
  }
  if (!firstMatchesTable && !secondMatchesVecCol && schemaMatchesFirst && (hasOptVecCol || isFirstSchema)) {
    return [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
  }
  return args;
}

function resolveVectorCountOrStatsArgs(
  initialArgs: unknown[],
  numericSlot: "dimensions" | "sampleSize",
  fallbackOrder: string[],
): { args: unknown[]; mapping: string[] | undefined } {
  const definedArgs = initialArgs.filter((a) => a !== undefined && a !== null);
  let args = definedArgs.length > 0 && definedArgs.length < initialArgs.length ? definedArgs : initialArgs;
  args = combineCountStatsSchemaTable(args);
  if (args.length < 2) {
    return { args, mapping: undefined };
  }

  const slotForIndex = new Array<string | undefined>(args.length);
  const rawSchema1 = getRawObjSchema(args[1]);
  const isSchemaFirstWithTableObj =
    args.length === 2 &&
    typeof args[0] === "string" &&
    (!hasObjSchemaKey(args[1]) || (rawSchema1 !== undefined && cleanVectorToken(args[0]) === cleanVectorToken(rawSchema1))) &&
    hasDistinctCountStatsTable(args[0], args[1]);
  slotForIndex[0] = isSchemaFirstWithTableObj ? "schema" : "table";
  const usedSlots = new Set<string>([slotForIndex[0]]);

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined || arg === null) continue;
    if (isNumericCountStatsArg(arg) && !usedSlots.has(numericSlot)) {
      slotForIndex[i] = numericSlot;
      usedSlots.add(numericSlot);
    } else if (isWhereVecCond(arg) && !usedSlots.has("conditions")) {
      slotForIndex[i] = "conditions";
      usedSlots.add("conditions");
    } else if (typeof arg === "string" && !usedSlots.has("vectorColumn")) {
      slotForIndex[i] = "vectorColumn";
      usedSlots.add("vectorColumn");
    }
  }
  for (let i = 1; i < args.length; i++) {
    if (slotForIndex[i] === undefined) {
      const nextSlot = fallbackOrder.find((s) => !usedSlots.has(s)) ?? "conditions";
      slotForIndex[i] = nextSlot;
      usedSlots.add(nextSlot);
    }
  }
  return {
    args,
    mapping: slotForIndex.filter((s): s is string => s !== undefined),
  };
}

export function normalizeVectorCountAndStats(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName === "vector" && methodName === "count") ||
    scopedKey === "vector.count" ||
    methodName === "vectorCount" ||
    scopedKey === "vector.vectorCount"
  ) {
    const resolved = resolveVectorCountOrStatsArgs(args, "dimensions", ["dimensions", "vectorColumn", "conditions"]);
    args = resolved.args;
    if (resolved.mapping !== undefined) effectiveParamMapping = resolved.mapping;
  }

  if (
    (groupName === "vector" && methodName === "stats") ||
    scopedKey === "vector.stats" ||
    methodName === "vectorStats" ||
    scopedKey === "vector.vectorStats" ||
    (groupName !== "monitoring" && methodName === "stats")
  ) {
    const resolved = resolveVectorCountOrStatsArgs(args, "sampleSize", ["vectorColumn", "sampleSize", "conditions"]);
    args = resolved.args;
    if (resolved.mapping !== undefined) effectiveParamMapping = resolved.mapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
