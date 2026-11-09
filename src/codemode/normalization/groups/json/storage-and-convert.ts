/**
 * db-mcp - JSON StorageInfo, SecurityScan, and JsonbConvert Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  splitArg0UnquotedDots,
  isWhereConditionObject,
} from "./normalize-column.js";

export function normalizeJsonStorageAndSecurity(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "storageInfo" ||
    scopedKey === "json.storageInfo" ||
    (groupName === "json" && methodName === "storage") ||
    scopedKey === "json.storage" ||
    methodName === "securityScan" ||
    scopedKey === "json.securityScan" ||
    (groupName === "json" && methodName === "scan") ||
    scopedKey === "json.scan"
  ) {
    const isConditionStr = (s: string): boolean => {
      const t = s.trim();
      return (
        t === "" ||
        t.startsWith("{") ||
        t.startsWith("[") ||
        /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(t)
      );
    };
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !isWhereConditionObject(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "collection" in args[1] ||
        "collectionName" in args[1] ||
        "collection_name" in args[1] ||
        [
          "column",
          "columnName",
          "column_name",
          "col",
          "field",
          "jsonColumn",
          "json_column",
          "dataColumn",
          "data_column",
        ].some((k) => {
          const v: unknown = isRecord(args[1])
            ? Reflect.get(args[1], k)
            : undefined;
          return typeof v === "string" && v.includes(".");
        })) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else {
      if (
        args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string"
      ) {
        const rawArg0 = args[0].trim();
        const cleanArg0 = rawArg0.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const rawTbl = args[1].trim();
        const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const cleanArg2Num =
          typeof args[2] === "string"
            ? args[2].trim().replace(/^["'`]|["'`]$/g, "").trim()
            : "";
        if (
          typeof args[2] === "string" &&
          cleanArg2Num !== "" &&
          isNaN(Number(cleanArg2Num)) &&
          !isConditionStr(args[2])
        ) {
          if (
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              (args.length >= 4 &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0))) &&
            cleanArg1 !== "" &&
            !["main", "temp"].includes(cleanArg1.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else if (
            (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
              (args.length >= 4 &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
            cleanArg0 !== "" &&
            !["main", "temp"].includes(cleanArg0.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        } else if (
          args.length === 3 &&
          isRecord(args[2]) &&
          !isWhereConditionObject(args[2]) &&
          ("column" in args[2] ||
            "columnName" in args[2] ||
            "column_name" in args[2] ||
            "col" in args[2] ||
            "field" in args[2] ||
            "jsonColumn" in args[2] ||
            "json_column" in args[2] ||
            "dataColumn" in args[2] ||
            "data_column" in args[2]) &&
          !(
            "table" in args[2] ||
            "tableName" in args[2] ||
            "table_name" in args[2] ||
            "name" in args[2] ||
            "tbl" in args[2] ||
            "collection" in args[2] ||
            "collectionName" in args[2] ||
            "collection_name" in args[2]
          ) &&
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1) ||
            ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            ["main", "temp"].includes(cleanArg1.toLowerCase())) &&
          cleanArg0 !== "" &&
          cleanArg1 !== ""
        ) {
          if (
            ["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      }
      const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
      const hasDottedArg0 =
        arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ));
      const isArg1NonColumn =
        hasDottedArg0 &&
        args.length >= 2 &&
        (typeof args[1] === "number" ||
          typeof args[1] === "bigint" ||
          (typeof args[1] === "string" &&
            args[1].trim() !== "" &&
            (!isNaN(
              Number(args[1].trim().replace(/^["'`]|["'`]$/g, "").trim()),
            ) ||
              isConditionStr(args[1]))) ||
          args[1] instanceof Map ||
          Object.prototype.toString.call(args[1]) === "[object Map]" ||
          ((Array.isArray(args[1]) ||
            args[1] instanceof Set ||
            Object.prototype.toString.call(args[1]) === "[object Set]") &&
            Array.from(args[1] as Iterable<unknown>).some((e) =>
              isRecord(e),
            )) ||
          (isRecord(args[1]) &&
            (isWhereConditionObject(args[1]) ||
              !(
                "column" in args[1] ||
                "columnName" in args[1] ||
                "column_name" in args[1] ||
                "col" in args[1] ||
                "field" in args[1] ||
                "jsonColumn" in args[1] ||
                "json_column" in args[1] ||
                "dataColumn" in args[1] ||
                "data_column" in args[1]
              ))));
      const dynamicMapping: string[] = isArg1NonColumn
        ? ["table"]
        : ["table", "column"];
      const restKeys = ["sampleSize", "conditions"];
      for (let i = isArg1NonColumn ? 1 : 2; i < args.length; i++) {
        const arg = args[i];
        const unquotedArgNum =
          typeof arg === "string"
            ? arg.trim().replace(/^["'`]|["'`]$/g, "").trim()
            : "";
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              ((unquotedArgNum !== "" && !isNaN(Number(unquotedArgNum))) ||
                !isConditionStr(arg)))) &&
          !dynamicMapping.includes("sampleSize")
        ) {
          dynamicMapping.push("sampleSize");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeJsonbConvert(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "jsonbConvert" ||
    scopedKey === "json.jsonbConvert" ||
    methodName === "convert" ||
    scopedKey === "json.convert" ||
    methodName === "toJsonb" ||
    scopedKey === "json.toJsonb"
  ) {
    const isConditionStr = (s: string): boolean => {
      const t = s.trim();
      return (
        t === "" ||
        t.startsWith("{") ||
        t.startsWith("[") ||
        /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(t)
      );
    };
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !isWhereConditionObject(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "collection" in args[1] ||
        "collectionName" in args[1] ||
        "collection_name" in args[1] ||
        [
          "column",
          "columnName",
          "column_name",
          "col",
          "field",
          "jsonColumn",
          "json_column",
          "dataColumn",
          "data_column",
        ].some((k) => {
          const v: unknown = isRecord(args[1])
            ? Reflect.get(args[1], k)
            : undefined;
          return typeof v === "string" && v.includes(".");
        })) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else {
      if (
        args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string"
      ) {
        const rawArg0 = args[0].trim();
        const cleanArg0 = rawArg0.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const rawTbl = args[1].trim();
        const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const cleanArg2Num =
          typeof args[2] === "string"
            ? args[2].trim().replace(/^["'`]|["'`]$/g, "").trim()
            : "";
        if (
          typeof args[2] === "string" &&
          cleanArg2Num !== "" &&
          isNaN(Number(cleanArg2Num)) &&
          !isConditionStr(args[2])
        ) {
          if (
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              (args.length >= 4 &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0))) &&
            cleanArg1 !== "" &&
            !["main", "temp"].includes(cleanArg1.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else if (
            (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
              (args.length >= 4 &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
            cleanArg0 !== "" &&
            !["main", "temp"].includes(cleanArg0.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        } else if (
          args.length === 3 &&
          isRecord(args[2]) &&
          !isWhereConditionObject(args[2]) &&
          ("column" in args[2] ||
            "columnName" in args[2] ||
            "column_name" in args[2] ||
            "col" in args[2] ||
            "field" in args[2] ||
            "jsonColumn" in args[2] ||
            "json_column" in args[2] ||
            "dataColumn" in args[2] ||
            "data_column" in args[2]) &&
          !(
            "table" in args[2] ||
            "tableName" in args[2] ||
            "table_name" in args[2] ||
            "name" in args[2] ||
            "tbl" in args[2] ||
            "collection" in args[2] ||
            "collectionName" in args[2] ||
            "collection_name" in args[2]
          ) &&
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1) ||
            ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            ["main", "temp"].includes(cleanArg1.toLowerCase())) &&
          cleanArg0 !== "" &&
          cleanArg1 !== ""
        ) {
          if (
            ["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      }
      const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
      const hasDottedArg0 =
        arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ));
      const isArg1NonColumn =
        hasDottedArg0 &&
        args.length >= 2 &&
        (typeof args[1] === "number" ||
          typeof args[1] === "bigint" ||
          (typeof args[1] === "string" &&
            args[1].trim() !== "" &&
            (!isNaN(
              Number(args[1].trim().replace(/^["'`]|["'`]$/g, "").trim()),
            ) ||
              isConditionStr(args[1]))) ||
          args[1] instanceof Map ||
          Object.prototype.toString.call(args[1]) === "[object Map]" ||
          ((Array.isArray(args[1]) ||
            args[1] instanceof Set ||
            Object.prototype.toString.call(args[1]) === "[object Set]") &&
            Array.from(args[1] as Iterable<unknown>).some((e) =>
              isRecord(e),
            )) ||
          (isRecord(args[1]) &&
            (isWhereConditionObject(args[1]) ||
              !(
                "column" in args[1] ||
                "columnName" in args[1] ||
                "column_name" in args[1] ||
                "col" in args[1] ||
                "field" in args[1] ||
                "jsonColumn" in args[1] ||
                "json_column" in args[1] ||
                "dataColumn" in args[1] ||
                "data_column" in args[1]
              ))));
      const dynamicMapping: string[] = isArg1NonColumn
        ? ["table"]
        : ["table", "column"];
      const restKeys = ["conditions", "expectedVersion"];
      for (let i = isArg1NonColumn ? 1 : 2; i < args.length; i++) {
        const arg = args[i];
        const unquotedArgNum =
          typeof arg === "string"
            ? arg.trim().replace(/^["'`]|["'`]$/g, "").trim()
            : "";
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              unquotedArgNum !== "" &&
              !isNaN(Number(unquotedArgNum)))) &&
          !dynamicMapping.includes("expectedVersion")
        ) {
          dynamicMapping.push("expectedVersion");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
