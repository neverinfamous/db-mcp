import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const coerceBindParams = (val: unknown): unknown => {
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
        if (
          Array.isArray(parsed) ||
          (typeof parsed === "object" && parsed !== null)
        ) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for parameters
      }
    }
  }
  return val;
};

export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceNumber(val[0]);
    return val;
  }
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
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceBoolean(val[0]);
    return val;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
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

// =============================================================================
// Performance Query & Index Inputs
// =============================================================================

// [INVARIANT]: Keep top-level registration schemas as pure .strict() ZodObjects with zero .default(...)
// so McpServer.normalizeObjectSchema() preserves properties, additionalProperties: false, and alias payloads in tools/list.
// Companion *ValidationSchema exports apply handler-side defaults after alias normalization.
export const ExplainQuerySchema = z
  .object({
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("The SQL query to explain"),
    sql: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    statement: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    parameters: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters for the query"),
    params: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Alias for parameters"),
  })
  .strict();

export const ExplainQueryValidationSchema = ExplainQuerySchema.extend({
  query: z
    .preprocess(nullToUndefined, z.string().default(""))
    .describe("The SQL query to explain"),
}).strict();
export type ExplainQueryInput = z.infer<typeof ExplainQueryValidationSchema>;

export const QueryCostSchema = z
  .object({
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("The SQL query to estimate cost for"),
    sql: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    statement: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    parameters: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters for the query"),
    params: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Alias for parameters"),
  })
  .strict();

export const QueryCostValidationSchema = QueryCostSchema.extend({
  query: z
    .preprocess(nullToUndefined, z.string().default(""))
    .describe("The SQL query to estimate cost for"),
}).strict();
export type QueryCostInput = z.infer<typeof QueryCostValidationSchema>;

const unwrapIndexHitRateInput = (val: unknown): unknown => {
  if (val === null || val === undefined) return {};
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return unwrapIndexHitRateInput(
      Object.fromEntries(val as Iterable<[unknown, unknown]>),
    );
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return unwrapIndexHitRateInput(Array.from(val as Iterable<unknown>));
  }
  const isBoolLike = (v: unknown): boolean =>
    typeof v === "boolean" ||
    v === 1 ||
    v === 0 ||
    v === 1n ||
    v === 0n ||
    (typeof v === "string" &&
      ["true", "false", "1", "0"].includes(
        v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
      ));
  const cleanSchemaStr = (s: string): string =>
    s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase();
  if (Array.isArray(val)) {
    const arr = val as unknown[];
    if (arr.length === 0) return {};
    if (arr.length === 1) {
      const first = arr[0];
      if (first === null || first === undefined) return {};
      if (typeof first === "object") return unwrapIndexHitRateInput(first);
      if (isBoolLike(first)) return { excludeSystemIndexes: first };
      if (
        typeof first === "string" &&
        ["main", "temp"].includes(cleanSchemaStr(first))
      ) {
        return { schema: first };
      }
      return { table: first };
    }
    const out: Record<string, unknown> = {};
    const strItems = arr.filter(
      (item): item is string => typeof item === "string" && !isBoolLike(item),
    );
    const firstStrIsSchema =
      strItems.length >= 2 &&
      (["main", "temp"].includes(cleanSchemaStr(strItems[0] ?? "")) ||
        (!(strItems[0] ?? "").includes(".") &&
          (strItems[1] ?? "").includes(".")));
    for (const item of arr) {
      if (item === null || item === undefined) continue;
      if (
        typeof item === "object" &&
        !Array.isArray(item) &&
        !(item instanceof Set)
      ) {
        Object.assign(out, unwrapIndexHitRateInput(item));
      } else if (isBoolLike(item) && out["excludeSystemIndexes"] === undefined) {
        out["excludeSystemIndexes"] = item;
      } else if (typeof item === "string") {
        if (strItems.length === 1 && ["main", "temp"].includes(cleanSchemaStr(item)) && out["schema"] === undefined) {
          out["schema"] = item;
        } else if (firstStrIsSchema) {
          if (out["schema"] === undefined) out["schema"] = item;
          else out["table"] ??= item;
        } else {
          if (out["table"] === undefined) out["table"] = item;
          else out["schema"] ??= item;
        }
      }
    }
    return unwrapIndexHitRateInput(out);
  }
  if (typeof val === "object") {
    const out: Record<string, unknown> = { ...(val as Record<string, unknown>) };
    const snakeAliases: [string, string][] = [
      ["table_name", "tableName"],
      ["exclude_system_indexes", "excludeSystemIndexes"],
      ["exclude_system", "excludeSystem"],
      ["include_system_indexes", "includeSystemIndexes"],
      ["include_system", "includeSystem"],
    ];
    for (const [snakeKey, camelKey] of snakeAliases) {
      if (snakeKey in out) {
        out[camelKey] ??= out[snakeKey];
        Reflect.deleteProperty(out, snakeKey);
      }
    }
    const fieldKeys = [
      "table",
      "tableName",
      "tbl",
      "name",
      "schema",
      "database",
      "db",
      "alias",
      "excludeSystemIndexes",
      "excludeSystem",
      "includeSystemIndexes",
      "includeSystem",
    ];
    for (const k of fieldKeys) {
      let fv = out[k];
      if (
        fv instanceof Set ||
        Object.prototype.toString.call(fv) === "[object Set]"
      ) {
        fv = Array.from(fv as Iterable<unknown>);
      }
      if (Array.isArray(fv)) {
        if (fv.length === 0) {
          Reflect.deleteProperty(out, k);
        } else if (fv.length === 1) {
          out[k] = fv[0];
        } else if (
          fv.length === 2 &&
          typeof fv[0] === "string" &&
          typeof fv[1] === "string"
        ) {
          const s0 = cleanSchemaStr(fv[0]);
          const s1 = cleanSchemaStr(fv[1]);
          if (["main", "temp"].includes(s0) && !["main", "temp"].includes(s1)) {
            out["schema"] ??= fv[0];
            out[k] = fv[1];
          } else {
            out[k] = fv[0];
            out["schema"] ??= fv[1];
          }
        }
      }
    }
    return out;
  }
  return val;
};

// [INVARIANT] Keep registration schema as top-level ZodObject (.strict()) so
// MCP SDK tools/list exposes all properties and additionalProperties: false.
export const IndexHitRateSchema = z
  .object({
    table: z.preprocess(nullToUndefined, z.string().optional()).describe("Optional table to filter by"),
    tableName: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    tbl: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    name: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    schema: z.preprocess(nullToUndefined, z.string().optional()).describe("Optional database schema (default: main)"),
    database: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    db: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    alias: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    excludeSystemIndexes: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Exclude internal SQLite, FTS, and SpatiaLite system indexes"),
    excludeSystem: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemIndexes"),
    includeSystem: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemIndexes"),
  })
  .strict();
export const IndexHitRateValidationSchema = z.preprocess(
  unwrapIndexHitRateInput,
  IndexHitRateSchema,
);
export type IndexHitRateInput = z.infer<typeof IndexHitRateSchema>;

// =============================================================================
// Performance Query & Index Outputs
// =============================================================================

export const PerformanceExplainQueryOutputSchema = z
  .object({
    success: z.boolean(),
    query: z.string().optional(),
    plan: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const PerformanceQueryCostOutputSchema = z
  .object({
    success: z.boolean(),
    query: z.string().optional(),
    estimatedRows: z.number().optional(),
    cost: z.number().optional(),
    plan: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const PerformanceIndexHitRateOutputSchema = z
  .object({
    success: z.boolean(),
    hitRates: z
      .array(
        z.object({
          table: z.string().nullable().optional(),
          index: z.string().nullable().optional(),
          stat: z.string().nullable().optional(),
        }),
      )
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);
