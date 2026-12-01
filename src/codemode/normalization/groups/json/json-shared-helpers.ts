/**
 * db-mcp - Shared JSON Positional Normalization Helpers
 */

import { maskSqlQuotedSegments } from "../../../../utils/sql-comments.js";
import { isRecord } from "../../../../utils/type-guards.js";

export const isJsonSetLike = (v: unknown): v is Iterable<unknown> =>
  typeof v === "object" &&
  v !== null &&
  (v instanceof Set || Object.prototype.toString.call(v) === "[object Set]");

export const isJsonMapLike = (
  v: unknown,
): v is ReadonlyMap<unknown, unknown> =>
  typeof v === "object" &&
  v !== null &&
  (v instanceof Map || Object.prototype.toString.call(v) === "[object Map]");

export const toJsonSetArray = (v: unknown): unknown[] | undefined => {
  if (Array.isArray(v)) {
    const items: unknown[] = v;
    return items;
  }
  if (isJsonSetLike(v)) {
    return Array.from(v);
  }
  return undefined;
};

export const mapToJsonRecord = (
  map: ReadonlyMap<unknown, unknown>,
): Record<string, unknown> => {
  const entries: [PropertyKey, unknown][] = [];
  for (const [k, v] of map) {
    if (
      typeof k === "string" ||
      typeof k === "number" ||
      typeof k === "symbol"
    ) {
      entries.push([k, v]);
    } else {
      entries.push([String(k), v]);
    }
  }
  return Object.fromEntries(entries);
};

export const stripJsonIdentifierQuotes = (s: string): string =>
  s
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

export const stripJsonOuterQuotes = (s: string): string =>
  s
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim();

export const combineJsonSchemaAndTable = (
  schemaToken: string,
  rawTable: string,
): string =>
  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable) ||
  /^["'`[].*["'`\]]$/.test(rawTable)
    ? `${schemaToken}.${rawTable}`
    : `"${schemaToken}"."${rawTable.replace(/"/g, '""')}"`;

export const combineJsonGroupSchemaAndTable = (
  schemaToken: string,
  rawTable: string,
): string => {
  if (
    ["main", "temp"].includes(schemaToken.toLowerCase()) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable)
  ) {
    return "";
  }
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable) ||
    /^["'`[].*["'`\]]$/.test(rawTable) ||
    /^(?:[a-zA-Z_][a-zA-Z0-9_]*|"(?:[^"]|"")+"|'[^']*'|`(?:[^`]|``)+`|\[[^\]]+\])\./.test(
      rawTable,
    )
    ? `${schemaToken}.${rawTable}`
    : `"${schemaToken}"."${rawTable.replace(/"/g, '""')}"`;
};

export function splitArg0UnquotedDots(arg0: unknown): string[] {
  if (typeof arg0 !== "string") return [];
  const trimmed = arg0.trim();
  const topDots = maskSqlQuotedSegments(trimmed, "x").split(".");
  if (topDots.length > 1) return topDots;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    const inner = trimmed.slice(1, -1).trim();
    const innerDots = maskSqlQuotedSegments(inner, "x").split(".");
    if (innerDots.length > 1) return innerDots;
  }
  return topDots;
}

export function isWhereConditionObject(v: unknown): boolean {
  return (
    isRecord(v) &&
    ("column" in v ||
      "field" in v ||
      "col" in v ||
      "columnName" in v ||
      "column_name" in v) &&
    ("operator" in v ||
      "op" in v ||
      "value" in v ||
      "val" in v ||
      "values" in v ||
      "isExpression" in v ||
      "is_expression" in v ||
      "rawExpression" in v ||
      "raw_expression" in v) &&
    !Object.keys(v).some((k) => k.trim().startsWith("$"))
  );
}

export const hasJsonTableKeyInRecord = (
  rec: Record<string, unknown>,
  includeCollection = false,
): boolean =>
  "table" in rec ||
  "tableName" in rec ||
  "table_name" in rec ||
  "name" in rec ||
  "tbl" in rec ||
  (includeCollection &&
    ("collection" in rec ||
      "collectionName" in rec ||
      "collection_name" in rec));

export const hasJsonSchemaKeyInRecord = (
  rec: Record<string, unknown>,
): boolean =>
  "schema" in rec || "database" in rec || "db" in rec || "alias" in rec;

export const JSON_COLUMN_OPT_KEYS = [
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

export const hasJsonColumnKeyInRecord = (
  rec: Record<string, unknown>,
): boolean => JSON_COLUMN_OPT_KEYS.some((k) => k in rec);

export const hasJsonStrictColumnKeyInRecord = (
  rec: Record<string, unknown>,
): boolean =>
  "column" in rec ||
  "columnName" in rec ||
  "column_name" in rec ||
  "jsonColumn" in rec ||
  "json_column" in rec ||
  "dataColumn" in rec ||
  "data_column" in rec;

export const hasDottedColumnInRecord = (
  rec: Record<string, unknown>,
): boolean =>
  JSON_COLUMN_OPT_KEYS.some((k) => {
    const v: unknown = Reflect.get(rec, k);
    return typeof v === "string" && v.includes(".");
  });

export const isTwoArgJsonSchemaTableOpts = (
  args: readonly unknown[],
  includeCollection = false,
): boolean =>
  args.length === 2 &&
  typeof args[0] === "string" &&
  isRecord(args[1]) &&
  hasJsonTableKeyInRecord(args[1], includeCollection) &&
  !hasJsonSchemaKeyInRecord(args[1]);

export const isJsonSqlConditionStr = (s: string): boolean => {
  const t = s.trim();
  return (
    t === "" ||
    t.startsWith("{") ||
    t.startsWith("[") ||
    /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(t)
  );
};

export const isJsonBoolWordStr = (s: string): boolean =>
  ["true", "false"].includes(stripJsonOuterQuotes(s).toLowerCase());

export const isJsonIntStr = (s: string): boolean =>
  /^-?\d+$/.test(stripJsonOuterQuotes(s));

export const pushJsonFallbackKey = (
  dynamicMapping: string[],
  restKeys: readonly string[],
): void => {
  const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) dynamicMapping.push(fallback);
};

export const isNonDollarWhereOperatorRecord = (
  rec: Record<string, unknown>,
  includeValueKey: boolean,
): boolean =>
  ("operator" in rec ||
    "op" in rec ||
    "val" in rec ||
    (includeValueKey && "value" in rec)) &&
  !Object.keys(rec).some((k) => k.trim().startsWith("$"));
