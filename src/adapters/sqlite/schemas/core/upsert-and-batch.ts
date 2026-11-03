/**
 * Core Upsert & BatchInsert Schemas and Row/Column Coercion Helpers
 */

import { z } from "zod";
import { resolveAliases } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { coerceBoolean, coerceNumber } from "./queries.js";

export const parseColumnListString = (raw: string): string[] | undefined => {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        parsed.every((item): item is string => typeof item === "string")
      ) {
        return parsed;
      }
    } catch {
      /* fall through */
    }
  }
  if (trimmed.includes(",")) {
    const parts: string[] = [];
    let current = "";
    let quoteChar: string | null = null;
    let bracketDepth = 0;
    let hasUnquotedComma = false;

    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i] ?? "";
      if (quoteChar !== null) {
        current += ch;
        if (ch === quoteChar) {
          if (trimmed[i + 1] === quoteChar) {
            current += trimmed[i + 1] ?? "";
            i++;
          } else {
            quoteChar = null;
          }
        }
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quoteChar = ch;
        current += ch;
      } else if (ch === "[") {
        bracketDepth++;
        current += ch;
      } else if (ch === "]" && bracketDepth > 0) {
        bracketDepth--;
        current += ch;
      } else if (ch === "," && bracketDepth === 0) {
        hasUnquotedComma = true;
        parts.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }

    if (hasUnquotedComma && quoteChar === null && bracketDepth === 0) {
      parts.push(current.trim());
      const filtered = parts.filter(Boolean);
      if (filtered.length > 0) return filtered;
    }
  }
  return undefined;
};

export const coerceSetToArray = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  return val;
};

export const unwrapSingleStringIdentifiers = (
  target: Record<string, unknown>,
  keys: readonly string[],
): void => {
  for (const k of keys) {
    const raw = target[k];
    const unpacked = coerceSetToArray(raw);
    if (
      Array.isArray(unpacked) &&
      unpacked.length === 1 &&
      typeof unpacked[0] === "string"
    ) {
      target[k] = unpacked[0];
    }
  }
};

export const coerceColumnList = (val: unknown): unknown => {
  const unpacked = coerceSetToArray(val);
  if (typeof unpacked === "string") {
    return parseColumnListString(unpacked) ?? unpacked;
  }
  return unpacked;
};

export const coerceReturning = (val: unknown): unknown => {
  const unpacked = coerceSetToArray(val);
  if (typeof unpacked === "string") {
    const trimmed = unpacked.trim();
    const lower = trimmed.toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    if (trimmed !== "") return parseColumnListString(unpacked) ?? [unpacked];
  }
  return coerceBoolean(unpacked);
};

export const applySchemaToTable = (target: Record<string, unknown>): void => {
  if (
    typeof target["schema"] === "string" &&
    typeof target["table"] === "string" &&
    target["table"].trim() !== ""
  ) {
    const rawSchemaTrimmed = target["schema"].trim();
    const rawTableTrimmed = target["table"].trim();
    if (rawSchemaTrimmed === "") {
      target["table"] = `"".${rawTableTrimmed}`;
      return;
    }
    const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
    const rawTable = unquoteIdentifier(rawTableTrimmed);
    if (
      /^(?:main|temp)$/i.test(rawTable.trim()) &&
      !/^(?:main|temp)$/i.test(rawSchema.trim()) &&
      rawSchema.trim() !== "" &&
      !/^\.+$/.test(rawSchema.trim())
    ) {
      const swappedSchema = rawTable.trim();
      const swappedTable = rawSchema.trim();
      const isSimple =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(swappedSchema) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(swappedTable);
      target["table"] = isSimple
        ? `${swappedSchema}.${swappedTable}`
        : `"${swappedSchema.replace(/"/g, '""')}"."${swappedTable.replace(/"/g, '""')}"`;
      return;
    }
    if (
      rawSchema.trim() === "" ||
      /^\.+$/.test(rawSchema.trim()) ||
      parseTableReference(rawSchemaTrimmed).schema !== undefined
    ) {
      target["table"] = `"".${rawTableTrimmed}`;
      return;
    }
    const parsed = parseTableReference(rawTableTrimmed);
    if (parsed.schema === undefined) {
      const isSimple =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
      target["table"] = isSimple
        ? `${rawSchema}.${rawTable}`
        : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
    } else if (
      parsed.schema === "" ||
      parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
    ) {
      target["table"] = `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
    }
  }
};

export const coerceRowRecord = (val: unknown): unknown => {
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isRecord(parsed)) return parsed;
      } catch {
        // Leave as original string for Zod validation error
      }
    }
  }
  return val;
};

export const coerceBatchRows = (val: unknown): unknown => {
  const unpacked = coerceSetToArray(val);
  if (Array.isArray(unpacked)) {
    return unpacked.map((item) => coerceRowRecord(item));
  }
  if (
    unpacked instanceof Map ||
    Object.prototype.toString.call(unpacked) === "[object Map]"
  ) {
    const entries = Array.from(
      (unpacked as Map<unknown, unknown>).entries(),
    );
    if (entries.length > 0) {
      return [Object.fromEntries(entries)];
    }
    return unpacked;
  }
  if (isRecord(unpacked) && Object.keys(unpacked).length > 0) {
    return [unpacked];
  }
  if (typeof unpacked === "string") {
    const trimmed = unpacked.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
        if (isRecord(parsed) && Object.keys(parsed).length > 0) {
          return [parsed];
        }
      } catch {
        // Leave as original string for Zod validation error
      }
    }
  }
  return unpacked;
};

export const UpsertSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliases(val, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      values: "data",
      row: "data",
      record: "data",
      item: "data",
      conflictColumn: "conflictColumns",
      onConflict: "conflictColumns",
      updateColumn: "updateColumns",
      version: "expectedVersion",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      unwrapSingleStringIdentifiers(target, ["table", "tableName", "schema"]);
      if (target["tableName"] === null) delete target["tableName"];
      if (target["values"] === null) delete target["values"];
      if (target["conflictColumns"] === null) delete target["conflictColumns"];
      if (target["conflictColumn"] === null) delete target["conflictColumn"];
      if (target["updateColumns"] === null) delete target["updateColumns"];
      if (target["updateColumn"] === null) delete target["updateColumn"];
      if (target["returning"] === null) delete target["returning"];
      if (target["expectedVersion"] === null) delete target["expectedVersion"];
      if (target["schema"] === null) delete target["schema"];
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
    data: z
      .preprocess(coerceRowRecord, z.record(z.string(), z.unknown()))
      .describe("Column-value pairs to insert"),
    values: z
      .preprocess(coerceRowRecord, z.record(z.string(), z.unknown()).optional())
      .describe("Alias for data"),
    conflictColumns: z
      .preprocess(
        coerceColumnList,
        z.union([z.array(z.string()), z.string()]).optional(),
      )
      .describe(
        "Columns that form the unique constraint (ON CONFLICT). If omitted, falls back to INSERT OR REPLACE.",
      ),
    conflictColumn: z
      .preprocess(
        coerceColumnList,
        z.union([z.string(), z.array(z.string())]).optional(),
      )
      .describe("Alias for conflictColumns"),
    updateColumns: z
      .preprocess(
        coerceColumnList,
        z.union([z.array(z.string()), z.string()]).optional(),
      )
      .describe(
        "Columns to update on conflict (default: all except conflict columns). Only used if conflictColumns is provided.",
      ),
    updateColumn: z
      .preprocess(
        coerceColumnList,
        z.union([z.string(), z.array(z.string())]).optional(),
      )
      .describe("Alias for updateColumns"),
    returning: z
      .preprocess(
        coerceReturning,
        z.union([z.boolean(), z.array(z.string())]).optional(),
      )
      .describe("Columns to return, or true for all columns"),
    expectedVersion: z
      .preprocess(
        coerceNumber,
        z
          .number()
          .refine((n) => Number.isInteger(n), { message: "Must be an integer" })
          .refine((n) => n >= 0, {
            message: "expectedVersion must be at least 0",
          })
          .refine(
            (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
            {
              message:
                "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
            },
          )
          .optional(),
      )
      .describe(
        "Expected _version value for optimistic concurrency control (0 expects a new row insert). Requires conflictColumns and a versioned table.",
      ),
  }),
);

export const BatchInsertSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliases(val, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      data: "rows",
      values: "rows",
      items: "rows",
      records: "rows",
      conflictAction: "onConflict",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      unwrapSingleStringIdentifiers(target, ["table", "tableName", "schema"]);
      if (target["tableName"] === null) delete target["tableName"];
      if (target["onConflict"] === null) delete target["onConflict"];
      if (target["returning"] === null) delete target["returning"];
      if (target["schema"] === null) delete target["schema"];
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
    rows: z
      .preprocess(
        coerceBatchRows,
        z.array(z.record(z.string(), z.unknown())),
      )
      .describe("Array of row objects to insert"),
    onConflict: z
      .preprocess(
        (val) =>
          typeof val === "string"
            ? val
                .trim()
                .replace(/^([`"'])(.*)\1$/, "$2")
                .trim()
                .toUpperCase()
            : val,
        z.enum(["ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"]).optional(),
      )
      .describe(
        "Conflict resolution strategy (ABORT, FAIL, IGNORE, REPLACE, or ROLLBACK)",
      ),
    returning: z
      .preprocess(
        coerceReturning,
        z.union([z.boolean(), z.array(z.string())]).optional(),
      )
      .describe("Columns to return, or true for all columns"),
  }),
);
