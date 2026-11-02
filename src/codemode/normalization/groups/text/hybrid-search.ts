/**
 * db-mcp - Text Hybrid Search Positional Normalization
 *
 * Normalizes positional arguments for text.hybridSearch / rrfSearch.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextHybridSearch(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  const { result } = state;

  if (
    (methodName === "hybridSearch" ||
      scopedKey === "text.hybridSearch" ||
      methodName === "hybrid" ||
      scopedKey === "text.hybrid" ||
      methodName === "rrfSearch" ||
      scopedKey === "text.rrfSearch" ||
      methodName === "rrf" ||
      scopedKey === "text.rrf") &&
    args.length >= 2
  ) {
    const isVectorLikeArg = (v: unknown): boolean =>
      (Array.isArray(v) &&
        (v.length === 0 || typeof v[0] !== "object" || v[0] === null)) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      ArrayBuffer.isView(v) ||
      v instanceof ArrayBuffer ||
      (typeof v === "string" &&
        (/^\s*\[[\d\s,eE.+-]*\]\s*$/.test(v) ||
          (v.includes(",") &&
            /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?(?:\s*,\s*(?:[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)?)+\s*$/.test(
              v,
            ))));

    const isMetricLikeArg = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(cosine|cos|cosine_similarity|cosinesimilarity|cosine_distance|cosinedistance|l2|l2_distance|l2distance|euclidean|euclidean_distance|euclideandistance|dot|dot_product|dotproduct|inner_product|innerproduct|ip|manhattan)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, ""),
      );

    const isSqlConditionLikeArg = (v: unknown): boolean => {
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
        (/(?:[a-zA-Z0-9_"'\])\s]\s*(?:!=|<>|<=|>=|=|<|>)\s*[a-zA-Z0-9_"'\s(?+-])|\b(?:is\s+(?:not\s+)?(?:null|true|false)\b|(?:not\s+)?in\s*\(|(?:not\s+)?between\s+\S+\s+and\s+\S|(?:not\s+)?(?:like|glob)\s+['"`?])/i.test(
          v,
        ))
      );
    };

    const isNumericStringArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !/^0[xbo]/i.test(v.trim()) &&
      Number.isFinite(Number(v.trim()));

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isVectorLikeArg(args[1]) &&
      !isMetricLikeArg(args[1]) &&
      !isSqlConditionLikeArg(args[1]) &&
      !isNumericStringArg(args[1])
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const hasHybridQueryOrVecOpt = (v: unknown): boolean =>
        isRecord(v) &&
        ("query" in v ||
          "searchTerm" in v ||
          "search_term" in v ||
          "search" in v ||
          "text" in v ||
          "term" in v ||
          "q" in v ||
          "queryVector" in v ||
          "query_vector" in v ||
          "embedding" in v ||
          "vec" in v);
      const hasHybridColOrFtsOpt = (v: unknown): boolean =>
        isRecord(v) &&
        ("vectorColumn" in v ||
          "vector_column" in v ||
          "vectorCol" in v ||
          "vecCol" in v ||
          "embeddingColumn" in v ||
          "vecColumn" in v ||
          "column" in v ||
          "columnName" in v ||
          "col" in v ||
          "ftsTable" in v ||
          "fts_table" in v ||
          "fts" in v ||
          "ftsIndex" in v);
      if (
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        (isMainOrTemp ||
          (isSchemaId &&
            ((args.length === 3 &&
              hasHybridColOrFtsOpt(args[2]) &&
              hasHybridQueryOrVecOpt(args[2])) ||
              (args.length === 4 &&
                typeof args[2] === "string" &&
                hasHybridQueryOrVecOpt(args[3])) ||
              (args.length >= 5 &&
                typeof args[2] === "string" &&
                typeof args[3] === "string" &&
                isVectorLikeArg(args[4])))))
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".")
      ) {
        const rawArg0 = args[0].trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const lastHybridArg = args[args.length - 1];
    const hasTrailingHybridVecColOpt =
      isRecord(lastHybridArg) &&
      ("vectorColumn" in lastHybridArg ||
        "vector_column" in lastHybridArg ||
        "vectorCol" in lastHybridArg ||
        "vecCol" in lastHybridArg ||
        "embeddingColumn" in lastHybridArg ||
        "vecColumn" in lastHybridArg ||
        "column" in lastHybridArg ||
        "columnName" in lastHybridArg ||
        "col" in lastHybridArg ||
        "field" in lastHybridArg);
    const hasTrailingHybridQueryOrVecOpt =
      isRecord(lastHybridArg) &&
      ("query" in lastHybridArg ||
        "searchTerm" in lastHybridArg ||
        "search_term" in lastHybridArg ||
        "search" in lastHybridArg ||
        "text" in lastHybridArg ||
        "term" in lastHybridArg ||
        "q" in lastHybridArg ||
        "queryVector" in lastHybridArg ||
        "query_vector" in lastHybridArg ||
        "embedding" in lastHybridArg ||
        "vec" in lastHybridArg);
    const hasAnyVectorArg = args.slice(1).some(isVectorLikeArg);
    const nonConditionStringArgCount = args
      .slice(1)
      .filter(
        (v) =>
          typeof v === "string" &&
          !isVectorLikeArg(v) &&
          !isMetricLikeArg(v) &&
          !isSqlConditionLikeArg(v) &&
          !isNumericStringArg(v),
      ).length;

    const dynamicMapping: string[] = ["table"];
    let assignedVectorColumn = false;
    let assignedQuery = false;
    let assignedQueryVector = false;
    let assignedFtsTable = false;
    let assignedMetric = false;
    let assignedLimit = false;
    let assignedOffset = false;
    let assignedRrfK = false;
    let assignedFtsWeight = false;
    let assignedVectorWeight = false;
    let assignedConditions = false;

    const markHybridAssigned = (slot: string): void => {
      dynamicMapping.push(slot);
      if (slot === "vectorColumn") assignedVectorColumn = true;
      else if (slot === "query") assignedQuery = true;
      else if (slot === "queryVector") assignedQueryVector = true;
      else if (slot === "ftsTable") assignedFtsTable = true;
      else if (slot === "metric") assignedMetric = true;
      else if (slot === "limit") assignedLimit = true;
      else if (slot === "offset") assignedOffset = true;
      else if (slot === "rrfK") assignedRrfK = true;
      else if (slot === "ftsWeight") assignedFtsWeight = true;
      else if (slot === "vectorWeight") assignedVectorWeight = true;
      else if (slot === "conditions") assignedConditions = true;
    };
    const hybridRestKeys = [
      "vectorColumn",
      "query",
      "queryVector",
      "ftsTable",
      "metric",
      "limit",
      "offset",
      "rrfK",
      "ftsWeight",
      "vectorWeight",
      "conditions",
    ];

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined) {
        const nextSlot = hybridRestKeys.find(
          (k) => !dynamicMapping.includes(k),
        );
        if (nextSlot !== undefined) {
          markHybridAssigned(nextSlot);
        }
      } else if (isVectorLikeArg(arg) && !assignedQueryVector) {
        markHybridAssigned("queryVector");
      } else if (
        Array.isArray(arg) &&
        arg.length > 0 &&
        isRecord(arg[0]) &&
        !assignedConditions
      ) {
        markHybridAssigned("conditions");
      } else if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        ((assignedQuery || assignedQueryVector) && isNumericStringArg(arg))
      ) {
        const numVal =
          typeof arg === "number"
            ? arg
            : typeof arg === "bigint"
              ? Number(arg)
              : typeof arg === "string"
                ? Number(arg.trim())
                : 0;
        if (
          !assignedFtsWeight &&
          !Number.isInteger(numVal) &&
          numVal >= 0 &&
          numVal <= 1
        ) {
          markHybridAssigned("ftsWeight");
        } else if (
          assignedFtsWeight &&
          !assignedVectorWeight &&
          numVal >= 0 &&
          numVal <= 1
        ) {
          markHybridAssigned("vectorWeight");
        } else if (!assignedLimit) {
          markHybridAssigned("limit");
        } else if (!assignedOffset && (numVal === 0 || assignedRrfK)) {
          markHybridAssigned("offset");
        } else if (!assignedRrfK) {
          markHybridAssigned("rrfK");
        } else if (!assignedFtsWeight) {
          markHybridAssigned("ftsWeight");
        } else if (!assignedVectorWeight) {
          markHybridAssigned("vectorWeight");
        } else {
          markHybridAssigned("offset");
        }
      } else if (typeof arg === "string") {
        if (
          isMetricLikeArg(arg) &&
          !assignedMetric &&
          hasAnyVectorArg &&
          (assignedQuery || assignedQueryVector)
        ) {
          markHybridAssigned("metric");
        } else if (
          isSqlConditionLikeArg(arg) &&
          !assignedConditions &&
          (assignedQuery ||
            (assignedVectorColumn &&
              !args.slice(i + 1).some(isVectorLikeArg)))
        ) {
          markHybridAssigned("conditions");
        } else if (
          !assignedVectorColumn &&
          !hasTrailingHybridVecColOpt &&
          (hasAnyVectorArg ||
            hasTrailingHybridQueryOrVecOpt ||
            nonConditionStringArgCount >= 2)
        ) {
          markHybridAssigned("vectorColumn");
        } else if (!assignedQuery) {
          markHybridAssigned("query");
        } else if (isMetricLikeArg(arg) && !assignedMetric) {
          markHybridAssigned("metric");
        } else if (isSqlConditionLikeArg(arg) && !assignedConditions) {
          markHybridAssigned("conditions");
        } else if (!assignedFtsTable) {
          markHybridAssigned("ftsTable");
        } else if (!assignedMetric) {
          markHybridAssigned("metric");
        } else {
          markHybridAssigned("conditions");
        }
      } else if (isRecord(arg)) {
        markHybridAssigned("conditions");
      } else {
        markHybridAssigned(
          !assignedQueryVector ? "queryVector" : "conditions",
        );
      }
    }
    if (assignedVectorColumn) {
      Object.defineProperty(result, "_positionalVectorColumn", {
        value: true,
        enumerable: false,
        configurable: true,
      });
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
