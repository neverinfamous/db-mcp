import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  isBlankIdentifierValue,
  rejectBlankStringChecks,
  type SchemaBlankStringCheck,
} from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceNullBoolean,
  nullToUndefined,
} from "./tables-preprocess.js";
import {
  INVALID_CREATE_TRIGGER_INPUT,
  INVALID_DROP_TRIGGER_INPUT,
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

export * from "./triggers-list.js";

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

const CREATE_TRIGGER_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["name", "triggerName", "trigger"],
    message: "Invalid trigger name: Trigger name cannot be empty",
  },
  {
    keys: ["table", "tableName", "tbl"],
    message: "Invalid table name: Table name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Schema name cannot be empty",
  },
  {
    keys: ["body", "action", "sql", "statement", "statements"],
    message: "Trigger body cannot be empty",
  },
  {
    keys: ["whenClause", "when", "where", "whereClause", "condition"],
    message: "WHEN clause cannot be empty",
  },
];

const CREATE_TRIGGER_COLUMN_KEYS = [
  "columns",
  "updateColumns",
  "cols",
  "column",
  "col",
] as const;

function rejectBlankCreateTriggerIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(data, ctx, CREATE_TRIGGER_STRING_CHECKS);
  for (const k of CREATE_TRIGGER_COLUMN_KEYS) {
    const val = data[k];
    if (!Array.isArray(val)) continue;
    if (val.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: [k],
        message: "At least one column is required when columns are specified",
      });
      continue;
    }
    for (let i = 0; i < val.length; i++) {
      if (isBlankIdentifierValue(val[i])) {
        ctx.addIssue({
          code: "custom",
          path: [k, i],
          message: "Trigger column name cannot be empty",
        });
      }
    }
  }
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_create_trigger`. */
export const CreateTriggerDirectPostPreprocessSchema =
  CreateTriggerSchema.extend({
    name: z
      .string()
      .min(1, "Invalid trigger name: Trigger name cannot be empty")
      .describe("Trigger name"),
    table: z
      .string()
      .min(1, "Invalid table name: Table name cannot be empty")
      .describe("Table or view the trigger is attached to"),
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
      .min(1, "Trigger body cannot be empty")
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
  })
    .strict()
    .superRefine(rejectBlankCreateTriggerIdentifiers);

/** Direct MCP handler validation schema for `sqlite_create_trigger`. */
export const CreateTriggerValidationSchema = buildValidatedPreprocessSchema(
  preprocessCreateTriggerDirectParams,
  INVALID_CREATE_TRIGGER_INPUT,
  CreateTriggerDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_create_trigger`. */
export const CreateTriggerCodeModePostPreprocessSchema =
  CreateTriggerSchema.extend({
    name: z
      .string()
      .min(1, "Invalid trigger name: Trigger name cannot be empty")
      .describe("Trigger name"),
    table: z
      .string()
      .min(1, "Invalid table name: Table name cannot be empty")
      .describe("Table or view the trigger is attached to"),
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
      .min(1, "Trigger body cannot be empty")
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
  }).strict();

/** Code Mode handler validation schema for `sqlite_create_trigger`. */
export const CreateTriggerCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCreateTriggerInput,
    INVALID_CREATE_TRIGGER_INPUT,
    CreateTriggerCodeModePostPreprocessSchema,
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

const DROP_TRIGGER_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["name", "triggerName", "trigger", "target"],
    message: "Invalid trigger name: Trigger name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Schema name cannot be empty",
  },
];

function rejectBlankDropTriggerIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(data, ctx, DROP_TRIGGER_STRING_CHECKS);
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_drop_trigger`. */
export const DropTriggerDirectPostPreprocessSchema = DropTriggerSchema.extend({
  name: z
    .string()
    .min(1, "Invalid trigger name: Trigger name cannot be empty")
    .describe("Trigger name to drop"),
  ifExists: z
    .preprocess(nullToUndefined, z.boolean().optional().default(false))
    .describe("Add IF EXISTS clause"),
})
  .strict()
  .superRefine(rejectBlankDropTriggerIdentifiers);

/** Direct MCP handler validation schema for `sqlite_drop_trigger`. */
export const DropTriggerValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropTriggerDirectParams,
  INVALID_DROP_TRIGGER_INPUT,
  DropTriggerDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_drop_trigger`. */
export const DropTriggerCodeModePostPreprocessSchema = DropTriggerSchema.extend({
  name: z
    .string()
    .min(1, "Invalid trigger name: Trigger name cannot be empty")
    .describe("Trigger name to drop"),
  ifExists: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
    .describe("Add IF EXISTS clause"),
  ignoreMissing: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for ifExists"),
}).strict();

/** Code Mode handler validation schema for `sqlite_drop_trigger`. */
export const DropTriggerCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropTriggerInput,
  INVALID_DROP_TRIGGER_INPUT,
  DropTriggerCodeModePostPreprocessSchema,
);

export const DropTriggerOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type CreateTriggerInput = z.infer<typeof CreateTriggerValidationSchema>;
export type DropTriggerInput = z.infer<typeof DropTriggerValidationSchema>;

