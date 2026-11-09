import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapCreateTriggerParams,
  unwrapDropObjectParams,
  unwrapListByTableParams,
  unwrapManageTableFields,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";

// =============================================================================
// List Triggers Schema
// =============================================================================

export const ListTriggersSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapListByTableParams(val, "excludeSystemTriggers");
    const resolved = resolveAliasesMoved(unwrapped, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      excludeSystem: "excludeSystemTriggers",
      exclude_system: "excludeSystemTriggers",
      exclude_system_triggers: "excludeSystemTriggers",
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
        "table",
        "tableName",
        "name",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "excludeSystemTriggers",
        "excludeSystem",
        "includeSystemTriggers",
        "includeSystem",
        "include_system_triggers",
        "include_system",
      ]);
      unwrapManageTableFields(rec, [
        "table",
        "tableName",
        "name",
        "tbl",
        "schema",
        "excludeSystemTriggers",
      ]);
      stripBlankTableAliases(rec);
      if (rec["excludeSystemTriggers"] === undefined) {
        const inc =
          rec["includeSystemTriggers"] ??
          rec["includeSystem"] ??
          rec["include_system_triggers"] ??
          rec["include_system"];
        if (inc !== undefined) {
          const coerced = coerceBoolean(inc);
          rec["excludeSystemTriggers"] =
            typeof coerced === "boolean" ? !coerced : coerced;
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    table: z
      .string()
      .optional()
      .describe("Filter triggers by associated table name"),
    tableName: z.string().optional().describe("Alias for table"),
    schema: z
      .string()
      .optional()
      .describe("Database schema name (e.g., 'main', 'temp', or attached database)"),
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

export const splitTopLevelCommaColumns = (str: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inBracket = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inSingle) {
      current += ch;
      if (ch === "'" && str[i + 1] === "'") {
        current += "'";
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
    } else if (inDouble) {
      current += ch;
      if (ch === '"' && str[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inBacktick) {
      current += ch;
      if (ch === "`" && str[i + 1] === "`") {
        current += "`";
        i++;
      } else if (ch === "`") {
        inBacktick = false;
      }
    } else if (inBracket) {
      current += ch;
      if (ch === "]") {
        inBracket = false;
      }
    } else if (ch === "'") {
      inSingle = true;
      current += ch;
    } else if (ch === '"') {
      inDouble = true;
      current += ch;
    } else if (ch === "`") {
      inBacktick = true;
      current += ch;
    } else if (ch === "[") {
      inBracket = true;
      current += ch;
    } else if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      if (depth > 0) depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

const coerceTriggerColumns = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    return Array.from(val as Iterable<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") {
      return [];
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Fall through for SQLite bracket-quoted identifiers like [col]
      }
    }
    if (trimmed.includes(",")) {
      const split = splitTopLevelCommaColumns(trimmed);
      if (split.length > 1) {
        return split;
      }
    }
    return [val];
  }
  return val;
};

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

export type CreateTriggerInput = z.infer<typeof CreateTriggerSchema>;
export type DropTriggerInput = z.infer<typeof DropTriggerSchema>;

