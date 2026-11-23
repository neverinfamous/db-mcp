import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isAdminListVirtualTablesMethod,
  normalizeAdminListVirtualTablesArgs,
} from "./virtual-tables-helpers.js";
import {
  isAdminDropVirtualTableMethod,
  isAdminVirtualTableInfoMethod,
  normalizeAdminDropVirtualTableArgs,
  normalizeAdminVirtualTableInfoArgs,
} from "./vtable-info-drop-helpers.js";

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
  if (
    isListVirtualTables ||
    isAdminListVirtualTablesMethod(methodName, scopedKey)
  ) {
    return normalizeAdminListVirtualTablesArgs(state.args);
  }
  if (isAdminVirtualTableInfoMethod(methodName, scopedKey)) {
    return normalizeAdminVirtualTableInfoArgs(state.args);
  }
  if (isAdminDropVirtualTableMethod(methodName, scopedKey)) {
    return normalizeAdminDropVirtualTableArgs(state.args);
  }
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
