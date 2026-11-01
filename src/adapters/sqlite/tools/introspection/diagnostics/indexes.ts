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
import { IndexAuditOutputSchema, IndexAuditSchema } from "../../../schemas/introspection.js";
import { mapStrictAliases } from "../graph/helpers.js";
import {
  stripLeadingExplainAndComments,
  isExplainableQuery,
  isUniqueIndexSql,
  isPartialIndexSql,
  extractIndexColumnCollations,
  collectLocalSyntheticTables,
  isSyntheticPlanTarget,
  extractExplainTargetAndIndex,
  resolveTableAliasFromSql,
  collectVirtualAndShadowTables,
  resolveIndexAuditTargetTable,
  isExcludedSystemOrShadowTable,
} from "./helpers.js";
import { resolveExplicitSchema } from "../../schema/system-filters.js";

interface IndexEntry {
  name: string;
  table: string;
  sqlDef: string | null;
  columns: string[];
  isExpression: boolean[];
  unique: boolean;
  isImplicit: boolean;
  isPartial: boolean;
}

type FindingType =
  | "redundant"
  | "missing_fk_index"
  | "unindexed_large_table"
  | "missing_composite_index"
  | "invalid_query";

interface AuditFinding {
  type: FindingType;
  severity: "info" | "warning" | "error";
  table?: string;
  index?: string;
  redundantOf?: string;
  column?: string;
  suggestion: string;
}

function buildIndexEntry(
  name: string,
  table: string,
  sqlDef: string | null,
  columns: string[],
  isExpression: boolean[] = columns.map((c) => c === "<expression>"),
): IndexEntry {
  return { name, table, sqlDef, columns, isExpression, unique: isUniqueIndexSql(sqlDef), isImplicit: sqlDef === null || sqlDef === "", isPartial: isPartialIndexSql(sqlDef) };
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let normalizedRaw = params;
        if (typeof params === "object" && params !== null && !Array.isArray(params)) {
          const copy = { ...(params as Record<string, unknown>) };
          const singleSql =
            [copy["query"], copy["sql"], copy["statement"]].find(
              (v): v is string => typeof v === "string" && v.trim() !== "",
            ) ?? copy["query"] ?? copy["sql"] ?? copy["statement"];
          const singleParams = copy["queryParams"] ?? copy["query_params"] ?? copy["parameters"] ?? copy["params"] ?? copy["values"] ?? copy["args"];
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
            rawQueriesVal !== undefined &&
            rawQueriesVal !== null &&
            !(Array.isArray(rawQueriesVal) && rawQueriesVal.length === 0)
              ? rawQueriesKey
              : undefined;
          if (singleSql !== undefined && singleSql !== null && existingQueriesKey === undefined) {
            copy["queriesToAnalyze"] = singleParams !== undefined && singleParams !== null && typeof singleSql === "string" ? [{ sql: singleSql, parameters: singleParams }] : singleSql;
            for (const k of ["queries_to_analyze", "queries"]) Reflect.deleteProperty(copy, k);
          } else if (singleParams !== undefined && singleParams !== null && existingQueriesKey !== undefined) {
            const existingVal = copy[existingQueriesKey];
            if (typeof existingVal === "string") {
              copy[existingQueriesKey] = [{ sql: existingVal, parameters: singleParams }];
            } else if (Array.isArray(existingVal) && existingVal.length === 1 && typeof existingVal[0] === "string") {
              copy[existingQueriesKey] = [{ sql: existingVal[0], parameters: singleParams }];
            }
          }
          for (const k of ["query", "sql", "statement", "queryParams", "query_params", "parameters", "params", "values", "args"]) Reflect.deleteProperty(copy, k);
          normalizedRaw = copy;
        }
        const mappedParams = mapStrictAliases(normalizedRaw, {
          tableName: "table", table_name: "table", target: "table", name: "table", tbl: "table",
          database: "schema", db: "schema", alias: "schema",
          excludeSystem: "excludeSystemTables", exclude_system: "excludeSystemTables",
          exclude_system_tables: "excludeSystemTables", severity: "minSeverity", min_severity: "minSeverity",
          recommend_composite: "recommendComposite", queries: "queriesToAnalyze", queries_to_analyze: "queriesToAnalyze",
        });
        const input = IndexAuditSchema.parse(mappedParams);
        const excludeSystem = input.excludeSystemTables !== false;

        let schemaPrefix = "main.";
        let schemaParam = "main";
        let targetTable: string | undefined;
        let indexQuery = `SELECT name, tbl_name, sql FROM main.sqlite_master WHERE type = 'index'`;

        if (input.schema !== undefined) {
          let resolvedSchema: string;
          try {
            resolvedSchema = await resolveExplicitSchema(adapter, input.schema);
          } catch (error: unknown) {
            if (input.table !== undefined) {
              try {
                const swappedSchema = await resolveExplicitSchema(adapter, input.table);
                resolvedSchema = swappedSchema;
                input.table = input.schema;
                input.schema = swappedSchema;
              } catch {
                return formatHandlerError(error);
              }
            } else {
              return formatHandlerError(error);
            }
          }
          schemaParam = resolvedSchema;
          schemaPrefix =
            resolvedSchema.toLowerCase() === "main"
              ? "main."
              : `${quoteSingleIdentifier(resolvedSchema)}.`;
          indexQuery = `SELECT name, tbl_name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'index'`;
        }

        if (input.table !== undefined) {
          const resolved = await resolveIndexAuditTargetTable(
            adapter,
            input.table,
            input.schema !== undefined ? schemaParam : undefined,
          );
          if (!resolved.ok) {
            const rawTrimmed = input.table.trim();
            const rawLower = rawTrimmed
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase();
            if (resolved.response["code"] === "TABLE_NOT_FOUND" && input.minSeverity === undefined && (rawLower === "info" || rawLower === "warning" || rawLower === "error")) {
              input.minSeverity = rawLower;
              input.table = undefined;
            } else if (
              resolved.response["code"] === "TABLE_NOT_FOUND" &&
              (input.queriesToAnalyze === undefined || input.queriesToAnalyze.length === 0) &&
              isExplainableQuery(stripLeadingExplainAndComments(rawTrimmed))
            ) {
              input.queriesToAnalyze = [rawTrimmed];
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
            const isColStr = typeof row["colName"] === "string";
            currentIndex.columns.push(isColStr ? (row["colName"] as string) : "<expression>");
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

        // Check 1: Redundant indexes (prefix duplicates)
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

        for (const [, tableIndexes] of byTable) {
          const collationsByIdx = new Map<string, string[]>(
            tableIndexes.map((idx) => [idx.name, extractIndexColumnCollations(idx.sqlDef, idx.columns.length)]),
          );
          const sortedCandidates = [...tableIndexes].sort((a, b) => {
            if (a.isImplicit !== b.isImplicit) return (a.isImplicit ? 0 : 1) - (b.isImplicit ? 0 : 1);
            if (a.unique !== b.unique) return (a.unique ? 0 : 1) - (b.unique ? 0 : 1);
            const aHasExpr = a.isExpression.some(Boolean) ? 1 : 0;
            const bHasExpr = b.isExpression.some(Boolean) ? 1 : 0;
            if (aHasExpr !== bHasExpr) return aHasExpr - bHasExpr;
            if (a.columns.length !== b.columns.length) return a.columns.length - b.columns.length;
            return a.name.localeCompare(b.name);
          });

          for (const shorter of tableIndexes) {
            if (shorter.isImplicit || shorter.isPartial) continue;
            const sColls = collationsByIdx.get(shorter.name) ?? [];
            for (const longer of sortedCandidates) {
              if (shorter.name === longer.name || longer.isPartial) continue;
              const lColls = collationsByIdx.get(longer.name) ?? [];
              const isPrefix =
                shorter.columns.length > 0 &&
                shorter.columns.length <= longer.columns.length &&
                shorter.columns.every((col, k) => {
                  const lCol = longer.columns[k];
                  return shorter.isExpression[k] !== true && longer.isExpression[k] !== true && col.toLowerCase() === lCol?.toLowerCase() && (sColls[k] ?? "binary") === (lColls[k] ?? "binary");
                });
              if (!isPrefix) continue;
              if (shorter.unique && (shorter.columns.length < longer.columns.length || !longer.unique)) continue;
              if (shorter.columns.length === longer.columns.length && !longer.isImplicit && shorter.unique === longer.unique && shorter.name.localeCompare(longer.name) <= 0) continue;

              findings.push({
                type: "redundant", severity: "warning", table: shorter.table, index: shorter.name, redundantOf: longer.name,
                suggestion: `DROP INDEX ${quoteSingleIdentifier(shorter.name)} — columns (${shorter.columns.join(", ")}) are a prefix of ${quoteSingleIdentifier(longer.name)} (${longer.columns.join(", ")})`,
              });
              break;
            }
          }
        }

        // Check 2: Missing FK indexes
        let tableFilter = `SELECT name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' AND (sql IS NULL OR UPPER(LTRIM(sql)) NOT LIKE 'CREATE VIRTUAL TABLE%')`;
        if (targetTable !== undefined) {
          tableFilter += ` AND name = '${targetTable.replace(/'/g, "''")}'`;
        }
        const tableList = await adapter.executeReadQuery(tableFilter);

        const pksByTable = new Map<string, string[]>();
        const fksByTableAndId = new Map<string, Map<number, string[]>>();
        try {
          const pkResult = await adapter.executeReadQuery(
            `WITH user_tables AS (${tableFilter}) SELECT t.name as tableName, i.name as colName FROM user_tables t JOIN pragma_table_info(t.name, '${schemaParamEscaped}') i WHERE i.pk > 0 ORDER BY t.name, i.pk`,
          );
          for (const pkRow of pkResult.rows ?? []) {
            const tableName = rowString(pkRow, "tableName");
            const existing = pksByTable.get(tableName) ?? [];
            existing.push(rowString(pkRow, "colName"));
            pksByTable.set(tableName, existing);
          }

          const fkResult = await adapter.executeReadQuery(
            `WITH user_tables AS (${tableFilter}) SELECT t.name as tableName, f.id as fkId, f."from" as fromCol FROM user_tables t JOIN pragma_foreign_key_list(t.name, '${schemaParamEscaped}') f ORDER BY t.name, f.id, f.seq`,
          );
          for (const row of fkResult.rows ?? []) {
            const tableName = rowString(row, "tableName");
            if (!shouldIncludeTable(tableName)) continue;
            const fkId = Number(row["fkId"]);
            const tableFks = fksByTableAndId.get(tableName) ?? new Map<number, string[]>();
            const cols = tableFks.get(fkId) ?? [];
            cols.push(rowString(row, "fromCol"));
            tableFks.set(fkId, cols);
            fksByTableAndId.set(tableName, tableFks);
          }
        } catch {
          pksByTable.clear();
          fksByTableAndId.clear();
          for (const tRow of tableList.rows ?? []) {
            const tableName = rowString(tRow, "name");
            if (!shouldIncludeTable(tableName)) continue;
            try {
              const qTbl = quoteSingleIdentifier(tableName);
              const fkRes = await adapter.executeReadQuery(`PRAGMA ${schemaPrefix}foreign_key_list(${qTbl})`);
              if ((fkRes.rows ?? []).length === 0) continue;
              const pkRes = await adapter.executeReadQuery(`PRAGMA ${schemaPrefix}table_info(${qTbl})`);
              const pks = (pkRes.rows ?? [])
                .filter((r) => Number(r["pk"] ?? 0) > 0)
                .sort((a, b) => Number(a["pk"] ?? 0) - Number(b["pk"] ?? 0))
                .map((r) => rowString(r, "name"));
              pksByTable.set(tableName, pks);
              const tableFks = new Map<number, string[]>();
              for (const r of fkRes.rows ?? []) {
                const fkId = Number(r["id"] ?? 0);
                const cols = tableFks.get(fkId) ?? [];
                cols.push(rowString(r, "from"));
                tableFks.set(fkId, cols);
              }
              fksByTableAndId.set(tableName, tableFks);
            } catch { /* Ignore */ }
          }
        }

        for (const [tableName, tableFks] of fksByTableAndId) {
          const tableIdxs = byTable.get(tableName) ?? byTableLower.get(tableName.toLowerCase()) ?? [];
          const pkCols = pksByTable.get(tableName) ?? [];

          for (const [fkId, cols] of tableFks) {
            if (pkCols.length >= cols.length) {
              const pkPrefixLower = pkCols.slice(0, cols.length).map((c) => c.toLowerCase());
              if (cols.every((c) => pkPrefixLower.includes(c.toLowerCase()))) continue;
            }

            const hasIndex = tableIdxs.some((idx) => {
              if (idx.isPartial || idx.columns.length < cols.length) return false;
              for (let k = 0; k < cols.length; k++) {
                if (idx.isExpression[k] === true) return false;
              }
              const prefixLower = idx.columns.slice(0, cols.length).map((c) => c.toLowerCase());
              return cols.every((c) => prefixLower.includes(c.toLowerCase()));
            });

            if (!hasIndex) {
              const quotedCols = cols.map((c) => quoteSingleIdentifier(c)).join(", ");
              const idxName = cols.length === 1 ? `idx_${tableName}_${cols[0] ?? ""}` : `idx_${tableName}_fk_${fkId}`;
              findings.push({
                type: "missing_fk_index", severity: "warning", table: tableName,
                column: cols.length === 1 ? (cols[0] ?? "") : cols.join(", "),
                suggestion: `CREATE INDEX ${quoteSingleIdentifier(idxName)} ON ${quoteSingleIdentifier(tableName)}(${quotedCols})`,
              });
            }
          }
        }

        // Check 3: Large tables without secondary indexes
        const unindexedTables: string[] = [];
        for (const row of tableList.rows ?? []) {
          const tableName = rowString(row, "name");
          const sql = rowStringOrNull(row, "sql");
          if (!shouldIncludeTable(tableName)) continue;
          if (virtualTables.has(tableName) || (sql !== null && /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(sql))) continue;
          const tableIdxs = byTable.get(tableName) ?? byTableLower.get(tableName.toLowerCase()) ?? [];
          if (!tableIdxs.some((idx) => !idx.isImplicit)) unindexedTables.push(tableName);
        }

        if (unindexedTables.length > 0) {
          const BATCH_SIZE = 50;
          for (let i = 0; i < unindexedTables.length; i += BATCH_SIZE) {
            const batch = unindexedTables.slice(i, i + BATCH_SIZE);
            const queryParts = batch.map(
              (t) => `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM ${schemaPrefix}${quoteSingleIdentifier(t)}`,
            );
            try {
              const countResult = await adapter.executeReadQuery(queryParts.join(" UNION ALL "));
              for (const row of countResult.rows ?? []) {
                const tableName = rowString(row, "tableName");
                const rowCount = Number(row["cnt"] ?? 0);
                if (rowCount >= 1000) {
                  findings.push({
                    type: "unindexed_large_table", severity: "info", table: tableName,
                    suggestion: `Table ${quoteSingleIdentifier(tableName)} has ${rowCount} rows but no secondary indexes. Consider adding indexes on frequently queried columns.`,
                  });
                }
              }
            } catch {
              for (const tableName of batch) {
                try {
                  const res = await adapter.executeReadQuery(
                    `SELECT COUNT(*) as cnt FROM ${schemaPrefix}${quoteSingleIdentifier(tableName)}`,
                  );
                  const rowCount = Number(res.rows?.[0]?.["cnt"] ?? 0);
                  if (rowCount >= 1000) {
                    findings.push({
                      type: "unindexed_large_table", severity: "info", table: tableName,
                      suggestion: `Table ${quoteSingleIdentifier(tableName)} has ${rowCount} rows but no secondary indexes. Consider adding indexes on frequently queried columns.`,
                    });
                  }
                } catch { /* Ignore */ }
              }
            }
          }
        }

        // Check 4: Index Recommendations based on queries (Composite/Partial)
        const shouldAnalyzeQueries =
          input.recommendComposite !== false &&
          input.queriesToAnalyze !== undefined &&
          input.queriesToAnalyze.length > 0;

        if (shouldAnalyzeQueries) {
          for (const item of input.queriesToAnalyze ?? []) {
            const query = typeof item === "string" ? item : item.sql;
            const queryParams = typeof item === "string" ? undefined : item.parameters;
            const safeQuery = stripLeadingExplainAndComments(query);

            if (safeQuery !== "" && isExplainableQuery(safeQuery)) {
              try {
                const planResult = await adapter.executeReadQuery(`EXPLAIN QUERY PLAN ${safeQuery}`, queryParams);
                const planRows = planResult.rows ?? [];
                const localSyntheticTables = collectLocalSyntheticTables(planRows);
                const dynamicSyntheticTables = collectLocalSyntheticTables(planRows, false);
                const seenInQuery = new Set<string>();

                for (const row of planRows) {
                  const detail = typeof row["detail"] === "string" ? row["detail"] : "";
                  const detailUpper = detail.toUpperCase();
                  const isScan = detailUpper.startsWith("SCAN TABLE") || detailUpper.startsWith("SCAN ");
                  const isSearch = detailUpper.startsWith("SEARCH TABLE") || detailUpper.startsWith("SEARCH ");
                  if (isScan || isSearch) {
                    const { rawTable, usingClause, isVirtualTableScan } = extractExplainTargetAndIndex(detail, safeQuery);
                    const hasCovering =
                      usingClause !== undefined &&
                      (/\bUSING\s+(?:AUTOMATIC\s+)?(?:PARTIAL\s+)?COVERING\s+INDEX\b/i.test(usingClause) ||
                        /\bUSING\s+(?:INTEGER\s+)?PRIMARY\s+KEY\b/i.test(usingClause));
                    if (hasCovering || isVirtualTableScan || rawTable === undefined || rawTable === "") continue;
                    const tableName = resolveTableAliasFromSql(rawTable, safeQuery, localSyntheticTables);

                    if (
                      tableName !== "" && tableName !== "unknown" &&
                      !isSyntheticPlanTarget(tableName, safeQuery, localSyntheticTables, dynamicSyntheticTables) &&
                      !tableName.toUpperCase().includes("VIRTUAL TABLE") &&
                      !virtualTables.has(tableName) &&
                      !isExcludedSystemOrShadowTable(tableName, excludeSystem, virtualTables, shadowTables) &&
                      (targetTable === undefined || tableName.toLowerCase() === targetTable.toLowerCase())
                    ) {
                      const dedupKey = `${isScan ? "SCAN" : "SEARCH"}:${tableName.toLowerCase()}`;
                      if (seenInQuery.has(dedupKey)) continue;
                      seenInQuery.add(dedupKey);
                      findings.push({
                        type: "missing_composite_index", severity: "warning", table: tableName,
                        suggestion: `Query resulted in ${isScan ? "SCAN" : "SEARCH"} TABLE ${quoteSingleIdentifier(tableName)}. Consider analyzing WHERE/JOIN clauses to add a composite or covering index.`,
                      });
                    }
                  }
                }
              } catch (e: unknown) {
                findings.push({
                  type: "invalid_query", severity: "error",
                  suggestion: `Failed to analyze query: ${e instanceof Error ? e.message : String(e)}`,
                });
              }
            } else {
              findings.push({
                type: "invalid_query", severity: "error",
                suggestion: `Query skipped: only SELECT, WITH, UPDATE, DELETE, INSERT, REPLACE, and VALUES queries can be analyzed.`,
              });
            }
          }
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
