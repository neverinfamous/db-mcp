import { z } from "zod";

const OPERATOR_ALIASES: Record<string, string> = {
  eq: "=",
  "==": "=",
  ne: "!=",
  "<>": "!=",
  gt: ">",
  gte: ">=",
  ge: ">=",
  lt: "<",
  lte: "<=",
  le: "<=",
  like: "LIKE",
  in: "IN",
  "not in": "NOT IN",
  is: "IS",
  "is not": "IS NOT",
  "not like": "NOT LIKE",
};

const coerceOperator = (val: unknown): unknown => {
  if (typeof val === "string") {
    const trimmed = val.trim();
    const lower = trimmed.toLowerCase();
    if (OPERATOR_ALIASES[lower]) {
      return OPERATOR_ALIASES[lower];
    }
    const upper = trimmed.toUpperCase();
    if (["LIKE", "IN", "NOT IN", "IS", "IS NOT", "NOT LIKE"].includes(upper)) {
      return upper;
    }
    return trimmed;
  }
  return val;
};

const normalizeConditionItem = (item: unknown): unknown => {
  const resolvedItem: unknown =
    item instanceof Map ||
    Object.prototype.toString.call(item) === "[object Map]"
      ? Object.fromEntries(item as Iterable<[PropertyKey, unknown]>)
      : item;
  if (
    typeof resolvedItem === "object" &&
    resolvedItem !== null &&
    !Array.isArray(resolvedItem)
  ) {
    const record = { ...(resolvedItem as Record<string, unknown>) };
    if (!("column" in record)) {
      if ("field" in record && typeof record["field"] === "string") {
        record["column"] = record["field"];
        delete record["field"];
      } else if ("col" in record && typeof record["col"] === "string") {
        record["column"] = record["col"];
        delete record["col"];
      }
    }
    if (!("operator" in record) && "op" in record) {
      record["operator"] = record["op"];
      delete record["op"];
    }
    if (!("value" in record) && "val" in record) {
      record["value"] = record["val"];
      delete record["val"];
    }
    if (
      record["value"] instanceof Set ||
      Object.prototype.toString.call(record["value"]) === "[object Set]"
    ) {
      record["value"] = Array.from(record["value"] as Iterable<unknown>);
    }
    if (typeof record["operator"] === "string") {
      const lowerOp = record["operator"].trim().toLowerCase().replace(/\s+/g, " ");
      if (
        (lowerOp === "is null" || lowerOp === "isnull") &&
        (record["value"] === undefined || record["value"] === null)
      ) {
        record["operator"] = "IS";
        record["value"] = null;
      } else if (
        (lowerOp === "is not null" || lowerOp === "notnull") &&
        (record["value"] === undefined || record["value"] === null)
      ) {
        record["operator"] = "IS NOT";
        record["value"] = null;
      }
    }
    if (
      "column" in record &&
      typeof record["column"] === "string" &&
      "value" in record &&
      (record["operator"] === undefined || record["operator"] === null)
    ) {
      record["operator"] =
        record["value"] === null
          ? "IS"
          : Array.isArray(record["value"])
            ? "IN"
            : "=";
    }
    if (record["value"] === null && typeof record["operator"] === "string") {
      const op = coerceOperator(record["operator"]);
      if (op === "=") record["operator"] = "IS";
      else if (op === "!=") record["operator"] = "IS NOT";
    }
    return record;
  }
  return item;
};

export const WhereConditionSchema = z.preprocess(
  normalizeConditionItem,
  z.object({
    column: z
      .string()
      .min(1, "Column name cannot be empty")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column name or expression to apply the condition against"),
    operator: z.preprocess(
      coerceOperator,
      z.enum([
        "=",
        "!=",
        ">",
        ">=",
        "<",
        "<=",
        "LIKE",
        "IN",
        "NOT IN",
        "IS",
        "IS NOT",
        "NOT LIKE",
      ]),
    ).describe("SQL operator to use for the condition"),
    value: z
      .unknown()
      .refine((v): boolean => v !== undefined, {
        message: "Condition value cannot be undefined (use null for SQL NULL)",
      })
      .describe("Value to compare against. Use arrays for IN/NOT IN operators"),
    isExpression: z.boolean().optional().describe("If true, the column is treated as an expression (e.g., json_extract(...)) and is not quoted"),
  }),
);

export type WhereCondition = z.infer<typeof WhereConditionSchema>;

/**
 * Normalizes conditions input to support:
 * 1. Array of WhereCondition objects (standard format)
 * 2. Object map of column -> value (e.g. { id: 1, type: "book" })
 * 3. Single WhereCondition object
 * 4. JSON-encoded string representing any of the above
 */
export const normalizeConditions = (val: unknown): unknown => {
  if (val === null) return undefined;
  let parsed: unknown = val;
  if (typeof val === "string") {
    try {
      parsed = JSON.parse(val) as unknown;
    } catch {
      return val;
    }
  }
  if (
    parsed instanceof Set ||
    Object.prototype.toString.call(parsed) === "[object Set]"
  ) {
    parsed = Array.from(parsed as Iterable<unknown>);
  }
  if (
    parsed instanceof Map ||
    Object.prototype.toString.call(parsed) === "[object Map]"
  ) {
    parsed = Object.fromEntries(parsed as Iterable<[unknown, unknown]>);
  }
  if (Array.isArray(parsed)) {
    return parsed.map(normalizeConditionItem);
  }
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    const normalized = normalizeConditionItem(parsed) as Record<string, unknown>;
    if ("column" in normalized && "operator" in normalized) {
      return [normalized];
    }
    return Object.entries(normalized).map(([column, value]) => {
      if (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        !(value instanceof Set) &&
        Object.prototype.toString.call(value) !== "[object Set]" &&
        !(value instanceof Map) &&
        Object.prototype.toString.call(value) !== "[object Map]" &&
        !Buffer.isBuffer(value) &&
        !(value instanceof Uint8Array) &&
        !(value instanceof Date) &&
        ("operator" in value || "op" in value)
      ) {
        const valKeys = Object.keys(value);
        if (
          valKeys.length > 0 &&
          valKeys.every((k) =>
            ["operator", "op", "value", "val", "isExpression"].includes(k),
          )
        ) {
          return normalizeConditionItem({
            column,
            ...(value as Record<string, unknown>),
          });
        }
      }
      const normalizedVal =
        value instanceof Set ||
        Object.prototype.toString.call(value) === "[object Set]"
          ? Array.from(value as Iterable<unknown>)
          : value;
      return {
        column,
        operator:
          normalizedVal === null
            ? "IS"
            : Array.isArray(normalizedVal)
              ? "IN"
              : "=",
        value: normalizedVal,
      };
    });
  }
  return parsed;
};

export const WhereConditionsSchema = z.preprocess(
  normalizeConditions,
  z.array(WhereConditionSchema),
);

export const OptionalWhereConditionsSchema = z.preprocess(
  normalizeConditions,
  z.array(WhereConditionSchema).optional(),
);

