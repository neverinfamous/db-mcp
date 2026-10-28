import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { splitTopLevelCommaPaths } from "./core.js";
export const JsonExtractOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    values: z.array(z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonSetOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonRemoveOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonTypeOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    types: z.array(z.string().nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonArrayLengthOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    lengths: z.array(z.number().nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonKeysOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    keys: z.array(z.union([z.string(), z.number()]).nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const coerceDecimalInteger = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    const num = Number(val);
    if (Number.isSafeInteger(num)) {
      return Object.is(num, -0) ? 0 : num;
    }
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (!/^-?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) {
      return Object.is(num, -0) ? 0 : num;
    }
    return isNaN(num) ? val : num;
  }
  return val;
};

export const JsonExtractSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  path: z
    .string()
    .nullable()
    .optional()
    .transform((v) =>
      v === null || v === undefined
        ? undefined
        : v.trim().startsWith("$")
          ? v.trim()
          : v,
    )
    .describe("JSON path to extract (defaults to $)"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
  offset: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(0).optional().default(0),
  ),
});

const coercePathsArray = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  }
  if (Array.isArray(val)) {
    return val.map((item: unknown): unknown =>
      typeof item === "string" && item.trim().startsWith("$")
        ? item.trim()
        : item,
    );
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((item: unknown): unknown =>
            typeof item === "string" && item.trim().startsWith("$")
              ? item.trim()
              : item,
          );
        }
      } catch {
        // Fall through to single path string
      }
    }
    if (
      trimmed.length > 0 &&
      trimmed.startsWith("$") &&
      trimmed.includes(",")
    ) {
      const parts = splitTopLevelCommaPaths(trimmed);
      if (parts.length > 1 && parts.every((p) => p.startsWith("$"))) {
        return parts;
      }
    }
    return [trimmed.startsWith("$") ? trimmed : val];
  }
  return val;
};

const normalizeSetEntry = (item: unknown): unknown => {
  if (!isRecord(item)) return item;
  const pathVal = item["path"] ?? item["jsonPath"];
  const hasValue =
    "value" in item || "newValue" in item || "data" in item;
  const valueVal =
    "value" in item
      ? item["value"]
      : "newValue" in item
        ? item["newValue"]
        : item["data"];
  if (typeof pathVal === "string" && hasValue) {
    const trimmedPath = pathVal.trim();
    return {
      path: trimmedPath.startsWith("$") ? trimmedPath : pathVal,
      value: valueVal,
    };
  }
  return item;
};

const coerceSetsArray = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  } else if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    val = Object.fromEntries(val as Iterable<[string, unknown]>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return coerceSetsArray(parsed);
      } catch {
        return val;
      }
    }
  }
  if (Array.isArray(val)) {
    return val.map(normalizeSetEntry);
  }
  if (isRecord(val)) {
    const keys = Object.keys(val);
    const allowedSingleKeys = new Set([
      "path",
      "jsonPath",
      "value",
      "newValue",
      "data",
    ]);
    if (
      (typeof val["path"] === "string" ||
        typeof val["jsonPath"] === "string") &&
      ("value" in val || "newValue" in val || "data" in val) &&
      keys.every((k) => allowedSingleKeys.has(k))
    ) {
      return [normalizeSetEntry(val)];
    }
    const entries = Object.entries(val);
    if (
      entries.length > 0 &&
      entries.every(([k]) => k.trim().startsWith("$"))
    ) {
      return entries.map(([path, value]) => ({
        path: path.trim().startsWith("$") ? path.trim() : path,
        value,
      }));
    }
  }
  return val;
};

export const JsonSetSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column name"),
    path: z
      .preprocess(
        (v) =>
          v === null
            ? undefined
            : typeof v === "string" && v.trim().startsWith("$")
              ? v.trim()
              : v,
        z.string().optional(),
      )
      .describe("JSON path (use 'sets' for multiple)"),
    value: z.unknown().optional().describe("Value to set"),
    sets: z
      .preprocess(
        coerceSetsArray,
        z
          .array(
            z
              .object({
                path: z.string(),
                value: z.unknown(),
              })
              .refine((s) => s.value !== undefined, {
                message: "Each set entry must include a value",
                path: ["value"],
              }),
          )
          .min(1, "sets array cannot be empty when provided")
          .max(200, "sets array cannot exceed 200 entries")
          .optional(),
      )
      .describe("Multiple path/value pairs to set"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .nullable()
      .optional()
      .transform((v) => v ?? undefined)
      .describe("Deprecated: Use conditions instead"),
    expectedVersion: z.preprocess(
      coerceDecimalInteger,
      z
        .number()
        .int({ message: "Must be an integer" })
        .min(1, { message: "expectedVersion must be at least 1" })
        .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
          message:
            "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
        })
        .optional()
        .describe("Expected version for optimistic concurrency control"),
    ),
  })
  .refine(
    (data) => {
      if (data.path !== undefined && data.value === undefined) return false;
      if (data.value !== undefined && data.path === undefined) return false;
      return (
        (data.path !== undefined && data.value !== undefined) ||
        (data.sets !== undefined && data.sets.length > 0)
      );
    },
    {
      message:
        "Must provide either path/value or a non-empty sets array, and both path and value are required when either is given",
      path: ["sets"],
    },
  );

export const JsonRemoveSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column name"),
    path: z
      .string()
      .optional()
      .nullable()
      .optional()
      .transform((v) =>
        v === null || v === undefined
          ? undefined
          : v.trim().startsWith("$")
            ? v.trim()
            : v,
      )
      .describe("JSON path to remove (use 'paths' for multiple)"),
    paths: z
      .preprocess(
        coercePathsArray,
        z
          .array(z.string())
          .min(1, "paths array cannot be empty when provided")
          .max(200, "paths array cannot exceed 200 entries")
          .optional(),
      )
      .describe("Multiple JSON paths to remove"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .nullable()
      .optional()
      .transform((v) => v ?? undefined)
      .describe("Deprecated: Use conditions instead"),
    expectedVersion: z.preprocess(
      coerceDecimalInteger,
      z
        .number()
        .int({ message: "Must be an integer" })
        .min(1, { message: "expectedVersion must be at least 1" })
        .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
          message:
            "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
        })
        .optional()
        .describe("Expected version for optimistic concurrency control"),
    ),
  })
  .refine(
    (data) => {
      return (
        data.path !== undefined ||
        (data.paths !== undefined && data.paths.length > 0)
      );
    },
    {
      message: "Must provide either path or a non-empty paths array",
      path: ["paths"],
    },
  );

export type JsonExtractInput = z.infer<typeof JsonExtractSchema>;

export type JsonSetInput = z.infer<typeof JsonSetSchema>;

export type JsonRemoveInput = z.infer<typeof JsonRemoveSchema>;

export const JsonTypeSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  path: z
    .string()
    .nullable()
    .optional()
    .transform((v) =>
      v === null || v === undefined
        ? undefined
        : v.trim().startsWith("$")
          ? v.trim()
          : v,
    )
    .describe("JSON path (defaults to $)"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
  offset: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(0).optional().default(0),
  ),
});

export const JsonArrayLengthSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  path: z
    .string()
    .nullable()
    .optional()
    .transform((v) =>
      v === null || v === undefined
        ? undefined
        : v.trim().startsWith("$")
          ? v.trim()
          : v,
    )
    .describe("Path to array (defaults to $)"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
  offset: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(0).optional().default(0),
  ),
});

export const JsonArrayAppendSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  path: z
    .string()
    .nullable()
    .optional()
    .transform((v) =>
      v === null || v === undefined
        ? undefined
        : v.trim().startsWith("$")
          ? v.trim()
          : v,
    )
    .describe("Path to array (defaults to $)"),
  value: z.unknown().describe("Value to append"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  expectedVersion: z.preprocess(
    coerceDecimalInteger,
    z
      .number()
      .int({ message: "Must be an integer" })
      .min(1, { message: "expectedVersion must be at least 1" })
      .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
        message:
          "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
      })
      .optional()
      .describe("Expected version for optimistic concurrency control"),
  ),
});

export const JsonKeysSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  path: z
    .string()
    .nullable()
    .optional()
    .transform((v) =>
      v === null || v === undefined
        ? undefined
        : v.trim().startsWith("$")
          ? v.trim()
          : v,
    )
    .describe("Path to object (defaults to $)"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
  offset: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(0).optional().default(0),
  ),
});

