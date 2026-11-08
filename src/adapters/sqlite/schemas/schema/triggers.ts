import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (trimmed === "true" || trimmed === "1") return true;
    if (trimmed === "false" || trimmed === "0") return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

const stripNullFields = (
  rec: Record<string, unknown>,
  keys: readonly string[],
): void => {
  for (const k of keys) {
    if (rec[k] === null) {
      rec[k] = undefined;
    }
  }
};

// =============================================================================
// List Triggers Schema
// =============================================================================

export const ListTriggersSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      tableName: "table",
      name: "table",
      tbl: "table",
      excludeSystem: "excludeSystemTriggers",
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
      ]);
      if (rec["excludeSystemTriggers"] === undefined) {
        const inc = rec["includeSystemTriggers"] ?? rec["includeSystem"];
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

const splitTopLevelCommaColumns = (str: string): string[] => {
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
    const resolved = resolveAliasesMoved(val, {
      triggerName: "name",
      trigger: "name",
      tableName: "table",
      tbl: "table",
      updateColumns: "columns",
      cols: "columns",
      col: "columns",
      column: "columns",
      when: "whenClause",
      where: "whenClause",
      whereClause: "whenClause",
      condition: "whenClause",
      sql: "body",
      statement: "body",
      statements: "body",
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
        "tableName",
        "schema",
        "timing",
        "columns",
        "updateColumns",
        "whenClause",
        "when",
        "forEachRow",
        "ifNotExists",
        "temporary",
      ]);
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
    const resolved = resolveAliasesMoved(val, {
      triggerName: "name",
      trigger: "name",
      if_exists: "ifExists",
      ignoreMissing: "ifExists",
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
      stripNullFields(rec, ["triggerName", "trigger", "schema", "ifExists"]);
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

