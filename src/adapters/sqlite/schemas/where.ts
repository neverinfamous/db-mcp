import { z } from "zod";
import {
  hasDirtyObjectContainer,
  hasExtraContainerProperties,
  hasForbiddenOwnKey,
  isDirtyMapContainer,
  isDirtySetContainer,
  isRecord,
} from "../../../utils/type-guards.js";
import {
  isMapLike,
  isSetLike,
  mapLikeToRecord,
} from "./schema-container-guards.js";

const OPERATOR_ALIASES = new Map<string, string>([
  ["eq", "="],
  ["==", "="],
  ["ne", "!="],
  ["<>", "!="],
  ["gt", ">"],
  ["gte", ">="],
  ["ge", ">="],
  ["lt", "<"],
  ["lte", "<="],
  ["le", "<="],
  ["like", "LIKE"],
  ["in", "IN"],
  ["not in", "NOT IN"],
  ["is", "IS"],
  ["is not", "IS NOT"],
  ["not like", "NOT LIKE"],
]);

const FORBIDDEN_WHERE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const coerceOperator = (val: unknown): unknown => {
  if (typeof val === "string") {
    const trimmed = val.trim();
    const lower = trimmed.toLowerCase();
    const mapped = OPERATOR_ALIASES.get(lower);
    if (mapped !== undefined) {
      return mapped;
    }
    const upper = trimmed.toUpperCase();
    if (["LIKE", "IN", "NOT IN", "IS", "IS NOT", "NOT LIKE"].includes(upper)) {
      return upper;
    }
    return trimmed;
  }
  return val;
};

const normalizeConditionRecord = (
  resolvedItem: Record<string, unknown>,
): Record<string, unknown> => {
  const skipField =
    resolvedItem["column"] === undefined &&
    typeof resolvedItem["field"] === "string";
  const skipCol =
    resolvedItem["column"] === undefined &&
    !skipField &&
    typeof resolvedItem["col"] === "string";
  const skipOp =
    resolvedItem["operator"] === undefined &&
    resolvedItem["op"] !== undefined;
  const skipVal =
    resolvedItem["value"] === undefined &&
    resolvedItem["val"] !== undefined;

  const record: Record<string, unknown> = {};
  for (const k in resolvedItem) {
    if (!Object.hasOwn(resolvedItem, k)) continue;
    if (
      (k === "field" && skipField) ||
      (k === "col" && skipCol) ||
      (k === "op" && skipOp) ||
      (k === "val" && skipVal)
    ) {
      continue;
    }
    record[k] = resolvedItem[k];
  }
  if (skipField) {
    record["column"] = resolvedItem["field"];
  } else if (skipCol) {
    record["column"] = resolvedItem["col"];
  }
  if (skipOp) {
    record["operator"] = resolvedItem["op"];
  }
  if (skipVal) {
    record["value"] = resolvedItem["val"];
  }
  if (isSetLike(record["value"])) {
    record["value"] = Array.from(record["value"]);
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
};

const normalizeConditionItem = (item: unknown): unknown => {
  if (isDirtyMapContainer(item) || isDirtySetContainer(item)) {
    return null;
  }
  const resolvedItem: unknown = isMapLike(item) ? mapLikeToRecord(item) : item;
  if (isRecord(resolvedItem)) {
    if (hasDirtyObjectContainer(resolvedItem)) {
      return null;
    }
    const normalized = normalizeConditionRecord(resolvedItem);
    if (
      typeof normalized["value"] === "object" &&
      normalized["value"] !== null &&
      Array.isArray(normalized["value"]) &&
      (hasExtraContainerProperties(normalized["value"], true) ||
        hasForbiddenOwnKey(normalized["value"]))
    ) {
      return null;
    }
    return normalized;
  }
  return item;
};

export const WhereConditionSchema = z.preprocess(
  normalizeConditionItem,
  z
    .object({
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
    })
    .strict(),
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
      const jsonParsed: unknown = JSON.parse(val);
      parsed = jsonParsed;
    } catch {
      return val;
    }
  }
  if (isDirtySetContainer(parsed) || isDirtyMapContainer(parsed)) {
    return null;
  }
  if (isSetLike(parsed)) {
    parsed = Array.from(parsed);
  }
  if (isMapLike(parsed)) {
    parsed = mapLikeToRecord(parsed);
  }
  if (Array.isArray(parsed)) {
    if (hasExtraContainerProperties(parsed, true) || hasForbiddenOwnKey(parsed)) {
      return null;
    }
    return parsed.map(normalizeConditionItem);
  }
  if (isRecord(parsed)) {
    if (hasDirtyObjectContainer(parsed)) {
      return null;
    }
    const normalized = normalizeConditionRecord(parsed);
    if ("column" in normalized && "operator" in normalized) {
      return [normalized];
    }
    const entries = Object.entries(normalized);
    if (entries.some(([column]) => FORBIDDEN_WHERE_KEYS.has(column))) {
      return null;
    }
    return entries.map(([column, value]) => {
      if (isDirtySetContainer(value) || isDirtyMapContainer(value)) {
        return null;
      }
      if (
        isRecord(value) &&
        !Buffer.isBuffer(value) &&
        ("operator" in value || "op" in value)
      ) {
        if (hasDirtyObjectContainer(value)) {
          return null;
        }
        const valKeys = Object.keys(value);
        if (
          valKeys.length > 0 &&
          valKeys.every((k) =>
            ["operator", "op", "value", "val", "isExpression"].includes(k),
          )
        ) {
          return normalizeConditionRecord({
            column,
            ...value,
          });
        }
      }
      const normalizedVal = isSetLike(value) ? Array.from(value) : value;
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

