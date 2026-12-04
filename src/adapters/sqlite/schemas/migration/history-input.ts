import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  coerceBoolean,
  coerceEnumValues,
  coerceNumber,
} from "./outputs-and-helpers.js";
import {
  FORBIDDEN_MIGRATION_OWN_KEYS,
  INVALID_MIGRATION_CODE_MODE_INPUT,
  INVALID_MIGRATION_HISTORY_DIRECT_INPUT,
  defineCleanMigrationProperty,
  directMigrationNullToUndefined,
  hasForbiddenMigrationOwnKeys,
  preprocessMigrationHistoryDirectInput,
  unwrapMigrationOptionalCodeModeContainer,
} from "./direct-preprocess.js";

const HISTORY_STATUS_VALUES = [
  "applied",
  "recorded",
  "rolled_back",
  "failed",
] as const;

const sourceSystemFilterFieldSchema = z
  .string()
  .min(1, "Source system filter cannot be empty")
  .max(50, "Source system filter must be 50 characters or less")
  .refine(
    (val) => val.trim().length > 0,
    "Source system filter cannot be empty",
  );

const HISTORY_OPTIONAL_KNOWN_KEYS = new Set([
  "status",
  "sourceSystem",
  "limit",
  "offset",
  "compact",
]);

const HISTORY_CODE_MODE_ALIAS_MAP: ReadonlyMap<string, string> = new Map([
  ["source_system", "sourceSystem"],
  ["source", "sourceSystem"],
  ["origin", "sourceSystem"],
  ["system", "sourceSystem"],
  ["maxResults", "limit"],
  ["max_results", "limit"],
  ["maxRows", "limit"],
  ["max_rows", "limit"],
  ["topK", "limit"],
  ["top_k", "limit"],
  ["pageSize", "limit"],
  ["page_size", "limit"],
  ["pageOffset", "offset"],
  ["page_offset", "offset"],
  ["skip", "offset"],
]);

/** Code Mode normalizer for `sqlite_migration_history` aliases and null optional fields. */
export function normalizeMigrationHistoryInput(val: unknown): unknown {
  if (val === null || val === undefined) return {};
  if (typeof val !== "object" || Array.isArray(val)) return val;
  if (hasForbiddenMigrationOwnKeys(val)) {
    return INVALID_MIGRATION_CODE_MODE_INPUT;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_MIGRATION_OWN_KEYS.has(k)) {
      return INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    if (!HISTORY_CODE_MODE_ALIAS_MAP.has(k)) {
      if (HISTORY_OPTIONAL_KNOWN_KEYS.has(k) && v === null) {
        continue;
      }
      defineCleanMigrationProperty(out, k, v);
    }
  }
  for (const [k, v] of Object.entries(val)) {
    const canonical = HISTORY_CODE_MODE_ALIAS_MAP.get(k);
    if (canonical !== undefined && out[canonical] === undefined) {
      if (v === null) {
        continue;
      }
      defineCleanMigrationProperty(out, canonical, v);
    }
  }
  return out;
}

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObject
// without Code Mode coercers or .default({}) so tools/list emits enum/string/integer/boolean
// types accurately and Direct MCP validates literal inputs deterministically.
export const MigrationHistorySchema = z
  .object({
    status: z
      .preprocess(
        directMigrationNullToUndefined,
        z.enum(HISTORY_STATUS_VALUES).optional(),
      )
      .describe("Filter by status"),
    sourceSystem: z
      .preprocess(
        directMigrationNullToUndefined,
        sourceSystemFilterFieldSchema.optional(),
      )
      .describe("Filter by source system"),
    limit: z
      .preprocess(
        directMigrationNullToUndefined,
        z.number().int().min(1).max(1000).optional(),
      )
      .describe("Maximum records to return (default: 50)"),
    offset: z
      .preprocess(
        directMigrationNullToUndefined,
        z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      )
      .describe("Offset for pagination (default: 0)"),
    compact: z
      .preprocess(directMigrationNullToUndefined, z.boolean().optional())
      .describe(
        "Omit migrationHash and sourceSystem from records to reduce payload (default: false)",
      ),
  })
  .strict();

const MigrationHistoryDirectPostPreprocessSchema = z
  .object({
    status: z.enum(HISTORY_STATUS_VALUES).optional(),
    sourceSystem: sourceSystemFilterFieldSchema.optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    offset: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .optional(),
    compact: z.boolean().optional(),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_migration_history`. */
export const MigrationHistoryValidationSchema = buildValidatedPreprocessSchema(
  preprocessMigrationHistoryDirectInput,
  INVALID_MIGRATION_HISTORY_DIRECT_INPUT,
  MigrationHistoryDirectPostPreprocessSchema,
);

const MigrationHistoryCodeModeBaseSchema = z
  .object({
    status: z.preprocess(
      coerceEnumValues(HISTORY_STATUS_VALUES),
      z.enum(HISTORY_STATUS_VALUES).optional(),
    ),
    sourceSystem: sourceSystemFilterFieldSchema.optional(),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional(),
    ),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    ),
    compact: z.preprocess(coerceBoolean, z.boolean().optional()),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_migration_history`. */
export const MigrationHistoryCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val: unknown) =>
      normalizeMigrationHistoryInput(
        unwrapMigrationOptionalCodeModeContainer(val),
      ),
    INVALID_MIGRATION_CODE_MODE_INPUT,
    MigrationHistoryCodeModeBaseSchema,
  );

export type MigrationHistoryInput = z.infer<typeof MigrationHistorySchema>;
export type MigrationHistoryValidationInput = z.infer<
  typeof MigrationHistoryValidationSchema
>;
export type MigrationHistoryCodeModeValidationInput = z.infer<
  typeof MigrationHistoryCodeModeValidationSchema
>;
