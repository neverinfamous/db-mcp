import { z } from "zod";
import { ErrorResponseFields } from "../../../utils/errors/error-response-fields.js";

// =============================================================================
// Input Schemas
// =============================================================================

export const ActiveLocksSchema = z.object({}).strict();

export const WalSizeSchema = z.object({
  database: z
    .string()
    .max(100)
    .optional()
    .describe(
      "Optional database name to check (e.g., 'main', 'temp', or an attached database). Defaults to 'main'."
    ),
}).strict();

export const MemoryUsageSchema = z.object({
  database: z
    .string()
    .max(100)
    .optional()
    .describe(
      "Optional database name to check (e.g., 'main', 'temp', or an attached database). Defaults to 'main'."
    ),
}).strict();

export const DatabaseStatsSchema = z.object({
  database: z
    .string()
    .max(100)
    .optional()
    .describe(
      "Optional database name to check (e.g., 'main', 'temp', or an attached database). Defaults to 'main'."
    ),
}).strict();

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
