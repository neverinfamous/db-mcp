/**
 * db-mcp - Vector Count and Stats Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

function resolveVectorCountOrStatsArgs(
  initialArgs: unknown[],
  numericSlot: "dimensions" | "sampleSize",
  fallbackOrder: string[],
): { args: unknown[]; mapping: string[] | undefined } {
  let args = initialArgs;
  const definedArgs = initialArgs.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length > 0 && definedArgs.length < initialArgs.length) {
    args = definedArgs;
  }
  const isNumericArg = (v: unknown): boolean => {
    if (typeof v === "number" || typeof v === "bigint") return true;
    if (typeof v === "string") {
      const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
      return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
    }
    return false;
  };
  const isWhereString = (v: unknown): boolean => {
    if (typeof v !== "string") return false;
    const trimmed = v.trim();
    if (
      (trimmed.startsWith("[") &&
        trimmed.endsWith("]") &&
        trimmed.includes("{")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      return true;
    }
    return (
      !/[;]|--|\/\*/.test(v) &&
      /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(v)
    );
  };
  const isWhereCond = (v: unknown): boolean =>
    Array.isArray(v) ||
    isRecord(v) ||
    isWhereString(v) ||
    v instanceof Set ||
    v instanceof Map ||
    Object.prototype.toString.call(v) === "[object Set]" ||
    Object.prototype.toString.call(v) === "[object Map]";
  const isPlainIdentifierStr = (v: unknown): v is string =>
    typeof v === "string" &&
    v.trim() !== "" &&
    !isNumericArg(v) &&
    !isWhereString(v);
  const hasVecColOpt = (v: unknown): boolean =>
    isRecord(v) &&
    ("vectorColumn" in v ||
      "vector_column" in v ||
      "vectorCol" in v ||
      "vecCol" in v ||
      "vec_col" in v ||
      "embeddingColumn" in v ||
      "embedding_column" in v ||
      "embeddingCol" in v ||
      "embedding_col" in v ||
      "vecColumn" in v ||
      "vec_column" in v ||
      (Object.keys(v).length > 1 && ("column" in v || "col" in v)));
  const getRawTableInObj = (v: unknown): string | undefined => {
    if (!isRecord(v)) return undefined;
    const raw =
      v["table"] ??
      v["tableName"] ??
      v["table_name"] ??
      v["tbl"] ??
      v["name"];
    return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
  };
  const getRawVecColInObj = (v: unknown): string | undefined => {
    if (!isRecord(v)) return undefined;
    const raw =
      v["vectorColumn"] ??
      v["vector_column"] ??
      v["vectorCol"] ??
      v["vecCol"] ??
      v["vec_col"] ??
      v["embeddingColumn"] ??
      v["embedding_column"] ??
      v["embeddingCol"] ??
      v["embedding_col"] ??
      v["vecColumn"] ??
      v["vec_column"] ??
      v["column"] ??
      v["col"];
    return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
  };
  const getRawSchemaInObj = (v: unknown): string | undefined => {
    if (!isRecord(v)) return undefined;
    const raw = v["schema"] ?? v["database"] ?? v["db"] ?? v["alias"];
    return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
  };
  const cleanVecToken = (s: string): string =>
    s
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
  const hasSchemaInObj = (v: unknown): boolean =>
    isRecord(v) &&
    ("schema" in v || "database" in v || "db" in v || "alias" in v);
  const hasDistinctTableInObj = (firstStr: string, v: unknown): boolean => {
    if (!isRecord(v)) return false;
    const rawTbl =
      v["table"] ?? v["tableName"] ?? v["table_name"] ?? v["tbl"];
    if (typeof rawTbl !== "string" || rawTbl.trim() === "") return false;
    const firstClean = cleanVecToken(firstStr);
    const tblClean = cleanVecToken(rawTbl);
    if (
      firstClean === tblClean ||
      firstClean.endsWith(`.${tblClean}`) ||
      tblClean.endsWith(`.${firstClean}`)
    ) {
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
  };
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    isPlainIdentifierStr(args[1])
  ) {
    const firstClean = cleanVecToken(args[0]);
    const secondClean = cleanVecToken(args[1]);
    const isFirstSchema =
      (firstClean === "main" || firstClean === "temp") &&
      secondClean !== "main" &&
      secondClean !== "temp";
    const isSecondSchema =
      (secondClean === "main" || secondClean === "temp") &&
      firstClean !== "main" &&
      firstClean !== "temp";
    if (args.slice(2).some(isPlainIdentifierStr)) {
      if (isPlainIdentifierStr(args[2])) {
        const thirdClean = cleanVecToken(args[2]);
        const isThirdSchema =
          (thirdClean === "main" || thirdClean === "temp") &&
          firstClean !== "main" &&
          firstClean !== "temp";
        if (isThirdSchema) {
          args = [
            `${args[2].trim()}.${args[0].trim()}`,
            args[1],
            ...args.slice(3),
          ];
        } else if (isSecondSchema) {
          args = [`${args[1].trim()}.${args[0].trim()}`, ...args.slice(2)];
        } else {
          args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
        }
      } else if (isSecondSchema) {
        args = [`${args[1].trim()}.${args[0].trim()}`, ...args.slice(2)];
      } else {
        args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
      }
    } else {
      const optObj = args.slice(2).find(isRecord);
      const rawTbl2 = getRawTableInObj(optObj);
      const rawVecCol2 = getRawVecColInObj(optObj);
      const rawSchema2 = getRawSchemaInObj(optObj);
      const firstMatchesTable =
        rawTbl2 !== undefined && firstClean === cleanVecToken(rawTbl2);
      const secondMatchesTable =
        rawTbl2 !== undefined && secondClean === cleanVecToken(rawTbl2);
      const secondMatchesVecCol =
        rawVecCol2 !== undefined && secondClean === cleanVecToken(rawVecCol2);
      const schemaMatchesSecond =
        !hasSchemaInObj(optObj) ||
        (rawSchema2 !== undefined &&
          secondClean === cleanVecToken(rawSchema2));
      const schemaMatchesFirst =
        !hasSchemaInObj(optObj) ||
        (rawSchema2 !== undefined &&
          firstClean === cleanVecToken(rawSchema2));
      if (
        (isSecondSchema ||
          (firstMatchesTable &&
            !secondMatchesTable &&
            args.slice(2).some(hasVecColOpt))) &&
        schemaMatchesSecond &&
        !secondMatchesVecCol
      ) {
        args = [`${args[1].trim()}.${args[0].trim()}`, ...args.slice(2)];
      } else if (
        !firstMatchesTable &&
        !secondMatchesVecCol &&
        schemaMatchesFirst &&
        (args.slice(2).some(hasVecColOpt) || isFirstSchema)
      ) {
        args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
      }
    }
  }
  if (args.length >= 2) {
    const slotForIndex = new Array<string | undefined>(args.length);
    const rawSchema1 = getRawSchemaInObj(args[1]);
    const isSchemaFirstWithTableObj =
      args.length === 2 &&
      typeof args[0] === "string" &&
      (!hasSchemaInObj(args[1]) ||
        (rawSchema1 !== undefined &&
          cleanVecToken(args[0]) === cleanVecToken(rawSchema1))) &&
      hasDistinctTableInObj(args[0], args[1]);
    slotForIndex[0] = isSchemaFirstWithTableObj ? "schema" : "table";
    const usedSlots = new Set<string>([slotForIndex[0]]);
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined || arg === null) continue;
      if (isNumericArg(arg) && !usedSlots.has(numericSlot)) {
        slotForIndex[i] = numericSlot;
        usedSlots.add(numericSlot);
      } else if (isWhereCond(arg) && !usedSlots.has("conditions")) {
        slotForIndex[i] = "conditions";
        usedSlots.add("conditions");
      } else if (typeof arg === "string" && !usedSlots.has("vectorColumn")) {
        slotForIndex[i] = "vectorColumn";
        usedSlots.add("vectorColumn");
      }
    }
    for (let i = 1; i < args.length; i++) {
      if (slotForIndex[i] === undefined) {
        const nextSlot =
          fallbackOrder.find((s) => !usedSlots.has(s)) ?? "conditions";
        slotForIndex[i] = nextSlot;
        usedSlots.add(nextSlot);
      }
    }
    return {
      args,
      mapping: slotForIndex.filter((s): s is string => s !== undefined),
    };
  }
  return { args, mapping: undefined };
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
    const resolved = resolveVectorCountOrStatsArgs(args, "dimensions", [
      "dimensions",
      "vectorColumn",
      "conditions",
    ]);
    args = resolved.args;
    if (resolved.mapping !== undefined) {
      effectiveParamMapping = resolved.mapping;
    }
  }

  if (
    (groupName === "vector" && methodName === "stats") ||
    scopedKey === "vector.stats" ||
    methodName === "vectorStats" ||
    scopedKey === "vector.vectorStats" ||
    (groupName !== "monitoring" && methodName === "stats")
  ) {
    const resolved = resolveVectorCountOrStatsArgs(args, "sampleSize", [
      "vectorColumn",
      "sampleSize",
      "conditions",
    ]);
    args = resolved.args;
    if (resolved.mapping !== undefined) {
      effectiveParamMapping = resolved.mapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
