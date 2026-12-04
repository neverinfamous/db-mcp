/**
 * Advanced Search Parameter & Table Resolution
 *
 * Detects shifted positional parameters and recovers attached-schema
 * table/column/searchTerm references for sqlite_advanced_search.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { parseTableReference } from "../../../../utils/index.js";
import {
  AdvancedSearchValidationSchema,
  extractDirectAdvancedDottedContext,
} from "../../schemas/text.js";
import { hasCodeModeDirtySearchValue } from "../../schemas/text/search-advanced-hybrid-codemode-helpers.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";
import { resolveTextSchemaTarget } from "./helpers-schema-target.js";
import { getSchemaTableHint } from "./search-query.js";
import {
  buildAttachedCandidateTable,
  formatRegexTable,
  getTableColumnSet,
  isOneOf,
  resolveBareColumnName,
  unwrapTextTupleOrMapParams,
  VALID_SEARCH_TECHNIQUES,
  validateColumnExists,
} from "./helpers.js";
import {
  detectShiftedSearchParam,
  findFirstExistingTable,
  formatAdvancedSearchColumn,
  parseCodeModeAdvancedInput,
  resolveAdvancedTableFallback,
  resolveAttachedColSchemaShift,
  type ShiftedSearchState,
  validateSearchTechniques,
} from "./advanced-search-resolution-helpers.js";

export interface ResolvedAdvancedSearchContext {
  input: ReturnType<typeof AdvancedSearchValidationSchema.parse>;
  techniques: string[];
  tableCheck: { schema: string; table: string };
  table: string;
  validColumns: Set<string>;
  column: string;
}

async function resolveDirectAdvancedContext(
  adapter: SqliteAdapter,
  rawParams: unknown,
): Promise<ResolvedAdvancedSearchContext> {
  const input = AdvancedSearchValidationSchema.parse(rawParams);
  const techniques = validateSearchTechniques(input.techniques);
  const resolved = await resolveDirectSingleColumnTarget(
    adapter,
    rawParams,
    {
      table: input.table,
      column: input.column,
      schema: input.schema,
    },
    extractDirectAdvancedDottedContext,
    true,
  );
  input.table = resolved.table;
  input.column = resolved.column;
  const tableCheck = resolved.tableCheck;
  const table = formatRegexTable(input.table, tableCheck);
  const validColumns = await getTableColumnSet(adapter, tableCheck);
  const bareCol = resolveBareColumnName(
    resolved.resolvedCol,
    tableCheck.table,
    validColumns,
    tableCheck.schema,
  );
  return {
    input,
    techniques,
    tableCheck,
    table,
    validColumns,
    column: formatAdvancedSearchColumn(validColumns, bareCol),
  };
}

async function tryShiftTechniquesAsSearchTerm(
  adapter: SqliteAdapter,
  input: ReturnType<typeof AdvancedSearchValidationSchema.parse>,
  rawTechniquesParam: unknown,
): Promise<boolean> {
  if (
    input.schema !== undefined ||
    !input.techniques.some((t) => !isOneOf(t, VALID_SEARCH_TECHNIQUES)) ||
    typeof rawTechniquesParam !== "string" ||
    parseTableReference(input.table).schema !== undefined
  ) {
    return false;
  }
  const shiftedMatch = await findFirstExistingTable(adapter, [
    buildAttachedCandidateTable(input.table, input.column),
    buildAttachedCandidateTable(input.column, input.table),
  ]);
  if (shiftedMatch === undefined) return false;

  const { candidateTable, tableCheck: resolvedTbl } = shiftedMatch;
  input.table =
    resolvedTbl.schema !== ""
      ? buildAttachedCandidateTable(resolvedTbl.schema, resolvedTbl.table)
      : candidateTable;
  input.column = input.searchTerm;
  input.searchTerm = rawTechniquesParam;
  input.techniques = ["exact", "fuzzy", "phonetic"];
  return true;
}

export async function resolveAdvancedSearchContext(
  adapter: SqliteAdapter,
  rawParams: unknown,
  isCodeMode = false,
): Promise<ResolvedAdvancedSearchContext> {
  if (!isCodeMode) {
    return resolveDirectAdvancedContext(adapter, rawParams);
  }
  const params = hasCodeModeDirtySearchValue(rawParams, false)
    ? rawParams
    : unwrapTextTupleOrMapParams(rawParams, "advancedSearch");
  const { rawTechniquesParam, shiftedSearchSource, rawShiftedSearchParam } =
    detectShiftedSearchParam(params);
  const { input, deferredParseError } = parseCodeModeAdvancedInput(
    params,
    shiftedSearchSource,
    rawShiftedSearchParam,
  );
  const didShiftSearchParam = await tryShiftTechniquesAsSearchTerm(
    adapter,
    input,
    rawTechniquesParam,
  );

  const state: ShiftedSearchState = {
    shiftedSearchSource,
    rawShiftedSearchParam,
    didShiftSearchParam,
    techniques: validateSearchTechniques(input.techniques),
  };

  const initialTableCheck = await resolveTextSchemaTarget(
    adapter,
    input.schema,
    () => resolveAdvancedTableFallback(adapter, input, state),
    getSchemaTableHint(input.table, input.schema),
  );
  const tableCheck = await resolveAttachedColSchemaShift(
    adapter,
    input,
    state,
    initialTableCheck,
  );

  if (deferredParseError !== undefined && !state.didShiftSearchParam) {
    throw deferredParseError;
  }
  const resolvedCol = await validateColumnExists(
    adapter,
    input.table,
    input.column,
  );

  const table = formatRegexTable(input.table, tableCheck);
  const validColumns = await getTableColumnSet(adapter, tableCheck);
  const bareCol = resolveBareColumnName(
    resolvedCol,
    tableCheck.table,
    validColumns,
    tableCheck.schema,
  );
  return {
    input,
    techniques: state.techniques,
    tableCheck,
    table,
    validColumns,
    column: formatAdvancedSearchColumn(validColumns, bareCol),
  };
}
