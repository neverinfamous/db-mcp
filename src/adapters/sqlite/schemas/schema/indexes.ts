import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapDropObjectParams,
  unwrapListByTableParams,
  unwrapManageTableFields,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";

/**
 * Index entry for get_indexes
 */

const IndexEntrySchema = z.object({
  name: z.string(),
  table: z.string(),
  unique: z.boolean(),
  partial: z.boolean().optional(),
  sql: z.string(),
});

/**
 * sqlite_get_indexes output
 */
export const GetIndexesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    indexes: z.array(IndexEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_index output
 */
export const CreateIndexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_drop_index output
 */
export const DropIndexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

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

const coerceColumns = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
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

export const CreateIndexSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      tableName: "table",
      table_name: "table",
      tbl: "table",
      name: "indexName",
      index: "indexName",
      index_name: "indexName",
      cols: "columns",
      col: "columns",
      column: "columns",
      where: "condition",
      whereClause: "condition",
      filter: "condition",
      conditions: "condition",
      if_not_exists: "ifNotExists",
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
        "name",
        "tableName",
        "schema",
        "unique",
        "ifNotExists",
        "condition",
        "where",
      ]);
      if (
        typeof rec["table"] === "string" &&
        rec["table"].trim() !== "" &&
        typeof rec["tableName"] === "string" &&
        rec["tableName"].trim() === ""
      ) {
        rec["tableName"] = undefined;
      }
      if (
        typeof rec["indexName"] === "string" &&
        rec["indexName"].trim() !== "" &&
        typeof rec["name"] === "string" &&
        rec["name"].trim() === ""
      ) {
        rec["name"] = undefined;
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    indexName: z.string().describe("Name of the index"),
    name: z.string().optional().describe("Alias for indexName"),
    table: z.string().describe("Table to create index on"),
    tableName: z.string().optional().describe("Alias for table"),
    schema: z
      .string()
      .optional()
      .describe("Optional database schema alias (e.g., 'main', 'temp', or attached database)"),
    columns: z.preprocess(coerceColumns, z.array(z.string())).describe("Columns to index"),
    unique: z.preprocess(coerceBoolean, z.boolean().optional().default(false)).describe("Create unique index"),
    ifNotExists: z.preprocess(coerceBoolean, z.boolean().optional().default(true)),
    condition: z.string().optional().describe("Optional WHERE condition for partial indexes"),
    where: z.string().optional().describe("Alias for condition"),
  })
);

export const GetIndexesSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapListByTableParams(val, "excludeSystemIndexes");
    const resolved = resolveAliasesMoved(unwrapped, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      excludeSystem: "excludeSystemIndexes",
      exclude_system: "excludeSystemIndexes",
      exclude_system_indexes: "excludeSystemIndexes",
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
        "excludeSystemIndexes",
        "excludeSystem",
        "includeSystemIndexes",
        "includeSystem",
        "include_system_indexes",
        "include_system",
      ]);
      unwrapManageTableFields(rec, [
        "table",
        "tableName",
        "name",
        "tbl",
        "schema",
        "excludeSystemIndexes",
      ]);
      stripBlankTableAliases(rec);
      if (rec["excludeSystemIndexes"] === undefined) {
        const inc =
          rec["includeSystemIndexes"] ??
          rec["includeSystem"] ??
          rec["include_system_indexes"] ??
          rec["include_system"];
        if (inc !== undefined) {
          const coerced = coerceBoolean(inc);
          rec["excludeSystemIndexes"] =
            typeof coerced === "boolean" ? !coerced : coerced;
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    table: z.string().optional().describe("Filter indexes by table name"),
    tableName: z.string().optional().describe("Alias for table"),
    schema: z
      .string()
      .optional()
      .describe("Filter indexes by database schema (e.g., 'main', 'temp', or attached database)"),
    excludeSystemIndexes: z.preprocess(coerceBoolean, z.boolean().optional().default(true))
      .describe(
        "Exclude SpatiaLite system indexes (idx_spatial_ref_sys, idx_srid_geocols, etc.)",
      ),
  })
);

export const DropIndexSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapDropObjectParams(val, "indexName", [
      "indexName",
      "index_name",
      "index",
      "name",
    ]);
    const resolved = resolveAliasesMoved(unwrapped, {
      name: "indexName",
      index: "indexName",
      index_name: "indexName",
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
        "name",
        "index",
        "index_name",
        "schema",
        "database",
        "db",
        "alias",
        "ifExists",
        "if_exists",
        "ignoreMissing",
        "ignore_missing",
      ]);
      unwrapManageTargetFields(rec, "indexName", [
        "indexName",
        "name",
        "index",
        "index_name",
        "schema",
        "ifExists",
      ]);
      if (
        typeof rec["indexName"] === "string" &&
        rec["indexName"].trim() !== ""
      ) {
        for (const k of ["name", "index", "index_name"]) {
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
    indexName: z.string().describe("Name of the index to drop"),
    name: z.string().optional().describe("Alias for indexName"),
    schema: z
      .string()
      .optional()
      .describe("Optional database schema alias (e.g., 'main', 'temp', or attached database)"),
    ifExists: z.preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Add IF EXISTS clause"),
  })
);

export type CreateIndexInput = z.infer<typeof CreateIndexSchema>;
export type GetIndexesInput = z.infer<typeof GetIndexesSchema>;
export type DropIndexInput = z.infer<typeof DropIndexSchema>;
