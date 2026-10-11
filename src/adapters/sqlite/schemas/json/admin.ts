import { WhereConditionSchema } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    return val.toLowerCase() === "true" || val === "1";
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

export const JsonValidatePathSchema = z.object({
  path: z.string().describe("JSON path to validate"),
});

export const ValidateJsonSchema = z.object({
  json: z.preprocess((val: unknown) => {
    if (typeof val === 'string') return val;
    if (val instanceof Uint8Array) return val;
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(val)) return val;
    if (val !== null && val !== undefined && typeof val === 'object' && 'type' in val && val.type === 'Buffer' && 'data' in val && Array.isArray(val.data) && val.data.every(x => typeof x === 'number')) {
      return typeof Buffer !== 'undefined' ? Buffer.from(val.data) : new Uint8Array(val.data);
    }
    return JSON.stringify(val);
  }, z.union([
    z.string(), 
    z.instanceof(Uint8Array), 
    z.custom<unknown>((val) => typeof Buffer !== 'undefined' && Buffer.isBuffer(val))
  ])).describe("JSON string, object, or buffer to validate"),
});

export const AnalyzeJsonSchemaSchema = z.object({
  table: z.string().min(1).describe("Table name"),
  column: z.string().min(1).describe("JSON column to analyze"),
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

export const CreateJsonCollectionSchema = z.object({
  tableName: z.string().min(1).describe("Collection table name"),
  idColumn: z.string().optional().default("id").describe("ID column name"),
  dataColumn: z
    .string()
    .optional()
    .default("data")
    .describe("JSON data column name"),
  timestamps: z.preprocess(
    coerceBoolean,
    z.boolean().optional().default(true)
  ).describe("Add created_at/updated_at columns"),
  indexes: z
    .array(
      z.object({
        path: z.string().describe("JSON path to index (e.g., $.name)"),
        name: z
          .string()
          .optional()
          .describe("Index name (auto-generated if omitted)"),
      }),
    )
    .optional()
    .describe("JSON path indexes to create"),
}).refine(data => data.idColumn !== data.dataColumn, {
  message: "idColumn and dataColumn cannot have the same name",
  path: ["dataColumn"],
}).refine(data => {
  if (!data.timestamps) return true;
  const reserved = ["created_at", "updated_at"];
  return !reserved.includes(data.idColumn.toLowerCase()) && !reserved.includes(data.dataColumn.toLowerCase());
}, {
  message: "idColumn and dataColumn cannot be named 'created_at' or 'updated_at' when timestamps are enabled",
  path: ["idColumn"],
});

export const JsonSecurityScanSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column to scan for security issues"),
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
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export type JsonValidatePathInput = z.infer<typeof JsonValidatePathSchema>;

export type ValidateJsonInput = z.infer<typeof ValidateJsonSchema>;

export type AnalyzeJsonSchemaInput = z.infer<typeof AnalyzeJsonSchemaSchema>;

export type CreateJsonCollectionInput = z.infer<
  typeof CreateJsonCollectionSchema
>;

export type JsonSecurityScanInput = z.infer<typeof JsonSecurityScanSchema>;

export const JsonStorageInfoSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column to analyze"),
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
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

