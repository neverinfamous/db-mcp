import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeCoreVersioning(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "enableVersioning" ||
    scopedKey === "core.enableVersioning" ||
    methodName === "disableVersioning" ||
    scopedKey === "core.disableVersioning" ||
    methodName === "checkVersion" ||
    scopedKey === "core.checkVersion" ||
    methodName === "conditionalUpdate" ||
    scopedKey === "core.conditionalUpdate"
  ) {
    const unpackedArg0 =
      args[0] instanceof Set ||
      Object.prototype.toString.call(args[0]) === "[object Set]"
        ? Array.from(args[0] as Iterable<unknown>)
        : args[0];
    if (
      args.length >= 2 &&
      Array.isArray(unpackedArg0) &&
      (unpackedArg0.length === 1 || unpackedArg0.length === 2) &&
      unpackedArg0.every((el) => typeof el === "string")
    ) {
      args = [...unpackedArg0, ...args.slice(1)];
    }
  }
  if (
    methodName === "disableVersioning" ||
    scopedKey === "core.disableVersioning"
  ) {
    if (
      args.length >= 2 &&
      typeof args[0] === "boolean" &&
      typeof args[1] === "string"
    ) {
      effectiveParamMapping = ["ifExists", "table"];
    }
  }

  if (methodName === "checkVersion" || scopedKey === "core.checkVersion") {
    const isConditionString = (v: unknown): boolean =>
      typeof v === "string" &&
      ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")) ||
        /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    let combinedSchemaTable = false;
    if (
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
      const isThirdArgConditions =
        Array.isArray(args[2]) ||
        (isRecord(args[2]) &&
          !(
            "rowId" in args[2] ||
            "row_id" in args[2] ||
            "idColumn" in args[2] ||
            "id_column" in args[2] ||
            "column" in args[2] ||
            "columnName" in args[2] ||
            "pk" in args[2] ||
            "primaryKey" in args[2]
          ));
      if (
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          args.length >= 4 ||
          (args.length === 3 && isThirdArgConditions)) &&
        cleanArg0 !== "" &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isConditionString(args[1]) &&
        isNaN(Number(args[1].trim()))
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        combinedSchemaTable = true;
      } else if (
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        (args.length >= 4 || (args.length === 3 && isThirdArgConditions)) &&
        cleanArg0 !== "" &&
        !isConditionString(args[0]) &&
        isNaN(Number(args[0].trim()))
      ) {
        const rawTbl0 = args[0].trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl0) ||
          /^["'`[].*["'`\]]$/.test(rawTbl0)
            ? `${cleanArg1}.${rawTbl0}`
            : `"${cleanArg1}"."${rawTbl0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        combinedSchemaTable = true;
      }
    }
    const hasCheckVersionOptionKey = (r: Record<string, unknown>): boolean =>
      "rowId" in r ||
      "row_id" in r ||
      "idColumn" in r ||
      "id_column" in r ||
      "column" in r ||
      "columnName" in r ||
      "pk" in r ||
      "primaryKey" in r ||
      "conditions" in r ||
      "condition" in r ||
      "filter" in r ||
      "where" in r ||
      "whereClause" in r ||
      "where_clause" in r;
    if (
      !combinedSchemaTable &&
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "tbl" in args[1] ||
        ("name" in args[1] &&
          (hasCheckVersionOptionKey(args[1]) ||
            ("id" in args[1] &&
              ["main", "temp"].includes(
                args[0]
                  .trim()
                  .replace(/^["'`[]|["'`\]]$/g, "")
                  .trim()
                  .toLowerCase(),
              )))))
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length >= 2 &&
      (Array.isArray(args[1]) ||
        (typeof args[1] === "object" && args[1] !== null) ||
        (args.length === 2 && isConditionString(args[1])))
    ) {
      effectiveParamMapping = ["table", "conditions"];
    } else if (
      args.length >= 3 &&
      typeof args[1] === "string" &&
      args[1].trim() !== "" &&
      isNaN(Number(args[1].trim())) &&
      !isConditionString(args[1]) &&
      (typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" && args[2].trim() !== "") ||
        (isRecord(args[2]) &&
          ("rowId" in args[2] || "row_id" in args[2] || "id" in args[2])))
    ) {
      effectiveParamMapping = ["table", "idColumn", "rowId"];
    }
  }

  if (
    methodName === "conditionalUpdate" ||
    scopedKey === "core.conditionalUpdate"
  ) {
    const isNumericVersionArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)));
    const isMapArg = (v: unknown): boolean =>
      v instanceof Map ||
      Object.prototype.toString.call(v) === "[object Map]";
    const isJsonObjStr = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim().startsWith("{") &&
      v.trim().endsWith("}");
    const isConditionString = (v: unknown): boolean =>
      typeof v === "string" &&
      ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")) ||
        /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    let combinedSchemaTable = false;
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
      const isFiveArgSchemaCall =
        args.length >= 6 ||
        (args.length >= 5 &&
          (typeof args[4] !== "string" || isNumericVersionArg(args[4])) &&
          (isRecord(args[2]) ||
            isMapArg(args[2]) ||
            Array.isArray(args[2]) ||
            (isConditionString(args[2]) &&
              !(
                (isRecord(args[3]) || isMapArg(args[3])) &&
                isNumericVersionArg(args[4]) &&
                typeof args[2] === "string" &&
                !args[2].trim().startsWith("{") &&
                !args[2].trim().startsWith("[")
              )) ||
            (isNumericVersionArg(args[2]) &&
              (isRecord(args[3]) ||
                isMapArg(args[3]) ||
                Array.isArray(args[3]) ||
                isConditionString(args[3])))));
      const isSwappedBuiltinSchema =
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        cleanArg0 !== "" &&
        !isConditionString(args[0]) &&
        isNaN(Number(rawArg0)) &&
        (args.length >= 5 ||
          (args.length === 4 &&
            (Array.isArray(args[2]) ||
              isConditionString(args[2]) ||
              Array.isArray(args[3]) ||
              isConditionString(args[3]))));
      if (isSwappedBuiltinSchema) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        combinedSchemaTable = true;
      } else if (
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          isFiveArgSchemaCall) &&
        cleanArg0 !== "" &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isConditionString(args[1]) &&
        isNaN(Number(args[1].trim()))
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        combinedSchemaTable = true;
      }
    }
    const isRowIdScalarArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && v.trim() !== "" && !isConditionString(v));
    const isCondOptionRecord = (v: unknown): boolean => {
      if (!isRecord(v)) return false;
      const keys = Object.keys(v);
      const condOptKeys = new Set([
        "conditions",
        "condition",
        "filter",
        "where",
        "whereClause",
        "where_clause",
        "rowId",
        "row_id",
        "idColumn",
        "id_column",
        "pk",
        "primaryKey",
        "expectedVersion",
        "expected_version",
        "version",
      ]);
      return keys.length > 0 && keys.every((k) => condOptKeys.has(k));
    };
    const hasExpectedVersionKey = (v: unknown): boolean =>
      isRecord(v) &&
      ("expectedVersion" in v || "expected_version" in v || "version" in v);
    const isDataAndVersionOptionsRecord = (v: unknown): boolean =>
      isRecord(v) &&
      ("data" in v || "values" in v || "set" in v || "updates" in v) &&
      hasExpectedVersionKey(v);
    const isIdLookupRecord = (v: unknown): boolean => {
      if (!isRecord(v) || isCondOptionRecord(v)) return false;
      const keys = Object.keys(v);
      return (
        keys.length > 0 &&
        keys.every((k) =>
          /^(?:id|rowid|_rowid_|oid|uuid|code|key|[a-z0-9_]+_id|[a-z0-9]+Id)$/i.test(
            k.replace(/^["'`[]|["'`\]]$/g, ""),
          ),
        )
      );
    };
    const isExplicitCondArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      isConditionString(v) ||
      isCondOptionRecord(v) ||
      (isRecord(v) &&
        ("column" in v || "field" in v || "col" in v) &&
        ("operator" in v || "op" in v));
    const isDataObjectArg = (v: unknown): boolean =>
      (isRecord(v) &&
        !isExplicitCondArg(v) &&
        !isDataAndVersionOptionsRecord(v)) ||
      isMapArg(v);

    const hasConditionalUpdateOptionKey = (
      r: Record<string, unknown>,
    ): boolean =>
      "data" in r ||
      "values" in r ||
      "set" in r ||
      "updates" in r ||
      "expectedVersion" in r ||
      "expected_version" in r ||
      "version" in r ||
      "rowId" in r ||
      "row_id" in r ||
      "conditions" in r ||
      "condition" in r ||
      "filter" in r ||
      "where" in r ||
      "whereClause" in r ||
      "where_clause" in r;
    if (
      !combinedSchemaTable &&
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "tbl" in args[1] ||
        ("name" in args[1] && hasConditionalUpdateOptionKey(args[1])))
    ) {
      effectiveParamMapping = ["schema"];
    } else if (args.length >= 4) {
      const isAnyScalarIdArg = (v: unknown): boolean =>
        typeof v === "number" ||
        typeof v === "bigint" ||
        (typeof v === "string" && v.trim() !== "");
      if (
        args.length >= 5 &&
        isDataObjectArg(args[1]) &&
        isAnyScalarIdArg(args[2]) &&
        isAnyScalarIdArg(args[3]) &&
        isNumericVersionArg(args[4])
      ) {
        effectiveParamMapping =
          typeof args[2] !== "string" && typeof args[3] === "string"
            ? ["table", "data", "rowId", "idColumn", "expectedVersion"]
            : ["table", "data", "idColumn", "rowId", "expectedVersion"];
      } else if (
        args.length >= 5 &&
        isAnyScalarIdArg(args[1]) &&
        isAnyScalarIdArg(args[2]) &&
        isDataObjectArg(args[3]) &&
        isNumericVersionArg(args[4])
      ) {
        effectiveParamMapping =
          typeof args[1] !== "string" && typeof args[2] === "string"
            ? ["table", "rowId", "idColumn", "data", "expectedVersion"]
            : ["table", "idColumn", "rowId", "data", "expectedVersion"];
      } else if (
        isRowIdScalarArg(args[1]) &&
        isNumericVersionArg(args[3]) &&
        (isDataObjectArg(args[2]) || isJsonObjStr(args[2]))
      ) {
        effectiveParamMapping = [
          "table",
          "rowId",
          "data",
          "expectedVersion",
          "idColumn",
        ];
      } else if (
        isRowIdScalarArg(args[1]) &&
        isNumericVersionArg(args[2]) &&
        (isDataObjectArg(args[3]) || isJsonObjStr(args[3]))
      ) {
        effectiveParamMapping = [
          "table",
          "rowId",
          "expectedVersion",
          "data",
          "idColumn",
        ];
      } else if (
        isRowIdScalarArg(args[2]) &&
        isNumericVersionArg(args[3]) &&
        (isDataObjectArg(args[1]) || isJsonObjStr(args[1]))
      ) {
        effectiveParamMapping = [
          "table",
          "data",
          "rowId",
          "expectedVersion",
          "idColumn",
        ];
      } else if (
        (isDataObjectArg(args[1]) || isJsonObjStr(args[1])) &&
        isNumericVersionArg(args[2]) &&
        isRowIdScalarArg(args[3])
      ) {
        effectiveParamMapping = [
          "table",
          "data",
          "expectedVersion",
          "rowId",
          "idColumn",
        ];
      } else if (
        args.length === 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        !isConditionString(args[1]) &&
        isNaN(Number(args[1].trim())) &&
        isRowIdScalarArg(args[2]) &&
        isDataAndVersionOptionsRecord(args[3])
      ) {
        effectiveParamMapping = ["table", "idColumn", "rowId", "data"];
      } else if (
        args.length === 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        !isConditionString(args[1]) &&
        isNaN(Number(args[1].trim())) &&
        isExplicitCondArg(args[2]) &&
        isDataAndVersionOptionsRecord(args[3])
      ) {
        const cleanArg0 = args[0]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const rawTbl = args[1].trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        effectiveParamMapping = ["table", "conditions", "data"];
      } else if (
        isRowIdScalarArg(args[1]) &&
        isDataObjectArg(args[2]) &&
        (!isNumericVersionArg(args[1]) || hasExpectedVersionKey(args[3]))
      ) {
        if (
          args.length === 4 &&
          typeof args[0] === "string" &&
          typeof args[1] === "string" &&
          isNaN(Number(args[1].trim())) &&
          isRecord(args[3])
        ) {
          if (
            "rowId" in args[3] ||
            "row_id" in args[3] ||
            "id" in args[3]
          ) {
            effectiveParamMapping = ["table", "idColumn", "data", "conditions"];
          } else if (
            "conditions" in args[3] ||
            "condition" in args[3] ||
            "filter" in args[3] ||
            "where" in args[3] ||
            "whereClause" in args[3] ||
            "where_clause" in args[3]
          ) {
            const cleanArg0 = args[0]
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim();
            const rawTbl = args[1].trim();
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
            effectiveParamMapping = ["table", "data", "conditions"];
          } else {
            effectiveParamMapping = ["table", "rowId", "data", "conditions"];
          }
        } else {
          effectiveParamMapping = ["table", "rowId", "data", "conditions"];
        }
      } else if (
        isDataObjectArg(args[1]) &&
        isRowIdScalarArg(args[2]) &&
        (!isNumericVersionArg(args[2]) || hasExpectedVersionKey(args[3]))
      ) {
        effectiveParamMapping = ["table", "data", "rowId", "conditions"];
      } else if (isNumericVersionArg(args[2])) {
        effectiveParamMapping =
          isExplicitCondArg(args[3]) ||
          (isIdLookupRecord(args[3]) && !isIdLookupRecord(args[1]))
            ? ["table", "data", "expectedVersion", "conditions"]
            : ["table", "conditions", "expectedVersion", "data"];
      } else if (isNumericVersionArg(args[1])) {
        effectiveParamMapping =
          (isExplicitCondArg(args[2]) &&
            !(isJsonObjStr(args[2]) && isExplicitCondArg(args[3]))) ||
          (isIdLookupRecord(args[2]) && !isIdLookupRecord(args[3]))
            ? ["table", "expectedVersion", "conditions", "data"]
            : ["table", "expectedVersion", "data", "conditions"];
      } else if (
        (isDataObjectArg(args[2]) || isJsonObjStr(args[2])) &&
        isNumericVersionArg(args[3]) &&
        typeof args[1] === "string" &&
        args[1].trim() !== "" &&
        !args[1].trim().startsWith("{") &&
        !args[1].trim().startsWith("[") &&
        args.length === 4
      ) {
        effectiveParamMapping = ["table", "rowId", "data", "expectedVersion"];
      } else if (
        (isDataObjectArg(args[1]) || isJsonObjStr(args[1])) &&
        isNumericVersionArg(args[3]) &&
        typeof args[2] === "string" &&
        args[2].trim() !== "" &&
        !args[2].trim().startsWith("{") &&
        !args[2].trim().startsWith("[") &&
        args.length === 4
      ) {
        effectiveParamMapping = ["table", "data", "rowId", "expectedVersion"];
      } else if (
        (isExplicitCondArg(args[1]) &&
          !(isJsonObjStr(args[1]) && isExplicitCondArg(args[2]))) ||
        (isIdLookupRecord(args[1]) &&
          !isIdLookupRecord(args[2]) &&
          isNumericVersionArg(args[3]))
      ) {
        effectiveParamMapping = [
          "table",
          "conditions",
          "data",
          "expectedVersion",
        ];
      }
    } else if (
      args.length === 3 &&
      ((isExplicitCondArg(args[1]) && !isJsonObjStr(args[1])) ||
        (isRecord(args[1]) &&
          isRecord(args[2]) &&
          ("data" in args[2] ||
            "values" in args[2] ||
            "set" in args[2] ||
            "updates" in args[2])))
    ) {
      effectiveParamMapping = ["table", "conditions", "data"];
    } else if (args.length === 3 && isRowIdScalarArg(args[1])) {
      if (
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        isNaN(Number(args[1].trim())) &&
        isRecord(args[2]) &&
        ("rowId" in args[2] ||
          "row_id" in args[2] ||
          "id" in args[2] ||
          "conditions" in args[2] ||
          "condition" in args[2] ||
          "filter" in args[2] ||
          "where" in args[2] ||
          "whereClause" in args[2] ||
          "where_clause" in args[2])
      ) {
        if (
          ("rowId" in args[2] || "row_id" in args[2] || "id" in args[2]) &&
          !(
            "idColumn" in args[2] ||
            "id_column" in args[2] ||
            "pk" in args[2] ||
            "primaryKey" in args[2]
          )
        ) {
          effectiveParamMapping = ["table", "idColumn", "data"];
        } else {
          const cleanArg0 = args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const rawTbl = args[1].trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, args[2]];
          effectiveParamMapping = ["table", "data"];
        }
      } else {
        effectiveParamMapping = ["table", "rowId", "data"];
      }
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
