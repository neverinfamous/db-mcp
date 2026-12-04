import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  INVALID_GRAPH_DIRECT_INPUT,
  coerceGraphBoolean as coerceBoolean,
  directGraphNullToUndefined,
  normalizeCascadeOperation,
  normalizeTopologicalDirection,
  preprocessCascadeSimulatorDirectInput,
  preprocessDependencyGraphDirectInput,
  preprocessGraphCodeModeContainer,
  preprocessTopologicalSortDirectInput,
  unwrapSingleStringOrSchemaTuple,
} from "./dependencies-preprocess.js";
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

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list
// and Direct MCP validates literal inputs deterministically.
export const DependencyGraphSchema = z
  .object({
    table: z
      .preprocess(directGraphNullToUndefined, z.string().optional())
      .describe("Optional table name to filter the graph"),
    includeRowCounts: z
      .preprocess(directGraphNullToUndefined, z.boolean().optional())
      .describe("Include row counts per table (default: true)"),
    nodesOnly: z
      .preprocess(directGraphNullToUndefined, z.boolean().optional())
      .describe(
        "Return only nodes without edges for a lightweight response (default: false)",
      ),
    excludeSystemTables: z
      .preprocess(directGraphNullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables from results (default: true)",
      ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_dependency_graph`. */
export const DependencyGraphDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .trim()
      .min(1, "Table name cannot be empty")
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
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_dependency_graph`. */
export const DependencyGraphValidationSchema = buildValidatedPreprocessSchema(
  preprocessDependencyGraphDirectInput,
  INVALID_GRAPH_DIRECT_INPUT,
  DependencyGraphDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_dependency_graph`. */
export const DependencyGraphPostPreprocessSchema = z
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
        .describe("Include row counts per table (default: true)"),
    ),
    nodesOnly: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Return only nodes without edges for a lightweight response (default: false)",
        ),
    ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables from results (default: true)",
        ),
    ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_dependency_graph`. */
export const DependencyGraphCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGraphCodeModeContainer,
    INVALID_GRAPH_DIRECT_INPUT,
    DependencyGraphPostPreprocessSchema,
  );

export type DependencyGraphInput = z.infer<typeof DependencyGraphSchema>;

export const TopologicalSortSchema = z
  .object({
    direction: z
      .preprocess(
        directGraphNullToUndefined,
        z.enum(["create", "drop"]).optional(),
      )
      .describe(
        "Sort direction: 'create' = dependencies first, 'drop' = dependents first (default: create)",
      ),
    excludeSystemTables: z
      .preprocess(directGraphNullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables from results (default: true)",
      ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_topological_sort`. */
export const TopologicalSortDirectPostPreprocessSchema = z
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
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_topological_sort`. */
export const TopologicalSortValidationSchema = buildValidatedPreprocessSchema(
  preprocessTopologicalSortDirectInput,
  INVALID_GRAPH_DIRECT_INPUT,
  TopologicalSortDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_topological_sort`. */
export const TopologicalSortPostPreprocessSchema = z
  .object({
    direction: z
      .preprocess(
        normalizeTopologicalDirection,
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
        ),
    ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_topological_sort`. */
export const TopologicalSortCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGraphCodeModeContainer,
    INVALID_GRAPH_DIRECT_INPUT,
    TopologicalSortPostPreprocessSchema,
  );

export type TopologicalSortInput = z.infer<typeof TopologicalSortSchema>;

export const CascadeSimulatorSchema = z
  .object({
    table: z.string().optional().describe("Table name to simulate deletion from"),
    operation: z
      .preprocess(
        directGraphNullToUndefined,
        z.enum(["DELETE", "DROP", "TRUNCATE", "UPDATE"]).optional(),
      )
      .describe("Operation to simulate (default: DELETE)"),
    compact: z
      .preprocess(directGraphNullToUndefined, z.boolean().optional())
      .describe(
        "Omit path arrays from affected entries to reduce payload (default: false)",
      ),
    excludeSystemTables: z
      .preprocess(directGraphNullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables from results (default: true)",
      ),
    includeEstimatedRows: z
      .preprocess(directGraphNullToUndefined, z.boolean().optional())
      .describe(
        "Include estimated row counts for affected tables (default: true)",
      ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_cascade_simulator`. */
export const CascadeSimulatorDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .trim()
      .min(1, "Table name is required")
      .describe("Table name to simulate deletion from"),
    operation: z
      .enum(["DELETE", "DROP", "TRUNCATE", "UPDATE"])
      .optional()
      .describe("Operation to simulate (default: DELETE)"),
    compact: z
      .boolean()
      .optional()
      .describe(
        "Omit path arrays from affected entries to reduce payload (default: false)",
      ),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables from results (default: true)",
      ),
    includeEstimatedRows: z
      .boolean()
      .optional()
      .describe(
        "Include estimated row counts for affected tables (default: true)",
      ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_cascade_simulator`. */
export const CascadeSimulatorValidationSchema = buildValidatedPreprocessSchema(
  preprocessCascadeSimulatorDirectInput,
  INVALID_GRAPH_DIRECT_INPUT,
  CascadeSimulatorDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_cascade_simulator`. */
export const CascadeSimulatorPostPreprocessSchema = z
  .object({
    table: z
      .preprocess(
        (val) => (val === null ? val : unwrapSingleStringOrSchemaTuple(val)),
        z.string().trim().min(1, "Table name is required"),
      )
      .describe("Table name to simulate deletion from"),
    operation: z
      .preprocess(
        normalizeCascadeOperation,
        z.enum(["DELETE", "DROP", "TRUNCATE", "UPDATE"]).optional(),
      )
      .describe("Operation to simulate (default: DELETE)"),
    compact: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Omit path arrays from affected entries to reduce payload (default: false)",
        ),
    ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables from results (default: true)",
        ),
    ),
    includeEstimatedRows: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Include estimated row counts for affected tables (default: true)",
        ),
    ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_cascade_simulator`. */
export const CascadeSimulatorCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGraphCodeModeContainer,
    INVALID_GRAPH_DIRECT_INPUT,
    CascadeSimulatorPostPreprocessSchema,
  );

export type CascadeSimulatorInput = z.infer<typeof CascadeSimulatorSchema>;

