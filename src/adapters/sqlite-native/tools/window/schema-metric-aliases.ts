import {
  appendOrderDirection,
  applySchemaQualification,
  deriveTableFromColumnOrOrderBy,
  deriveTableFromOrderBy,
  normalizeSelectColumnsInput,
  normalizeWindowClauseList,
  resolveRowNumberAliases,
  toWindowAliasRecord,
  unwrapTableAndSchemaTargets,
} from "./schema-common-aliases.js";

const ORDER_DIR_RE =
  /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i;

function isOrderDirToken(v: unknown): boolean {
  return (
    typeof v === "string" &&
    ORDER_DIR_RE.test(
      v
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim(),
    )
  );
}

function applyFirstDefinedAlias(
  obj: Record<string, unknown>,
  targetKey: string,
  aliases: readonly string[],
): void {
  if (obj[targetKey] !== undefined) return;
  for (const alias of aliases) {
    if (obj[alias] !== undefined) {
      obj[targetKey] = obj[alias];
      return;
    }
  }
}

function normalizeWhereAndConditionsAliases(
  obj: Record<string, unknown>,
): void {
  if (obj["condition"] !== undefined && obj["conditions"] === undefined) {
    obj["conditions"] = obj["condition"];
  }
  if (obj["filter"] !== undefined && obj["conditions"] === undefined) {
    obj["conditions"] = obj["filter"];
  }
  if (obj["where"] !== undefined) {
    if (typeof obj["where"] === "string" && obj["whereClause"] === undefined) {
      obj["whereClause"] = obj["where"];
    } else if (obj["conditions"] === undefined) {
      obj["conditions"] = obj["where"];
    }
  }
  if (typeof obj["whereClause"] === "object" && obj["whereClause"] !== null) {
    if (obj["conditions"] === undefined) obj["conditions"] = obj["whereClause"];
    Reflect.deleteProperty(obj, "whereClause");
  }
  if (typeof obj["conditions"] === "string" && obj["whereClause"] === undefined) {
    try {
      const parsed = JSON.parse(obj["conditions"]) as unknown;
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        Reflect.deleteProperty(obj, "conditions");
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      Reflect.deleteProperty(obj, "conditions");
    }
  }
}

export const resolveLagLeadAliases = (raw: unknown): unknown => {
  const obj = toWindowAliasRecord(raw);
  if (obj === null) return raw;
  applyFirstDefinedAlias(obj, "table", ["tableName", "name", "tbl"]);
  applyFirstDefinedAlias(obj, "column", [
    "valueColumn", "targetColumn", "col", "columnName", "field",
  ]);
  applyFirstDefinedAlias(obj, "orderBy", [
    "order", "sort", "sortBy", "orderColumn", "sortColumn",
  ]);
  if (isOrderDirToken(obj["direction"])) {
    obj["orderDirection"] ??= obj["direction"];
    Reflect.deleteProperty(obj, "direction");
  }
  applyFirstDefinedAlias(obj, "direction", [
    "operation", "type", "method", "func", "function", "mode",
  ]);
  if (
    obj["dir"] !== undefined &&
    !isOrderDirToken(obj["dir"]) &&
    obj["direction"] === undefined
  ) {
    obj["direction"] = obj["dir"];
  }
  applyFirstDefinedAlias(obj, "offset", [
    "lagOffset", "leadOffset", "step", "shift",
  ]);
  applyFirstDefinedAlias(obj, "defaultValue", ["default", "fallback"]);
  applyFirstDefinedAlias(obj, "partitionBy", [
    "partition", "partitionColumn", "groupBy", "groupByColumn", "groupColumn",
  ]);
  applyFirstDefinedAlias(obj, "selectColumns", [
    "columns", "select", "returnColumns", "cols", "fields", "columnNames", "selectColumn",
  ]);
  applyFirstDefinedAlias(obj, "limit", [
    "n", "top", "max", "count", "maxResults", "maxRows",
  ]);
  if (obj["skip"] !== undefined && obj["pageOffset"] === undefined) {
    obj["pageOffset"] = obj["skip"];
  }
  normalizeWhereAndConditionsAliases(obj);
  unwrapTableAndSchemaTargets(obj);
  obj["orderBy"] = normalizeWindowClauseList(obj["orderBy"]);
  const orderDir =
    obj["orderDirection"] ??
    obj["sortOrder"] ??
    (isOrderDirToken(obj["dir"]) ? obj["dir"] : undefined);
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], orderDir);
  obj["partitionBy"] = normalizeWindowClauseList(obj["partitionBy"]);
  obj["selectColumns"] = normalizeSelectColumnsInput(obj["selectColumns"]);
  for (const k of [
    "partitionBy", "selectColumns", "whereClause", "conditions", "limit",
    "offset", "pageOffset", "direction",
  ]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

export const resolveRunningTotalAliases = (raw: unknown): unknown => {
  const obj = toWindowAliasRecord(raw);
  if (obj === null) return raw;
  applyFirstDefinedAlias(obj, "table", ["tableName", "name", "tbl"]);
  applyFirstDefinedAlias(obj, "column", [
    "valueColumn", "targetColumn", "col", "columnName", "field",
    "sumColumn", "totalColumn", "avgColumn", "averageColumn",
  ]);
  applyFirstDefinedAlias(obj, "orderBy", [
    "order", "sort", "sortBy", "orderColumn", "sortColumn",
  ]);
  applyFirstDefinedAlias(obj, "partitionBy", [
    "partition", "groupBy", "groupByColumn", "groupColumn", "partitionColumn",
  ]);
  applyFirstDefinedAlias(obj, "selectColumns", [
    "columns", "select", "returnColumns", "cols", "fields", "columnNames", "selectColumn",
  ]);
  applyFirstDefinedAlias(obj, "limit", [
    "n", "top", "max", "count", "maxResults", "maxRows",
  ]);
  applyFirstDefinedAlias(obj, "offset", ["pageOffset", "skip"]);
  normalizeWhereAndConditionsAliases(obj);
  unwrapTableAndSchemaTargets(obj);
  obj["orderBy"] = normalizeWindowClauseList(obj["orderBy"]);
  const dir =
    obj["direction"] ??
    obj["orderDirection"] ??
    obj["sortOrder"] ??
    (isOrderDirToken(obj["dir"]) ? obj["dir"] : undefined);
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  obj["partitionBy"] = normalizeWindowClauseList(obj["partitionBy"]);
  obj["selectColumns"] = normalizeSelectColumnsInput(obj["selectColumns"]);
  for (const k of [
    "partitionBy", "selectColumns", "whereClause", "conditions", "limit", "offset",
  ]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

export const resolveMovingAverageAliases = (raw: unknown): unknown => {
  const base = resolveRunningTotalAliases(raw);
  const obj = toWindowAliasRecord(base);
  if (obj === null) return base;
  applyFirstDefinedAlias(obj, "windowSize", [
    "window", "size", "period", "periods", "span", "k", "length",
  ]);
  applyFirstDefinedAlias(obj, "preceding", ["precedingRows", "before", "lookback"]);
  applyFirstDefinedAlias(obj, "following", ["followingRows", "after", "lookahead"]);
  for (const k of ["windowSize", "preceding", "following"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  return obj;
};

export const resolveNtileAliases = (raw: unknown): unknown => {
  const copy = toWindowAliasRecord(raw);
  if (copy === null) return raw;
  applyFirstDefinedAlias(copy, "buckets", [
    "numBuckets", "tiles", "bucketCount", "ntiles", "quantiles", "groups",
  ]);
  if (copy["n"] !== undefined && copy["buckets"] === undefined) {
    copy["buckets"] = copy["n"];
    Reflect.deleteProperty(copy, "n");
  }
  const isNumericTableVal =
    typeof copy["table"] === "number" ||
    typeof copy["table"] === "bigint" ||
    (typeof copy["table"] === "string" &&
      /^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/.test(copy["table"]));
  if (isNumericTableVal) {
    if (copy["buckets"] === undefined) {
      copy["buckets"] = copy["table"];
      Reflect.deleteProperty(copy, "table");
    } else if (
      typeof copy["buckets"] === "string" &&
      !/^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/.test(copy["buckets"])
    ) {
      const tmp = copy["table"];
      copy["table"] = copy["buckets"];
      copy["buckets"] = tmp;
    }
  }
  const resolvedBase = resolveRowNumberAliases(copy);
  const obj = toWindowAliasRecord(resolvedBase);
  if (obj === null) return resolvedBase;
  applyFirstDefinedAlias(obj, "orderBy", ["valueColumn", "targetColumn"]);
  const dir =
    obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  applySchemaQualification(obj);
  if (obj["buckets"] === null) obj["buckets"] = undefined;
  return obj;
};
