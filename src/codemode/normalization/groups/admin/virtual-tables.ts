import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export const hasDefinedNonBlankKey = (
  obj: Record<string, unknown>,
  keys: readonly string[],
): boolean =>
  keys.some((k) => {
    const v = obj[k];
    return (
      v !== undefined &&
      v !== null &&
      (typeof v !== "string" || v.trim() !== "")
    );
  });

export const preprocessVtableMultiArgs = (args: unknown[]): unknown[] => {
  if (args.length < 2) return args;
  let next = args.map((a): unknown => {
    if (a instanceof Set || Object.prototype.toString.call(a) === "[object Set]") {
      const setArr = Array.from(a as Iterable<unknown>);
      return setArr.length === 1 ? setArr[0] : a;
    }
    if (Array.isArray(a) && a.length === 1) return (a as unknown[])[0];
    if (a instanceof Map || Object.prototype.toString.call(a) === "[object Map]") {
      return Object.fromEntries(a as Iterable<[PropertyKey, unknown]>);
    }
    return a;
  });
  if (next.some((a) => a !== undefined && a !== null)) {
    next = next.filter((a) => a !== undefined && a !== null);
  }
  if (next.length >= 2 && isRecord(next[0]) && !isRecord(next[next.length - 1])) {
    next = [...next.slice(1), next[0]];
  }
  return next;
};

const VTABLE_SCHEMA_KEYS = ["schema", "schemaName", "schema_name", "database", "db", "alias"] as const;
const VTABLE_TABLE_KEYS = [
  "tableName", "table_name", "table", "tbl", "name",
  "vtable", "virtualTable", "virtual_table", "target",
] as const;

export function normalizeAdminVirtualTables(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  isListVirtualTables: boolean,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  const isVirtualTableInfo =
    methodName === "virtualTableInfo" ||
    methodName === "vtableInfo" ||
    scopedKey === "admin.virtualTableInfo" ||
    scopedKey === "admin.vtableInfo";
  const isDropVirtualTable =
    methodName === "dropVirtualTable" ||
    methodName === "dropVtable" ||
    scopedKey === "admin.dropVirtualTable" ||
    scopedKey === "admin.dropVtable";

  if (isListVirtualTables || isVirtualTableInfo || isDropVirtualTable) {
    args = preprocessVtableMultiArgs(args);
  }
  if (
    isListVirtualTables &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const firstLower = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
    if (typeof args[1] === "string") {
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        ((firstLower === "main" || firstLower === "temp") &&
          secondLower !== "main" &&
          secondLower !== "temp") ||
        (!args[0].includes("%") &&
          !args[0].includes("*") &&
          (args[1].includes("%") || args[1].includes("*"))) ||
        (!firstLower.includes(".") && secondLower.includes("."))
      ) {
        effectiveParamMapping = ["schema", "pattern"];
      }
    } else if (isRecord(args[1])) {
      const hasSchemaKey = hasDefinedNonBlankKey(args[1], [
        "schema",
        "database",
        "db",
        "alias",
      ]);
      const hasPatternKey = hasDefinedNonBlankKey(args[1], [
        "pattern",
        "filter",
        "like",
        "query",
        "search",
        "name",
        "tableName",
        "table",
        "tbl",
        "vtable",
        "virtualTable",
        "virtual_table",
        "target",
        "where",
        "whereClause",
      ]);
      if (
        !hasSchemaKey &&
        (firstLower === "main" || firstLower === "temp" || hasPatternKey)
      ) {
        effectiveParamMapping = ["schema", "pattern"];
      }
    }
  }

  if (
    (methodName === "virtualTableInfo" ||
      methodName === "vtableInfo" ||
      scopedKey === "admin.virtualTableInfo" ||
      scopedKey === "admin.vtableInfo") &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const firstLower = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
    if (typeof args[1] === "string") {
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        ((firstLower === "main" || firstLower === "temp") &&
          secondLower !== "main" &&
          secondLower !== "temp") ||
        (!firstLower.includes(".") && secondLower.includes("."))
      ) {
        effectiveParamMapping = ["schema", "tableName"];
      }
    } else if (isRecord(args[1])) {
      const hasSchemaKey = hasDefinedNonBlankKey(args[1], [
        "schema",
        "database",
        "db",
        "alias",
      ]);
      const hasTableKey = hasDefinedNonBlankKey(args[1], [
        "tableName",
        "table_name",
        "table",
        "tbl",
        "name",
        "vtable",
        "virtualTable",
        "virtual_table",
        "target",
      ]);
      if (
        !hasSchemaKey &&
        (firstLower === "main" || firstLower === "temp" || hasTableKey)
      ) {
        effectiveParamMapping = ["schema", "tableName"];
      }
    }
  }

  if (
    methodName === "dropVirtualTable" ||
    methodName === "dropVtable" ||
    scopedKey === "admin.dropVirtualTable" ||
    scopedKey === "admin.dropVtable"
  ) {
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const cleanStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSchemaFirstPair = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      hasDefinedNonBlankKey(trailingOpts, [
        "schema",
        "database",
        "db",
        "alias",
      ]);
    const hasTableKey =
      trailingOpts !== undefined &&
      hasDefinedNonBlankKey(trailingOpts, [
        "tableName",
        "table_name",
        "table",
        "tbl",
        "name",
        "vtable",
        "virtualTable",
        "virtual_table",
        "target",
      ]);
    const hasIfExistsKey =
      trailingOpts !== undefined &&
      hasDefinedNonBlankKey(trailingOpts, [
        "ifExists",
        "if_exists",
        "ignoreMissing",
        "ignore_missing",
      ]);

    if (posArgs.length >= 3) {
      if (
        isBoolLikeArg(posArgs[0]) &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[1]),
          cleanStr(posArgs[2]),
        )
          ? ["ifExists", "schema", "tableName"]
          : ["ifExists", "tableName", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "tableName"]
          : ["tableName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "tableName", "ifExists"]
          : ["tableName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasTableKey)
            ? ["ifExists", "schema", "tableName"]
            : ["ifExists", "tableName", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasTableKey)
            ? ["schema", "ifExists", "tableName"]
            : ["tableName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "tableName", "ifExists"]
          : ["tableName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasTableKey) {
          effectiveParamMapping = ["ifExists", "tableName", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTableKey)) {
          effectiveParamMapping = ["schema", "tableName", "ifExists"];
        }
      }
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeAdminSeriesTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "createSeriesTable" ||
    methodName === "createSeries" ||
    methodName === "seriesTable" ||
    scopedKey === "admin.createSeriesTable" ||
    scopedKey === "admin.createSeries" ||
    scopedKey === "admin.seriesTable"
  ) {
    args = preprocessVtableMultiArgs(args);
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`]|["'`]$/g, "").trim();
    const isNonNumericIdentifierArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const clean = stripQuotes(v);
      return (
        clean !== "" &&
        !/^0[xbo]/i.test(clean) &&
        !/^-?(?:Infinity|NaN)$/i.test(clean) &&
        isNaN(Number(clean))
      );
    };
    const cleanStr = (v: string): string =>
      v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;

    const hasTableKey =
      trailingOpts !== undefined &&
      hasDefinedNonBlankKey(trailingOpts, VTABLE_TABLE_KEYS);
    const hasSchemaKey =
      trailingOpts !== undefined &&
      hasDefinedNonBlankKey(trailingOpts, VTABLE_SCHEMA_KEYS);

    if (posArgs.length >= 1) {
      const dynamicMapping: string[] = [];
      let idx = 0;

      if (
        posArgs.length >= 2 &&
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        isNonNumericIdentifierArg(posArgs[0]) &&
        isNonNumericIdentifierArg(posArgs[1])
      ) {
        const s0 = cleanStr(posArgs[0]);
        const s1 = cleanStr(posArgs[1]);
        if (
          (s1 === "main" || s1 === "temp") &&
          s0 !== "main" &&
          s0 !== "temp"
        ) {
          dynamicMapping.push("tableName", "schema");
        } else {
          dynamicMapping.push("schema", "tableName");
        }
        idx = 2;
      } else if (
        typeof posArgs[0] === "string" &&
        (isNonNumericIdentifierArg(posArgs[0]) ||
          (/^["'`[]/.test(posArgs[0].trim()) && !hasTableKey))
      ) {
        if (
          posArgs.length === 1 &&
          trailingOpts !== undefined &&
          hasTableKey &&
          !hasSchemaKey
        ) {
          dynamicMapping.push("schema");
        } else {
          dynamicMapping.push("tableName");
        }
        idx = 1;
      }

      const numKeys = ["start", "stop", "step"];
      let numIdx = 0;
      while (
        idx < posArgs.length &&
        numIdx < numKeys.length &&
        !isNonNumericIdentifierArg(posArgs[idx])
      ) {
        const key = numKeys[numIdx];
        if (key !== undefined) {
          dynamicMapping.push(key);
        }
        numIdx++;
        idx++;
      }

      const remStrCount = posArgs.length - idx;
      if (remStrCount === 1) {
        const remVal = posArgs[idx];
        const remClean = typeof remVal === "string" ? cleanStr(remVal) : "";
        if (
          !dynamicMapping.includes("schema") &&
          (remClean === "main" || remClean === "temp")
        ) {
          dynamicMapping.push("schema");
        } else {
          dynamicMapping.push("columnName");
        }
      } else if (remStrCount >= 2) {
        const remVal0 = posArgs[idx];
        const remClean0 = typeof remVal0 === "string" ? cleanStr(remVal0) : "";
        if (
          !dynamicMapping.includes("schema") &&
          (remClean0 === "main" || remClean0 === "temp")
        ) {
          dynamicMapping.push("schema", "columnName");
        } else {
          dynamicMapping.push("columnName", "schema");
        }
      }

      effectiveParamMapping = dynamicMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
