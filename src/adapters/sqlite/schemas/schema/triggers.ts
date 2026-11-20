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
  preprocessCreateTriggerDirectParams,
  preprocessDropTriggerDirectParams,
  preprocessListTriggersDirectParams,
} from "./triggers-direct-preprocess.js";
import {
  coerceNullTriggerColumns,
  normalizeNullTriggerTiming,
  normalizeTriggerEvent,
  preprocessCreateTriggerInput,
  preprocessDropTriggerInput,
  preprocessListTriggersInput,
  splitTopLevelCommaColumns,
} from "./triggers-preprocess.js";

export {
  preprocessCreateTriggerDirectParams,
  preprocessCreateTriggerInput,
  preprocessDropTriggerDirectParams,
  preprocessDropTriggerInput,
  preprocessListTriggersDirectParams,
  preprocessListTriggersInput,
  splitTopLevelCommaColumns,
};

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

// =============================================================================
// CREATE / DROP TRIGGER Schemas
// =============================================================================

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const CreateTriggerSchema = z
  .object({
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Trigger name"),
    triggerName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for name"),
    trigger: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for name"),
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Table or view the trigger is attached to"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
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
    timing: z
      .preprocess(
        nullToUndefined,
        z.enum(["BEFORE", "AFTER", "INSTEAD OF"]).optional(),
      )
      .describe(
        "When the trigger fires relative to the event (BEFORE, AFTER, or INSTEAD OF; default: BEFORE)",
      ),
    event: z
      .preprocess(
        nullToUndefined,
        z.enum(["INSERT", "UPDATE", "DELETE"]).optional(),
      )
      .describe("DML event that activates the trigger (INSERT, UPDATE, or DELETE)"),
    body: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "SQL statements to execute (e.g., \"INSERT INTO log(msg) VALUES ('row changed');\")",
      ),
    action: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for body"),
    sql: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for body"),
    statement: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for body"),
    statements: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for body"),
    columns: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe(
        "Specific columns for UPDATE triggers (e.g., ['name', 'email'] -> UPDATE OF name, email)",
      ),
    updateColumns: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Alias for columns"),
    cols: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Alias for columns"),
    column: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Alias for columns"),
    col: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Alias for columns"),
    whenClause: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe('Optional WHEN condition (e.g., "NEW.status != OLD.status")'),
    when: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for whenClause"),
    where: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for whenClause"),
    whereClause: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for whenClause"),
    condition: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for whenClause"),
    forEachRow: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "FOR EACH ROW (default: true). SQLite only supports row-level triggers.",
      ),
    ifNotExists: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Add IF NOT EXISTS clause (default: true)"),
    temporary: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Create a temporary trigger in the temp schema (default: false)"),
    temp: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for temporary"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_create_trigger`. */
export const CreateTriggerValidationSchema = z.preprocess(
  preprocessCreateTriggerDirectParams,
  CreateTriggerSchema.extend({
    name: z.string().describe("Trigger name"),
    table: z.string().describe("Table or view the trigger is attached to"),
    timing: z
      .preprocess(
        nullToUndefined,
        z.enum(["BEFORE", "AFTER", "INSTEAD OF"]).optional().default("BEFORE"),
      )
      .describe("When the trigger fires relative to the event (default: BEFORE)"),
    event: z
      .preprocess(nullToUndefined, z.enum(["INSERT", "UPDATE", "DELETE"]))
      .describe("DML event that activates the trigger"),
    body: z
      .string()
      .describe(
        "SQL statements to execute (e.g., \"INSERT INTO log(msg) VALUES ('row changed');\")",
      ),
    forEachRow: z
      .preprocess(nullToUndefined, z.boolean().optional().default(true))
      .describe(
        "FOR EACH ROW (default: true). SQLite only supports row-level triggers.",
      ),
    ifNotExists: z
      .preprocess(nullToUndefined, z.boolean().optional().default(true))
      .describe("Add IF NOT EXISTS clause"),
    temporary: z
      .preprocess(nullToUndefined, z.boolean().optional().default(false))
      .describe("Create a temporary trigger (TEMP)"),
  }).strict(),
);

/** Code Mode handler validation schema for `sqlite_create_trigger`. */
export const CreateTriggerCodeModeValidationSchema = z.preprocess(
  preprocessCreateTriggerInput,
  CreateTriggerSchema.extend({
    name: z.string().describe("Trigger name"),
    table: z.string().describe("Table or view the trigger is attached to"),
    timing: z
      .preprocess(
        normalizeNullTriggerTiming,
        z.enum(["BEFORE", "AFTER", "INSTEAD OF"]).optional().default("BEFORE"),
      )
      .describe("When the trigger fires relative to the event (default: BEFORE)"),
    event: z
      .preprocess(normalizeTriggerEvent, z.enum(["INSERT", "UPDATE", "DELETE"]))
      .describe("DML event that activates the trigger"),
    body: z
      .string()
      .describe(
        "SQL statements to execute (e.g., \"INSERT INTO log(msg) VALUES ('row changed');\")",
      ),
    columns: z
      .preprocess(coerceNullTriggerColumns, z.array(z.string()).optional())
      .describe(
        "Specific columns for UPDATE triggers (e.g., ['name', 'email'] -> UPDATE OF name, email)",
      ),
    updateColumns: z
      .preprocess(coerceNullTriggerColumns, z.array(z.string()).optional())
      .describe("Alias for columns"),
    cols: z
      .preprocess(coerceNullTriggerColumns, z.array(z.string()).optional())
      .describe("Alias for columns"),
    column: z
      .preprocess(coerceNullTriggerColumns, z.array(z.string()).optional())
      .describe("Alias for columns"),
    col: z
      .preprocess(coerceNullTriggerColumns, z.array(z.string()).optional())
      .describe("Alias for columns"),
    forEachRow: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
      .describe(
        "FOR EACH ROW (default: true). SQLite only supports row-level triggers.",
      ),
    ifNotExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
      .describe("Add IF NOT EXISTS clause"),
    temporary: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Create a temporary trigger (TEMP)"),
    temp: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for temporary"),
  }).strict(),
);

export const CreateTriggerOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const DropTriggerSchema = z
  .object({
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Trigger name to drop"),
    triggerName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for name"),
    trigger: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for name"),
    target: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for name"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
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
    ifExists: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Add IF EXISTS clause (default: false)"),
    ignoreMissing: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for ifExists"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_drop_trigger`. */
export const DropTriggerValidationSchema = z.preprocess(
  preprocessDropTriggerDirectParams,
  DropTriggerSchema.extend({
    name: z.string().describe("Trigger name to drop"),
    ifExists: z
      .preprocess(nullToUndefined, z.boolean().optional().default(false))
      .describe("Add IF EXISTS clause"),
  }).strict(),
);

/** Code Mode handler validation schema for `sqlite_drop_trigger`. */
export const DropTriggerCodeModeValidationSchema = z.preprocess(
  preprocessDropTriggerInput,
  DropTriggerSchema.extend({
    name: z.string().describe("Trigger name to drop"),
    ifExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Add IF EXISTS clause"),
    ignoreMissing: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for ifExists"),
  }).strict(),
);

export const DropTriggerOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type ListTriggersInput = z.infer<typeof ListTriggersValidationSchema>;
export type CreateTriggerInput = z.infer<typeof CreateTriggerValidationSchema>;
export type DropTriggerInput = z.infer<typeof DropTriggerValidationSchema>;

