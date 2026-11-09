/**
 * DBStat, VacuumInto, and Virtual Table Management Schemas
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  coerceNumber,
  stripNullOptionalFields,
  unwrapSingleCollectionItem,
} from "./outputs-and-helpers.js";

const dbStatOptionalKeys = [
  "table", "tableName", "table_name", "tbl", "target", "name",
  "schema", "database", "db", "alias",
  "summarize", "summary", "aggregate", "group",
  "limit", "maxRows", "max_rows", "max", "maxResults", "max_results",
  "excludeSystemTables", "exclude_system_tables", "excludeSystem", "exclude_system",
  "includeSystemTables", "include_system_tables", "includeSystem", "include_system",
] as const;

const dbstatNameBound = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters")
  .optional();

const dbstatSchemaBound = z
  .string()
  .trim()
  .min(1, "Schema name cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters")
  .optional();

export const DbStatSchema = z.preprocess(
  (val) => {
    const stripped = stripNullOptionalFields(val ?? {}, dbStatOptionalKeys);
    if (isRecord(stripped)) {
      if (stripped["table_name"] === undefined) delete stripped["table_name"];
      const tableKeys = ["table", "tableName", "table_name", "tbl", "target", "name"];
      const hasValidTable = tableKeys.some(
        (k) => typeof stripped[k] === "string" && stripped[k].trim() !== "",
      );
      if (hasValidTable) {
        for (const k of ["tableName", "table_name", "tbl", "target", "name"]) {
          if (typeof stripped[k] === "string" && stripped[k].trim() === "") {
            Reflect.deleteProperty(stripped, k);
          }
        }
      }
      const hasValidSchema = ["schema", "database", "db", "alias"].some(
        (k) => typeof stripped[k] === "string" && stripped[k].trim() !== "",
      );
      if (hasValidSchema || (hasValidTable && stripped["schema"] === undefined)) {
        for (const k of ["database", "db", "alias"]) {
          if (typeof stripped[k] === "string" && stripped[k].trim() === "") {
            Reflect.deleteProperty(stripped, k);
          }
        }
      }
    }
    const resolved = resolveAliasesMoved(stripped, {
      tableName: "table",
      table_name: "table",
      tbl: "table",
      target: "table",
      name: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      excludeSystem: "excludeSystemTables",
      exclude_system_tables: "excludeSystemTables",
      exclude_system: "excludeSystemTables",
      summary: "summarize",
      aggregate: "summarize",
      group: "summarize",
      maxRows: "limit",
      max_rows: "limit",
      max: "limit",
      maxResults: "limit",
      max_results: "limit",
    });
    if (isRecord(resolved)) {
      if (resolved["excludeSystemTables"] === undefined) {
        const inc =
          resolved["includeSystemTables"] ??
          resolved["include_system_tables"] ??
          resolved["includeSystem"] ??
          resolved["include_system"];
        if (inc !== undefined) {
          const coerced = coerceBoolean(inc);
          resolved["excludeSystemTables"] =
            typeof coerced === "boolean" ? !coerced : inc;
        }
      }
      for (const k of [
        "includeSystemTables", "include_system_tables", "includeSystem", "include_system",
        "summary", "aggregate", "group", "maxRows", "max_rows", "max", "maxResults", "max_results",
      ]) {
        Reflect.deleteProperty(resolved, k);
      }
    }
    return resolved;
  },
  z
    .object({
      table: dbstatNameBound.describe("Optional table name to filter"),
      tableName: dbstatNameBound.describe("Alias for table"),
      tbl: dbstatNameBound.describe("Alias for table"),
      target: dbstatNameBound.describe("Alias for table"),
      name: dbstatNameBound.describe("Alias for table"),
      schema: dbstatSchemaBound.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: dbstatSchemaBound.describe("Alias for schema"),
      db: dbstatSchemaBound.describe("Alias for schema"),
      alias: dbstatSchemaBound.describe("Alias for schema"),
      summarize: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(true)
          .describe(
            "If true, return aggregated per-table stats instead of raw page-level data",
          ),
      ),
      limit: z.preprocess(
        coerceNumber,
        z
          .number()
          .int()
          .min(1, "Limit must be at least 1")
          .max(10000, "Limit cannot exceed 10000")
          .optional()
          .default(100)
          .describe("Maximum number of tables/pages to return (default: 100)"),
      ),
      excludeSystemTables: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(true)
          .describe(
            "Exclude SpatiaLite system tables and indexes from results (default: true). Set to false to include all tables.",
          ),
      ),
      excludeSystem: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for excludeSystemTables"),
      ),
    })
    .strict(),
);

export const VacuumIntoSchema = z.object({
  into: z.string().optional().describe("Optional file path to vacuum into"),
}).strict();

const listVtablePatternField = z.preprocess(
  unwrapSingleCollectionItem,
  z.string().max(1000, "Pattern is too long").optional(),
);

export const listVtableSchemaField = z.preprocess(
  unwrapSingleCollectionItem,
  z
    .string()
    .trim()
    .min(1, "Schema name cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters")
    .optional(),
);

const unwrapListVtableInput = (val: unknown): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
  if (listVal !== undefined) {
    if (listVal.length === 0) return {};
    if (listVal.length === 1) {
      if (isRecord(listVal[0])) return listVal[0];
      if (
        typeof listVal[0] === "string" &&
        ["main", "temp"].includes(listVal[0].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase())
      ) {
        return { schema: listVal[0] };
      }
      return { pattern: listVal[0] };
    }
    if (listVal.length >= 2) {
      const s0 = typeof listVal[0] === "string" ? listVal[0].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";
      const s1 = typeof listVal[1] === "string" ? listVal[1].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";
      const isSchemaFirst =
        typeof listVal[0] === "string" &&
        typeof listVal[1] === "string" &&
        (((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
          (!listVal[0].includes("%") && !listVal[0].includes("*") && (listVal[1].includes("%") || listVal[1].includes("*"))) ||
          (!s0.includes(".") && s1.includes(".")));
      if (isSchemaFirst) {
        return { schema: listVal[0], pattern: listVal[1] };
      }
      return { pattern: listVal[0], ...(isRecord(listVal[1]) ? listVal[1] : { schema: listVal[1] }) };
    }
  }
  return val;
};

const listVtablePatternAliasKeys = [
  "filter", "like", "query", "search",
  "name", "tableName", "table_name", "table", "tbl",
  "vtable", "virtualTable", "virtual_table", "target",
  "where", "whereClause", "where_clause",
] as const;

const listVtableOptionalKeys = [
  "pattern", ...listVtablePatternAliasKeys,
  "schema", "database", "db", "alias",
] as const;

export const ListVirtualTablesSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapListVtableInput(rawVal);
    return stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankVtableOptionalAliases(
          stripNullOptionalFields(val, listVtableOptionalKeys),
          listVtablePatternAliasKeys,
          "pattern",
        ),
        {
          filter: "pattern",
          like: "pattern",
          query: "pattern",
          search: "pattern",
          name: "pattern",
          tableName: "pattern",
          table_name: "pattern",
          table: "pattern",
          tbl: "pattern",
          vtable: "pattern",
          virtualTable: "pattern",
          virtual_table: "pattern",
          target: "pattern",
          where: "pattern",
          whereClause: "pattern",
          where_clause: "pattern",
          database: "schema",
          db: "schema",
          alias: "schema",
        },
      ),
      listVtableOptionalKeys,
    );
  },
  z
    .object({
      pattern: listVtablePatternField.describe(
        "Optional LIKE pattern to filter",
      ),
      filter: listVtablePatternField.describe("Alias for pattern"),
      like: listVtablePatternField.describe("Alias for pattern"),
      query: listVtablePatternField.describe("Alias for pattern"),
      search: listVtablePatternField.describe("Alias for pattern"),
      name: listVtablePatternField.describe("Alias for pattern"),
      tableName: listVtablePatternField.describe("Alias for pattern"),
      table: listVtablePatternField.describe("Alias for pattern"),
      tbl: listVtablePatternField.describe("Alias for pattern"),
      vtable: listVtablePatternField.describe("Alias for pattern"),
      virtualTable: listVtablePatternField.describe("Alias for pattern"),
      target: listVtablePatternField.describe("Alias for pattern"),
      where: listVtablePatternField.describe("Alias for pattern"),
      whereClause: listVtablePatternField.describe("Alias for pattern"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name to filter by (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
    })
    .strict(),
);

export const vtableNameField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

const vtableTableAliasKeys = [
  "table_name", "table", "tbl", "name",
  "vtable", "virtualTable", "virtual_table", "target",
] as const;

const stripBlankVtableOptionalAliases = (
  val: unknown,
  tableAliasKeys: readonly string[] = vtableTableAliasKeys,
  primaryTableKey = "tableName",
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  const allTableKeys = [primaryTableKey, ...tableAliasKeys];
  const hasValidTable = allTableKeys.some(
    (k) => typeof copy[k] === "string" && copy[k].trim() !== "",
  );
  if (hasValidTable) {
    for (const k of tableAliasKeys) {
      if (typeof copy[k] === "string" && copy[k].trim() === "") {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  const hasValidSchema = ["schema", "database", "db", "alias"].some(
    (k) => typeof copy[k] === "string" && copy[k].trim() !== "",
  );
  if (hasValidSchema || (hasValidTable && copy["schema"] === undefined)) {
    for (const k of ["database", "db", "alias"]) {
      if (typeof copy[k] === "string" && copy[k].trim() === "") {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  return copy;
};

const vtableInfoOptionalKeys = [
  "tableName", ...vtableTableAliasKeys, "schema", "database", "db", "alias",
] as const;

export const VirtualTableInfoSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankVtableOptionalAliases(
          stripNullOptionalFields(val, vtableInfoOptionalKeys),
        ),
        {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
        },
      ),
      vtableInfoOptionalKeys,
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name of the virtual table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
    })
    .strict(),
);

const dropVtableOptionalKeys = [
  ...vtableInfoOptionalKeys,
  "ifExists", "if_exists", "ignoreMissing", "ignore_missing",
] as const;

export const DropVirtualTableSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankVtableOptionalAliases(
          stripNullOptionalFields(val, dropVtableOptionalKeys),
        ),
        {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
          if_exists: "ifExists",
          ignoreMissing: "ifExists",
          ignore_missing: "ifExists",
        },
      ),
      dropVtableOptionalKeys,
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name of the virtual table to drop"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      ifExists: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(false)
          .describe("If true, do not error if the virtual table does not exist"),
      ),
      ignoreMissing: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for ifExists"),
      ),
    })
    .strict(),
);

export type DbStatInput = z.infer<typeof DbStatSchema>;
export type VacuumIntoInput = z.infer<typeof VacuumIntoSchema>;
export type ListVirtualTablesInput = z.infer<typeof ListVirtualTablesSchema>;
export type VirtualTableInfoInput = z.infer<typeof VirtualTableInfoSchema>;
export type DropVirtualTableInput = z.infer<typeof DropVirtualTableSchema>;
