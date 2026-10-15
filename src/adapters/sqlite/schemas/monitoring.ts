import { z } from "zod";
import { ErrorResponseFields } from "../../../utils/errors/error-response-fields.js";
import { resolveAliases } from "../types.js";

// =============================================================================
// Input Schemas
// =============================================================================

export const ActiveLocksSchema = z.object({}).strict();

const monitoringDatabaseField = z
  .string()
  .trim()
  .min(1, "Database name cannot be empty")
  .max(100, "Database name exceeds maximum allowed length of 100 characters");

const monitoringDatabaseAliases = {
  schema: "database",
  alias: "database",
  db: "database",
  name: "database",
};

const monitoringDatabaseObjectSchema = z
  .object({
    database: monitoringDatabaseField
      .optional()
      .describe(
        "Optional database name to check (e.g., 'main', 'temp', or an attached database). Defaults to 'main'.",
      ),
    schema: monitoringDatabaseField.optional().describe("Alias for database"),
    alias: monitoringDatabaseField.optional().describe("Alias for database"),
    db: monitoringDatabaseField.optional().describe("Alias for database"),
    name: monitoringDatabaseField.optional().describe("Alias for database"),
  })
  .strict();

export const WalSizeSchema = z.preprocess(
  (val) => resolveAliases(val, monitoringDatabaseAliases),
  monitoringDatabaseObjectSchema,
);

export const MemoryUsageSchema = z.preprocess(
  (val) => resolveAliases(val, monitoringDatabaseAliases),
  monitoringDatabaseObjectSchema,
);

export const DatabaseStatsSchema = z.preprocess(
  (val) => resolveAliases(val, monitoringDatabaseAliases),
  monitoringDatabaseObjectSchema,
);

export const PragmaCompileOptionsSchema = z.object({
  filter: z
    .string()
    .max(100)
    .optional()
    .describe(
      "Optional filter pattern (case-insensitive substring match) to limit returned options",
    ),
}).strict();

// =============================================================================
// Output Schemas
// =============================================================================

export const ActiveLocksOutputSchema = z
  .object({
    success: z.boolean(),
    locks: z
      .array(
        z.object({
          database: z.string(),
          status: z.string(),
        }).strict()
      )
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const WalSizeOutputSchema = z
  .object({
    success: z.boolean(),
    walSizeBytes: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const MemoryUsageOutputSchema = z
  .object({
    success: z.boolean(),
    estimatedMemoryBytes: z.number().optional(),
    cacheSizeBytes: z.number().optional(),
    pageCount: z.number().optional(),
    pageSize: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const DatabaseStatsOutputSchema = z
  .object({
    success: z.boolean(),
    stats: z
      .object({
        version: z.string(),
        dbSizeBytes: z.number(),
        journalMode: z.string(),
        compileOptions: z.array(z.string()),
      })
      .strict()
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaCompileOptionsOutputSchema = z
  .object({
    success: z.boolean(),
    options: z.array(z.string()).optional(),
  })
  .extend(ErrorResponseFields.shape);

// =============================================================================
// Types
// =============================================================================

export type ActiveLocksInput = z.infer<typeof ActiveLocksSchema>;
export type WalSizeInput = z.infer<typeof WalSizeSchema>;
export type MemoryUsageInput = z.infer<typeof MemoryUsageSchema>;
export type DatabaseStatsInput = z.infer<typeof DatabaseStatsSchema>;
export type PragmaCompileOptionsInput = z.infer<
  typeof PragmaCompileOptionsSchema
>;
