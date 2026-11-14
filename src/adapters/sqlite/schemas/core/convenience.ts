/**
 * Core Convenience Schemas (Count, Exists, Truncate) and Filter Preprocessing
 */

import { z } from "zod";
import {
  OptionalWhereConditionsSchema,
  WhereConditionSchema,
  normalizeConditions,
} from "../where.js";
import { resolveAliases } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { coerceBoolean } from "./queries.js";
import {
  applySchemaToTable,
  coerceSetToArray,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch.js";
import {
  COUNT_ALIAS_MAP,
  EXISTS_ALIAS_MAP,
  INVALID_CORE_CONVENIENCE_INPUT,
  coerceOptionalCountBoolean,
  coerceOptionalCountColumn,
  coerceOptionalRegistrationString,
  preprocessCountInput,
  preprocessExistsInput,
} from "./convenience-preprocess.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { splitDottedTableColumn } from "../../tools/stats/numeric-helpers.js";

export {
  COUNT_ALIAS_MAP,
  EXISTS_ALIAS_MAP,
  INVALID_CORE_CONVENIENCE_INPUT,
  preprocessCountInput,
  preprocessExistsInput,
  unwrapSingleStringIdentifiers,
};

export const preprocessFilterParams = (
  val: unknown,
  extraAliases?: Record<string, string>,
): unknown => {
  const aliases: Record<string, string> = {
    tableName: "table",
    table_name: "table",
    name: "table",
    tbl: "table",
    database: "schema",
    db: "schema",
    alias: "schema",
    condition: "conditions",
    filter: "conditions",
    where: "whereClause",
    ...extraAliases,
  };
  const resolved = resolveAliases(val, aliases);
  if (isRecord(resolved)) {
    const target: Record<string, unknown> = { ...resolved };
    const unpackedTable = coerceSetToArray(target["table"]);
    if (
      target["schema"] === undefined &&
      Array.isArray(unpackedTable) &&
      unpackedTable.length === 2 &&
      typeof unpackedTable[0] === "string" &&
      typeof unpackedTable[1] === "string"
    ) {
      target["schema"] = unpackedTable[0];
      target["table"] = unpackedTable[1];
    }
    unwrapSingleStringIdentifiers(target, [
      "table",
      "tableName",
      "schema",
      "column",
      "columnName",
      "column1",
      "column2",
      "idColumn",
    ]);
    if (target["tableName"] !== undefined && typeof target["tableName"] !== "string") {
      delete target["tableName"];
    }
    if (target["column"] === null) delete target["column"];
    if (target["columnName"] === null) delete target["columnName"];
    if (target["distinct"] === null) delete target["distinct"];
    if (target["conditions"] === null) delete target["conditions"];
    if (target["whereClause"] === null) delete target["whereClause"];
    if (target["schema"] === null) delete target["schema"];
    if (target["tableName"] === null) delete target["tableName"];
    if (target["idColumn"] === null) delete target["idColumn"];
    if (target["rowId"] === null) delete target["rowId"];
    if (target["limit"] === null) delete target["limit"];
    if (target["selectColumns"] === null) delete target["selectColumns"];
    if (target["returnColumns"] === null) delete target["returnColumns"];
    if (target["select"] === null) delete target["select"];
    if (target["columns"] === null) delete target["columns"];
    if (target["cols"] === null) delete target["cols"];
    if (target["fields"] === null) delete target["fields"];
    if (target["columnNames"] === null) delete target["columnNames"];
    if (target["maxResults"] === null) delete target["maxResults"];
    if (target["maxRows"] === null) delete target["maxRows"];
    if (
      target["table"] === undefined &&
      typeof target["column"] === "string"
    ) {
      const split =
        splitDottedTableColumn(target["column"]) ??
        splitDottedTableColumn(unquoteIdentifier(target["column"]));
      if (split !== null) {
        target["table"] = split.table;
        target["column"] = split.column;
      }
    }
    applySchemaToTable(target);
    if (typeof target["conditions"] === "string") {
      try {
        const parsed = JSON.parse(target["conditions"]) as unknown;
        if (!Array.isArray(parsed) && !isRecord(parsed)) {
          target["whereClause"] = target["conditions"];
          delete target["conditions"];
        }
      } catch {
        target["whereClause"] = target["conditions"];
        delete target["conditions"];
      }
    } else if (target["whereClause"] !== undefined) {
      if (
        Array.isArray(target["whereClause"]) ||
        isRecord(target["whereClause"])
      ) {
        target["conditions"] = target["whereClause"];
        delete target["whereClause"];
      } else if (
        typeof target["whereClause"] === "string" &&
        target["conditions"] === undefined
      ) {
        const trimmedWhere = target["whereClause"].trim();
        if (
          (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
          (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
        ) {
          try {
            const parsed = JSON.parse(trimmedWhere) as unknown;
            if (Array.isArray(parsed) || isRecord(parsed)) {
              target["conditions"] = parsed;
              delete target["whereClause"];
            }
          } catch {
            // Leave as SQL whereClause (e.g. bracketed identifier `[col] = 1`)
          }
        }
      }
    }
    if (typeof target["whereClause"] === "string") {
      if (/^\s*where\s*$/i.test(target["whereClause"])) {
        target["whereClause"] = "";
      } else if (/^\s*where(?:\s+\S|\s*\()/i.test(target["whereClause"])) {
        target["whereClause"] = target["whereClause"]
          .replace(/^\s*where(?:\s+|(?=\())/i, "")
          .trim();
      }
    }
    return target;
  }
  return resolved;
};

const coerceOptionalRegistrationConditions = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : normalizeConditions(val);

const convenienceTableFields = {
  table: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Table name"),
  tableName: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Alias for table"),
  table_name: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Alias for table"),
  name: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Alias for table"),
  tbl: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Alias for table"),
  schema: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
  database: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Alias for schema"),
  db: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Alias for schema"),
  alias: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Alias for schema"),
};

const convenienceFilterFields = {
  conditions: z
    .preprocess(
      coerceOptionalRegistrationConditions,
      z.union([z.array(WhereConditionSchema), z.string()]).optional(),
    )
    .describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  where_clause: z
    .preprocess(coerceOptionalRegistrationString, z.string().optional())
    .describe("Alias for whereClause"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
};

const convenienceCountColumnFields = {
  column: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Column to count (default: * for all rows)"),
  columnName: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Alias for column"),
  column_name: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Alias for column"),
  col: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Alias for column"),
  field: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Alias for column"),
  valueColumn: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Alias for column"),
  value_column: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Alias for column"),
  targetColumn: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Alias for column"),
  target_column: z
    .preprocess(coerceOptionalCountColumn, z.string().optional())
    .describe("Alias for column"),
  distinct: z
    .preprocess(coerceOptionalCountBoolean, z.boolean().optional())
    .describe("Count distinct values of the specified column"),
};

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess or field-level .default(...) so tools/list
// preserves full JSON Schema metadata and additionalProperties: false.

/** MCP registration schema for `sqlite_count`. */
export const CountSchema = z
  .object({
    ...convenienceTableFields,
    ...convenienceFilterFields,
    ...convenienceCountColumnFields,
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_count`. */
export const CountPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    column: z
      .string()
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .optional()
      .describe("Column to count (default: * for all rows)"),
    distinct: z
      .boolean()
      .optional()
      .describe("Count distinct values of the specified column"),
  })
  .strict();

/** Handler-side validation schema for `sqlite_count` with alias/container preprocessing. */
export const CountValidationSchema = z.preprocess(
  preprocessCountInput,
  CountPostPreprocessSchema,
);

/** Validated `sqlite_count` input shape. */
export type CountInput = z.infer<typeof CountPostPreprocessSchema>;

/** MCP registration schema for `sqlite_exists`. */
export const ExistsSchema = z
  .object({
    ...convenienceTableFields,
    ...convenienceFilterFields,
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_exists`. */
export const ExistsPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
  })
  .strict();

/** Handler-side validation schema for `sqlite_exists` with alias/container preprocessing. */
export const ExistsValidationSchema = z.preprocess(
  preprocessExistsInput,
  ExistsPostPreprocessSchema,
);

/** Validated `sqlite_exists` input shape. */
export type ExistsInput = z.infer<typeof ExistsPostPreprocessSchema>;

export const TruncateSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliases(val, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      resetIdentity: "restartIdentity",
      reset_identity: "restartIdentity",
      restart_identity: "restartIdentity",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      const unpackedTable = coerceSetToArray(target["table"]);
      if (
        target["schema"] === undefined &&
        Array.isArray(unpackedTable) &&
        unpackedTable.length === 2 &&
        typeof unpackedTable[0] === "string" &&
        typeof unpackedTable[1] === "string"
      ) {
        target["schema"] = unpackedTable[0];
        target["table"] = unpackedTable[1];
      }
      unwrapSingleStringIdentifiers(target, ["table", "tableName", "schema"]);
      if (target["restartIdentity"] === null) delete target["restartIdentity"];
      if (target["resetIdentity"] === null) delete target["resetIdentity"];
      if (target["schema"] === null) delete target["schema"];
      if (target["tableName"] === null) delete target["tableName"];
      applySchemaToTable(target);
      return target;
    }
    return resolved;
  },
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    restartIdentity: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Restart identity sequences (DELETE FROM sqlite_sequence)"),
  }),
);
