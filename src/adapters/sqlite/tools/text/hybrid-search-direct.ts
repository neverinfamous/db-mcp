/**
 * Direct MCP Parameter & Target Resolution for `sqlite_hybrid_search`
 *
 * Validates Direct MCP inputs deterministically without Code Mode positional,
 * container, or swapped-schema heuristics, and shares final context validation
 * with the Code Mode resolver.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  HybridSearchValidationSchema,
  extractDirectHybridDottedContext,
  type HybridSearchInput,
} from "../../schemas/text.js";
import {
  buildRegexWhereClause,
  formatRegexTable,
  getTableColumnSet,
  resolveBareColumnName,
  VALID_HYBRID_METRICS,
  validateColumnExists,
  validateTableExists,
} from "./helpers.js";
import {
  resolveDirectDottedColumn,
  validateDirectSchema,
} from "./regex-target.js";
import type { ResolvedHybridSearchContext } from "./hybrid-search-resolution.js";

/**
 * Resolve default vector column, validate weights & query/vector requirements,
 * build WHERE SQL, and format the final `ResolvedHybridSearchContext`.
 */
export async function finalizeHybridSearchContext(
  adapter: SqliteAdapter,
  input: HybridSearchInput,
  tableCheck: { schema: string; table: string },
  table: string,
  validColumns: Set<string>,
  rawVectorCol: string | undefined,
  rawQuery: string,
  rawFtsTable: string | undefined,
  resolvedVecCol: string | undefined,
): Promise<ResolvedHybridSearchContext> {
  const hasVector = input.queryVector !== undefined && input.queryVector.length > 0;
  const ftsWeight = input.ftsWeight ?? 1.0;
  const vectorWeight = input.vectorWeight ?? 1.0;
  if (ftsWeight === 0 && vectorWeight === 0) {
    throw new ValidationError(
      "At least one of ftsWeight or vectorWeight must be greater than 0",
    );
  }

  const hasQuery = rawQuery.trim().length > 0;
  if (!hasQuery && !hasVector) {
    throw new ValidationError(
      "Either a non-empty 'query' or 'queryVector' must be provided",
    );
  }
  if (vectorWeight === 0 && !hasQuery) {
    throw new ValidationError(
      "query must be non-empty when vectorWeight is 0",
    );
  }
  if (ftsWeight === 0 && !hasVector) {
    throw new ValidationError(
      "queryVector is required when ftsWeight is 0",
    );
  }
  if (hasVector && rawVectorCol === undefined) {
    throw new ValidationError(
      "vectorColumn is required when queryVector is provided",
    );
  }

  const { whereSql, whereParams } = await buildRegexWhereClause(
    adapter,
    input.table,
    table,
    tableCheck.table,
    input,
    validColumns,
  );

  let vectorColumn: string | undefined;
  let bareVecCol: string | undefined;
  if (rawVectorCol !== undefined) {
    bareVecCol = resolveBareColumnName(
      resolvedVecCol ?? rawVectorCol,
      tableCheck.table,
      validColumns,
      tableCheck.schema,
    );
    vectorColumn = quoteSingleIdentifier(bareVecCol);
  }

  return {
    input,
    rawVectorCol,
    rawQuery,
    rawFtsTable,
    hasVector,
    hasQuery,
    ftsWeight,
    vectorWeight,
    tableCheck,
    table,
    validColumns,
    whereSql,
    whereParams,
    vectorColumn,
    bareVecCol,
  };
}

/**
 * Resolve Direct MCP `sqlite_hybrid_search` parameters and target table/column
 * literally without Code Mode argument swapping or heuristics.
 */
export async function resolveDirectHybridSearchContext(
  adapter: SqliteAdapter,
  rawParams: unknown,
): Promise<ResolvedHybridSearchContext> {
  const input = HybridSearchValidationSchema.parse(rawParams);
  if (
    !VALID_HYBRID_METRICS.includes(
      input.metric as (typeof VALID_HYBRID_METRICS)[number],
    )
  ) {
    throw new ValidationError(
      `Invalid metric '${input.metric}'. Must be one of: ${VALID_HYBRID_METRICS.join(", ")}`,
    );
  }

  const cleanSchema = await validateDirectSchema(adapter, input.schema);
  let rawVectorCol = input.vectorColumn;
  const rawQuery = input.query.replaceAll("\x00", "");
  const rawFtsTable = input.ftsTable;
  const hasVector = input.queryVector !== undefined && input.queryVector.length > 0;

  const dottedCtx = extractDirectHybridDottedContext(rawParams);
  if (!dottedCtx.hasTable && dottedCtx.dottedCol !== undefined) {
    const resolvedDotted = await resolveDirectDottedColumn(
      adapter,
      dottedCtx.dottedCol,
      cleanSchema,
      true,
    );
    if (resolvedDotted !== null) {
      input.table = resolvedDotted.table;
      rawVectorCol = resolvedDotted.column;
    }
  }

  const tableCheck = await validateTableExists(adapter, input.table, false);
  const table = formatRegexTable(input.table, tableCheck);
  const validColumns = await getTableColumnSet(adapter, tableCheck);

  const defaultVecCol = validColumns.has("embedding")
    ? "embedding"
    : validColumns.has("vector")
      ? "vector"
      : validColumns.has("vec")
        ? "vec"
        : undefined;

  let resolvedVecCol: string | undefined;
  if (rawVectorCol !== undefined) {
    resolvedVecCol = await validateColumnExists(
      adapter,
      input.table,
      rawVectorCol,
    );
  } else if (hasVector && defaultVecCol !== undefined) {
    rawVectorCol = defaultVecCol;
    resolvedVecCol = defaultVecCol;
  }

  return finalizeHybridSearchContext(
    adapter,
    input,
    tableCheck,
    table,
    validColumns,
    rawVectorCol,
    rawQuery,
    rawFtsTable,
    resolvedVecCol,
  );
}
