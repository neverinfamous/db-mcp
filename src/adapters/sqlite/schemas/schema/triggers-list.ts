import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  rejectBlankStringChecks,
  type SchemaBlankStringCheck,
} from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceNullBoolean,
  nullToUndefined,
} from "./tables-preprocess.js";
import {
  INVALID_LIST_TRIGGERS_INPUT,
  preprocessListTriggersDirectParams,
} from "./triggers-direct-preprocess.js";
import { preprocessListTriggersInput } from "./triggers-preprocess.js";

// =============================================================================
// List Triggers Schema
// =============================================================================

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const ListTriggersSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Filter triggers by associated table or view name"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Filter triggers by database schema (e.g., 'main', 'temp', or attached database)",
      ),
    database: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    db: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    alias: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    excludeSystemTriggers: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite and internal MCP system triggers (default: true)",
      ),
    excludeSystem: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for excludeSystemTriggers"),
    includeSystemTriggers: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Include SpatiaLite and internal MCP system triggers (inverted alias for excludeSystemTriggers)",
      ),
    includeSystem: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Inverted alias for excludeSystemTriggers"),
  })
  .strict();

const LIST_TRIGGERS_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["table", "tableName", "name", "tbl"],
    message: "Table name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Schema name cannot be empty",
  },
];

function rejectBlankListTriggersIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(data, ctx, LIST_TRIGGERS_STRING_CHECKS);
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_list_triggers`. */
export const ListTriggersDirectPostPreprocessSchema = ListTriggersSchema.extend(
  {
    excludeSystemTriggers: z
      .preprocess(nullToUndefined, z.boolean().optional().default(true))
      .describe("Exclude SpatiaLite and internal MCP system triggers"),
  },
)
  .strict()
  .superRefine(rejectBlankListTriggersIdentifiers);

/** Direct MCP handler validation schema for `sqlite_list_triggers`. */
export const ListTriggersValidationSchema = buildValidatedPreprocessSchema(
  preprocessListTriggersDirectParams,
  INVALID_LIST_TRIGGERS_INPUT,
  ListTriggersDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_list_triggers`. */
export const ListTriggersCodeModePostPreprocessSchema =
  ListTriggersSchema.extend({
    excludeSystemTriggers: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
      .describe("Exclude SpatiaLite and internal MCP system triggers"),
    excludeSystem: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for excludeSystemTriggers"),
    includeSystemTriggers: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Include SpatiaLite and internal MCP system triggers (inverted alias for excludeSystemTriggers)",
      ),
    includeSystem: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemTriggers"),
  }).strict();

/** Code Mode handler validation schema for `sqlite_list_triggers`. */
export const ListTriggersCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessListTriggersInput,
    INVALID_LIST_TRIGGERS_INPUT,
    ListTriggersCodeModePostPreprocessSchema,
  );

const TriggerEntrySchema = z.object({
  name: z.string(),
  table: z.string(),
  event: z.string().describe("INSERT, UPDATE, or DELETE"),
  timing: z.string().describe("BEFORE, AFTER, or INSTEAD OF"),
  sql: z.string(),
});

export const ListTriggersOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    triggers: z.array(TriggerEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type ListTriggersInput = z.infer<typeof ListTriggersValidationSchema>;
