import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeIntrospectionCascade(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "cascadeSimulator" ||
    methodName === "cascade" ||
    scopedKey === "introspection.cascadeSimulator" ||
    scopedKey === "introspection.cascade"
  ) {
    const isOpLike = (v: unknown): boolean =>
      typeof v === "string" &&
      [
        "delete",
        "delete from",
        "del",
        "remove",
        "drop",
        "drop table",
        "truncate",
        "trunc",
        "update",
        "upd",
      ].includes(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase()
          .replace(/\s+/g, " "),
      );
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const stripSchemaQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBuiltinSchemaArg = (v: unknown): v is string =>
      typeof v === "string" &&
      ["main", "temp"].includes(stripSchemaQuotes(v).toLowerCase());
    const isTableStringArg = (v: unknown): v is string =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isOpLike(v) &&
      !isBoolLike(v) &&
      !isBuiltinSchemaArg(v);
    const combineSchemaAndTable = (schemaArg: string, tblArg: string): string => {
      const cleanSchema = stripSchemaQuotes(schemaArg);
      return cleanSchema.toLowerCase() === "main"
        ? tblArg
        : `${cleanSchema}.${tblArg}`;
    };
    const hasTableInRecord = (rec: unknown): boolean =>
      isRecord(rec) &&
      [
        "table",
        "tableName",
        "table_name",
        "tbl",
        "targetTable",
        "target_table",
        "sourceTable",
        "source_table",
        "name",
        "target",
      ].some((k) => typeof rec[k] === "string" && rec[k].trim() !== "");
    if (
      args.length >= 2 &&
      isRecord(args[0]) &&
      !isRecord(args[args.length - 1])
    ) {
      args = [...args.slice(1), args[0]];
    }
    while (
      args.length >= 2 &&
      (args[0] === undefined || args[0] === null) &&
      (args.slice(1).some((a) => isTableStringArg(a)) ||
        hasTableInRecord(args[args.length - 1]))
    ) {
      args = args.slice(1);
    }
    if (args.length >= 2) {
      if (isBuiltinSchemaArg(args[0]) && isTableStringArg(args[1])) {
        args = [combineSchemaAndTable(args[0], args[1]), ...args.slice(2)];
      } else if (isTableStringArg(args[0]) && isBuiltinSchemaArg(args[1])) {
        args = [combineSchemaAndTable(args[1], args[0]), ...args.slice(2)];
      } else if (
        args.length >= 3 &&
        isBuiltinSchemaArg(args[0]) &&
        isOpLike(args[1]) &&
        isTableStringArg(args[2])
      ) {
        args = [
          args[1],
          combineSchemaAndTable(args[0], args[2]),
          ...args.slice(3),
        ];
      } else if (
        args.length >= 3 &&
        isOpLike(args[0]) &&
        isBuiltinSchemaArg(args[1]) &&
        isTableStringArg(args[2])
      ) {
        args = [
          args[0],
          combineSchemaAndTable(args[1], args[2]),
          ...args.slice(3),
        ];
      } else if (
        args.length >= 3 &&
        isOpLike(args[0]) &&
        isTableStringArg(args[1]) &&
        isBuiltinSchemaArg(args[2])
      ) {
        args = [
          args[0],
          combineSchemaAndTable(args[2], args[1]),
          ...args.slice(3),
        ];
      } else if (
        args.length >= 3 &&
        isTableStringArg(args[0]) &&
        isOpLike(args[1]) &&
        isBuiltinSchemaArg(args[2])
      ) {
        args = [
          combineSchemaAndTable(args[2], args[0]),
          args[1],
          ...args.slice(3),
        ];
      }
    }
    const lastCascadeArg = args[args.length - 1];
    const hasTableInTrailingOpts =
      args.length >= 2 && hasTableInRecord(lastCascadeArg);
    const isSwappedOpTable =
      args.length >= 2 &&
      isOpLike(args[0]) &&
      ((typeof args[1] === "string" &&
        !isOpLike(args[1]) &&
        !isBoolLike(args[1])) ||
        hasTableInTrailingOpts);
    const dynamicMapping: string[] = [];
    const boolKeys = ["compact", "excludeSystemTables", "includeEstimatedRows"];
    const defaultRest = [
      "table",
      "operation",
      "compact",
      "excludeSystemTables",
      "includeEstimatedRows",
    ];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (i === args.length - 1 && isRecord(arg)) {
        break;
      }
      if (i === 0 && isSwappedOpTable) {
        dynamicMapping.push("operation");
      } else if (i === 1 && isSwappedOpTable && typeof arg === "string") {
        dynamicMapping.push("table");
      } else if (isBoolLike(arg)) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        (arg === undefined || arg === null) &&
        dynamicMapping.some((k) => boolKeys.includes(k))
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "string") {
        if (!dynamicMapping.includes("table")) {
          dynamicMapping.push("table");
        } else if (!dynamicMapping.includes("operation")) {
          dynamicMapping.push("operation");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeIntrospectionGraph(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "dependencyGraph" ||
    methodName === "deps" ||
    scopedKey === "introspection.dependencyGraph" ||
    scopedKey === "introspection.deps"
  ) {
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      typeof val === "number" ||
      typeof val === "bigint" ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const stripSchemaQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isBoolLike(args[0]) &&
      !isBoolLike(args[1])
    ) {
      const s0 = stripSchemaQuotes(args[0]);
      const s1 = stripSchemaQuotes(args[1]);
      const s0IsKnownSchema = ["main", "temp"].includes(s0.toLowerCase());
      const s1IsKnownSchema = ["main", "temp"].includes(s1.toLowerCase());
      const rawSchema = !s0IsKnownSchema && s1IsKnownSchema ? s1 : s0;
      const rawTable = !s0IsKnownSchema && s1IsKnownSchema ? args[0] : args[1];
      const combinedTable =
        rawSchema === "" || rawSchema.toLowerCase() === "main"
          ? rawTable
          : `${rawSchema}.${rawTable}`;
      args = [combinedTable, ...args.slice(2)];
    }
    const boolKeys = [
      "includeRowCounts",
      "nodesOnly",
      "excludeSystemTables",
    ];
    const defaultRest = [
      "table",
      "includeRowCounts",
      "nodesOnly",
      "excludeSystemTables",
    ];
    const dynamicMapping: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (isBoolLike(arg)) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        typeof arg === "string" &&
        stripSchemaQuotes(arg).toLowerCase() === "main" &&
        args.length > 1 &&
        !dynamicMapping.includes("schema")
      ) {
        dynamicMapping.push("schema");
      } else if (typeof arg === "string" && !dynamicMapping.includes("table")) {
        dynamicMapping.push("table");
      } else if (
        (arg === undefined || arg === null) &&
        i === 0 &&
        !dynamicMapping.includes("table")
      ) {
        if (
          args.length >= 2 &&
          typeof args[1] === "string" &&
          !isBoolLike(args[1]) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else {
          dynamicMapping.push("table");
        }
      } else if (
        (arg === undefined || arg === null) &&
        dynamicMapping.some((k) => boolKeys.includes(k))
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  } else if (
    methodName === "topologicalSort" ||
    methodName === "toposort" ||
    scopedKey === "introspection.topologicalSort" ||
    scopedKey === "introspection.toposort"
  ) {
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      typeof val === "number" ||
      typeof val === "bigint" ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const isMainSchemaLike = (val: unknown): boolean =>
      typeof val === "string" &&
      val
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase() === "main";
    const hasNonBoolDirectionString = args.some(
      (a) => typeof a === "string" && !isBoolLike(a) && !isMainSchemaLike(a),
    );
    const dynamicMapping: string[] = [];
    for (const arg of args) {
      if (isBoolLike(arg) && !dynamicMapping.includes("excludeSystemTables")) {
        dynamicMapping.push("excludeSystemTables");
      } else if (isMainSchemaLike(arg) && !dynamicMapping.includes("schema")) {
        dynamicMapping.push("schema");
      } else if (
        (arg === undefined || arg === null) &&
        hasNonBoolDirectionString &&
        !dynamicMapping.includes("excludeSystemTables")
      ) {
        dynamicMapping.push("excludeSystemTables");
      } else if (!dynamicMapping.includes("direction")) {
        dynamicMapping.push("direction");
      } else if (!dynamicMapping.includes("excludeSystemTables")) {
        dynamicMapping.push("excludeSystemTables");
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
