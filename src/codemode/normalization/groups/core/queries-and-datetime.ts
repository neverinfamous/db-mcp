import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeCoreQueries(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (
    (methodName === "readQuery" ||
      scopedKey === "core.readQuery" ||
      scopedKey === "core.query" ||
      scopedKey === "core.select" ||
      methodName === "spatialiteQuery" ||
      scopedKey === "geo.spatialiteQuery" ||
      scopedKey === "geo.query") &&
    args.length >= 2
  ) {
    const isReadQueryTool =
      methodName === "readQuery" ||
      scopedKey === "core.readQuery" ||
      scopedKey === "core.query" ||
      scopedKey === "core.select";
    const isNumericLimitArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        /^\s*[-+]?\d+\s*$/.test(v.trim().replace(/^([`"'])(.*)\1$/, "$2")));
    const isJsonParamsStringArg = (v: unknown): boolean =>
      typeof v === "string" && /^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(v.trim());
    const isCursorStringArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isNumericLimitArg(v) &&
      !isJsonParamsStringArg(v);

    if (isNumericLimitArg(args[1])) {
      if (isReadQueryTool && args.length >= 3 && isCursorStringArg(args[2])) {
        effectiveParamMapping = ["query", "limit", "cursor", "params"];
      } else {
        effectiveParamMapping = ["query", "limit", "params", "cursor"];
      }
    } else if (isReadQueryTool && isCursorStringArg(args[1])) {
      if (args.length >= 3 && !isNumericLimitArg(args[2])) {
        effectiveParamMapping = ["query", "cursor", "params", "limit"];
      } else {
        effectiveParamMapping = ["query", "cursor", "limit", "params"];
      }
    } else if (
      isReadQueryTool &&
      args.length >= 3 &&
      isCursorStringArg(args[2])
    ) {
      effectiveParamMapping = ["query", "params", "cursor", "limit"];
    }
  }

  if (
    (methodName === "writeQuery" || scopedKey === "core.writeQuery") &&
    args.length >= 2 &&
    (typeof args[1] === "number" ||
      typeof args[1] === "bigint" ||
      (typeof args[1] === "string" && /^\s*[-+]?\d+\s*$/.test(args[1])))
  ) {
    effectiveParamMapping = ["query", "expectedVersion", "params"];
  }

  if (
    (methodName === "exists" || scopedKey === "core.exists") &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const cleanArg1 = args[1]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const isWhereOrJson0 =
      (args[0].trim().startsWith("[") &&
        args[0].trim().endsWith("]") &&
        (args[0].includes("{") || args[0].trim() === "[]")) ||
      (args[0].trim().startsWith("{") && args[0].trim().endsWith("}")) ||
      /[;]|--|\/\*|(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(
        args[0],
      );
    const isWhereOrJson1 =
      (args[1].trim().startsWith("[") &&
        args[1].trim().endsWith("]") &&
        (args[1].includes("{") || args[1].trim() === "[]")) ||
      (args[1].trim().startsWith("{") && args[1].trim().endsWith("}")) ||
      /[;]|--|\/\*|(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(
        args[1],
      );
    if (
      (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
        (args.length >= 3 &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          !isWhereOrJson0)) &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !isWhereOrJson1
    ) {
      effectiveParamMapping = ["schema", "table", "conditions"];
    } else if (
      ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      cleanArg0 !== "" &&
      !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
      !cleanArg0.includes(".")
    ) {
      effectiveParamMapping = ["table", "schema", "conditions"];
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeCoreExistsAndDateTime(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (
    methodName === "dateAdd" ||
    scopedKey === "core.dateAdd" ||
    methodName === "addDate" ||
    scopedKey === "core.addDate" ||
    methodName === "dateDiff" ||
    scopedKey === "core.dateDiff" ||
    methodName === "diffDate" ||
    scopedKey === "core.diffDate"
  ) {
    const isDateAdd =
      methodName === "dateAdd" ||
      scopedKey === "core.dateAdd" ||
      methodName === "addDate" ||
      scopedKey === "core.addDate";
    const isQualifiedDateColRef = (s: string): boolean => {
      const trimmed = s.trim();
      if (!trimmed.includes(".")) return false;
      if (trimmed.startsWith("'") && trimmed.endsWith("'")) return false;
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return false;
      if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return false;
      return true;
    };
    const hasCol1InObj = (obj: Record<string, unknown>): boolean =>
      "column1" in obj ||
      "col1" in obj ||
      "columnName1" in obj ||
      "endColumn" in obj;
    const hasCol2InObj = (obj: Record<string, unknown>): boolean =>
      "column2" in obj ||
      "col2" in obj ||
      "columnName2" in obj ||
      "startColumn" in obj;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1])
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isQualifiedDateColRef(args[0]) &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      !(
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "columns" in args[1] ||
        (isDateAdd
          ? "column" in args[1] ||
            "col" in args[1] ||
            "columnName" in args[1] ||
            "column_name" in args[1] ||
            "field" in args[1]
          : hasCol1InObj(args[1]) && hasCol2InObj(args[1]))
      ) &&
      ("amount" in args[1] ||
        "unit" in args[1] ||
        (!isDateAdd && (hasCol1InObj(args[1]) || hasCol2InObj(args[1]))))
    ) {
      effectiveParamMapping = isDateAdd
        ? ["column"]
        : hasCol1InObj(args[1])
          ? ["column2"]
          : ["column1"];
    } else if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isRecord(args[2]) &&
      !Array.isArray(args[2]) &&
      (isDateAdd
        ? "column" in args[2] ||
          "col" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "field" in args[2] ||
          "columns" in args[2]
        : (hasCol1InObj(args[2]) && hasCol2InObj(args[2])) ||
          "columns" in args[2])
    ) {
      effectiveParamMapping = ["schema", "table"];
    } else if (
      !isDateAdd &&
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isRecord(args[2]) &&
      !Array.isArray(args[2]) &&
      !(
        "table" in args[2] ||
        "tableName" in args[2] ||
        "table_name" in args[2] ||
        "name" in args[2] ||
        "tbl" in args[2] ||
        "columns" in args[2]
      ) &&
      ((hasCol1InObj(args[2]) && !hasCol2InObj(args[2])) ||
        (hasCol2InObj(args[2]) && !hasCol1InObj(args[2])))
    ) {
      const missingColKey = hasCol1InObj(args[2]) ? "column2" : "column1";
      const isArg0SchemaWithQualCol1 =
        isQualifiedDateColRef(args[1]) && !isQualifiedDateColRef(args[0]);
      effectiveParamMapping = isArg0SchemaWithQualCol1
        ? ["schema", missingColKey]
        : ["table", missingColKey];
    } else if (
      !isDateAdd &&
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      isRecord(args[3]) &&
      !Array.isArray(args[3]) &&
      !(
        "table" in args[3] ||
        "tableName" in args[3] ||
        "table_name" in args[3] ||
        "name" in args[3] ||
        "tbl" in args[3] ||
        "columns" in args[3]
      ) &&
      ((hasCol1InObj(args[3]) && !hasCol2InObj(args[3])) ||
        (hasCol2InObj(args[3]) && !hasCol1InObj(args[3])))
    ) {
      const missingColKey = hasCol1InObj(args[3]) ? "column2" : "column1";
      effectiveParamMapping = ["schema", "table", missingColKey];
    } else {
      const stripOuterQuotes = (s: string): string =>
        s.trim().replace(/^([`"'])(.*)\1$/, "$2").trim();
      const isNumericAmountArg = (v: unknown): boolean =>
        typeof v === "number" ||
        typeof v === "bigint" ||
        (typeof v === "string" &&
          stripOuterQuotes(v) !== "" &&
          /^[+-]?\d+(?:\.\d+)?$/.test(stripOuterQuotes(v)));
      const isDateDiffUnitStr = (v: unknown): boolean =>
        typeof v === "string" &&
        /^(?:days?|d|hours?|hrs?|h|minutes?|mins?|seconds?|secs?|s)$/i.test(
          stripOuterQuotes(v),
        );
      const isSetInstance = (v: unknown): v is Iterable<unknown> =>
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]";
      const parseTwoElementColumnListStr = (s: string): string[] | undefined => {
        const trimmed = s.trim();
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(trimmed);
            if (
              Array.isArray(parsed) &&
              parsed.length === 2 &&
              parsed.every((item): item is string => typeof item === "string")
            ) {
              return parsed;
            }
          } catch {
            // fall through
          }
        }
        if (trimmed.includes(",")) {
          const parts: string[] = [];
          let current = "";
          let quoteChar: string | null = null;
          let bracketDepth = 0;
          let hasUnquotedComma = false;
          for (let i = 0; i < trimmed.length; i++) {
            const ch = trimmed[i] ?? "";
            if (quoteChar !== null) {
              current += ch;
              if (ch === quoteChar) {
                if (trimmed[i + 1] === quoteChar) {
                  current += trimmed[i + 1] ?? "";
                  i++;
                } else {
                  quoteChar = null;
                }
              }
              continue;
            }
            if (ch === '"' || ch === "'" || ch === "`") {
              quoteChar = ch;
              current += ch;
            } else if (ch === "[") {
              bracketDepth++;
              current += ch;
            } else if (ch === "]" && bracketDepth > 0) {
              bracketDepth--;
              current += ch;
            } else if (ch === "," && bracketDepth === 0) {
              hasUnquotedComma = true;
              parts.push(current.trim());
              current = "";
            } else {
              current += ch;
            }
          }
          if (hasUnquotedComma && quoteChar === null && bracketDepth === 0) {
            parts.push(current.trim());
            if (parts.length === 2 && parts[0] !== "" && parts[1] !== "") {
              return parts;
            }
          }
        }
        return undefined;
      };
      const toStringListArg = (
        v: unknown,
        nextArg?: unknown,
        nextNextArg?: unknown,
      ): string[] | undefined => {
        if (Array.isArray(v) && v.every((item) => typeof item === "string")) {
          return v;
        }
        if (isSetInstance(v)) {
          const items = Array.from(v);
          if (items.every((item) => typeof item === "string")) {
            return items;
          }
        }
        if (
          !isDateAdd &&
          typeof v === "string" &&
          (isDateDiffUnitStr(nextArg) ||
            (isRecord(nextArg) &&
              !Array.isArray(nextArg) &&
              "unit" in nextArg)) &&
          !isDateDiffUnitStr(nextNextArg)
        ) {
          return parseTwoElementColumnListStr(v);
        }
        return undefined;
      };
      const arg0StringList = toStringListArg(args[0], args[1], args[2]);
      if (arg0StringList !== undefined && isSetInstance(args[0])) {
        args[0] = arg0StringList;
      }
      const hasOmittedTable = isDateAdd
        ? (args.length === 2 &&
            arg0StringList?.length === 1 &&
            isQualifiedDateColRef(arg0StringList[0] ?? "") &&
            isRecord(args[1]) &&
            !Array.isArray(args[1]) &&
            ("amount" in args[1] || "unit" in args[1])) ||
          (args.length >= 3 &&
            ((typeof args[0] === "string" && isQualifiedDateColRef(args[0])) ||
              (arg0StringList?.length === 1 &&
                isQualifiedDateColRef(arg0StringList[0] ?? ""))) &&
            isNumericAmountArg(args[1]) &&
            (typeof args[2] === "string" ||
              (args.length === 3 &&
                isRecord(args[2]) &&
                !Array.isArray(args[2]) &&
                "unit" in args[2])) &&
            !(
              args.length >= 4 &&
              isNumericAmountArg(args[2]) &&
              typeof args[3] === "string"
            ))
        : (args.length >= 2 &&
            arg0StringList?.length === 2 &&
            arg0StringList.some((c) => isQualifiedDateColRef(c)) &&
            (isDateDiffUnitStr(args[1]) ||
              (args.length === 2 &&
                isRecord(args[1]) &&
                !Array.isArray(args[1]) &&
                "unit" in args[1]))) ||
          (args.length >= 3 &&
            typeof args[0] === "string" &&
            typeof args[1] === "string" &&
            (isQualifiedDateColRef(args[0]) ||
              isQualifiedDateColRef(args[1])) &&
            (isDateDiffUnitStr(args[2]) ||
              (args.length === 3 &&
                isRecord(args[2]) &&
                !Array.isArray(args[2]) &&
                "unit" in args[2] &&
                !hasCol1InObj(args[2]) &&
                !hasCol2InObj(args[2]) &&
                !("columns" in args[2]))) &&
            !(args.length >= 4 && isDateDiffUnitStr(args[3])));

      const arg2StringList = toStringListArg(args[2], args[3], args[4]);
      const hasLeadingSchema =
        !hasOmittedTable &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        (isDateAdd
          ? (args.length >= 5 &&
              (typeof args[2] === "string" || arg2StringList?.length === 1) &&
              isNumericAmountArg(args[3]) &&
              typeof args[4] === "string") ||
            (args.length === 4 &&
              (typeof args[2] === "string" || arg2StringList?.length === 1) &&
              isRecord(args[3]) &&
              !Array.isArray(args[3]) &&
              ("amount" in args[3] || "unit" in args[3]))
          : (args.length >= 4 &&
              arg2StringList?.length === 2 &&
              typeof args[3] === "string") ||
            (args.length === 4 &&
              arg2StringList?.length === 2 &&
              isRecord(args[3]) &&
              !Array.isArray(args[3]) &&
              "unit" in args[3]) ||
            (args.length >= 5 &&
              typeof args[2] === "string" &&
              typeof args[3] === "string" &&
              isDateDiffUnitStr(args[4])) ||
            (args.length === 5 &&
              typeof args[2] === "string" &&
              typeof args[3] === "string" &&
              isRecord(args[4]) &&
              !Array.isArray(args[4]) &&
              "unit" in args[4]));
      const colStartIdx = hasOmittedTable ? 0 : hasLeadingSchema ? 2 : 1;
      const colStartList = toStringListArg(
        args[colStartIdx],
        args[colStartIdx + 1],
        args[colStartIdx + 2],
      );
      if (
        colStartList !== undefined &&
        (isSetInstance(args[colStartIdx]) ||
          typeof args[colStartIdx] === "string")
      ) {
        args[colStartIdx] = colStartList;
      }
      const hasTupleColumns = !isDateAdd && colStartList?.length === 2;
      const hasSingleTupleColumn = isDateAdd && colStartList?.length === 1;
      const rawBaseKeys = hasOmittedTable
        ? isDateAdd
          ? hasSingleTupleColumn
            ? ["columns", "amount", "unit"]
            : ["column", "amount", "unit"]
          : hasTupleColumns
            ? ["columns", "unit"]
            : ["column1", "column2", "unit"]
        : isDateAdd
          ? hasSingleTupleColumn
            ? ["table", "columns", "amount", "unit"]
            : ["table", "column", "amount", "unit"]
          : hasTupleColumns
            ? ["table", "columns", "unit"]
            : ["table", "column1", "column2", "unit"];
      const baseKeys = hasLeadingSchema
        ? ["schema", ...rawBaseKeys]
        : rawBaseKeys;

      const isJsonStringArrayOfStrings = (v: string): boolean => {
        const trimmed = v.trim();
        if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return false;
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.length > 0 &&
            parsed.every((item) => typeof item === "string")
          );
        } catch {
          return false;
        }
      };
      const isLikelyConditionString = (v: string): boolean => {
        const trimmed = v.trim();
        return (
          trimmed.startsWith("{") ||
          trimmed.startsWith("[") ||
          /[=<>!;()]|--|\/\*|\b(?:where|is|in|like|glob|between|and|or|not)\b/i.test(
            trimmed,
          )
        );
      };
      const isConditionArg = (v: unknown): boolean =>
        isRecord(v) ||
        (Array.isArray(v) &&
          (v.length === 0 || v.some((item) => isRecord(item)))) ||
        (typeof v === "string" &&
          !isJsonStringArrayOfStrings(v) &&
          isLikelyConditionString(v));

      const dynamicMapping: string[] = [...baseKeys];
      const optionalKeys = ["conditions", "selectColumns", "limit"];
      const isSelectColumnsString = (v: string, idx: number): boolean => {
        const trimmed = v.trim();
        if (trimmed === "") return false;
        if (isJsonStringArrayOfStrings(trimmed)) return true;
        if (/^(?:\*|[a-zA-Z0-9_."'`[\]]+\.\*)$/.test(trimmed)) return true;
        if (dynamicMapping.includes("conditions")) return true;
        if (!isLikelyConditionString(trimmed)) {
          if (trimmed.includes(",")) return true;
          if (args.slice(idx + 1).some((later) => isConditionArg(later))) {
            return true;
          }
          if (
            !/^(?:true|false)$/i.test(trimmed) &&
            /^(?:[a-zA-Z_][a-zA-Z0-9_]*|["'`[][^"'`\]]+["'`\]])(?:\.(?:[a-zA-Z_][a-zA-Z0-9_]*|\*|["'`[][^"'`\]]+["'`\]]))?$/.test(
              trimmed,
            )
          ) {
            return true;
          }
        }
        return false;
      };
      for (let i = baseKeys.length; i < args.length; i++) {
        let arg = args[i];
        const argList = toStringListArg(arg);
        if (argList !== undefined && isSetInstance(arg)) {
          args[i] = argList;
          arg = argList;
        }
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              stripOuterQuotes(arg) !== "" &&
              /^-?\d+(?:\.\d+)?$/.test(stripOuterQuotes(arg)))) &&
          !dynamicMapping.includes("limit")
        ) {
          dynamicMapping.push("limit");
        } else if (
          ((Array.isArray(arg) &&
            arg.length > 0 &&
            arg.every((item) => typeof item === "string")) ||
            (typeof arg === "string" && isSelectColumnsString(arg, i))) &&
          !dynamicMapping.includes("selectColumns")
        ) {
          dynamicMapping.push("selectColumns");
        } else if (
          (isRecord(arg) ||
            (Array.isArray(arg) &&
              (arg.length === 0 || arg.some((item) => isRecord(item)))) ||
            typeof arg === "string") &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = optionalKeys.find(
            (k) => !dynamicMapping.includes(k),
          );
          if (fallback !== undefined) {
            dynamicMapping.push(fallback);
          }
        }
      }
      for (const key of optionalKeys) {
        if (!dynamicMapping.includes(key)) {
          dynamicMapping.push(key);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
