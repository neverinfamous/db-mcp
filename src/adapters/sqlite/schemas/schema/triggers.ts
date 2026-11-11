import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  coerceNullBoolean,
  nullToUndefined,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapCreateTriggerParams,
  unwrapDropObjectParams,
  unwrapManageTableFields,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";
import {
  coerceTriggerColumns,
  preprocessListTriggersInput,
  splitTopLevelCommaColumns,
} from "./triggers-preprocess.js";

export { preprocessListTriggersInput, splitTopLevelCommaColumns };

// =============================================================================
// List Triggers Schema
// =============================================================================

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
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
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite and internal MCP system triggers (default: true)",
      ),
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
  })
  .strict();

export const ListTriggersValidationSchema = z.preprocess(
  preprocessListTriggersInput,
  ListTriggersSchema.extend({
    excludeSystemTriggers: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
      .describe("Exclude SpatiaLite and internal MCP system triggers"),
  }).strict(),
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

export const CreateTriggerSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapCreateTriggerParams(val);
    const resolved = resolveAliasesMoved(unwrapped, {
      triggerName: "name",
      trigger_name: "name",
      trigger: "name",
      tableName: "table",
      table_name: "table",
      tbl: "table",
      updateColumns: "columns",
      update_columns: "columns",
      cols: "columns",
      col: "columns",
      column: "columns",
      when: "whenClause",
      when_clause: "whenClause",
      where: "whenClause",
      whereClause: "whenClause",
      where_clause: "whenClause",
      condition: "whenClause",
      sql: "body",
      statement: "body",
      statements: "body",
      database: "schema",
      db: "schema",
      alias: "schema",
      for_each_row: "forEachRow",
      if_not_exists: "ifNotExists",
      temp: "temporary",
    });
    if (
      typeof resolved === "object" &&
      resolved !== null &&
      !Array.isArray(resolved)
    ) {
      const rec: Record<string, unknown> = { ...resolved };
      stripNullFields(rec, [
        "triggerName", "trigger_name", "trigger", "tableName", "table_name",
        "tbl", "schema", "database", "db", "alias", "timing", "columns",
        "updateColumns", "update_columns", "whenClause", "when", "when_clause",
        "where", "whereClause", "where_clause", "condition", "forEachRow",
        "for_each_row", "ifNotExists", "if_not_exists", "temporary", "temp",
      ]);
      unwrapManageTargetFields(rec, "name", [
        "name", "triggerName", "trigger_name", "trigger", "schema", "timing",
        "event", "body", "whenClause", "when", "forEachRow", "ifNotExists",
        "temporary",
      ]);
      unwrapManageTableFields(rec, ["table", "tableName", "table_name", "tbl"]);
      if (typeof rec["table"] === "string" && rec["table"].trim() !== "") {
        for (const k of ["tableName", "table_name", "tbl"]) {
          if (typeof rec[k] === "string" && rec[k].trim() === "") {
            rec[k] = undefined;
          }
        }
      }
      if (typeof rec["name"] === "string" && rec["name"].trim() !== "") {
        for (const k of ["triggerName", "trigger_name", "trigger"]) {
          if (typeof rec[k] === "string" && rec[k].trim() === "") {
            rec[k] = undefined;
          }
        }
      }
      if (
        typeof rec["whenClause"] === "string" &&
        rec["whenClause"].trim() !== ""
      ) {
        if (typeof rec["when"] === "string" && rec["when"].trim() === "") {
          rec["when"] = undefined;
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    name: z.string().describe("Trigger name"),
    triggerName: z.string().optional().describe("Alias for name"),
    table: z.string().describe("Table the trigger is attached to"),
    tableName: z.string().optional().describe("Alias for table"),
    schema: z
      .string()
      .optional()
      .describe("Optional database schema alias (e.g., 'main', 'temp', or attached database)"),
    timing: z
      .preprocess(
        (val) =>
          typeof val === "string"
            ? val
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toUpperCase()
                .replace(/[\s_-]+/g, " ")
            : val,
        z.enum(["BEFORE", "AFTER", "INSTEAD OF"])
      )
      .optional()
      .default("BEFORE")
      .describe("When the trigger fires relative to the event (default: BEFORE)"),
    event: z
      .preprocess(
        (val) =>
          typeof val === "string"
            ? val
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toUpperCase()
            : val,
        z.enum(["INSERT", "UPDATE", "DELETE"])
      )
      .describe("DML event that activates the trigger"),
    body: z
      .string()
      .describe(
        "SQL statements to execute (e.g. \"INSERT INTO log(msg) VALUES ('row changed')\")",
      ),
    columns: z
      .preprocess(coerceTriggerColumns, z.array(z.string()).optional())
      .describe(
        "Specific columns for UPDATE triggers (e.g. ['name', 'email'] → UPDATE OF name, email)",
      ),
    updateColumns: z
      .preprocess(coerceTriggerColumns, z.array(z.string()).optional())
      .describe("Alias for columns"),
    whenClause: z
      .string()
      .optional()
      .describe('Optional WHEN condition (e.g. "NEW.status != OLD.status")'),
    when: z
      .string()
      .optional()
      .describe("Alias for whenClause"),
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
  (val) => {
    const unwrapped = unwrapDropObjectParams(val, "name", [
      "name",
      "triggerName",
      "trigger_name",
      "trigger",
      "target",
    ]);
    const resolved = resolveAliasesMoved(unwrapped, {
      triggerName: "name",
      trigger_name: "name",
      trigger: "name",
      target: "name",
      if_exists: "ifExists",
      ignoreMissing: "ifExists",
      ignore_missing: "ifExists",
      database: "schema",
      db: "schema",
      alias: "schema",
    });
    if (
      typeof resolved === "object" &&
      resolved !== null &&
      !Array.isArray(resolved)
    ) {
      const rec: Record<string, unknown> = { ...resolved };
      stripNullFields(rec, [
        "triggerName",
        "trigger_name",
        "trigger",
        "target",
        "schema",
        "database",
        "db",
        "alias",
        "ifExists",
        "if_exists",
        "ignoreMissing",
        "ignore_missing",
      ]);
      unwrapManageTargetFields(rec, "name", [
        "name",
        "triggerName",
        "trigger_name",
        "trigger",
        "target",
        "schema",
        "ifExists",
      ]);
      if (typeof rec["name"] === "string" && rec["name"].trim() !== "") {
        for (const k of ["triggerName", "trigger_name", "trigger", "target"]) {
          if (typeof rec[k] === "string" && rec[k].trim() === "") {
            rec[k] = undefined;
          }
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    name: z.string().describe("Trigger name to drop"),
    triggerName: z.string().optional().describe("Alias for name"),
    trigger: z.string().optional().describe("Alias for name"),
    schema: z
      .string()
      .optional()
      .describe("Optional database schema alias (e.g., 'main', 'temp', or attached database)"),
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

export type ListTriggersInput = z.infer<typeof ListTriggersValidationSchema>;
export type CreateTriggerInput = z.infer<typeof CreateTriggerSchema>;
export type DropTriggerInput = z.infer<typeof DropTriggerSchema>;

