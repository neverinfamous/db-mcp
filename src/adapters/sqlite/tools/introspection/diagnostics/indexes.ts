/**
 * Index Audit Tool
 *
 * Audit index effectiveness: find redundant indexes, missing foreign key
 * indexes, and large tables without secondary indexes.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";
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
  stripLeadingExplainAndComments,
  isExplainableQuery,
  collectVirtualAndShadowTables,
  resolveIndexAuditTargetTable,
  isExcludedSystemOrShadowTable,
} from "./helpers.js";
import { resolveExplicitSchema } from "../../schema/system-filters.js";
import { resolveSwappedSchemaAndTable } from "../../schema/constraints-helpers.js";
import {
  type IndexEntry,
  type AuditFinding,
  buildIndexEntry,
  findRedundantIndexes,
  findMissingFkIndexes,
  findUnindexedLargeTables,
  analyzeCompositeIndexQueries,
} from "./indexes-checks.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode alias/container/boolean/severity/swap/fallback
        // heuristics behind context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const rawParams = params === undefined ? {} : params;
        const input = isCodeMode
          ? IndexAuditCodeModeValidationSchema.parse(
              (() => {
                const preparedRaw = isMappableIntrospectionContainer(rawParams)
                  ? normalizeIndexAuditRawParams(
                      preprocessPerformanceCodeModeContainer(rawParams),
                    )
                  : rawParams;
                return isMappableIntrospectionContainer(preparedRaw)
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
              })(),
            )
          : IndexAuditValidationSchema.parse(params);
        const excludeSystem = input.excludeSystemTables !== false;

        let schemaPrefix = "main.";
        let schemaParam = "main";
        let targetTable: string | undefined;
        let indexQuery = `SELECT name, tbl_name, sql FROM main.sqlite_master WHERE type = 'index'`;

        if (input.schema !== undefined) {
          let resolvedSchema: string | undefined;
          if (isCodeMode && input.table !== undefined) {
            try {
              const swapped = await resolveSwappedSchemaAndTable(
                adapter,
                input.schema,
                input.table,
              );
              resolvedSchema = swapped.resolvedInputSchema;
              input.table = swapped.tableInput;
              input.schema = swapped.schemaInput;
            } catch (error: unknown) {
              const rawSchemaLower = input.schema
                .trim()
                .replace(/^["'`]|["'`]$/g, "")
                .trim()
                .toLowerCase();
              const rawTableLower = input.table
                .trim()
                .replace(/^["'`]|["'`]$/g, "")
                .trim()
                .toLowerCase();
              if (
                input.minSeverity === undefined &&
                (rawSchemaLower === "info" ||
                  rawSchemaLower === "warning" ||
                  rawSchemaLower === "error")
              ) {
                input.minSeverity = rawSchemaLower;
                input.schema = undefined;
              } else if (
                input.minSeverity === undefined &&
                (rawTableLower === "info" ||
                  rawTableLower === "warning" ||
                  rawTableLower === "error")
              ) {
                input.minSeverity = rawTableLower;
                input.table = input.schema;
                input.schema = undefined;
              } else {
                return formatHandlerError(error);
              }
            }
          } else {
            try {
              resolvedSchema = await resolveExplicitSchema(adapter, input.schema);
            } catch (error: unknown) {
              if (isCodeMode) {
                const rawSchemaLower = input.schema
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase();
                if (
                  input.minSeverity === undefined &&
                  (rawSchemaLower === "info" ||
                    rawSchemaLower === "warning" ||
                    rawSchemaLower === "error")
                ) {
                  input.minSeverity = rawSchemaLower;
                  input.schema = undefined;
                } else {
                  return formatHandlerError(error);
                }
              } else {
                return formatHandlerError(error);
              }
            }
          }
          if (resolvedSchema !== undefined) {
            schemaParam = resolvedSchema;
            schemaPrefix =
              resolvedSchema.toLowerCase() === "main"
                ? "main."
                : `${quoteSingleIdentifier(resolvedSchema)}.`;
            indexQuery = `SELECT name, tbl_name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'index'`;
          }
        }

        if (input.table !== undefined) {
          const resolved = await resolveIndexAuditTargetTable(
            adapter,
            input.table,
            input.schema !== undefined ? schemaParam : undefined,
          );
          if (!resolved.ok) {
            if (!isCodeMode) {
              return resolved.response;
            }
            const rawTrimmed = input.table.trim();
            const rawLower = rawTrimmed.replace(/^["'`]|["'`]$/g, "").trim().toLowerCase();
            const parsedQueriesFromTable =
              (input.queriesToAnalyze === undefined || input.queriesToAnalyze.length === 0) &&
              (rawTrimmed.startsWith("[") || rawTrimmed.startsWith("{"))
                ? IndexAuditCodeModeValidationSchema.safeParse({ queriesToAnalyze: rawTrimmed })
                : undefined;
            if (
              resolved.response["code"] === "TABLE_NOT_FOUND" &&
              input.minSeverity === undefined &&
              (rawLower === "info" || rawLower === "warning" || rawLower === "error")
            ) {
              input.minSeverity = rawLower;
              input.table = undefined;
            } else if (
              (input.queriesToAnalyze === undefined || input.queriesToAnalyze.length === 0) &&
              isExplainableQuery(stripLeadingExplainAndComments(rawTrimmed))
            ) {
              input.queriesToAnalyze = [rawTrimmed];
              input.recommendComposite ??= true;
              input.table = undefined;
            } else if (
              parsedQueriesFromTable?.success === true &&
              parsedQueriesFromTable.data.queriesToAnalyze !== undefined &&
              parsedQueriesFromTable.data.queriesToAnalyze.length > 0 &&
              parsedQueriesFromTable.data.queriesToAnalyze.every((q) =>
                isExplainableQuery(
                  stripLeadingExplainAndComments(typeof q === "string" ? q : q.sql),
                ),
              )
            ) {
              input.queriesToAnalyze = parsedQueriesFromTable.data.queriesToAnalyze;
              input.recommendComposite ??= true;
              input.table = undefined;
            } else if (
              resolved.response["code"] === "TABLE_NOT_FOUND" &&
              input.schema === undefined &&
              !rawTrimmed.includes(".")
            ) {
              try {
                const attachedSchema = await resolveExplicitSchema(adapter, rawTrimmed);
                schemaParam = attachedSchema;
                schemaPrefix =
                  attachedSchema.toLowerCase() === "main"
                    ? "main."
                    : `${quoteSingleIdentifier(attachedSchema)}.`;
                indexQuery = `SELECT name, tbl_name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'index'`;
                input.table = undefined;
              } catch {
                return resolved.response;
              }
            } else {
              return resolved.response;
            }
          } else {
            targetTable = resolved.targetTable;
            schemaParam = resolved.schemaParam;
            schemaPrefix = resolved.schemaPrefix;
            const escaped = targetTable.replace(/'/g, "''");
            indexQuery = `SELECT name, tbl_name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'index' AND tbl_name = '${escaped}'`;
          }
        }

        const { virtualTables, shadowTables } = await collectVirtualAndShadowTables(adapter, schemaPrefix);
        const shouldIncludeTable = (tblName: string): boolean =>
          targetTable !== undefined
            ? tblName.toLowerCase() === targetTable.toLowerCase()
            : !isExcludedSystemOrShadowTable(tblName, excludeSystem, virtualTables, shadowTables);

        const indexes: IndexEntry[] = [];
        const schemaParamEscaped = schemaParam.replace(/'/g, "''");
        try {
          const batchedIndexQuery = `
            WITH indexes AS (${indexQuery})
            SELECT idx.name as indexName, idx.tbl_name as tableName, idx.sql as sqlDef, i.name as colName
            FROM indexes idx
            JOIN pragma_index_info(idx.name, '${schemaParamEscaped}') i
            ORDER BY idx.name, i.seqno
          `;
          const batchedResult = await adapter.executeReadQuery(batchedIndexQuery);
          const grouped = new Map<string, IndexEntry>();
          for (const row of batchedResult.rows ?? []) {
            const tableName = rowString(row, "tableName");
            if (!shouldIncludeTable(tableName)) continue;
            const indexName = rowString(row, "indexName");
            let currentIndex = grouped.get(indexName);
            if (currentIndex === undefined) {
              currentIndex = buildIndexEntry(indexName, tableName, rowStringOrNull(row, "sqlDef"), [], []);
              grouped.set(indexName, currentIndex);
            }
            const rawColName = row["colName"];
            const isColStr = typeof rawColName === "string";
            currentIndex.columns.push(isColStr ? rawColName : "<expression>");
            currentIndex.isExpression.push(!isColStr);
          }
          indexes.push(...grouped.values());
        } catch {
          const indexResult = await adapter.executeReadQuery(indexQuery);
          const fallbackIndexes = (indexResult.rows ?? []).filter((row) =>
            shouldIncludeTable(rowString(row, "tbl_name")),
          );
          const BATCH_SIZE = 50;
          for (let i = 0; i < fallbackIndexes.length; i += BATCH_SIZE) {
            const batch = fallbackIndexes.slice(i, i + BATCH_SIZE);
            const queryParts = batch.map((row) => {
              const idxName = rowString(row, "name").replace(/'/g, "''");
              return `SELECT '${idxName}' as idxName, name as colName FROM pragma_index_info('${idxName}', '${schemaParamEscaped}')`;
            });
            try {
              const colResult = await adapter.executeReadQuery(queryParts.join(" UNION ALL "));
              const colsByIdx = new Map<string, string[]>();
              const exprByIdx = new Map<string, boolean[]>();
              for (const cRow of colResult.rows ?? []) {
                const idxName = rowString(cRow, "idxName");
                const cols = colsByIdx.get(idxName) ?? [];
                const exprs = exprByIdx.get(idxName) ?? [];
                const isColStr = typeof cRow["colName"] === "string";
                cols.push(isColStr ? (cRow["colName"] as string) : "<expression>");
                exprs.push(!isColStr);
                colsByIdx.set(idxName, cols);
                exprByIdx.set(idxName, exprs);
              }
              for (const row of batch) {
                const idxName = rowString(row, "name");
                indexes.push(
                  buildIndexEntry(idxName, rowString(row, "tbl_name"), rowStringOrNull(row, "sql"), colsByIdx.get(idxName) ?? [], exprByIdx.get(idxName) ?? []),
                );
              }
            } catch {
              for (const row of batch) {
                const indexName = rowString(row, "name");
                try {
                  const colResult = await adapter.executeReadQuery(
                    `PRAGMA ${schemaPrefix}index_info(${quoteSingleIdentifier(indexName)})`,
                  );
                  const colRows = colResult.rows ?? [];
                  const columns = colRows.map((c) => (typeof c["name"] === "string" ? c["name"] : "<expression>"));
                  const isExpression = colRows.map((c) => typeof c["name"] !== "string");
                  indexes.push(buildIndexEntry(indexName, rowString(row, "tbl_name"), rowStringOrNull(row, "sql"), columns, isExpression));
                } catch { /* Ignore */ }
              }
            }
          }
        }

        const findings: AuditFinding[] = [];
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

        const severityOrder = { info: 0, warning: 1, error: 2 };
        const minSev = input.minSeverity;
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
            redundant: redundantCount, missingFk: missingFkCount, unindexedLarge: unindexedCount,
            missingComposite: missingCompositeCount, invalidQuery: invalidQueryCount,
            total: filteredFindings.length, totalIndexes: indexes.length,
            redundantIndexes: redundantCount, missingFkIndexes: missingFkCount,
            unindexedLargeTables: unindexedCount, healthScore: Math.max(0, 100 - penalty),
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
