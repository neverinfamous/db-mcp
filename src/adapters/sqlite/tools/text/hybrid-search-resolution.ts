/**
 * Hybrid Search Parameter & Table Resolution
 *
 * Parses hybrid search parameters, disambiguates attached-DB and positional
 * table/vectorColumn/query/ftsTable arguments, and validates weights.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  HybridSearchCodeModeValidationSchema,
  type HybridSearchInput,
} from "../../schemas/text.js";
import { hasCodeModeDirtySearchValue } from "../../schemas/text/search-advanced-hybrid-codemode-helpers.js";
import { resolveTextSchemaTarget } from "./helpers-schema-target.js";
import { getSchemaTableHint } from "./search-query.js";
import {
  buildAttachedCandidateTable,
  formatRegexTable,
  getTableColumnSet,
  isOneOf,
  unwrapTextTupleOrMapParams,
  VALID_HYBRID_METRICS,
  validateTableExists,
} from "./helpers.js";
import {
  finalizeHybridSearchContext,
  resolveDirectHybridSearchContext,
} from "./hybrid-search-direct.js";
import {
  applyMergedSchemaVecColShift,
  resolveAttachedVecColSchemaSwap,
  resolveEffectiveVectorColumn,
  resolveHybridTableFallback,
  resolvePositionalVecColOrFtsSwap,
  type HybridResolutionState,
} from "./hybrid-search-resolution-helpers.js";

export interface ResolvedHybridSearchContext {
  input: HybridSearchInput;
  rawVectorCol: string | undefined;
  rawQuery: string;
  rawFtsTable: string | undefined;
  hasVector: boolean;
  hasQuery: boolean;
  ftsWeight: number;
  vectorWeight: number;
  tableCheck: { schema: string; table: string };
  table: string;
  validColumns: Set<string>;
  whereSql: string;
  whereParams: unknown[];
  vectorColumn: string | undefined;
  bareVecCol: string | undefined;
}

export async function resolveHybridSearchContext(
  adapter: SqliteAdapter,
  rawParams: unknown,
  isCodeMode = false,
): Promise<ResolvedHybridSearchContext> {
  if (!isCodeMode) {
    return resolveDirectHybridSearchContext(adapter, rawParams);
  }
  const wasPositionalVectorCol =
    isRecord(rawParams) && rawParams["_positionalVectorColumn"] === true;
  const params = hasCodeModeDirtySearchValue(rawParams, true)
    ? rawParams
    : unwrapTextTupleOrMapParams(rawParams, "hybridSearch");
  const isPositionalVectorCol =
    wasPositionalVectorCol ||
    (isRecord(params) && params["_positionalVectorColumn"] === true);
  const input = HybridSearchCodeModeValidationSchema.parse(params);
  if (!isOneOf(input.metric, VALID_HYBRID_METRICS)) {
    throw new ValidationError(
      `Invalid metric '${input.metric}'. Must be one of: ${VALID_HYBRID_METRICS.join(", ")}`,
    );
  }

  const state: HybridResolutionState = {
    input,
    rawVectorCol: input.vectorColumn,
    rawQuery: input.query.replaceAll("\x00", ""),
    rawFtsTable: input.ftsTable,
    hasVector: input.queryVector !== undefined && input.queryVector.length > 0,
    isPositionalVectorCol,
    mergedSchemaTableFromVecCol: false,
  };

  const initialCheck = await resolveTextSchemaTarget(
    adapter,
    input.schema,
    () => resolveHybridTableFallback(adapter, state),
    getSchemaTableHint(input.table, input.schema),
  );
  const initialTable = formatRegexTable(input.table, initialCheck);
  const initialValidCols = await getTableColumnSet(adapter, initialCheck);

  const { tableCheck, table, validColumns } =
    await resolveAttachedVecColSchemaSwap(
      adapter,
      state,
      initialCheck,
      initialTable,
      initialValidCols,
    );

  applyMergedSchemaVecColShift(state, tableCheck, validColumns);
  await resolvePositionalVecColOrFtsSwap(
    adapter,
    state,
    tableCheck,
    validColumns,
  );
  const resolvedVecCol = await resolveEffectiveVectorColumn(
    adapter,
    state,
    tableCheck,
    validColumns,
  );

  return finalizeHybridSearchContext(
    adapter,
    input,
    tableCheck,
    table,
    validColumns,
    state.rawVectorCol,
    state.rawQuery,
    state.rawFtsTable,
    resolvedVecCol,
  );
}

/**
 * Resolve explicit `ftsTable`, preferring `tableCheck.schema` for unqualified or
 * literal dotted names in attached/temp schemas without misinterpreting dotted
 * `main` tables (e.g., `dot.test`) as schema prefixes.
 */
export async function resolveHybridFtsTable(
  adapter: SqliteAdapter,
  rawFtsTable: string,
  tableCheck: { schema: string; table: string },
  inputTable: string,
  explicitSchema: string | undefined,
): Promise<{
  ftsTableCheck: { schema: string; table: string };
  resolvedFtsRef: string;
}> {
  const parsedFts = parseTableReference(rawFtsTable);
  const innerFts =
    parsedFts.schema === undefined &&
    unquoteIdentifier(rawFtsTable.trim()) !== rawFtsTable.trim()
      ? parseTableReference(unquoteIdentifier(rawFtsTable.trim()))
      : parsedFts;
  let hasKnownSchemaPrefix = false;
  if (innerFts.schema !== undefined && innerFts.schema !== "") {
    const dbList = await adapter.executeReadQuery(
      "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
      [innerFts.schema],
    );
    hasKnownSchemaPrefix = (dbList.rows ?? []).length > 0;
  }

  const explicitTableSchema = parseTableReference(inputTable).schema;
  const shouldPreferTableSchema =
    !hasKnownSchemaPrefix &&
    tableCheck.schema !== "" &&
    (explicitSchema !== undefined ||
      tableCheck.schema.toLowerCase() !== "main" ||
      explicitTableSchema?.toLowerCase() === "main");

  if (shouldPreferTableSchema) {
    const qualifiedFts = buildAttachedCandidateTable(
      tableCheck.schema,
      unquoteIdentifier(rawFtsTable.trim()),
    );
    try {
      const ftsTableCheck = await validateTableExists(adapter, qualifiedFts);
      return { ftsTableCheck, resolvedFtsRef: qualifiedFts };
    } catch (err: unknown) {
      if (explicitSchema !== undefined) {
        throw err;
      }
    }
  }

  const ftsTableCheck = await validateTableExists(adapter, rawFtsTable);
  return { ftsTableCheck, resolvedFtsRef: rawFtsTable };
}
