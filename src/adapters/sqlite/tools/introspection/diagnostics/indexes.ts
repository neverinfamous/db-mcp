/**
 * Index Audit Tool
 *
 * Audit index effectiveness: find redundant indexes, missing foreign key
 * indexes, and large tables without secondary indexes.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  type ErrorResponse,
  formatHandlerError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import {
  IndexAuditCodeModeValidationSchema,
  IndexAuditOutputSchema,
  IndexAuditSchema,
  IndexAuditValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { preprocessPerformanceCodeModeContainer } from "../../../schemas/introspection/performance-preprocess.js";
import { mapStrictAliases } from "../graph/helpers.js";
import {
  collectVirtualAndShadowTables,
  isExcludedSystemOrShadowTable,
} from "./helpers.js";
import {
  type IndexEntry,
  type AuditFinding,
  findRedundantIndexes,
  findMissingFkIndexes,
  findUnindexedLargeTables,
  analyzeCompositeIndexQueries,
} from "./indexes-checks.js";
import {
  type ParsedIndexAuditInput,
  loadAuditIndexes,
  resolveIndexAuditScope,
} from "./indexes-helpers.js";

function normalizeIndexAuditRawParams(params: unknown): unknown {
  if (!isRecord(params)) return params;
  const copy: Record<string, unknown> = { ...params };
  const isNonEmptySqlStr = (v: unknown): v is string =>
    typeof v === "string" &&
    v.trim().replace(/^([`"'])(.*)\1$/, "$2").trim() !== "";
  const singleSql =
    [copy["query"], copy["sql"], copy["statement"]].find(isNonEmptySqlStr) ??
    copy["query"] ??
    copy["sql"] ??
    copy["statement"];
  const singleParams =
    copy["queryParams"] ?? copy["query_params"] ?? copy["parameters"] ?? copy["params"] ?? copy["values"] ?? copy["args"];
  const rawQueriesKey =
    copy["queriesToAnalyze"] !== undefined
      ? "queriesToAnalyze"
      : copy["queries_to_analyze"] !== undefined
        ? "queries_to_analyze"
        : copy["queries"] !== undefined
          ? "queries"
          : undefined;
  const rawQueriesVal = rawQueriesKey !== undefined ? copy[rawQueriesKey] : undefined;
  const existingQueriesKey =
    rawQueriesVal !== undefined && rawQueriesVal !== null && !(Array.isArray(rawQueriesVal) && rawQueriesVal.length === 0)
      ? rawQueriesKey
      : undefined;
  if (singleSql !== undefined && singleSql !== null && existingQueriesKey === undefined) {
    copy["queriesToAnalyze"] =
      singleParams !== undefined && singleParams !== null && typeof singleSql === "string"
        ? [{ sql: singleSql, parameters: singleParams }]
        : singleSql;
    for (const k of ["queries_to_analyze", "queries"]) Reflect.deleteProperty(copy, k);
  } else if (singleParams !== undefined && singleParams !== null && existingQueriesKey !== undefined) {
    const existingVal = copy[existingQueriesKey];
    if (typeof existingVal === "string") {
      copy[existingQueriesKey] = [{ sql: existingVal, parameters: singleParams }];
    } else if (Array.isArray(existingVal) && existingVal.length === 1 && typeof existingVal[0] === "string") {
      copy[existingQueriesKey] = [{ sql: existingVal[0], parameters: singleParams }];
    }
  }
  for (const k of ["query", "sql", "statement", "queryParams", "query_params", "parameters", "params", "values", "args"]) {
    Reflect.deleteProperty(copy, k);
  }
  return copy;
}

function parseIndexAuditInput(
  params: unknown,
  context: RequestContext,
): ParsedIndexAuditInput {
  // [INVARIANT] Gate Code Mode alias/container/boolean/severity/swap/fallback
  // heuristics behind context.isCodeMode === true so Direct MCP validates literal inputs strictly.
  const isCodeMode = context.isCodeMode === true;
  const rawParams = params === undefined ? {} : params;
  if (!isCodeMode) {
    return IndexAuditValidationSchema.parse(params);
  }
  const preparedRaw = isMappableIntrospectionContainer(rawParams)
    ? normalizeIndexAuditRawParams(
        preprocessPerformanceCodeModeContainer(rawParams),
      )
    : rawParams;
  const mapped = isMappableIntrospectionContainer(preparedRaw)
    ? mapStrictAliases(preparedRaw, {
        tableName: "table",
        table_name: "table",
        target: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        excludeSystem: "excludeSystemTables",
        exclude_system: "excludeSystemTables",
        exclude_system_tables: "excludeSystemTables",
        severity: "minSeverity",
        min_severity: "minSeverity",
        recommend_composite: "recommendComposite",
        queries: "queriesToAnalyze",
        queries_to_analyze: "queriesToAnalyze",
      })
    : preparedRaw;
  return IndexAuditCodeModeValidationSchema.parse(mapped);
}

function buildAuditResponse(
  indexes: IndexEntry[],
  findings: AuditFinding[],
  minSev: "info" | "warning" | "error" | undefined,
): Record<string, unknown> {
  const severityOrder = { info: 0, warning: 1, error: 2 };
  const filteredFindings = minSev
    ? findings.filter((f) => severityOrder[f.severity] >= severityOrder[minSev])
    : findings;

  const redundantCount = filteredFindings.filter((f) => f.type === "redundant").length;
  const missingFkCount = filteredFindings.filter((f) => f.type === "missing_fk_index").length;
  const unindexedCount = filteredFindings.filter((f) => f.type === "unindexed_large_table").length;
  const missingCompositeCount = filteredFindings.filter((f) => f.type === "missing_composite_index").length;
  const invalidQueryCount = filteredFindings.filter((f) => f.type === "invalid_query").length;
  const penalty = redundantCount * 10 + missingFkCount * 15 + unindexedCount * 20;

  return {
    success: true,
    totalIndexes: indexes.length,
    findings: filteredFindings,
    summary: {
      redundant: redundantCount,
      missingFk: missingFkCount,
      unindexedLarge: unindexedCount,
      missingComposite: missingCompositeCount,
      invalidQuery: invalidQueryCount,
      total: filteredFindings.length,
      totalIndexes: indexes.length,
      redundantIndexes: redundantCount,
      missingFkIndexes: missingFkCount,
      unindexedLargeTables: unindexedCount,
      healthScore: Math.max(0, 100 - penalty),
    },
  };
}

function buildShadowTableAuditError(targetTable: string): Record<string, unknown> {
  return {
    success: false,
    error: `Cannot audit indexes on '${targetTable}': '${targetTable}' is a virtual-table shadow table, not a standard table.`,
    code: "VALIDATION_ERROR",
    category: "validation",
    suggestion:
      "Virtual-table shadow tables manage internal virtual table storage. Provide a standard B-tree table name instead.",
    recoverable: false,
  };
}

function groupIndexesByTable(indexes: IndexEntry[]): {
  byTable: Map<string, IndexEntry[]>;
  byTableLower: Map<string, IndexEntry[]>;
} {
  const byTable = new Map<string, IndexEntry[]>();
  const byTableLower = new Map<string, IndexEntry[]>();
  for (const idx of indexes) {
    const existing = byTable.get(idx.table) ?? [];
    existing.push(idx);
    byTable.set(idx.table, existing);
    const lowerKey = idx.table.toLowerCase();
    const existingLower = byTableLower.get(lowerKey) ?? [];
    existingLower.push(idx);
    byTableLower.set(lowerKey, existingLower);
  }
  return { byTable, byTableLower };
}

async function handleIndexAudit(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = parseIndexAuditInput(params, context);
    const excludeSystem = input.excludeSystemTables !== false;

    const scopeResult = await resolveIndexAuditScope(adapter, input, isCodeMode);
    if (!scopeResult.ok) return scopeResult.response;
    const { schemaPrefix, schemaParam, targetTable, indexQuery } =
      scopeResult.state;

    const { virtualTables, shadowTables } = await collectVirtualAndShadowTables(
      adapter,
      schemaPrefix,
    );
    if (
      targetTable !== undefined &&
      shadowTables.has(targetTable.toLowerCase())
    ) {
      return buildShadowTableAuditError(targetTable);
    }
    const shouldIncludeTable = (tblName: string): boolean =>
      targetTable !== undefined
        ? tblName.toLowerCase() === targetTable.toLowerCase()
        : !isExcludedSystemOrShadowTable(
            tblName,
            excludeSystem,
            virtualTables,
            shadowTables,
          );

    const schemaParamEscaped = schemaParam.replace(/'/g, "''");
    const indexes = await loadAuditIndexes(
      adapter,
      indexQuery,
      schemaPrefix,
      schemaParamEscaped,
      shouldIncludeTable,
    );

    const { byTable, byTableLower } = groupIndexesByTable(indexes);

    const findings: AuditFinding[] = [];
    findRedundantIndexes(byTable, findings);

    let tableFilter = `SELECT name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' AND (sql IS NULL OR UPPER(LTRIM(sql)) NOT LIKE 'CREATE VIRTUAL TABLE%')`;
    if (targetTable !== undefined) {
      tableFilter += ` AND name = '${targetTable.replace(/'/g, "''")}'`;
    }
    const tableList = await adapter.executeReadQuery(tableFilter);
    const tableRows = tableList.rows ?? [];

    await findMissingFkIndexes(
      adapter, tableFilter, tableRows, schemaPrefix, schemaParamEscaped,
      shouldIncludeTable, byTable, byTableLower, findings,
    );
    await findUnindexedLargeTables(
      adapter, tableRows, schemaPrefix, shouldIncludeTable, virtualTables,
      byTable, byTableLower, findings,
    );

    if (
      input.recommendComposite !== false &&
      input.queriesToAnalyze !== undefined &&
      input.queriesToAnalyze.length > 0
    ) {
      await analyzeCompositeIndexQueries(
        adapter, input.queriesToAnalyze, targetTable, excludeSystem,
        virtualTables, shadowTables, findings,
      );
    }

    return buildAuditResponse(indexes, findings, input.minSeverity);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createIndexAuditTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_index_audit",
    description:
      "Audit index effectiveness: find redundant indexes (prefix duplicates), missing foreign key indexes, and large tables without secondary indexes. Returns actionable suggestions.",
    group: "introspection",
    inputSchema: IndexAuditSchema,
    outputSchema: IndexAuditOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Index Audit"),
    handler: (params: unknown, context: RequestContext) =>
      handleIndexAudit(adapter, params, context),
  };
}
