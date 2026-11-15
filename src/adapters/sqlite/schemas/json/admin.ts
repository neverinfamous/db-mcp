import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]|["'`]$/g, "").trim();
    if (trimmed === "") return undefined;
    if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return isNaN(num) ? val : Object.is(num, -0) ? 0 : num;
  }
  return val;
};

const coerceOptionalString = (val: unknown): unknown =>
  val === null ? undefined : val;

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (val === 1 || val === 1n) return true;
  if (val === 0 || val === 0n) return false;
  if (typeof val === "string") {
    const lower = val.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") return false;
    if (lower === "") return undefined;
  }
  return val;
};

export interface JsonPropertySchemaType {
  type: string;
  nullable: boolean;
  count: number;
  itemType?: string | undefined;
  properties?: Record<string, JsonPropertySchemaType> | undefined;
}

const JsonPropertySchemaSchema: z.ZodType<JsonPropertySchemaType> = z.lazy(() => z.object({
  type: z.string(),
  nullable: z.boolean(),
  count: z.number(),
  itemType: z.string().optional(),
  properties: z.record(z.string(), JsonPropertySchemaSchema).optional(),
}));
export const JsonValidatePathOutputSchema = z
  .object({
    success: z.boolean(),
    valid: z.boolean().optional(),
    normalized: z.string().optional(),
    path: z.string().optional(),
    issues: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const AnalyzeJsonSchemaOutputSchema = z
  .object({
    success: z.boolean(),
    schema: z
      .object({
        type: z.string(),
        itemType: z.string().optional(),
        properties: z.record(z.string(), JsonPropertySchemaSchema),
        sampleSize: z.number(),
        nullCount: z.number(),
        errorCount: z.number(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const CreateJsonCollectionOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.array(z.string()).optional(),
    indexCount: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonValidOutputSchema = z
  .object({
    success: z.boolean(),
    valid: z.boolean().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonStorageInfoOutputSchema = z
  .object({
    success: z.boolean(),
    jsonbSupported: z.boolean().optional(),
    sampleSize: z.number().optional(),
    formats: z
      .object({
        text: z.number(),
        jsonb: z.number(),
        null: z.number(),
        unknown: z.number(),
        invalid: z.number(),
      })
      .optional(),
    recommendation: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonSecurityScanOutputSchema = z
  .object({
    success: z.boolean(),
    scannedRows: z.number().optional().describe("Number of rows scanned"),
    issues: z
      .array(
        z.object({
          type: z
            .string()
            .describe(
              "Issue type: sensitive_key | sql_injection_pattern | xss_pattern | cmd_injection_pattern",
            ),
          key: z.string().optional().describe("Affected JSON key"),
          count: z.number().optional().describe("Occurrence count"),
        }),
      )
      .optional()
      .describe("Security issues found"),
    riskLevel: z
      .enum(["low", "medium", "high"])
      .optional()
      .describe("Overall risk level"),
  })
  .extend(ErrorFieldsMixin.shape);

// JsonValidatePathSchema, validation schemas, and JsonValidatePathInput are defined in ./validate-merge.js
export {
  preprocessJsonValidatePathInput,
} from "./validate-merge-preprocess.js";
export {
  JsonValidatePathSchema,
  JsonValidatePathPostPreprocessSchema,
  JsonValidatePathValidationSchema,
  type JsonValidatePathInput,
} from "./validate-merge.js";

export const ValidateJsonSchema = z.object({
  json: z.unknown().describe("JSON string, object, or buffer to validate"),
});

export const AnalyzeJsonSchemaSchema = z.object({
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
    .describe("JSON column to analyze"),
  sampleSize: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .max(10000)
      .optional()
      .default(100)
      .describe("Number of rows to sample"),
  ),
});

const coerceIndexItem = (item: unknown): unknown => {
  if (typeof item === "string") return { path: item };
  if (item instanceof Map || Object.prototype.toString.call(item) === "[object Map]") {
    item = Object.fromEntries(item as Iterable<[unknown, unknown]>);
  }
  if (isRecord(item)) {
    const normalized: Record<string, unknown> = { ...item };
    if (normalized["name"] === null) delete normalized["name"];
    if (normalized["indexName"] === null) delete normalized["indexName"];
    if (!("path" in normalized) || normalized["path"] === undefined) {
      const aliasPath =
        normalized["jsonPath"] ?? normalized["field"] ?? normalized["expr"] ??
        normalized["expression"] ?? normalized["column"];
      if (aliasPath !== undefined) {
        normalized["path"] = aliasPath;
      } else {
        const [k, v] = Object.entries(normalized)[0] ?? [];
        if (Object.keys(normalized).length === 1 && k?.trim().startsWith("$")) {
          return typeof v === "string" && v.trim() !== "" ? { path: k, name: v } : { path: k };
        }
      }
    }
    if ((!("name" in normalized) || normalized["name"] === undefined) && normalized["indexName"] !== undefined) {
      normalized["name"] = normalized["indexName"];
    }
    return normalized;
  }
  return item;
};

const splitCsvJsonPaths = (input: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (ch === "\\" && (inDouble || inSingle) && i + 1 < input.length) {
      current += ch + (input[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === "," && !inDouble && !inSingle) {
      if (current.trim().length > 0) parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts;
};

const coerceCollectionIndexes = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  }
  if (typeof val === "string" && val.includes(",")) {
    const parts = splitCsvJsonPaths(val.trim());
    if (parts.length > 1 && parts.every((p) => p.startsWith("$"))) {
      return parts.map((path) => ({ path }));
    }
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]|["'`]$/g, "").trim();
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed) || isRecord(parsed)) {
          return coerceCollectionIndexes(parsed);
        }
      } catch {
        // Fall through to treat as single path string
      }
    }
    if (
      !trimmed.includes('"') &&
      !trimmed.includes("'") &&
      trimmed.includes(",")
    ) {
      const parts = trimmed
        .split(",")
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      if (parts.length > 1 && parts.every((p) => p.startsWith("$"))) {
        return parts.map((path) => ({ path }));
      }
    }
    return [{ path: val }];
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    val = Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  if (isRecord(val)) {
    const coerced = coerceIndexItem(val);
    if (isRecord(coerced) && "path" in coerced) {
      return [coerced];
    }
    const entries = Object.entries(val);
    if (
      entries.length > 0 &&
      entries.every(([k]) => k.trim().startsWith("$"))
    ) {
      return entries.map(([path, nameVal]) =>
        typeof nameVal === "string" && nameVal.trim() !== ""
          ? { path, name: nameVal }
          : { path },
      );
    }
  }
  if (Array.isArray(val)) {
    return val.map((item: unknown) => coerceIndexItem(item));
  }
  return val;
};

export const CreateJsonCollectionSchema = z
  .object({
    tableName: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Collection table name"),
    idColumn: z.preprocess(coerceOptionalString, z
      .string()
      .min(1, "idColumn cannot be empty")
      .refine((c) => c.trim().length > 0, {
        message: "idColumn cannot be empty",
      })
      .optional()
      .default("id")
      .describe("ID column name")),
    dataColumn: z.preprocess(coerceOptionalString, z
      .string()
      .min(1, "dataColumn cannot be empty")
      .refine((c) => c.trim().length > 0, {
        message: "dataColumn cannot be empty",
      })
      .optional()
      .default("data")
      .describe("JSON data column name")),
    timestamps: z
      .preprocess(coerceBoolean, z.boolean().optional().default(true))
      .describe("Add created_at/updated_at columns"),
    indexes: z
      .preprocess(
        coerceCollectionIndexes,
        z
          .array(
            z.object({
              path: z.string().transform((v) => (v.trim().startsWith("$") ? v.trim() : v)).describe("JSON path to index (e.g., $.name)"),
              name: z
                .string()
                .min(1, "Index name cannot be empty")
                .refine((n) => n.trim().length > 0, {
                  message: "Index name cannot be empty",
                })
                .optional()
                .describe("Index name (auto-generated if omitted)").transform((n) => n?.trim()),
            }),
          )
          .optional(),
      )
      .describe("JSON path indexes to create"),
  })
  .refine(
    (data) =>
      unquoteIdentifier(data.idColumn).trim().toLowerCase() !==
      unquoteIdentifier(data.dataColumn).trim().toLowerCase(),
    {
      message: "idColumn and dataColumn cannot have the same name",
      path: ["dataColumn"],
    },
  )
  .refine(
    (data) => {
      if (!data.timestamps) return true;
      const reserved = ["created_at", "updated_at"];
      const normId = unquoteIdentifier(data.idColumn).trim().toLowerCase();
      const normData = unquoteIdentifier(data.dataColumn).trim().toLowerCase();
      return !reserved.includes(normId) && !reserved.includes(normData);
    },
    {
      message:
        "idColumn and dataColumn cannot be named 'created_at' or 'updated_at' when timestamps are enabled",
      path: ["idColumn"],
    },
  );

export const JsonSecurityScanSchema = z.object({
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
    .describe("JSON column to scan for security issues"),
  sampleSize: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .max(10000)
      .optional()
      .default(100)
      .describe("Number of rows to sample"),
  ),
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
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
});

// JsonValidatePathInput is re-exported above from ./validate-merge.js

export type ValidateJsonInput = z.infer<typeof ValidateJsonSchema>;

export type AnalyzeJsonSchemaInput = z.infer<typeof AnalyzeJsonSchemaSchema>;

export type CreateJsonCollectionInput = z.infer<
  typeof CreateJsonCollectionSchema
>;

export type JsonSecurityScanInput = z.infer<typeof JsonSecurityScanSchema>;

export const JsonStorageInfoSchema = z.object({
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
    .describe("JSON column to analyze"),
  sampleSize: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .max(10000)
      .optional()
      .default(100)
      .describe("Number of rows to sample"),
  ),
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
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
});

export type JsonStorageInfoInput = z.infer<typeof JsonStorageInfoSchema>;
