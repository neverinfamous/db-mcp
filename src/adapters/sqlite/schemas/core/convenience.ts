/**
 * Core Convenience Schemas (Count, Exists, Truncate) and Filter Preprocessing
 */

import { z } from "zod";
import { OptionalWhereConditionsSchema } from "../where.js";
import { resolveAliases } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { coerceBoolean } from "./queries.js";
import {
  applySchemaToTable,
  coerceSetToArray,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { splitDottedTableColumn } from "../../tools/stats/numeric-helpers.js";

export { unwrapSingleStringIdentifiers };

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

export const CountSchema = z.preprocess(
  (val) =>
    preprocessFilterParams(val, {
      columnName: "column",
      column_name: "column",
      col: "column",
      field: "column",
      valueColumn: "column",
      value_column: "column",
      targetColumn: "column",
      target_column: "column",
    }),
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    column: z
      .preprocess(
        (val) => (val === null ? undefined : val === 1 || val === 1n ? "1" : val),
        z
          .string()
          .refine((c) => c.trim().length > 0, {
            message: "Column name cannot be empty",
          })
          .optional(),
      )
      .describe("Column to count (default: * for all rows)"),
    columnName: z.string().optional().describe("Alias for column"),
    distinct: z.preprocess(
      coerceBoolean,
      z.boolean().optional(),
    ).describe("Count distinct values of the specified column"),
  }),
);

export const ExistsSchema = z.preprocess(
  (val) => preprocessFilterParams(val),
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
  }),
);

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
