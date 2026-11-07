/**
 * db-mcp - Stats Hypothesis Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsHypothesis(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsHypothesis" ||
    scopedKey === "stats.statsHypothesis" ||
    methodName === "hypothesis" ||
    scopedKey === "stats.hypothesis" ||
    methodName === "ttest" ||
    scopedKey === "stats.ttest"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const classifyHypothesisTest = (
      v: unknown,
    ): "ttest_one" | "ttest_two" | "chi_square" | undefined => {
      if (typeof v !== "string") return undefined;
      const s = v
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");
      if (
        [
          "ttest_one",
          "one_sample_ttest",
          "one_sample_t",
          "one_sample",
          "ttest_1",
          "ttest1",
          "t_one",
          "1_sample_ttest",
          "t_test_one",
          "one_sample_t_test",
          "ttest",
          "t_test",
        ].includes(s)
      ) {
        return "ttest_one";
      }
      if (
        [
          "ttest_two",
          "two_sample_ttest",
          "two_sample_t",
          "two_sample",
          "ttest_2",
          "ttest2",
          "t_two",
          "2_sample_ttest",
          "t_test_two",
          "two_sample_t_test",
          "independent_ttest",
          "unpaired_ttest",
        ].includes(s)
      ) {
        return "ttest_two";
      }
      if (
        [
          "chi_square",
          "chi_squared",
          "chisquare",
          "chisquared",
          "chisq",
          "chi2",
        ].includes(s)
      ) {
        return "chi_square";
      }
      return undefined;
    };

    const splitUnquotedDottedHyp = (
      raw: string,
      allowOuterUnwrap = false,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) {
        if (
          allowOuterUnwrap &&
          trimmed.length >= 2 &&
          ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
            (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
            (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
            (trimmed.startsWith("[") && trimmed.endsWith("]")))
        ) {
          return splitUnquotedDottedHyp(trimmed.slice(1, -1), false);
        }
        return null;
      }
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    const isTwoColArrayOrSet = (v: unknown): boolean => {
      const arr =
        v instanceof Set || Object.prototype.toString.call(v) === "[object Set]"
          ? Array.from(v as Iterable<unknown>)
          : v;
      return (
        Array.isArray(arr) &&
        arr.length === 2 &&
        typeof arr[0] === "string" &&
        typeof arr[1] === "string"
      );
    };

    const isTwoColString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.length === 2 &&
            typeof parsed[0] === "string" &&
            typeof parsed[1] === "string"
          );
        } catch {
          return false;
        }
      }
      if (
        trimmed.includes(",") &&
        !trimmed.startsWith('"') &&
        !trimmed.startsWith("'") &&
        !trimmed.startsWith("`")
      ) {
        const parts = trimmed
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "");
        return parts.length === 2;
      }
      return false;
    };

    const extractTableFromTwoCols = (v: unknown): string | null => {
      let firstCol: string | undefined;
      const arr =
        v instanceof Set || Object.prototype.toString.call(v) === "[object Set]"
          ? Array.from(v as Iterable<unknown>)
          : v;
      if (Array.isArray(arr) && typeof arr[0] === "string") {
        firstCol = arr[0];
      } else if (typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(trimmed);
            if (Array.isArray(parsed) && typeof parsed[0] === "string") {
              firstCol = parsed[0];
            }
          } catch {
            // ignore
          }
        } else if (trimmed.includes(",")) {
          firstCol = trimmed.split(",")[0]?.trim();
        }
      }
      if (firstCol === undefined) return null;
      const split = splitUnquotedDottedHyp(firstCol, true);
      return split !== null ? split.table : null;
    };

    if (isTwoColArrayOrSet(args[0]) || isTwoColString(args[0])) {
      const tblFromCols = extractTableFromTwoCols(args[0]);
      if (tblFromCols !== null) {
        const cleanArg1 =
          typeof args[1] === "string"
            ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
            : "";
        if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
          args = [`${cleanArg1}.${tblFromCols}`, args[0], ...args.slice(2)];
        } else {
          args = [tblFromCols, ...args];
        }
      }
    } else if (
      typeof args[0] === "string" &&
      ["main", "temp"].includes(
        args[0].replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
      ) &&
      (isTwoColArrayOrSet(args[1]) || isTwoColString(args[1]))
    ) {
      const tblFromCols = extractTableFromTwoCols(args[1]);
      if (tblFromCols !== null) {
        const cleanSchema = args[0].replace(/^["'`[]|["'`\]]$/g, "").trim();
        args = [`${cleanSchema}.${tblFromCols}`, ...args.slice(1)];
      }
    }

    const detectedTest = args
      .slice(1)
      .map((a) => {
        const direct = classifyHypothesisTest(a);
        if (direct !== undefined) return direct;
        if (isRecord(a)) {
          return classifyHypothesisTest(
            Reflect.get(a, "testType") ??
              Reflect.get(a, "test") ??
              Reflect.get(a, "type"),
          );
        }
        return undefined;
      })
      .find((t) => t !== undefined);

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
      const isSecondArgTestType = classifyHypothesisTest(args[1]) !== undefined;
      const hasTestOrColAfter =
        classifyHypothesisTest(args[2]) !== undefined ||
        isTwoColArrayOrSet(args[2]) ||
        isTwoColString(args[2]) ||
        (args.length >= 4 && typeof args[2] === "string") ||
        (isRecord(args[2]) &&
          ("testType" in args[2] ||
            "test" in args[2] ||
            "type" in args[2] ||
            "column" in args[2] ||
            "col" in args[2] ||
            "columns" in args[2] ||
            "cols" in args[2] ||
            "column1" in args[2] ||
            "col1" in args[2]));
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isArg1MainOrTemp =
        !isMainOrTemp && ["main", "temp"].includes(cleanArg1.toLowerCase());
      const isSwappedMainOrTemp = isArg1MainOrTemp && !cleanArg0.includes(".");
      const plainStrings = args.filter(
        (a) =>
          typeof a === "string" &&
          classifyHypothesisTest(a) === undefined &&
          !isNumericArg(a) &&
          !isWhereString(a) &&
          !isTwoColString(a),
      );
      const hasTwoColTuple = args.some(
        (a) => isTwoColArrayOrSet(a) || isTwoColString(a),
      );
      const colsAfterArg1 = args
        .slice(2)
        .filter(
          (a) =>
            typeof a === "string" &&
            classifyHypothesisTest(a) === undefined &&
            !isNumericArg(a) &&
            !isWhereString(a) &&
            !isTwoColString(a),
        ).length;
      const neededColsAfterArg1 = hasTwoColTuple
        ? 0
        : detectedTest === "ttest_two" || detectedTest === "chi_square"
          ? 2
          : 1;
      const expectedTableAndColCount = hasTwoColTuple
        ? 1
        : detectedTest === "ttest_two" || detectedTest === "chi_square"
          ? 3
          : 2;
      const isExtraLeadingSchema =
        plainStrings.length > expectedTableAndColCount &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".") &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        classifyHypothesisTest(args[0]) === undefined &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]);
      if (
        (isMainOrTemp || (isExtraLeadingSchema && !isSwappedMainOrTemp)) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isSecondArgTestType &&
        hasTestOrColAfter
      ) {
        const splitArg1 =
          colsAfterArg1 < neededColsAfterArg1
            ? splitUnquotedDottedHyp(rawTbl, true)
            : null;
        if (splitArg1 !== null) {
          args = [`${cleanArg0}.${splitArg1.table}`, splitArg1.column, ...args.slice(2)];
        } else {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        isArg1MainOrTemp &&
        cleanArg0 !== "" &&
        !isSecondArgTestType &&
        hasTestOrColAfter
      ) {
        const splitArg0 =
          colsAfterArg1 < neededColsAfterArg1
            ? splitUnquotedDottedHyp(rawArg0, true)
            : null;
        if (splitArg0 !== null) {
          args = [`${cleanArg1}.${splitArg0.table}`, splitArg0.column, ...args.slice(2)];
        } else if (isSwappedMainOrTemp) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
            /^["'`[].*["'`\]]$/.test(rawArg0)
              ? `${cleanArg1}.${rawArg0}`
              : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      }
    }
    const dynamicMapping: string[] = ["table"];
    const secondColKey =
      detectedTest === "chi_square" ? "groupColumn" : "column2";
    const restKeys = [
      "testType",
      "column",
      "expectedMean",
      secondColKey,
      "conditions",
    ];

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (
        !dynamicMapping.includes("testType") &&
        classifyHypothesisTest(arg) !== undefined
      ) {
        dynamicMapping.push("testType");
      } else if (
        (isTwoColArrayOrSet(arg) || isTwoColString(arg)) &&
        !dynamicMapping.includes("columns") &&
        !dynamicMapping.includes("column")
      ) {
        dynamicMapping.push("columns");
      } else if (isNumericArg(arg) && !dynamicMapping.includes("expectedMean")) {
        dynamicMapping.push("expectedMean");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (typeof arg === "string") {
        if (!dynamicMapping.includes("testType") && detectedTest === undefined) {
          dynamicMapping.push("testType");
        } else if (
          !dynamicMapping.includes("column") &&
          !dynamicMapping.includes("columns")
        ) {
          dynamicMapping.push("column");
        } else if (!dynamicMapping.includes(secondColKey)) {
          dynamicMapping.push(secondColKey);
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        }
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
