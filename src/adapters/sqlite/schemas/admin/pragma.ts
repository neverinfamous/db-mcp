/* eslint-disable */
// @ts-nocheck
import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const IndexColumnSchema = z.object({
  name: z.string(),
  seqno: z.number(),
});

const IndexStatsEntrySchema = z.object({
  name: z.string(),
  table: z.string(),
  unique: z.boolean(),
  partial: z.boolean(),
  columns: z.array(IndexColumnSchema),
});

const DatabaseListEntrySchema = z.object({
  seq: z.number(),
  name: z.string(),
  file: z.string(),
});

const PragmaTableInfoColumnSchema = z.object({
  cid: z.number(),
  name: z.string(),
  type: z.string(),
  notNull: z.boolean(),
  defaultValue: z.unknown().nullable(),
  pk: z.number(),
});

export const PragmaOptimizeSchema = z.object({
  mask: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .optional()
      .describe("Optional optimization mask (default: 0xfffe)"),
  ),
});

export const PragmaSettingsSchema = z.object({
  pragma: z
    .string()
    .describe("PRAGMA name (e.g., 'cache_size', 'journal_mode')"),
  value: z
    .union([z.string(), z.number().int()])
    .optional()
    .describe("Value to set (omit to only read)"),
});

export const PragmaTableInfoSchema = z.object({
  table: z.string().describe("Table name to get column information for"),
});

export const PragmaDatabaseListSchema = z.object({}).strict();

export const PragmaDatabaseListOutputSchema = z
  .object({
    success: z.boolean(),
    databases: z.array(DatabaseListEntrySchema).optional(),
    configuredPath: z.string().optional(),
    note: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaOptimizeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaSettingsOutputSchema = z
  .object({
    success: z.boolean(),
    pragma: z.string().optional(),
    value: z.unknown().optional(),
    oldValue: z.unknown().optional(),
    newValue: z.unknown().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaTableInfoOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    columns: z.array(PragmaTableInfoColumnSchema).optional(),
  })
  .extend(ErrorResponseFields.shape);

export type PragmaOptimizeInput = z.infer<typeof PragmaOptimizeSchema>;

export type PragmaSettingsInput = z.infer<typeof PragmaSettingsSchema>;

export type PragmaTableInfoInput = z.infer<typeof PragmaTableInfoSchema>;

export type PragmaDatabaseListInput = z.infer<typeof PragmaDatabaseListSchema>;

