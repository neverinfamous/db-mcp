/**
 * Index Audit Scope & Index Loader Helpers
 *
 * Extracted from `indexes.ts` to keep functions small, shallow, and files well under 500 lines.
 */

import type { z } from "zod";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { type ErrorResponse, formatHandlerError } from "../../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";
import { IndexAuditCodeModeValidationSchema } from "../../../schemas/introspection.js";
import { resolveExplicitSchema } from "../../schema/system-filters.js";
import { resolveSwappedSchemaAndTable } from "../../schema/constraints-helpers.js";
import {
  stripLeadingExplainAndComments,
  isExplainableQuery,
  resolveIndexAuditTargetTable,
} from "./helpers.js";
import { type IndexEntry, buildIndexEntry } from "./indexes-checks.js";

export type ParsedIndexAuditInput = z.infer<
  typeof IndexAuditCodeModeValidationSchema
>;

export interface AuditScopeState {
  schemaPrefix: string;
  schemaParam: string;
  targetTable: string | undefined;
  indexQuery: string;
}

type ScopeStepResult =
  | { ok: true }
  | { ok: false; response: Record<string, unknown> | ErrorResponse };

function parseSeverityLiteral(
  raw: string,
): "info" | "warning" | "error" | undefined {
  const lower = raw.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase();
  if (lower === "info" || lower === "warning" || lower === "error") {
    return lower;
  }
  return undefined;
}

function buildSchemaPrefix(schemaName: string): string {
  return schemaName.toLowerCase() === "main"
    ? "main."
    : `${quoteSingleIdentifier(schemaName)}.`;
}

async function resolveSchemaParam(
  adapter: SqliteAdapter,
  input: ParsedIndexAuditInput,
  isCodeMode: boolean,
  state: AuditScopeState,
): Promise<ScopeStepResult> {
  if (input.schema === undefined) return { ok: true };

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
      const sevFromSchema = parseSeverityLiteral(input.schema);
      const sevFromTable = parseSeverityLiteral(input.table);
      if (input.minSeverity === undefined && sevFromSchema !== undefined) {
        input.minSeverity = sevFromSchema;
        input.schema = undefined;
      } else if (input.minSeverity === undefined && sevFromTable !== undefined) {
        input.minSeverity = sevFromTable;
        input.table = input.schema;
        input.schema = undefined;
      } else {
        return { ok: false, response: formatHandlerError(error) };
      }
    }
  } else {
    try {
      resolvedSchema = await resolveExplicitSchema(adapter, input.schema);
    } catch (error: unknown) {
      const sevFromSchema = isCodeMode
        ? parseSeverityLiteral(input.schema)
        : undefined;
      if (input.minSeverity === undefined && sevFromSchema !== undefined) {
        input.minSeverity = sevFromSchema;
        input.schema = undefined;
      } else {
        return { ok: false, response: formatHandlerError(error) };
      }
    }
  }

  if (resolvedSchema !== undefined) {
    state.schemaParam = resolvedSchema;
    state.schemaPrefix = buildSchemaPrefix(resolvedSchema);
    state.indexQuery = `SELECT name, tbl_name, sql FROM ${state.schemaPrefix}sqlite_master WHERE type = 'index'`;
  }
  return { ok: true };
}

async function resolveTableFallbackCodeMode(
  adapter: SqliteAdapter,
  input: ParsedIndexAuditInput,
  rawTable: string,
  failureResponse: Record<string, unknown>,
  state: AuditScopeState,
): Promise<ScopeStepResult> {
  const rawTrimmed = rawTable.trim();
  const sevFromTable = parseSeverityLiteral(rawTrimmed);
  if (
    failureResponse["code"] === "TABLE_NOT_FOUND" &&
    input.minSeverity === undefined &&
    sevFromTable !== undefined
  ) {
    input.minSeverity = sevFromTable;
    input.table = undefined;
    return { ok: true };
  }

  const noQueries =
    input.queriesToAnalyze === undefined || input.queriesToAnalyze.length === 0;
  if (noQueries && isExplainableQuery(stripLeadingExplainAndComments(rawTrimmed))) {
    input.queriesToAnalyze = [rawTrimmed];
    input.recommendComposite ??= true;
    input.table = undefined;
    return { ok: true };
  }

  const parsedQueriesFromTable =
    noQueries && (rawTrimmed.startsWith("[") || rawTrimmed.startsWith("{"))
      ? IndexAuditCodeModeValidationSchema.safeParse({
          queriesToAnalyze: rawTrimmed,
        })
      : undefined;
  const parsedList = parsedQueriesFromTable?.success
    ? parsedQueriesFromTable.data.queriesToAnalyze
    : undefined;
  if (
    parsedList !== undefined &&
    parsedList.length > 0 &&
    parsedList.every((q) =>
      isExplainableQuery(
        stripLeadingExplainAndComments(typeof q === "string" ? q : q.sql),
      ),
    )
  ) {
    input.queriesToAnalyze = parsedList;
    input.recommendComposite ??= true;
    input.table = undefined;
    return { ok: true };
  }

  if (
    failureResponse["code"] === "TABLE_NOT_FOUND" &&
    input.schema === undefined &&
    !rawTrimmed.includes(".")
  ) {
    try {
      const attachedSchema = await resolveExplicitSchema(adapter, rawTrimmed);
      state.schemaParam = attachedSchema;
      state.schemaPrefix = buildSchemaPrefix(attachedSchema);
      state.indexQuery = `SELECT name, tbl_name, sql FROM ${state.schemaPrefix}sqlite_master WHERE type = 'index'`;
      input.table = undefined;
      return { ok: true };
    } catch {
      return { ok: false, response: failureResponse };
    }
  }
  return { ok: false, response: failureResponse };
}

export async function resolveIndexAuditScope(
  adapter: SqliteAdapter,
  input: ParsedIndexAuditInput,
  isCodeMode: boolean,
): Promise<
  | { ok: true; state: AuditScopeState }
  | { ok: false; response: Record<string, unknown> | ErrorResponse }
> {
  const state: AuditScopeState = {
    schemaPrefix: "main.",
    schemaParam: "main",
    targetTable: undefined,
    indexQuery: `SELECT name, tbl_name, sql FROM main.sqlite_master WHERE type = 'index'`,
  };

  const schemaStep = await resolveSchemaParam(adapter, input, isCodeMode, state);
  if (!schemaStep.ok) return schemaStep;

  if (input.table === undefined) return { ok: true, state };

  const resolved = await resolveIndexAuditTargetTable(
    adapter,
    input.table,
    input.schema !== undefined ? state.schemaParam : undefined,
  );
  if (resolved.ok) {
    state.targetTable = resolved.targetTable;
    state.schemaParam = resolved.schemaParam;
    state.schemaPrefix = resolved.schemaPrefix;
    const escaped = state.targetTable.replace(/'/g, "''");
    state.indexQuery = `SELECT name, tbl_name, sql FROM ${state.schemaPrefix}sqlite_master WHERE type = 'index' AND tbl_name = '${escaped}'`;
    return { ok: true, state };
  }

  if (!isCodeMode) {
    return { ok: false, response: resolved.response };
  }
  const fallbackStep = await resolveTableFallbackCodeMode(
    adapter,
    input,
    input.table,
    resolved.response,
    state,
  );
  if (!fallbackStep.ok) return fallbackStep;
  return { ok: true, state };
}

async function loadFallbackIndexBatch(
  adapter: SqliteAdapter,
  batch: Record<string, unknown>[],
  schemaPrefix: string,
  schemaParamEscaped: string,
  indexes: IndexEntry[],
): Promise<void> {
  const queryParts = batch.map((row) => {
    const idxName = rowString(row, "name").replace(/'/g, "''");
    return `SELECT '${idxName}' as idxName, name as colName FROM pragma_index_info('${idxName}', '${schemaParamEscaped}')`;
  });
  try {
    const colResult = await adapter.executeReadQuery(
      queryParts.join(" UNION ALL "),
    );
    const colsByIdx = new Map<string, string[]>();
    const exprByIdx = new Map<string, boolean[]>();
    for (const cRow of colResult.rows ?? []) {
      const idxName = rowString(cRow, "idxName");
      const cols = colsByIdx.get(idxName) ?? [];
      const exprs = exprByIdx.get(idxName) ?? [];
      const rawColName = cRow["colName"];
      const isColStr = typeof rawColName === "string";
      cols.push(isColStr ? rawColName : "<expression>");
      exprs.push(!isColStr);
      colsByIdx.set(idxName, cols);
      exprByIdx.set(idxName, exprs);
    }
    for (const row of batch) {
      const idxName = rowString(row, "name");
      indexes.push(
        buildIndexEntry(
          idxName,
          rowString(row, "tbl_name"),
          rowStringOrNull(row, "sql"),
          colsByIdx.get(idxName) ?? [],
          exprByIdx.get(idxName) ?? [],
        ),
      );
    }
  } catch {
    const entries = await Promise.all(
      batch.map(async (row) => {
        const indexName = rowString(row, "name");
        try {
          const colResult = await adapter.executeReadQuery(
            `PRAGMA ${schemaPrefix}index_info(${quoteSingleIdentifier(indexName)})`,
          );
          const colRows = colResult.rows ?? [];
          const columns = colRows.map((c) =>
            typeof c["name"] === "string" ? c["name"] : "<expression>",
          );
          const isExpression = colRows.map((c) => typeof c["name"] !== "string");
          return buildIndexEntry(
            indexName,
            rowString(row, "tbl_name"),
            rowStringOrNull(row, "sql"),
            columns,
            isExpression,
          );
        } catch {
          return null;
        }
      }),
    );
    for (const entry of entries) {
      if (entry !== null) indexes.push(entry);
    }
  }
}

export async function loadAuditIndexes(
  adapter: SqliteAdapter,
  indexQuery: string,
  schemaPrefix: string,
  schemaParamEscaped: string,
  shouldIncludeTable: (tblName: string) => boolean,
): Promise<IndexEntry[]> {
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
        currentIndex = buildIndexEntry(
          indexName,
          tableName,
          rowStringOrNull(row, "sqlDef"),
          [],
          [],
        );
        grouped.set(indexName, currentIndex);
      }
      const rawColName = row["colName"];
      const isColStr = typeof rawColName === "string";
      currentIndex.columns.push(isColStr ? rawColName : "<expression>");
      currentIndex.isExpression.push(!isColStr);
    }
    return [...grouped.values()];
  } catch {
    const indexResult = await adapter.executeReadQuery(indexQuery);
    const fallbackIndexes = (indexResult.rows ?? []).filter((row) =>
      shouldIncludeTable(rowString(row, "tbl_name")),
    );
    const indexes: IndexEntry[] = [];
    const batches: Record<string, unknown>[][] = [];
    for (let i = 0; i < fallbackIndexes.length; i += 50) {
      batches.push(fallbackIndexes.slice(i, i + 50));
    }
    await batches.reduce<Promise<void>>(async (prev, batch) => {
      await prev;
      await loadFallbackIndexBatch(
        adapter,
        batch,
        schemaPrefix,
        schemaParamEscaped,
        indexes,
      );
    }, Promise.resolve());
    return indexes;
  }
}
