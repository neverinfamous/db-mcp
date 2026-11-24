/**
 * Constraint Analysis Tool
 *
 * Analyze database schema for constraint health issues: missing primary keys,
 * nullable reference columns, unindexed foreign keys, and missing FK declarations.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
  SchemaInfo,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  type ErrorResponse,
  formatHandlerError,
} from "../../../../../utils/errors/index.js";
import {
  ConstraintAnalysisCodeModeValidationSchema,
  ConstraintAnalysisOutputSchema,
  ConstraintAnalysisSchema,
  ConstraintAnalysisValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";
import {
  mapStrictAliases,
  resolveGraphTargetTable,
} from "../graph/helpers.js";
import { quoteSingleIdentifier } from "../../../../../utils/identifiers.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import {
  type ConstraintCheckType,
  coerceSwappedTableChecks,
  loadConstraintVirtualAndShadowTables,
  loadBatchedForeignKeys,
  loadBatchedTableIndexColumns,
} from "./constraints-helpers.js";

interface ConstraintFinding {
  type: string;
  severity: "info" | "warning" | "error";
  table: string;
  description: string;
  suggestion?: string;
}

interface NormalizedColumn {
  name: string;
  type: string;
  notnull: number;
  pk: number;
  pkIndex: number;
  generated: boolean;
}

interface ConstraintAnalysisInput {
  table?: string | undefined;
  checks?: ConstraintCheckType[] | undefined;
  excludeSystemTables?: boolean | undefined;
}

const DEFAULT_CHECKS: ConstraintCheckType[] = [
  "missing_pk",
  "missing_not_null",
  "unindexed_fk",
  "missing_fk",
];

function parseConstraintAnalysisInput(
  params: unknown,
  context: RequestContext,
): ConstraintAnalysisInput {
  // [INVARIANT] Gate Code Mode alias/container/boolean/check coercions behind
  // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
  const isCodeMode = context.isCodeMode === true;
  const rawParams = params === undefined ? {} : params;
  if (!isCodeMode) {
    return ConstraintAnalysisValidationSchema.parse(params);
  }
  const mapped = isMappableIntrospectionContainer(rawParams)
    ? mapStrictAliases(rawParams, {
        tableName: "table",
        table_name: "table",
        tbl: "table",
        name: "table",
        target: "table",
        check: "checks",
        checksToRun: "checks",
        checks_to_run: "checks",
        excludeSystem: "excludeSystemTables",
        exclude_system: "excludeSystemTables",
        exclude_system_tables: "excludeSystemTables",
      })
    : rawParams;
  return ConstraintAnalysisCodeModeValidationSchema.parse(mapped);
}

function filterTargetTablesList(
  schema: SchemaInfo,
  targetTable: string | undefined,
  excludeSystemTables: boolean | undefined,
  virtualTableNames: Set<string>,
  shadowTables: Set<string>,
): string[] {
  let tables: string[] = [];
  for (const t of schema.tables) {
    if (t.type === "view") continue;
    const lowerName = t.name.toLowerCase();
    if (lowerName.startsWith("sqlite_") || lowerName.startsWith("_mcp_")) {
      continue;
    }
    if (excludeSystemTables !== false && isSpatialiteSystemTable(t.name)) {
      continue;
    }
    if (shadowTables.has(t.name) || virtualTableNames.has(t.name)) continue;
    tables.push(t.name);
  }
  if (targetTable !== undefined) {
    const targetLower = targetTable.toLowerCase();
    tables = tables.filter((t) => t.toLowerCase() === targetLower);
  }
  return tables;
}

async function resolveConstraintTargetTables(
  adapter: SqliteAdapter,
  input: ConstraintAnalysisInput,
  isCodeMode: boolean,
): Promise<
  | { ok: true; tables: string[]; schema: SchemaInfo }
  | { ok: false; response: Record<string, unknown> }
> {
  if (input.table !== undefined) {
    const resolved = await resolveGraphTargetTable(
      adapter,
      input.table,
      "Constraint analysis",
    );
    if (!resolved.ok) {
      // [INVARIANT]: Only coerce swapped check names/wildcards from Code Mode
      // positional args; direct MCP calls validate literal table names strictly.
      const swapped = isCodeMode
        ? coerceSwappedTableChecks(input.table, input.checks)
        : { coerced: false as const };
      if (!swapped.coerced) {
        return { ok: false, response: resolved.response };
      }
      input.checks = swapped.checks;
      input.table = undefined;
    } else {
      input.table = resolved.canonicalName;
    }
  }

  let schema = await adapter.getSchema();
  const { virtualTableNames, shadowTables } =
    await loadConstraintVirtualAndShadowTables(adapter);
  if (
    input.table !== undefined &&
    !virtualTableNames.has(input.table) &&
    !shadowTables.has(input.table) &&
    !schema.tables.some(
      (t) => t.name.toLowerCase() === input.table?.toLowerCase(),
    )
  ) {
    adapter.clearSchemaCache();
    schema = await adapter.getSchema();
  }

  const tables = filterTargetTablesList(
    schema,
    input.table,
    input.excludeSystemTables,
    virtualTableNames,
    shadowTables,
  );

  if (input.table !== undefined && tables.length === 0) {
    return {
      ok: false,
      response: {
        success: false,
        error: virtualTableNames.has(input.table)
          ? `Entity '${input.table}' is a virtual table. Constraint analysis only supports standard tables.`
          : `Table '${input.table}' is excluded from results (likely because it is a system or shadow table). SQLite internal/shadow tables are always excluded. For SpatiaLite tables, pass excludeSystemTables: false to include them.`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      },
    };
  }
  return { ok: true, tables, schema };
}

function checkMissingNotNull(
  tableName: string,
  columns: NormalizedColumn[],
  tableFks: Record<string, unknown>[],
  findings: ConstraintFinding[],
): void {
  // [INVARIANT]: Columns participating in ON DELETE/UPDATE SET NULL foreign keys
  // must remain nullable so cascading SET NULL actions do not fail at runtime.
  const setNullFkCols = new Set<string>();
  for (const fk of tableFks) {
    const onDelete = rowString(fk, "on_delete").toUpperCase();
    const onUpdate = rowString(fk, "on_update").toUpperCase();
    if (onDelete === "SET NULL" || onUpdate === "SET NULL") {
      setNullFkCols.add(rowString(fk, "from").toLowerCase());
    }
  }
  for (const col of columns) {
    if (col.generated || col.notnull === 1 || col.pk !== 0) continue;
    const lowerCol = col.name.toLowerCase();
    if (setNullFkCols.has(lowerCol) || !lowerCol.endsWith("_id")) continue;
    findings.push({
      type: "missing_not_null",
      severity: "info",
      table: tableName,
      description: `Column '${col.name}' in '${tableName}' is nullable but appears to be a reference (ends with _id)`,
      suggestion: `Consider adding NOT NULL if this column should always have a value`,
    });
  }
}

function checkUnindexedFks(
  tableName: string,
  columns: NormalizedColumn[],
  fks: Record<string, unknown>[],
  existingIndexCols: (string | null)[][],
  findings: ConstraintFinding[],
): void {
  if (fks.length === 0) return;
  const indexColSeqs: (string | null)[][] = [...existingIndexCols];
  const pkCols = columns
    .filter((c) => c.pk !== 0)
    .sort((a, b) => a.pkIndex - b.pkIndex)
    .map((c) => c.name.toLowerCase());
  if (pkCols.length > 0) {
    indexColSeqs.push(pkCols);
  }

  const groupedFks = new Map<number, { table: string; cols: string[] }>();
  for (const fk of fks) {
    const fkId = Number(fk["id"] ?? 0);
    const fromCol = rowString(fk, "from");
    const refTable = String(fk["table"]);
    let group = groupedFks.get(fkId);
    if (!group) {
      group = { table: refTable, cols: [] };
      groupedFks.set(fkId, group);
    }
    group.cols.push(fromCol);
  }

  for (const [, group] of groupedFks) {
    const fkColsLower = group.cols.map((c) => c.toLowerCase());
    const isIndexed = indexColSeqs.some((idxCols) => {
      if (idxCols.length < fkColsLower.length) return false;
      const prefix = idxCols.slice(0, fkColsLower.length);
      return fkColsLower.every((c) => prefix.includes(c));
    });
    if (isIndexed) continue;
    if (group.cols.length === 1) {
      const fromCol = group.cols[0] ?? "";
      findings.push({
        type: "unindexed_fk",
        severity: "warning",
        table: tableName,
        description: `Foreign key column '${fromCol}' in '${tableName}' → '${group.table}' is not indexed`,
        suggestion: `CREATE INDEX ${quoteSingleIdentifier(`idx_${tableName}_${fromCol}`)} ON ${quoteSingleIdentifier(tableName)}(${quoteSingleIdentifier(fromCol)})`,
      });
      continue;
    }
    const colList = group.cols.join(", ");
    const quotedCols = group.cols.map((c) => quoteSingleIdentifier(c)).join(", ");
    const idxName = `idx_${tableName}_${group.cols.join("_")}`;
    findings.push({
      type: "unindexed_fk",
      severity: "warning",
      table: tableName,
      description: `Composite foreign key (${colList}) in '${tableName}' → '${group.table}' is not indexed`,
      suggestion: `CREATE INDEX ${quoteSingleIdentifier(idxName)} ON ${quoteSingleIdentifier(tableName)}(${quotedCols})`,
    });
  }
}

function checkMissingFks(
  tableName: string,
  columns: NormalizedColumn[],
  fks: Record<string, unknown>[],
  findings: ConstraintFinding[],
): void {
  const fkColumns = new Set(
    fks.map((fk) => rowString(fk, "from").toLowerCase()),
  );
  for (const col of columns) {
    if (col.generated || col.pk !== 0) continue;
    const lowerCol = col.name.toLowerCase();
    if (!lowerCol.endsWith("_id") || fkColumns.has(lowerCol)) continue;
    let inferredTable = col.name
      .replace(/_+id$/i, "")
      .replace(/^_+/, "")
      .trim();
    if (inferredTable === "") {
      inferredTable = "parent_table";
    }
    findings.push({
      type: "missing_fk",
      severity: "info",
      table: tableName,
      description: `Column '${col.name}' in '${tableName}' appears to be a reference but has no FOREIGN KEY constraint`,
      suggestion: `Consider adding: REFERENCES ${quoteSingleIdentifier(inferredTable)}(id) if applicable`,
    });
  }
}

function evaluateTableConstraints(
  tableName: string,
  columns: NormalizedColumn[],
  checksToRun: ConstraintCheckType[],
  fkMap: Map<string, Record<string, unknown>[]>,
  tableIndexCols: Map<string, (string | null)[][]>,
  findings: ConstraintFinding[],
): void {
  const tableKey = tableName.toLowerCase();
  if (checksToRun.includes("missing_pk") && !columns.some((c) => c.pk !== 0)) {
    findings.push({
      type: "missing_pk",
      severity: "warning",
      table: tableName,
      description: `Table '${tableName}' has no primary key`,
      suggestion: `Add an explicitly declared integer primary key or use WITHOUT ROWID`,
    });
  }
  const tableFks = fkMap.get(tableKey) ?? [];
  if (checksToRun.includes("missing_not_null")) {
    checkMissingNotNull(tableName, columns, tableFks, findings);
  }
  if (checksToRun.includes("unindexed_fk")) {
    checkUnindexedFks(
      tableName,
      columns,
      tableFks,
      tableIndexCols.get(tableKey) ?? [],
      findings,
    );
  }
  if (checksToRun.includes("missing_fk")) {
    checkMissingFks(tableName, columns, tableFks, findings);
  }
}

async function handleConstraintAnalysis(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = parseConstraintAnalysisInput(params, context);
    const resolved = await resolveConstraintTargetTables(
      adapter,
      input,
      isCodeMode,
    );
    if (!resolved.ok) return resolved.response;

    const checksToRun = input.checks ?? DEFAULT_CHECKS;
    const needsFks =
      checksToRun.includes("unindexed_fk") ||
      checksToRun.includes("missing_fk") ||
      checksToRun.includes("missing_not_null");
    const fkMap = needsFks
      ? await loadBatchedForeignKeys(adapter, resolved.tables)
      : new Map<string, Record<string, unknown>[]>();
    const tableIndexCols = checksToRun.includes("unindexed_fk")
      ? await loadBatchedTableIndexColumns(adapter)
      : new Map<string, (string | null)[][]>();

    const findings: ConstraintFinding[] = [];
    for (const tableName of resolved.tables) {
      const tableInfo = resolved.schema.tables.find((t) => t.name === tableName);
      if (!tableInfo?.columns || tableInfo.columns.length === 0) continue;
      const columns: NormalizedColumn[] = tableInfo.columns.map((c) => ({
        name: c.name,
        type: c.type,
        notnull: c.nullable ? 0 : 1,
        pk: c.primaryKey ? 1 : 0,
        pkIndex: c.pkIndex ?? 0,
        generated: c.generated === true,
      }));
      evaluateTableConstraints(
        tableName,
        columns,
        checksToRun,
        fkMap,
        tableIndexCols,
        findings,
      );
    }

    const byType: Record<string, number> = {};
    const bySeverity: Record<string, number> = {};
    for (const f of findings) {
      byType[f.type] = (byType[f.type] ?? 0) + 1;
      bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
    }

    return {
      success: true,
      findings,
      summary: {
        totalFindings: findings.length,
        byType,
        bySeverity,
      },
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

// =============================================================================
// Tool Creator
// =============================================================================

export function createConstraintAnalysisTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_constraint_analysis",
    description:
      "Analyze database schema for constraint health issues: missing primary keys, columns that should be NOT NULL, foreign keys without indexes, and tables that could benefit from FK relationships.",
    group: "introspection",
    inputSchema: ConstraintAnalysisSchema,
    outputSchema: ConstraintAnalysisOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Constraint Analysis"),
    handler: (params: unknown, context: RequestContext) =>
      handleConstraintAnalysis(adapter, params, context),
  };
}
