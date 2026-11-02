import { OptionalWhereConditionsSchema } from "./where.js";
/**
 * Core Tool Output Schemas (9 tools)
 */

import { z } from "zod";
import { RowRecordSchema } from "./common.js";
import { ErrorFieldsMixin } from "./error-mixin.js";
import { resolveAliases, resolveAliasesMoved } from "../types.js";
import { isRecord } from "../../../utils/type-guards.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim();
    if (trimmed === "") return undefined;
    if (/^[+-]?0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (isNaN(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/**
 * sqlite_read_query output
 */
export const ReadQueryOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z.array(RowRecordSchema).optional(),
    nextCursor: z.string().optional(),
    executionTimeMs: z.number().optional(),
    streamed: z.boolean().optional(),
    chunksEmitted: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_write_query output
 */
export const WriteQueryOutputSchema = z
  .object({
    success: z.boolean(),
    rowsAffected: z.number().optional(),
    rows: z.array(RowRecordSchema).optional(),
    executionTimeMs: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);



/**
 * sqlite_count output
 */
export const CountOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    executionTimeMs: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_exists output
 */
export const ExistsOutputSchema = z
  .object({
    success: z.boolean(),
    exists: z.boolean().optional(),
    executionTimeMs: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Date Math Output
// =============================================================================

export const DateMathOutputSchema = z
  .object({
    success: z.boolean(),
    rows: z.array(z.record(z.string(), z.unknown())).optional(),
    count: z.number().optional(),
    executionTimeMs: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Input Schemas
// =============================================================================

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return val;
};

const coerceBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  ) {
    return Array.from(val as unknown as ArrayLike<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed) || isRecord(parsed)) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for params
      }
    }
  }
  return val;
};

export const ReadQuerySchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      sql: "query",
      statement: "query",
      parameters: "params",
      values: "params",
      args: "params",
      queryParams: "params",
      query_params: "params",
      maxRows: "limit",
      max_rows: "limit",
      maxResults: "limit",
      max_results: "limit",
      chunk_size: "chunkSize",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      if (target["sql"] === null) delete target["sql"];
      if (target["params"] === null) delete target["params"];
      if (target["cursor"] === null) delete target["cursor"];
      if (target["stream"] === null) delete target["stream"];
      if (target["chunkSize"] === null) delete target["chunkSize"];
      if (target["limit"] === null) delete target["limit"];
      return target;
    }
    return resolved;
  },
  z.object({
    query: z.string().default("").describe("SELECT query to execute"), sql: z.string().optional().describe("Alias for query"),
  params: z
    .preprocess(
      coerceBindParams,
      z
        .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
        .optional(),
    )
    .describe("Query parameters for prepared statements (array or object)"),
  cursor: z.string().optional().describe("Opaque cursor for pagination"),
  stream: z.preprocess(
    coerceBoolean,
    z.boolean()
      .optional()
      .default(false)
  ).describe(
      "Stream results row-by-row via MCP progress notifications instead of returning all rows in the response. " +
        "Requires a progressToken in the request _meta. Falls back to normal behavior if unavailable. " +
        "The final response contains rowCount and metadata but not the rows themselves.",
    ),
  chunkSize: z.preprocess(
    coerceNumber,
    z.number()
      .int()
      .positive()
      .optional()
  ).describe(
      "When streaming, the number of rows to include in each progress notification chunk (default 10)",
    ),
  limit: z
    .preprocess(
      coerceNumber,
      z.number().int().min(1).max(2000).optional().default(50)
    )
    .describe("Maximum number of rows to return (default: 50, max: 2000)"),
}));

export const WriteQuerySchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      sql: "query",
      statement: "query",
      parameters: "params",
      values: "params",
      args: "params",
      queryParams: "params",
      query_params: "params",
      version: "expectedVersion",
      expected_version: "expectedVersion",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      if (target["sql"] === null) delete target["sql"];
      if (target["params"] === null) delete target["params"];
      if (target["expectedVersion"] === null) delete target["expectedVersion"];
      return target;
    }
    return resolved;
  },
  z.object({
    query: z.string().default("").describe("INSERT/UPDATE/DELETE query to execute"), sql: z.string().optional().describe("Alias for query"),
  params: z
    .preprocess(
      coerceBindParams,
      z
        .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
        .optional(),
    )
    .describe("Query parameters for prepared statements (array or object)"),
  expectedVersion: z.preprocess(
    coerceNumber,
    z
      .number()
      .refine((n) => Number.isInteger(n), { message: "Must be an integer" })
      .refine((n) => n >= 1, {
        message: "expectedVersion must be at least 1",
      })
      .refine(
        (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
        {
          message:
            "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
        },
      )
      .optional()
      .describe(
        "If set and rowsAffected is 0, throws ConflictError instead of returning silently. Use with manual WHERE _version = ? guards.",
      ),
  ),
}));




// =============================================================================
// Types
// =============================================================================

export type ReadQueryInput = z.infer<typeof ReadQuerySchema>;
export type WriteQueryInput = z.infer<typeof WriteQuerySchema>;

const parseColumnListString = (raw: string): string[] | undefined => {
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

const coerceSetToArray = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  return val;
};

const coerceColumnList = (val: unknown): unknown => {
  const unpacked = coerceSetToArray(val);
  if (typeof unpacked === "string") {
    return parseColumnListString(unpacked) ?? unpacked;
  }
  return unpacked;
};

const coerceReturning = (val: unknown): unknown => {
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

const applySchemaToTable = (target: Record<string, unknown>): void => {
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

const coerceRowRecord = (val: unknown): unknown => {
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

const coerceBatchRows = (val: unknown): unknown => {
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

// =============================================================================
// BatchInsert Schema
// =============================================================================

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

const unwrapSingleStringIdentifiers = (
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

const preprocessFilterParams = (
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

// =============================================================================
// Count Schema
// =============================================================================

export const CountSchema = z.preprocess(
  (val) =>
    preprocessFilterParams(val, {
      columnName: "column",
      column_name: "column",
      col: "column",
      field: "column",
      valueColumn: "column",
      value_column: "column",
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
    z.boolean().optional()
  ).describe("Count distinct values of the specified column"),
}));

// =============================================================================
// Exists Schema
// =============================================================================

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
}));

// =============================================================================
// Truncate Schema
// =============================================================================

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

// =============================================================================
// Date and Time Math Schemas
// =============================================================================

const DATE_UNIT_ALIASES: Record<string, string> = {
  day: "days",
  days: "days",
  d: "days",
  month: "months",
  months: "months",
  year: "years",
  years: "years",
  y: "years",
  hour: "hours",
  hours: "hours",
  h: "hours",
  hr: "hours",
  hrs: "hours",
  minute: "minutes",
  minutes: "minutes",
  min: "minutes",
  mins: "minutes",
  second: "seconds",
  seconds: "seconds",
  sec: "seconds",
  secs: "seconds",
  s: "seconds",
};

const coerceDateUnit = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    return DATE_UNIT_ALIASES[lower] ?? lower;
  }
  return val;
};

const coerceSelectColumns = (val: unknown): unknown => {
  const unpacked = coerceSetToArray(val);
  if (typeof unpacked === "string") {
    const trimmed = unpacked.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // fall through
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

      if (hasUnquotedComma) {
        parts.push(current.trim());
        return parts;
      }
    }
    return [unpacked];
  }
  return unpacked;
};

const splitUnquotedDots = (ref: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}/;
const NUMERIC_LITERAL_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

const inferTableFromQualifiedColumns = (
  target: Record<string, unknown>,
  colKeys: readonly string[],
): void => {
  if (target["table"] !== undefined && target["table"] !== null) {
    return;
  }
  for (const key of colKeys) {
    const rawCol = target[key];
    if (typeof rawCol !== "string") continue;
    const trimmed = rawCol.trim();
    if (
      trimmed === "" ||
      !trimmed.includes(".") ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      NUMERIC_LITERAL_REGEX.test(trimmed) ||
      ISO_DATE_PREFIX_REGEX.test(trimmed)
    ) {
      continue;
    }
    let dotParts = splitUnquotedDots(trimmed);
    if (
      dotParts.length === 1 &&
      ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      const inner = unquoteIdentifier(trimmed).trim();
      if (
        inner.includes(".") &&
        !NUMERIC_LITERAL_REGEX.test(inner) &&
        !ISO_DATE_PREFIX_REGEX.test(inner)
      ) {
        dotParts = splitUnquotedDots(inner);
      }
    }
    if (
      dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== ""
    ) {
      target["table"] = dotParts[0];
      applySchemaToTable(target);
      return;
    }
    if (
      dotParts.length === 3 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== "" &&
      dotParts[2] !== undefined &&
      dotParts[2] !== ""
    ) {
      target["table"] = `${dotParts[0]}.${dotParts[1]}`;
      applySchemaToTable(target);
      return;
    }
  }
};

export const DateAddSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      col: "column",
      columnName: "column",
      column_name: "column",
      field: "column",
      maxResults: "limit",
      max_results: "limit",
      maxRows: "limit",
      max_rows: "limit",
    });
    if (!isRecord(resolved)) return resolved;
    const copy = { ...resolved };
    if (copy["columns"] !== undefined) {
      copy["columns"] = coerceSelectColumns(copy["columns"]);
    }
    let consumedColumnsAsOperand = false;
    if (
      copy["column"] === undefined &&
      Array.isArray(copy["columns"]) &&
      copy["columns"].length === 1
    ) {
      copy["column"] = copy["columns"][0];
      consumedColumnsAsOperand = true;
    }
    inferTableFromQualifiedColumns(copy, ["column"]);
    if (copy["selectColumns"] === undefined) {
      if (!consumedColumnsAsOperand && copy["columns"] !== undefined) {
        copy["selectColumns"] = copy["columns"];
      } else if (copy["returnColumns"] !== undefined) {
        copy["selectColumns"] = copy["returnColumns"];
      } else if (copy["select"] !== undefined) {
        copy["selectColumns"] = copy["select"];
      } else if (copy["cols"] !== undefined) {
        copy["selectColumns"] = copy["cols"];
      } else if (copy["fields"] !== undefined) {
        copy["selectColumns"] = copy["fields"];
      } else if (copy["columnNames"] !== undefined) {
        copy["selectColumns"] = copy["columnNames"];
      }
    }
    return copy;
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
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column containing date/time values"),
    columnName: z.string().optional().describe("Alias for column"),
    amount: z.preprocess(
      coerceNumber,
      z.number().describe("Amount of time to add (use negative to subtract)"),
    ),
    unit: z
      .preprocess(
        coerceDateUnit,
        z.enum(["days", "months", "years", "hours", "minutes", "seconds"]),
      )
      .describe("Time unit"),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(50),
      )
      .describe("Maximum number of rows to return (default: 50)"),
    selectColumns: z
      .preprocess(
        coerceSelectColumns,
        z
          .array(
            z
              .string()
              .min(1, "Select column name cannot be empty")
              .refine((c) => c.trim().length > 0, {
                message: "Select column name cannot be empty",
              }),
          )
          .optional(),
      )
      .describe(
        "Specific columns to return in addition to the computed result. By default, only the computed result is returned.",
      ),
  }),
);

export const DateDiffSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      col1: "column1",
      col2: "column2",
      columnName1: "column1",
      columnName2: "column2",
      startColumn: "column2",
      endColumn: "column1",
      maxResults: "limit",
      max_results: "limit",
      maxRows: "limit",
      max_rows: "limit",
    });
    if (!isRecord(resolved)) return resolved;
    const copy = { ...resolved };
    if (copy["columns"] !== undefined) {
      copy["columns"] = coerceSelectColumns(copy["columns"]);
    }
    let consumedColumnsAsOperands = false;
    if (
      copy["column1"] === undefined &&
      copy["column2"] === undefined &&
      Array.isArray(copy["columns"]) &&
      copy["columns"].length === 2
    ) {
      copy["column1"] = copy["columns"][0];
      copy["column2"] = copy["columns"][1];
      consumedColumnsAsOperands = true;
    }
    inferTableFromQualifiedColumns(copy, ["column1", "column2"]);
    if (copy["selectColumns"] === undefined) {
      if (!consumedColumnsAsOperands && copy["columns"] !== undefined) {
        copy["selectColumns"] = copy["columns"];
      } else if (copy["returnColumns"] !== undefined) {
        copy["selectColumns"] = copy["returnColumns"];
      } else if (copy["select"] !== undefined) {
        copy["selectColumns"] = copy["select"];
      } else if (copy["cols"] !== undefined) {
        copy["selectColumns"] = copy["cols"];
      } else if (copy["fields"] !== undefined) {
        copy["selectColumns"] = copy["fields"];
      } else if (copy["columnNames"] !== undefined) {
        copy["selectColumns"] = copy["columnNames"];
      }
    }
    return copy;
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
    column1: z
      .string()
      .min(1, "First date/time column is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("First date/time column"),
    column2: z
      .string()
      .min(1, "Second date/time column is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Second date/time column (column1 - column2)"),
    unit: z
      .preprocess(
        coerceDateUnit,
        z.enum(["days", "hours", "minutes", "seconds"]),
      )
      .describe("Unit for the difference result"),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(50),
      )
      .describe("Maximum number of rows to return (default: 50)"),
    selectColumns: z
      .preprocess(
        coerceSelectColumns,
        z
          .array(
            z
              .string()
              .min(1, "Select column name cannot be empty")
              .refine((c) => c.trim().length > 0, {
                message: "Select column name cannot be empty",
              }),
          )
          .optional(),
      )
      .describe(
        "Specific columns to return in addition to the computed result. By default, only the computed result is returned.",
      ),
  }),
);



// =============================================================================
// OCC / Versioning Schemas
// =============================================================================

export const EnableVersioningSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliases(val, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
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
      if (target["tableName"] !== undefined && typeof target["tableName"] !== "string") {
        delete target["tableName"];
      }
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
      .describe("Name of the table to enable versioning for"),
    tableName: z.string().optional().describe("Alias for table"),
  })
);

export const EnableVersioningOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    alreadyEnabled: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const DisableVersioningSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliases(val, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      if_exists: "ifExists",
      ignoreMissing: "ifExists",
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
      if (target["tableName"] !== undefined && typeof target["tableName"] !== "string") {
        delete target["tableName"];
      }
      if (target["ifExists"] === null) delete target["ifExists"];
      if (target["if_exists"] === null) delete target["if_exists"];
      if (target["ignoreMissing"] === null) delete target["ignoreMissing"];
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
      .describe("Name of the table to disable versioning for"),
    tableName: z.string().optional().describe("Alias for table"),
    ifExists: z.preprocess(coerceBoolean, z.boolean().optional().default(false)),
  })
);

export const DisableVersioningOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const CheckVersionSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      id: "rowId",
      row_id: "rowId",
      id_column: "idColumn",
      column: "idColumn",
      columnName: "idColumn",
      pk: "idColumn",
      primaryKey: "idColumn",
    });
    if (!isRecord(resolved)) return resolved;
    const copy = { ...resolved };
    inferTableFromQualifiedColumns(copy, ["idColumn"]);
    return copy;
  },
  z
    .object({
      table: z
        .string()
        .min(1, "Table name is required")
        .refine((t) => t.trim().length > 0, {
          message: "Table name cannot be empty",
        })
        .describe("Table name"),
      tableName: z.string().optional().describe("Alias for table"),
      conditions: OptionalWhereConditionsSchema.describe(
        "WHERE conditions to locate the row (e.g. for composite keys)",
      ),
      whereClause: z
        .string()
        .refine((w) => w.trim().length > 0, {
          message: "WHERE clause cannot be empty",
        })
        .optional()
        .describe(
          "Optional WHERE clause string (use conditions for structured filters)",
        ),
      rowId: z
        .union([
          z.number().refine((n) => Number.isFinite(n), {
            message: "rowId must be a finite number",
          }),
          z.string(),
          z.bigint(),
        ])
        .optional()
        .describe("Primary key or rowid value of the row"),
      idColumn: z
        .string()
        .min(1, "idColumn cannot be empty")
        .refine((c) => c.trim().length > 0, {
          message: "idColumn cannot be empty",
        })
        .optional()
        .describe("Name of the primary key column (default: 'rowid')"),
    })
    .refine(
      (data) => {
        const hasConditions =
          (data.conditions?.length ?? 0) > 0 ||
          (data.whereClause !== undefined && data.whereClause.trim().length > 0);
        const hasRowId = data.rowId !== undefined;
        return (hasConditions && !hasRowId) || (!hasConditions && hasRowId);
      },
      {
        message:
          "Provide exactly one of non-empty 'conditions' or 'rowId' to identify the row, but not both",
      },
    ),
);

export const CheckVersionOutputSchema = z
  .object({
    success: z.boolean(),
    version: z.number().optional(),
    row: RowRecordSchema.optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const ConditionalUpdateSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      values: "data",
      set: "data",
      updates: "data",
      version: "expectedVersion",
      expected_version: "expectedVersion",
      id: "rowId",
      row_id: "rowId",
      id_column: "idColumn",
      column: "idColumn",
      columnName: "idColumn",
      pk: "idColumn",
      primaryKey: "idColumn",
    });
    if (!isRecord(resolved)) return resolved;
    const copy: Record<string, unknown> = { ...resolved };
    if (copy["data"] !== undefined) {
      copy["data"] = coerceRowRecord(copy["data"]);
    }
    if (copy["expectedVersion"] === undefined && isRecord(copy["data"])) {
      const dataObj = { ...copy["data"] };
      if ("expectedVersion" in dataObj && Object.keys(dataObj).length > 1) {
        copy["expectedVersion"] = dataObj["expectedVersion"];
        delete dataObj["expectedVersion"];
        copy["data"] = dataObj;
      } else if (
        "expected_version" in dataObj &&
        Object.keys(dataObj).length > 1
      ) {
        copy["expectedVersion"] = dataObj["expected_version"];
        delete dataObj["expected_version"];
        copy["data"] = dataObj;
      }
    }
    inferTableFromQualifiedColumns(copy, ["idColumn"]);
    return copy;
  },
  z
    .object({
      table: z
        .string()
        .min(1, "Table name is required")
        .refine((t) => t.trim().length > 0, {
          message: "Table name cannot be empty",
        })
        .describe("Table name"),
      tableName: z.string().optional().describe("Alias for table"),
      data: z
        .preprocess(
          coerceRowRecord,
          z
            .record(z.string(), z.unknown())
            .refine(
              (d) =>
                !Object.keys(d).some(
                  (k) =>
                    unquoteIdentifier(k).trim().toLowerCase() === "_version",
                ),
              {
                message:
                  "Cannot manually update _version column. It is managed automatically by OCC triggers.",
              },
            )
            .refine((d) => Object.values(d).some((v) => v !== undefined), {
              message: "Update data cannot be empty",
            }),
        )
        .describe("Column-value pairs to update"),
      conditions: OptionalWhereConditionsSchema.describe(
        "WHERE conditions to locate the row (e.g. id = 1)",
      ),
      whereClause: z
        .string()
        .refine((w) => w.trim().length > 0, {
          message: "WHERE clause cannot be empty",
        })
        .optional()
        .describe(
          "Optional WHERE clause string (use conditions for structured filters)",
        ),
      rowId: z
        .union([
          z.number().refine((n) => Number.isFinite(n), {
            message: "rowId must be a finite number",
          }),
          z.string(),
          z.bigint(),
        ])
        .optional()
        .describe("Primary key or rowid value of the row"),
      idColumn: z
        .string()
        .min(1, "idColumn cannot be empty")
        .refine((c) => c.trim().length > 0, {
          message: "idColumn cannot be empty",
        })
        .optional()
        .describe("Name of the primary key column (default: 'rowid')"),
      expectedVersion: z
        .preprocess(
          coerceNumber,
          z
            .number()
            .refine((n) => Number.isInteger(n), {
              message: "Must be an integer",
            })
            .refine(
              (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
              {
                message:
                  "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
              },
            ),
        )
        .describe(
          "The _version value expected to be currently in the database",
        ),
    })
    .refine(
      (data) => {
        const hasConditions =
          (data.conditions?.length ?? 0) > 0 ||
          (data.whereClause !== undefined && data.whereClause.trim().length > 0);
        const hasRowId = data.rowId !== undefined;
        return (hasConditions && !hasRowId) || (!hasConditions && hasRowId);
      },
      {
        message:
          "Conditions are required to identify the row (provide non-empty 'conditions', 'whereClause', or 'rowId', but do not combine 'rowId' with 'conditions'/'whereClause')",
      },
    ),
);

export const ConditionalUpdateOutputSchema = z
  .object({
    success: z.boolean(),
    rowsAffected: z.number().optional(),
    currentVersion: z.number().optional(),
    newVersion: z.number().optional(),
    rows: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type EnableVersioningInput = z.infer<typeof EnableVersioningSchema>;
export type DisableVersioningInput = z.infer<typeof DisableVersioningSchema>;
export type CheckVersionInput = z.infer<typeof CheckVersionSchema>;
export type ConditionalUpdateInput = z.infer<typeof ConditionalUpdateSchema>;
