import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliases } from "../../types.js";

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.toLowerCase() === "true") return true;
    if (val.toLowerCase() === "false") return false;
  }
  return val;
};

// =============================================================================
// List Triggers Schema
// =============================================================================

export const ListTriggersSchema = z.preprocess(
  (val) => resolveAliases(val, { tableName: "table" }),
  z.object({
    table: z
      .string()
      .min(1)
      .optional()
      .describe("Filter triggers by associated table name"),
    tableName: z.string().optional().describe("Alias for table"),
    excludeSystemTriggers: z.preprocess(
      coerceBoolean,
      z.boolean().optional().default(true)
    ).describe("Exclude SpatiaLite system triggers (e.g., ggi_, tmd_)"),
  })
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

// =============================================================================

// =============================================================================
// CREATE / DROP TRIGGER Schemas
// =============================================================================

export const CreateTriggerSchema = z.preprocess(
  (val) => resolveAliases(val, { triggerName: "name", trigger: "name", tableName: "table" }),
  z.object({
    name: z.string().min(1).describe("Trigger name"),
    triggerName: z.string().optional().describe("Alias for name"),
    table: z.string().min(1).describe("Table the trigger is attached to"),
    tableName: z.string().optional().describe("Alias for table"),
    timing: z
      .preprocess(
        (val) => (typeof val === "string" ? val.toUpperCase() : val),
        z.enum(["BEFORE", "AFTER", "INSTEAD OF"])
      )
      .optional()
      .default("BEFORE")
      .describe("When the trigger fires relative to the event (default: BEFORE)"),
    event: z
      .preprocess(
        (val) => (typeof val === "string" ? val.toUpperCase() : val),
        z.enum(["INSERT", "UPDATE", "DELETE"])
      )
      .describe("DML event that activates the trigger"),
    body: z
      .string()
      .min(1)
      .describe(
        "SQL statements to execute (e.g. \"INSERT INTO log(msg) VALUES ('row changed')\")",
      ),
    columns: z
      .array(z.string())
      .optional()
      .describe(
        "Specific columns for UPDATE triggers (e.g. ['name', 'email'] → UPDATE OF name, email)",
      ),
    whenClause: z
      .string()
      .min(1)
      .optional()
      .describe('Optional WHEN condition (e.g. "NEW.status != OLD.status")'),
    forEachRow: z.preprocess(
      coerceBoolean,
      z.boolean().optional().default(true)
    ).describe("FOR EACH ROW (default: true). SQLite only supports row-level triggers."),
    ifNotExists: z.preprocess(
      coerceBoolean,
      z.boolean().optional().default(true)
    ).describe("Add IF NOT EXISTS clause"),
    temporary: z.preprocess(
      coerceBoolean,
      z.boolean().optional().default(false)
    ).describe("Create a temporary trigger (TEMP)"),
  })
);

export const CreateTriggerOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const DropTriggerSchema = z.preprocess(
  (val) => resolveAliases(val, { triggerName: "name", trigger: "name" }),
  z.object({
    name: z.string().min(1).describe("Trigger name to drop"),
    triggerName: z.string().optional().describe("Alias for name"),
    ifExists: z.preprocess(
      coerceBoolean,
      z.boolean().optional().default(false)
    ).describe("Add IF EXISTS clause"),
  })
);

export const DropTriggerOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type CreateTriggerInput = z.infer<typeof CreateTriggerSchema>;
export type DropTriggerInput = z.infer<typeof DropTriggerSchema>;

