/**
 * db-mcp - Introspection Cascade and Dependency Graph Positional Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  isIntrospectionBoolLike,
  stripIntrospectionQuotes,
} from "./analysis-helpers.js";

const isCascadeOpLike = (v: unknown): boolean =>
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

const isBuiltinSchemaArg = (v: unknown): v is string =>
  typeof v === "string" &&
  ["main", "temp"].includes(stripIntrospectionQuotes(v).toLowerCase());

const isCascadeTableStringArg = (v: unknown): v is string =>
  typeof v === "string" &&
  v.trim() !== "" &&
  !isCascadeOpLike(v) &&
  !isIntrospectionBoolLike(v) &&
  !isBuiltinSchemaArg(v);

const combineSchemaAndTable = (schemaArg: string, tblArg: string): string => {
  const cleanSchema = stripIntrospectionQuotes(schemaArg);
  return cleanSchema.toLowerCase() === "main"
    ? tblArg
    : `${cleanSchema}.${tblArg}`;
};

const hasCascadeTableInRecord = (rec: unknown): boolean =>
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

const canonicalizeCascadeArgs = (initialArgs: unknown[]): unknown[] => {
  let args = initialArgs;
  if (args.length >= 2 && isRecord(args[0]) && !isRecord(args[args.length - 1])) {
    args = [...args.slice(1), args[0]];
  }
  while (
    args.length >= 2 &&
    (args[0] === undefined || args[0] === null) &&
    (args.slice(1).some((a) => isCascadeTableStringArg(a)) ||
      hasCascadeTableInRecord(args[args.length - 1]))
  ) {
    args = args.slice(1);
  }
  if (args.length < 2) return args;
  if (isBuiltinSchemaArg(args[0]) && isCascadeTableStringArg(args[1])) {
    return [combineSchemaAndTable(args[0], args[1]), ...args.slice(2)];
  }
  if (isCascadeTableStringArg(args[0]) && isBuiltinSchemaArg(args[1])) {
    return [combineSchemaAndTable(args[1], args[0]), ...args.slice(2)];
  }
  if (args.length < 3) return args;
  if (
    isBuiltinSchemaArg(args[0]) &&
    isCascadeOpLike(args[1]) &&
    isCascadeTableStringArg(args[2])
  ) {
    return [args[1], combineSchemaAndTable(args[0], args[2]), ...args.slice(3)];
  }
  if (
    isCascadeOpLike(args[0]) &&
    isBuiltinSchemaArg(args[1]) &&
    isCascadeTableStringArg(args[2])
  ) {
    return [args[0], combineSchemaAndTable(args[1], args[2]), ...args.slice(3)];
  }
  if (
    isCascadeOpLike(args[0]) &&
    isCascadeTableStringArg(args[1]) &&
    isBuiltinSchemaArg(args[2])
  ) {
    return [args[0], combineSchemaAndTable(args[2], args[1]), ...args.slice(3)];
  }
  if (
    isCascadeTableStringArg(args[0]) &&
    isCascadeOpLike(args[1]) &&
    isBuiltinSchemaArg(args[2])
  ) {
    return [combineSchemaAndTable(args[2], args[0]), args[1], ...args.slice(3)];
  }
  return args;
};

const CASCADE_BOOL_KEYS = [
  "compact",
  "excludeSystemTables",
  "includeEstimatedRows",
] as const;

const CASCADE_DEFAULT_REST = [
  "table",
  "operation",
  "compact",
  "excludeSystemTables",
  "includeEstimatedRows",
] as const;

const pushCascadeFallback = (dynamicMapping: string[]): void => {
  const fallback = CASCADE_DEFAULT_REST.find(
    (k) => !dynamicMapping.includes(k),
  );
  if (fallback !== undefined) dynamicMapping.push(fallback);
};

const pushCascadeNextBool = (dynamicMapping: string[]): void => {
  const nextBool = CASCADE_BOOL_KEYS.find((k) => !dynamicMapping.includes(k));
  if (nextBool !== undefined) {
    dynamicMapping.push(nextBool);
  } else {
    pushCascadeFallback(dynamicMapping);
  }
};

export const normalizeCascadePositionals = (
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const args = canonicalizeCascadeArgs(initialArgs);
  const lastCascadeArg = args[args.length - 1];
  const hasTableInTrailingOpts =
    args.length >= 2 && hasCascadeTableInRecord(lastCascadeArg);
  const isSwappedOpTable =
    args.length >= 2 &&
    isCascadeOpLike(args[0]) &&
    ((typeof args[1] === "string" &&
      !isCascadeOpLike(args[1]) &&
      !isIntrospectionBoolLike(args[1])) ||
      hasTableInTrailingOpts);
  const dynamicMapping: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (i === args.length - 1 && isRecord(arg)) {
      break;
    }
    if (i === 0 && isSwappedOpTable) {
      dynamicMapping.push("operation");
    } else if (i === 1 && isSwappedOpTable && typeof arg === "string") {
      dynamicMapping.push("table");
    } else if (isIntrospectionBoolLike(arg)) {
      pushCascadeNextBool(dynamicMapping);
    } else if (
      (arg === undefined || arg === null) &&
      dynamicMapping.some((k) =>
        CASCADE_BOOL_KEYS.some((bk) => bk === k),
      )
    ) {
      pushCascadeNextBool(dynamicMapping);
    } else if (typeof arg === "string") {
      if (!dynamicMapping.includes("table")) {
        dynamicMapping.push("table");
      } else if (!dynamicMapping.includes("operation")) {
        dynamicMapping.push("operation");
      } else {
        pushCascadeFallback(dynamicMapping);
      }
    } else {
      pushCascadeFallback(dynamicMapping);
    }
  }
  return {
    args,
    effectiveParamMapping:
      dynamicMapping.length > 0 ? dynamicMapping : effectiveParamMapping,
  };
};

const GRAPH_BOOL_KEYS = [
  "includeRowCounts",
  "nodesOnly",
  "excludeSystemTables",
] as const;

const GRAPH_DEFAULT_REST = [
  "table",
  "includeRowCounts",
  "nodesOnly",
  "excludeSystemTables",
] as const;

const pushGraphNextBoolOrFallback = (dynamicMapping: string[]): void => {
  const nextBool = GRAPH_BOOL_KEYS.find((k) => !dynamicMapping.includes(k));
  const fallback =
    nextBool ?? GRAPH_DEFAULT_REST.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) dynamicMapping.push(fallback);
};

export const normalizeDependencyGraphPositionals = (
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  let args = initialArgs;
  if (
    args.length >= 2 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isIntrospectionBoolLike(args[0]) &&
    !isIntrospectionBoolLike(args[1])
  ) {
    const s0 = stripIntrospectionQuotes(args[0]);
    const s1 = stripIntrospectionQuotes(args[1]);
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
  const dynamicMapping: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (isIntrospectionBoolLike(arg)) {
      pushGraphNextBoolOrFallback(dynamicMapping);
    } else if (
      typeof arg === "string" &&
      stripIntrospectionQuotes(arg).toLowerCase() === "main" &&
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
      const nextIsSchemaStr =
        args.length >= 2 &&
        typeof args[1] === "string" &&
        !isIntrospectionBoolLike(args[1]) &&
        !dynamicMapping.includes("schema");
      dynamicMapping.push(nextIsSchemaStr ? "schema" : "table");
    } else if (
      (arg === undefined || arg === null) &&
      dynamicMapping.some((k) => GRAPH_BOOL_KEYS.some((bk) => bk === k))
    ) {
      pushGraphNextBoolOrFallback(dynamicMapping);
    } else {
      const fallback = GRAPH_DEFAULT_REST.find(
        (k) => !dynamicMapping.includes(k),
      );
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  }
  return {
    args,
    effectiveParamMapping:
      dynamicMapping.length > 0 ? dynamicMapping : effectiveParamMapping,
  };
};

export const normalizeTopologicalSortPositionals = (
  args: readonly unknown[],
  effectiveParamMapping: string[],
): string[] => {
  const isMainSchemaLike = (val: unknown): boolean =>
    typeof val === "string" &&
    stripIntrospectionQuotes(val).toLowerCase() === "main";
  const hasNonBoolDirectionString = args.some(
    (a) =>
      typeof a === "string" &&
      !isIntrospectionBoolLike(a) &&
      !isMainSchemaLike(a),
  );
  const dynamicMapping: string[] = [];
  for (const arg of args) {
    if (
      isIntrospectionBoolLike(arg) &&
      !dynamicMapping.includes("excludeSystemTables")
    ) {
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
  return dynamicMapping.length > 0 ? dynamicMapping : effectiveParamMapping;
};
