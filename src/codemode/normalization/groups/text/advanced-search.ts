/**
 * db-mcp - Text Advanced Search Positional Normalization
 *
 * Normalizes positional arguments for text.advancedSearch / multiSearch.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextAdvancedSearch(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (methodName === "advancedSearch" ||
      scopedKey === "text.advancedSearch" ||
      (groupName === "text" && methodName === "search") ||
      scopedKey === "text.search" ||
      methodName === "multiSearch" ||
      scopedKey === "text.multiSearch") &&
    args.length >= 2
  ) {
    const splitUnquotedDotsAdv = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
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
        (/(?:[a-zA-Z0-9_"'\])\s]\s*(?:!=|<>|<=|>=|=|<|>)\s*[a-zA-Z0-9_"'\s(?+-])|\b(?:is\s+(?:not\s+)?(?:null|true|false)\b|(?:not\s+)?in\s*\(|(?:not\s+)?between\s+\S+\s+and\s+\S|(?:not\s+)?(?:like|glob)\s+['"`?])/i.test(
          v,
        ))
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isBooleanArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" && /^(true|false)$/i.test(v.trim()));
    const isTechniquesString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        trimmed.startsWith("[") &&
        trimmed.endsWith("]") &&
        !trimmed.includes("{")
      ) {
        return true;
      }
      return /^(?:["'`]?(?:exact|fuzzy|phonetic)["'`]?)(\s*,\s*["'`]?(?:exact|fuzzy|phonetic)["'`]?)*$/i.test(
        trimmed,
      );
    };
    const isTechniquesLikeArg = (v: unknown): boolean =>
      isTechniquesString(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      (Array.isArray(v) && !(v.length > 0 && isRecord(v[0])));
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const hasSearchTermOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("searchTerm" in v ||
        "search_term" in v ||
        "query" in v ||
        "search" in v ||
        "term" in v ||
        "q" in v ||
        "text" in v ||
        "value" in v);

    let wasSchemaCombined = false;
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isQuotedArg0 = /^["'`[].*["'`\]]$/.test(rawArg0);
      const isSwappedMainOrTemp =
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        (!cleanArg0.includes(".") || isQuotedArg0);
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const isSchemaId1 =
        cleanArg1 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1);
      const has5thTechniquesArg =
        args.length >= 5 && isTechniquesLikeArg(args[4]);
      const isSchemaFirstCall =
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        ((args.length === 3 &&
          isRecord(args[2]) &&
          ((isMainOrTemp &&
            (hasColumnOpt(args[2]) || hasSearchTermOpt(args[2]))) ||
            (isSchemaId &&
              hasColumnOpt(args[2]) &&
              hasSearchTermOpt(args[2])))) ||
          (args.length === 4 &&
            typeof args[2] === "string" &&
            isRecord(args[3]) &&
            hasSearchTermOpt(args[3]) &&
            (isMainOrTemp || isSchemaId)) ||
          (args.length >= 4 &&
            typeof args[2] === "string" &&
            typeof args[3] === "string" &&
            (has5thTechniquesArg ||
              (!isTechniquesString(args[3]) &&
                !isWhereString(args[3]) &&
                !isBooleanArg(args[3]) &&
                !isNumericArg(args[3]))) &&
            (isMainOrTemp || (args.length >= 5 && isSchemaId))));

      if (isSchemaFirstCall) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        wasSchemaCombined = true;
      } else if (
        (isSwappedMainOrTemp ||
          (args.length >= 5 &&
            !isSchemaId &&
            isQuotedArg0 &&
            isSchemaId1)) &&
        ((args.length === 3 &&
          isRecord(args[2]) &&
          (hasColumnOpt(args[2]) || hasSearchTermOpt(args[2]))) ||
          (args.length === 4 &&
            typeof args[2] === "string" &&
            isRecord(args[3]) &&
            hasSearchTermOpt(args[3])) ||
          (args.length >= 4 &&
            typeof args[2] === "string" &&
            typeof args[3] === "string" &&
            (has5thTechniquesArg ||
              (!isTechniquesString(args[3]) &&
                !isWhereString(args[3]) &&
                !isBooleanArg(args[3]) &&
                !isNumericArg(args[3])))))
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        wasSchemaCombined = true;
      }
    }

    const rawFirstAdvArg = typeof args[0] === "string" ? args[0].trim() : "";
    let firstArgDotParts =
      rawFirstAdvArg !== ""
        ? splitUnquotedDotsAdv(rawFirstAdvArg).filter((p) => p !== "")
        : [];
    if (
      firstArgDotParts.length === 1 &&
      rawFirstAdvArg.includes(".") &&
      ((rawFirstAdvArg.startsWith('"') && rawFirstAdvArg.endsWith('"')) ||
        (rawFirstAdvArg.startsWith("'") && rawFirstAdvArg.endsWith("'")) ||
        (rawFirstAdvArg.startsWith("`") && rawFirstAdvArg.endsWith("`")) ||
        (rawFirstAdvArg.startsWith("[") && rawFirstAdvArg.endsWith("]")))
    ) {
      const innerParts = splitUnquotedDotsAdv(
        rawFirstAdvArg.slice(1, -1).trim(),
      ).filter((p) => p !== "");
      if (
        innerParts.length >= 3 ||
        (innerParts.length === 2 &&
          (args.length === 2 || typeof args[2] !== "string"))
      ) {
        firstArgDotParts = innerParts;
      }
    }
    const isTwoPartMainOrTemp =
      firstArgDotParts.length === 2 &&
      ["main", "temp"].includes(
        (firstArgDotParts[0] ?? "")
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const hasOneArgQualifiedCol =
      (!wasSchemaCombined || firstArgDotParts.length >= 3) &&
      !isTwoPartMainOrTemp &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      ((args.length === 2 &&
        (typeof args[1] === "string" ||
          (isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasSearchTermOpt(args[1])))) ||
        (args.length >= 3 &&
          (firstArgDotParts.length >= 3 ||
            (typeof args[1] === "string" &&
              !(args.length >= 4 && isTechniquesLikeArg(args[3])) &&
              (isTechniquesString(args[2]) ||
                typeof args[2] === "number" ||
                typeof args[2] === "bigint" ||
                typeof args[2] === "boolean" ||
                (args.length > 3 &&
                  typeof args[2] === "string" &&
                  (isBooleanArg(args[2]) ||
                    (isNumericArg(args[2]) &&
                      (() => {
                        const n2 = Number(
                          args[2]
                            .trim()
                            .replace(/^["'`]+|["'`]+$/g, "")
                            .trim(),
                        );
                        if (n2 < 0 || n2 > 1000) return false;
                        if (
                          n2 > 1 &&
                          isNumericArg(args[3]) &&
                          (() => {
                            const n3 = Number(
                              String(args[3])
                                .trim()
                                .replace(/^["'`]+|["'`]+$/g, "")
                                .trim(),
                            );
                            return n3 > 0 && n3 < 1;
                          })()
                        ) {
                          return false;
                        }
                        return true;
                      })()))) ||
                isWhereString(args[2]) ||
                Array.isArray(args[2]) ||
                args[2] instanceof Set ||
                Object.prototype.toString.call(args[2]) === "[object Set]" ||
                (isRecord(args[2]) &&
                  !hasColumnOpt(args[2]) &&
                  !hasSearchTermOpt(args[2])) ||
                args[2] === undefined ||
                args[2] === null)))));
    const hasPositionalSearchTerm =
      !hasOneArgQualifiedCol || typeof args[1] === "string";

    if (hasOneArgQualifiedCol || args.length >= 4) {
      const dynamicMapping: string[] = hasOneArgQualifiedCol
        ? hasPositionalSearchTerm
          ? ["column", "searchTerm"]
          : ["column"]
        : ["table", "column", "searchTerm"];
      const startIdx = hasOneArgQualifiedCol
        ? hasPositionalSearchTerm
          ? 2
          : 1
        : 3;
      let assignedTechniques = false;
      let assignedFuzzyThreshold = false;
      let assignedLimit = false;
      let assignedOffset = false;
      let assignedIncludeFacets = false;
      let assignedConditions = false;

      const markAssigned = (slot: string): void => {
        dynamicMapping.push(slot);
        if (slot === "techniques") assignedTechniques = true;
        else if (slot === "fuzzyThreshold") assignedFuzzyThreshold = true;
        else if (slot === "conditions") assignedConditions = true;
        else if (slot === "limit") assignedLimit = true;
        else if (slot === "offset") assignedOffset = true;
        else if (slot === "includeFacets") assignedIncludeFacets = true;
      };
      const restKeys = [
        "techniques",
        "fuzzyThreshold",
        "conditions",
        "limit",
        "offset",
        "includeFacets",
      ];

      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
          const nextSlot = restKeys.find((k) => !dynamicMapping.includes(k));
          if (nextSlot !== undefined) {
            markAssigned(nextSlot);
          }
        } else if (
          Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]"
        ) {
          if (
            Array.isArray(arg) &&
            arg.length > 0 &&
            isRecord(arg[0]) &&
            !assignedConditions
          ) {
            markAssigned("conditions");
          } else {
            markAssigned("techniques");
          }
        } else if (isBooleanArg(arg) && !assignedIncludeFacets) {
          markAssigned("includeFacets");
        } else if (isNumericArg(arg)) {
          const numVal =
            typeof arg === "number"
              ? arg
              : typeof arg === "bigint"
                ? Number(arg)
                : typeof arg === "string"
                  ? Number(arg.trim())
                  : 0;
          const hasLaterNumeric = args
            .slice(i + 1)
            .some((later) => isNumericArg(later));
          if (
            !assignedFuzzyThreshold &&
            (numVal < 1 ||
              !Number.isInteger(numVal) ||
              (assignedTechniques &&
                !assignedLimit &&
                numVal <= 1 &&
                (!assignedConditions || hasLaterNumeric)))
          ) {
            markAssigned("fuzzyThreshold");
          } else if (!assignedLimit) {
            markAssigned("limit");
          } else if (!assignedOffset) {
            markAssigned("offset");
          } else if (!assignedIncludeFacets && (numVal === 0 || numVal === 1)) {
            markAssigned("includeFacets");
          } else {
            markAssigned("fuzzyThreshold");
          }
        } else if (typeof arg === "string") {
          if (isTechniquesString(arg)) {
            markAssigned("techniques");
          } else if (isWhereString(arg) && !assignedConditions) {
            markAssigned("conditions");
          } else if (!assignedTechniques) {
            markAssigned("techniques");
          } else {
            markAssigned("conditions");
          }
        } else if (isRecord(arg)) {
          markAssigned("conditions");
        } else if (!assignedTechniques) {
          markAssigned("techniques");
        } else {
          markAssigned(!assignedIncludeFacets ? "includeFacets" : "conditions");
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
