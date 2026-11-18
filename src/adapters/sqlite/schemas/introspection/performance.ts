import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { coerceBoolean } from "./risks-and-storage.js";

export {
  MigrationRisksCodeModeValidationSchema,
  MigrationRisksDirectPostPreprocessSchema,
  MigrationRisksOutputSchema,
  MigrationRisksPostPreprocessSchema,
  MigrationRisksSchema,
  MigrationRisksValidationSchema,
  type MigrationRisksInput,
  StorageAnalysisCodeModeValidationSchema,
  StorageAnalysisDirectPostPreprocessSchema,
  StorageAnalysisOutputSchema,
  StorageAnalysisPostPreprocessSchema,
  StorageAnalysisSchema,
  StorageAnalysisValidationSchema,
  type StorageAnalysisInput,
} from "./risks-and-storage.js";

export const IndexAuditOutputSchema = z
  .object({
    success: z.boolean(),
    totalIndexes: z.number().optional(),
    findings: z
      .array(
        z.object({
          type: z.enum(["redundant", "missing_fk_index", "unindexed_large_table", "missing_composite_index", "invalid_query"]),
          severity: z.enum(["info", "warning", "error"]),
          table: z.string().optional(),
          index: z.string().optional(),
          redundantOf: z.string().optional(),
          column: z.string().optional(),
          suggestion: z.string(),
        }),
      )
      .optional(),
    summary: z
      .object({
        redundant: z.number(),
        missingFk: z.number(),
        unindexedLarge: z.number(),
        missingComposite: z.number().optional(),
        invalidQuery: z.number().optional(),
        total: z.number(),
        totalIndexes: z.number().optional(),
        redundantIndexes: z.number().optional(),
        missingFkIndexes: z.number().optional(),
        unindexedLargeTables: z.number().optional(),
        healthScore: z.number().optional(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const QueryPlanOutputSchema = z
  .object({
    success: z.boolean(),
    sql: z.string().optional(),
    plan: z
      .array(
        z.object({
          id: z.number(),
          parent: z.number(),
          detail: z.string(),
          scanType: z.enum(["full_scan", "index_scan", "covering_index", "search", "subquery", "compound", "other"]).optional(),
          table: z.string().optional(),
        }),
      )
      .optional(),
    analysis: z
      .object({
        fullScans: z.array(z.string()),
        indexScans: z.array(z.string()),
        coveringIndexes: z.array(z.string()),
        estimatedEfficiency: z.enum(["good", "moderate", "poor"]),
      })
      .optional(),
    suggestions: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const coerceBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    return Array.from(val as Iterable<unknown>);
  }
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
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
        if (Array.isArray(parsed) || (typeof parsed === "object" && parsed !== null)) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for parameters
      }
    }
  }
  return val;
};

const coerceSingleString = (val: unknown): unknown => {
  if (val === null) return undefined;
  const arr = Array.isArray(val)
    ? val
    : val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : undefined;
  return arr?.length === 1 && typeof arr[0] === "string" ? arr[0] : val;
};

// [INVARIANT]: Keep top-level registration schemas as pure z.object(...).strict()
// with zero .default(...) injectors so McpServer.normalizeObjectSchema() emits full
// JSON Schema properties in tools/list without mutating alias payloads during pre-parse.
export const QueryPlanSchema = z
  .object({
    sql: z
      .preprocess(coerceSingleString, z.string().optional())
      .describe(
        "SQL query to analyze (SELECT/WITH/UPDATE/DELETE/INSERT/REPLACE/VALUES)",
      ),
    query: z
      .preprocess(coerceSingleString, z.string().optional())
      .describe("Legacy alias for sql"),
    parameters: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters to bind to the query"),
  })
  .strict();

export const QueryPlanValidationSchema = z.preprocess(
  (val: unknown) => (val === undefined ? {} : val),
  QueryPlanSchema,
);

export type QueryPlanInput = z.infer<typeof QueryPlanSchema>;

const coerceLowerEnum = (val: unknown): unknown => {
  if (val === null) return undefined;
  return typeof val === "string"
    ? val.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase()
    : val;
};

const isBlankOrQuotedEmptySql = (v: unknown): boolean =>
  typeof v === "string" && v.trim().replace(/^([`"'])(.*)\1$/, "$2").trim() === "";

const coerceQueryItem = (item: unknown): unknown => {
  if (typeof item === "string") {
    const trimmed = item.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          ("sql" in parsed || "query" in parsed || "statement" in parsed)
        ) {
          return coerceQueryItem(parsed);
        }
      } catch { /* Fall through */ }
    }
    return item;
  }
  if (typeof item === "object" && item !== null && !Array.isArray(item)) {
    const obj: Record<string, unknown> =
      item instanceof Map || Object.prototype.toString.call(item) === "[object Map]"
        ? Object.fromEntries(Array.from((item as Map<unknown, unknown>).entries(), ([k, v]) => [String(k), v]))
        : { ...item };
    const sqlEmpty = isBlankOrQuotedEmptySql(obj["sql"]);
    if (obj["sql"] === undefined || obj["sql"] === null || sqlEmpty) {
      if (typeof obj["query"] === "string" && (!sqlEmpty || !isBlankOrQuotedEmptySql(obj["query"]))) {
        obj["sql"] = obj["query"];
      } else if (typeof obj["statement"] === "string" && (!sqlEmpty || !isBlankOrQuotedEmptySql(obj["statement"]))) {
        obj["sql"] = obj["statement"];
      }
    }
    Reflect.deleteProperty(obj, "query");
    Reflect.deleteProperty(obj, "statement");
    if (obj["parameters"] === undefined || obj["parameters"] === null) {
      const altParams = obj["params"] ?? obj["queryParams"] ?? obj["query_params"] ?? obj["values"] ?? obj["args"];
      if (altParams !== undefined && altParams !== null) obj["parameters"] = altParams;
      else Reflect.deleteProperty(obj, "parameters");
    }
    for (const k of ["params", "queryParams", "query_params", "values", "args"]) Reflect.deleteProperty(obj, k);
    return obj;
  }
  return item;
};

const unwrapQueryItems = (items: readonly unknown[]): unknown[] => {
  const out: unknown[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            out.push(...unwrapQueryItems(parsed));
            continue;
          }
        } catch { /* Fall through */ }
      }
    } else if (Array.isArray(item)) {
      out.push(...unwrapQueryItems(item));
      continue;
    } else if (item instanceof Set || Object.prototype.toString.call(item) === "[object Set]") {
      out.push(...unwrapQueryItems(Array.from(item as Iterable<unknown>)));
      continue;
    }
    out.push(coerceQueryItem(item));
  }
  return out;
};

const coerceQueriesToAnalyze = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") return unwrapQueryItems([val]);
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    return unwrapQueryItems(Array.from(val as Iterable<unknown>));
  }
  if (typeof val === "object" && !Array.isArray(val)) return [coerceQueryItem(val)];
  if (Array.isArray(val)) return unwrapQueryItems(val);
  return val;
};

// [INVARIANT]: Keep top-level schemas as pure z.object(...).strict() without trailing .default({})
// or field-level .default(...) so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list.
export const IndexAuditSchema = z
  .object({
    table: z
      .preprocess(coerceSingleString, z.string().optional())
      .describe("Optional table name to audit (default: all tables)"),
    schema: z
      .preprocess(coerceSingleString, z.string().optional())
      .describe("Optional database schema name (default: 'main')"),
    excludeSystemTables: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Exclude SpatiaLite system tables from audit findings (default: true)"),
    minSeverity: z
      .preprocess(coerceLowerEnum, z.enum(["info", "warning", "error"]).optional())
      .describe("Minimum severity to include in findings (default: all). Reduces payload for large databases."),
    recommendComposite: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Analyze queriesToAnalyze to recommend composite/partial indexes"),
    queriesToAnalyze: z
      .preprocess(
        coerceQueriesToAnalyze,
        z
          .array(
            z.union([
              z.string(),
              z
                .object({
                  sql: z.string().describe("The SQL query string to analyze"),
                  parameters: z
                    .preprocess(
                      coerceBindParams,
                      z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
                    )
                    .describe("Optional parameters to bind to the query"),
                })
                .strict(),
            ]),
          )
          .max(50, "Maximum 50 queries can be analyzed at once")
          .optional(),
      )
      .describe("Queries to analyze using EXPLAIN QUERY PLAN (used if recommendComposite is true, max 50). Can be string or {sql, parameters}."),
  })
  .strict();

export const IndexAuditValidationSchema = z.preprocess(
  (val: unknown) => (val === undefined ? {} : val),
  IndexAuditSchema,
);

export type IndexAuditInput = z.infer<typeof IndexAuditSchema>;


