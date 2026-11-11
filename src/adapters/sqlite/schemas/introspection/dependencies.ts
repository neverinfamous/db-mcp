import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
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
export const DependencyGraphOutputSchema = z
  .object({
    success: z.boolean(),
    nodes: z
      .array(z.object({ table: z.string(), rowCount: z.number().optional() }))
      .optional(),
    edges: z
      .array(
        z.object({
          from: z.string(),
          to: z.string(),
          fromColumn: z.string(),
          toColumn: z.string().nullable(),
          onDelete: z.string(),
          onUpdate: z.string(),
        }),
      )
      .optional(),
    circularDependencies: z.array(z.array(z.string())).optional(),
    stats: z
      .object({
        totalTables: z.number(),
        totalRelationships: z.number(),
        rootTables: z.array(z.string()),
        leafTables: z.array(z.string()),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TopologicalSortOutputSchema = z
  .object({
    success: z.boolean(),
    order: z
      .array(
        z.object({
          table: z.string(),
          level: z.number(),
          dependencies: z.array(z.string()),
        }),
      )
      .optional(),
    direction: z.string().optional(),
    hasCycles: z.boolean().optional(),
    cycles: z.array(z.array(z.string())).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const CascadeSimulatorOutputSchema = z
  .object({
    success: z.boolean(),
    sourceTable: z.string().optional(),
    operation: z.string().optional(),
    affectedTables: z
      .array(
        z.object({
          table: z.string(),
          action: z.string(),
          estimatedRows: z.number().optional(),
          path: z.array(z.string()).optional(),
          depth: z.number(),
        }),
      )
      .optional(),
    severity: z.enum(["low", "medium", "high", "critical"]).optional(),
    stats: z
      .object({
        totalTablesAffected: z.number(),
        cascadeActions: z.number(),
        blockingActions: z.number(),
        setNullActions: z.number(),
        maxDepth: z.number(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const unwrapSingleStringOrSchemaTuple = (val: unknown): unknown => {
  if (val === null) return undefined;
  const items =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? val
        : undefined;
  if (items !== undefined) {
    if (items.length === 1 && typeof items[0] === "string") {
      return items[0];
    }
    if (
      items.length === 2 &&
      typeof items[0] === "string" &&
      typeof items[1] === "string"
    ) {
      const s0 = items[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const s1 = items[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      if (["main", "temp"].includes(s0.toLowerCase())) {
        return s0.toLowerCase() === "main" ? items[1] : `${s0}.${items[1]}`;
      }
      if (["main", "temp"].includes(s1.toLowerCase())) {
        return s1.toLowerCase() === "main" ? items[0] : `${s1}.${items[0]}`;
      }
    }
  }
  return val;
};

// [INVARIANT]: Keep top-level schemas as z.object(...) without trailing .default({})
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list.
export const DependencyGraphSchema = z
  .object({
    table: z
      .preprocess(
        unwrapSingleStringOrSchemaTuple,
        z.string().trim().min(1, "Table name cannot be empty").optional(),
      )
      .describe("Optional table name to filter the graph"),
    includeRowCounts: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe("Include row counts per table (default: true)")
    ),
    nodesOnly: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Return only nodes without edges for a lightweight response (default: false)",
        )
    ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables from results (default: true)",
        )
    ),
  })
  .strict();

export type DependencyGraphInput = z.infer<typeof DependencyGraphSchema>;

export const TopologicalSortSchema = z
  .object({
    direction: z
      .preprocess(
        (val) => {
          const unwrapped = unwrapSingleStringOrSchemaTuple(val);
          if (unwrapped === null) return undefined;
          if (typeof unwrapped === "string") {
            const lower = unwrapped
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
              .replace(/[\s_]+/g, " ");
            if (lower === "create table" || lower === "create tables") {
              return "create";
            }
            if (lower === "drop table" || lower === "drop tables") {
              return "drop";
            }
            return lower;
          }
          return unwrapped;
        },
        z.enum(["create", "drop"]).optional(),
      )
      .optional()
      .describe(
        "Sort direction: 'create' = dependencies first, 'drop' = dependents first (default: create)",
      ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables from results (default: true)",
        )
    ),
  })
  .strict();

export type TopologicalSortInput = z.infer<typeof TopologicalSortSchema>;

export const CascadeSimulatorSchema = z
  .object({
    table: z
      .preprocess(
        (val) => (val === null ? val : unwrapSingleStringOrSchemaTuple(val)),
        z.string().trim().min(1, "Table name is required"),
      )
      .describe("Table name to simulate deletion from"),
    operation: z
      .preprocess(
        (val) => {
          const unwrapped = unwrapSingleStringOrSchemaTuple(val);
          if (unwrapped === null) return undefined;
          if (typeof unwrapped === "string") {
            const upper = unwrapped
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toUpperCase()
              .replace(/\s+/g, " ");
            if (upper === "DROP TABLE") return "DROP";
            if (upper === "DELETE FROM" || upper === "DEL" || upper === "REMOVE") return "DELETE";
            if (upper === "TRUNC") return "TRUNCATE";
            if (upper === "UPD") return "UPDATE";
            return upper;
          }
          return unwrapped;
        },
        z.enum(["DELETE", "DROP", "TRUNCATE", "UPDATE"]).optional(),
      )
      .optional()
      .describe("Operation to simulate (default: DELETE)"),
    compact: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Omit path arrays from affected entries to reduce payload (default: false)",
        )
    ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables from results (default: true)",
        )
    ),
    includeEstimatedRows: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Include estimated row counts for affected tables (default: true)",
        )
    ),
  })
  .strict();

export type CascadeSimulatorInput = z.infer<typeof CascadeSimulatorSchema>;

