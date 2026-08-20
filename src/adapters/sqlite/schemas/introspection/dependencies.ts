/* eslint-disable */
// @ts-nocheck
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const ColumnChangeSchema = z.object({
  type: z.enum([
    "column_added",
    "column_removed",
    "column_type_changed",
    "column_nullable_changed",
    "column_pk_changed",
    "column_default_changed",
  ]),
  column: z.string().optional(),
  baseline: z.string().optional(),
  target: z.string().optional(),
});

const SqlBodyChangeSchema = z.object({
  name: z.string(),
  table: z.string().optional(),
  baselineSql: z.string(),
  targetSql: z.string(),
});

const NamedWithTableSchema = z.object({
  name: z.string(),
  table: z.string(),
});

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
          toColumn: z.string(),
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

export const DependencyGraphSchema = z
  .object({
    table: z
      .string()
      .optional()
      .describe("Optional table name to filter the graph"),
    includeRowCounts: z
      .boolean()
      .optional()
      .describe("Include row counts per table (default: true)"),
    nodesOnly: z
      .boolean()
      .optional()
      .describe(
        "Return only nodes without edges for a lightweight response (default: false)",
      ),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables from results (default: true)",
      ),
  })
  .default({});

export type DependencyGraphInput = z.infer<typeof DependencyGraphSchema>;

export const TopologicalSortSchema = z
  .object({
    direction: z
      .enum(["create", "drop"])
      .optional()
      .describe(
        "Sort direction: 'create' = dependencies first, 'drop' = dependents first (default: create)",
      ),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables from results (default: true)",
      ),
  })
  .default({});

export type TopologicalSortInput = z.infer<typeof TopologicalSortSchema>;

export const CascadeSimulatorSchema = z
  .object({
    table: z
      .string()
      .optional()
      .default("")
      .describe("Table name to simulate deletion from"),
    operation: z
      .preprocess(
        (val) => (typeof val === "string" ? val.toUpperCase() : val),
        z.enum(["DELETE", "DROP", "TRUNCATE"])
      )
      .optional()
      .describe("Operation to simulate (default: DELETE)"),
    compact: z
      .boolean()
      .optional()
      .describe(
        "Omit path arrays from affected entries to reduce payload (default: false)",
      ),
  })
  .default({ table: "" });

export type CascadeSimulatorInput = z.infer<typeof CascadeSimulatorSchema>;

