/**
 * db-mcp - JSON analyzeSchema and createJsonCollection Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeJsonSchemaAndCollection(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "analyzeSchema" ||
    scopedKey === "json.analyzeSchema" ||
    (groupName === "json" && methodName === "schema") ||
    scopedKey === "json.schema"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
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
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (
        typeof args[2] === "string" &&
        args[2].trim() !== "" &&
        isNaN(Number(args[2].trim()))
      ) {
        if (
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            (args.length >= 4 &&
              cleanArg0 !== "" &&
              !cleanArg0.includes("."))) &&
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
              cleanArg0.includes(".") &&
              !cleanArg1.includes(".") &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
          cleanArg0 !== "" &&
          !["main", "temp"].includes(cleanArg0.toLowerCase())
        ) {
          const rawArg0 = args[0].trim();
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
        !(
          ("operator" in args[2] ||
            "op" in args[2] ||
            "value" in args[2] ||
            "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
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
        (((["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase())) ||
          ((["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (cleanArg0.includes(".") &&
              !cleanArg1.includes(".") &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
            cleanArg0 !== "" &&
            !["main", "temp"].includes(cleanArg0.toLowerCase())))
      ) {
        const isSwapped =
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (cleanArg0.includes(".") &&
              !cleanArg1.includes(".") &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
          !["main", "temp"].includes(cleanArg0.toLowerCase());
        const schemaPart = isSwapped ? cleanArg1 : cleanArg0;
        const tblPart = isSwapped ? args[0].trim() : rawTbl;
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tblPart) ||
          /^["'`[].*["'`\]]$/.test(tblPart)
            ? `${schemaPart}.${tblPart}`
            : `"${schemaPart}"."${tblPart.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
  }

  if (
    methodName === "createJsonCollection" ||
    scopedKey === "json.createJsonCollection" ||
    methodName === "collection" ||
    scopedKey === "json.collection"
  ) {
    const isSingleIndexObj = (obj: Record<string, unknown>): boolean =>
      (("path" in obj ||
        "jsonPath" in obj ||
        "field" in obj ||
        "expr" in obj ||
        "expression" in obj ||
        "column" in obj) ||
        (Object.keys(obj).length > 0 &&
          Object.keys(obj).every((k) => k.trim().startsWith("$")))) &&
      !(
        "tableName" in obj ||
        "table_name" in obj ||
        "table" in obj ||
        "tbl" in obj ||
        "collection" in obj ||
        "collectionName" in obj ||
        "collection_name" in obj ||
        "idColumn" in obj ||
        "id_column" in obj ||
        "idCol" in obj ||
        "id" in obj ||
        "pk" in obj ||
        "primaryKey" in obj ||
        "primary_key" in obj ||
        "dataColumn" in obj ||
        "data_column" in obj ||
        "dataCol" in obj ||
        "data" in obj ||
        "columnName" in obj ||
        "column_name" in obj ||
        "jsonColumn" in obj ||
        "json_column" in obj ||
        "col" in obj ||
        "timestamps" in obj ||
        "timestamp" in obj ||
        "withTimestamps" in obj ||
        "with_timestamps" in obj ||
        "includeTimestamps" in obj ||
        "include_timestamps" in obj ||
        "indexes" in obj ||
        "index" in obj ||
        "paths" in obj ||
        "indexPaths" in obj ||
        "index_paths" in obj ||
        "indexedPaths" in obj ||
        "indexed_paths" in obj
      );
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !isSingleIndexObj(args[1]) &&
      ("tableName" in args[1] ||
        "table_name" in args[1] ||
        "table" in args[1] ||
        "tbl" in args[1] ||
        "name" in args[1] ||
        "collection" in args[1] ||
        "collectionName" in args[1] ||
        "collection_name" in args[1]) &&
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
        args.length >= 2 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string"
      ) {
        const cleanArg0 = args[0]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const rawTbl = args[1].trim();
        const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const isOptionOrPathStr = (s: unknown): boolean => {
          if (typeof s !== "string") return true;
          const trimmed = s.trim();
          const clean = trimmed
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase();
          return (
            clean === "true" ||
            clean === "false" ||
            clean === "1" ||
            clean === "0" ||
            clean === "yes" ||
            clean === "no" ||
            clean === "on" ||
            clean === "off" ||
            trimmed.startsWith("$") ||
            trimmed.startsWith("[") ||
            trimmed.startsWith("{")
          );
        };
        const isSecondArgOption = isOptionOrPathStr(args[1]);
        const hasFourIdentifierStrings =
          args.length >= 4 &&
          !isOptionOrPathStr(args[2]) &&
          !isOptionOrPathStr(args[3]);
        const hasTrailingIdColumnOption =
          args.length === 3 &&
          isRecord(args[2]) &&
          !isSingleIndexObj(args[2]) &&
          !(
            "tableName" in args[2] ||
            "table_name" in args[2] ||
            "table" in args[2] ||
            "tbl" in args[2] ||
            "name" in args[2] ||
            "collection" in args[2] ||
            "collectionName" in args[2] ||
            "collection_name" in args[2]
          ) &&
          ("idColumn" in args[2] ||
            "id_column" in args[2] ||
            "idCol" in args[2] ||
            "id" in args[2] ||
            "pk" in args[2] ||
            "primaryKey" in args[2] ||
            "primary_key" in args[2] ||
            "dataColumn" in args[2] ||
            "data_column" in args[2] ||
            "dataCol" in args[2] ||
            "data" in args[2] ||
            "columnName" in args[2] ||
            "column_name" in args[2] ||
            "jsonColumn" in args[2] ||
            "json_column" in args[2] ||
            "col" in args[2] ||
            "timestamps" in args[2] ||
            "timestamp" in args[2] ||
            "withTimestamps" in args[2] ||
            "with_timestamps" in args[2] ||
            "includeTimestamps" in args[2] ||
            "include_timestamps" in args[2] ||
            "indexes" in args[2] ||
            "index" in args[2] ||
            "paths" in args[2] ||
            "indexPaths" in args[2] ||
            "index_paths" in args[2] ||
            "indexedPaths" in args[2] ||
            "indexed_paths" in args[2]);
        if (
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            ((hasFourIdentifierStrings || hasTrailingIdColumnOption) &&
              cleanArg0 !== "" &&
              !cleanArg0.includes("."))) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !isSecondArgOption
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        } else if (
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            ((hasFourIdentifierStrings || hasTrailingIdColumnOption) &&
              cleanArg0.includes(".") &&
              !cleanArg1.includes(".") &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
          cleanArg0 !== "" &&
          !["main", "temp"].includes(cleanArg0.toLowerCase())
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
      const dynamicMapping: string[] = ["tableName"];
      const stringKeys = ["idColumn", "dataColumn"];
      for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        const isBoolLike =
          typeof arg === "boolean" ||
          arg === 1 ||
          arg === 0 ||
          arg === 1n ||
          arg === 0n ||
          (typeof arg === "string" &&
            ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
              arg
                .trim()
                .replace(/^["'`]|["'`]$/g, "")
                .trim()
                .toLowerCase(),
            ));
        if (isBoolLike && !dynamicMapping.includes("timestamps")) {
          dynamicMapping.push("timestamps");
        } else if (
          (Array.isArray(arg) ||
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]") &&
          !dynamicMapping.includes("indexes")
        ) {
          dynamicMapping.push("indexes");
        } else if (
          typeof arg === "string" &&
          (arg.trim().startsWith("$") ||
            arg.trim().startsWith("[") ||
            arg.trim().startsWith("{")) &&
          !dynamicMapping.includes("indexes")
        ) {
          dynamicMapping.push("indexes");
        } else if (
          ((isRecord(arg) && isSingleIndexObj(arg)) ||
            ((arg instanceof Map ||
              Object.prototype.toString.call(arg) === "[object Map]") &&
              isSingleIndexObj(
                Object.fromEntries(arg as Iterable<[string, unknown]>),
              ))) &&
          !dynamicMapping.includes("indexes")
        ) {
          dynamicMapping.push("indexes");
        } else if (typeof arg === "string") {
          const nextStr = stringKeys.find((k) => !dynamicMapping.includes(k));
          if (nextStr !== undefined) {
            dynamicMapping.push(nextStr);
          } else if (!dynamicMapping.includes("indexes")) {
            dynamicMapping.push("indexes");
          }
        } else {
          const restKeys = ["idColumn", "dataColumn", "timestamps", "indexes"];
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
