/**
 * db-mcp - Vector Dimensions and Normalize Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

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
    const definedDimArgs = args.filter((a) => a !== undefined && a !== null);
    if (definedDimArgs.length > 0 && definedDimArgs.length < args.length) {
      args = definedDimArgs;
    }
    const cleanSchemaToken = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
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
    const hasVecColInObj = (v: unknown): boolean =>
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
        "column" in v ||
        "col" in v);
    const hasSchemaInObj = (v: unknown): boolean =>
      isRecord(v) &&
      ("schema" in v || "database" in v || "db" in v || "alias" in v);
    const hasDistinctTableInObj = (firstStr: string, v: unknown): boolean => {
      if (!isRecord(v)) return false;
      const rawTbl = getRawTableInObj(v);
      if (rawTbl === undefined) return false;
      const firstClean = cleanSchemaToken(firstStr);
      const tblClean = cleanSchemaToken(rawTbl);
      if (
        firstClean === tblClean ||
        firstClean.endsWith(`.${tblClean}`) ||
        tblClean.endsWith(`.${firstClean}`)
      ) {
        return false;
      }
      return (
        "table" in v ||
        "tableName" in v ||
        "table_name" in v ||
        "tbl" in v ||
        hasVecColInObj(v) ||
        firstClean === "main" ||
        firstClean === "temp"
      );
    };

    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      hasDistinctTableInObj(args[0], args[1])
    ) {
      const rawSchema = getRawSchemaInObj(args[1]);
      if (
        !hasSchemaInObj(args[1]) ||
        (rawSchema !== undefined &&
          cleanSchemaToken(args[0]) === cleanSchemaToken(rawSchema))
      ) {
        effectiveParamMapping = ["schema", "vectorColumn"];
      } else if (!hasVecColInObj(args[1])) {
        effectiveParamMapping = ["vectorColumn"];
      }
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const firstClean = cleanSchemaToken(args[0]);
      const secondClean = cleanSchemaToken(args[1]);
      const isFirstSchema =
        (firstClean === "main" || firstClean === "temp") &&
        secondClean !== "main" &&
        secondClean !== "temp";
      const isSecondSchema =
        (secondClean === "main" || secondClean === "temp") &&
        firstClean !== "main" &&
        firstClean !== "temp";
      if (typeof args[2] === "string") {
        const thirdClean = cleanSchemaToken(args[2]);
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
          args = [
            `${args[1].trim()}.${args[0].trim()}`,
            args[2],
            ...args.slice(3),
          ];
        } else {
          args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
        }
      } else if (isRecord(args[2])) {
        const rawTbl2 = getRawTableInObj(args[2]);
        const rawVecCol2 = getRawVecColInObj(args[2]);
        const rawSchema2 = getRawSchemaInObj(args[2]);
        const firstMatchesTable =
          rawTbl2 !== undefined && firstClean === cleanSchemaToken(rawTbl2);
        const secondMatchesTable =
          rawTbl2 !== undefined && secondClean === cleanSchemaToken(rawTbl2);
        const secondMatchesVecCol =
          rawVecCol2 !== undefined &&
          secondClean === cleanSchemaToken(rawVecCol2);
        const schemaMatchesSecond =
          !hasSchemaInObj(args[2]) ||
          (rawSchema2 !== undefined &&
            secondClean === cleanSchemaToken(rawSchema2));
        const schemaMatchesFirst =
          !hasSchemaInObj(args[2]) ||
          (rawSchema2 !== undefined &&
            firstClean === cleanSchemaToken(rawSchema2));
        if (
          (isSecondSchema ||
            (firstMatchesTable &&
              !secondMatchesTable &&
              hasVecColInObj(args[2]))) &&
          schemaMatchesSecond &&
          !secondMatchesVecCol
        ) {
          args = [`${args[1].trim()}.${args[0].trim()}`, ...args.slice(2)];
        } else if (
          !firstMatchesTable &&
          !secondMatchesVecCol &&
          schemaMatchesFirst &&
          (hasVecColInObj(args[2]) || isFirstSchema)
        ) {
          args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
        }
      }
    }
  }

  if (
    ((groupName === "vector" && methodName === "normalize") ||
      scopedKey === "vector.normalize" ||
      methodName === "vectorNormalize" ||
      scopedKey === "vector.vectorNormalize") &&
    args.length >= 2
  ) {
    const definedNormArgs = args.filter((a) => a !== undefined && a !== null);
    if (definedNormArgs.length > 0 && definedNormArgs.length < args.length) {
      args = definedNormArgs;
    }
    const isSpreadNormalizeElem = (a: unknown): boolean => {
      if (typeof a === "number") return true;
      if (
        typeof a === "bigint" &&
        a >= BigInt(Number.MIN_SAFE_INTEGER) &&
        a <= BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        return true;
      }
      if (typeof a === "string") {
        const t = a.trim();
        const unquoted =
          t.length >= 2 &&
          ((t.startsWith('"') && t.endsWith('"')) ||
            (t.startsWith("'") && t.endsWith("'")) ||
            (t.startsWith("`") && t.endsWith("`")))
            ? t.slice(1, -1).trim()
            : t;
        return (
          unquoted !== "" &&
          !/^0[xbo]/i.test(unquoted) &&
          Number.isFinite(Number(unquoted))
        );
      }
      return false;
    };
    if (args.every(isSpreadNormalizeElem)) {
      args = [args];
    } else if (
      args.length >= 3 &&
      isRecord(args[args.length - 1]) &&
      args.slice(0, -1).every(isSpreadNormalizeElem)
    ) {
      args = [args.slice(0, -1), args[args.length - 1]];
    }
  }

  if (
    (groupName === "vector" &&
      (methodName === "distance" || methodName === "dist")) ||
    scopedKey === "vector.distance" ||
    scopedKey === "vector.dist" ||
    methodName === "vectorDistance" ||
    scopedKey === "vector.vectorDistance"
  ) {
    const nonNullArgs = args.filter((a) => a !== undefined && a !== null);
    const definedArgs =
      nonNullArgs.length > 0 ? nonNullArgs : args.filter((a) => a !== undefined);
    if (definedArgs.length === 0) {
      return {};
    }
    if (definedArgs.length === 1) {
      return { vector1: definedArgs[0] };
    }
    if (definedArgs.length === 2) {
      return { vector1: definedArgs[0], vector2: definedArgs[1] };
    }
    if (definedArgs.length === 3) {
      return {
        vector1: definedArgs[0],
        vector2: definedArgs[1],
        metric: definedArgs[2],
      };
    }
    return {
      vector1: definedArgs[0],
      vector2: definedArgs[1],
      metric: definedArgs[2],
      extraOptions: definedArgs.slice(3),
    };
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
