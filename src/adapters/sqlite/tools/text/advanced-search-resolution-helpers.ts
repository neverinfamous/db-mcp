/**
 * Advanced Search Resolution Helpers
 *
 * Extracted helpers for validating search techniques, detecting shifted
 * positional parameters, and recovering attached-schema table/column refs.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { AdvancedSearchCodeModeValidationSchema } from "../../schemas/text.js";
import {
  buildAttachedCandidateTable,
  getTableColumnSet,
  isOneOf,
  VALID_SEARCH_TECHNIQUES,
  validateTableExists,
} from "./helpers.js";

export type AdvancedSearchInput = ReturnType<
  typeof AdvancedSearchCodeModeValidationSchema.parse
>;

export type ShiftedSearchSource =
  | "techniques"
  | "fuzzyThreshold"
  | "limit"
  | "includeFacets"
  | "whereClause";

export interface ShiftedSearchState {
  shiftedSearchSource: ShiftedSearchSource | undefined;
  rawShiftedSearchParam: string | undefined;
  didShiftSearchParam: boolean;
  techniques: string[];
}

export interface AdvancedTableCheck {
  schema: string;
  table: string;
}

export function validateSearchTechniques(techniques: string[]): string[] {
  for (const technique of techniques) {
    if (!isOneOf(technique, VALID_SEARCH_TECHNIQUES)) {
      throw new ValidationError(
        `Invalid technique '${technique}'. Must be one of: ${VALID_SEARCH_TECHNIQUES.join(", ")}`,
      );
    }
  }
  return Array.from(new Set(techniques));
}

export function formatAdvancedSearchColumn(
  validColumns: Set<string>,
  bareCol: string,
): string {
  const lower = bareCol.toLowerCase();
  return !validColumns.has(lower) &&
    ["rowid", "_rowid_", "oid"].includes(lower)
    ? lower
    : quoteSingleIdentifier(bareCol);
}

export function detectShiftedSearchParam(params: unknown): {
  rawTechniquesParam: unknown;
  shiftedSearchSource: ShiftedSearchSource | undefined;
  rawShiftedSearchParam: string | undefined;
} {
  if (!isRecord(params)) {
    return {
      rawTechniquesParam: undefined,
      shiftedSearchSource: undefined,
      rawShiftedSearchParam: undefined,
    };
  }
  const rawTechniquesParam = params["techniques"];
  let shiftedSearchSource: ShiftedSearchSource | undefined;
  if (typeof rawTechniquesParam === "string") {
    shiftedSearchSource = "techniques";
  } else if (typeof params["fuzzyThreshold"] === "string") {
    shiftedSearchSource = "fuzzyThreshold";
  } else if (typeof params["limit"] === "string") {
    shiftedSearchSource = "limit";
  } else if (typeof params["includeFacets"] === "string") {
    shiftedSearchSource = "includeFacets";
  } else if (
    typeof params["whereClause"] === "string" &&
    params["conditions"] === undefined
  ) {
    shiftedSearchSource = "whereClause";
  }
  const rawShiftedSearchParam =
    shiftedSearchSource !== undefined
      ? String(params[shiftedSearchSource])
      : undefined;
  return { rawTechniquesParam, shiftedSearchSource, rawShiftedSearchParam };
}

export function parseCodeModeAdvancedInput(
  params: unknown,
  shiftedSearchSource: ShiftedSearchSource | undefined,
  rawShiftedSearchParam: string | undefined,
): { input: AdvancedSearchInput; deferredParseError: Error | undefined } {
  try {
    return {
      input: AdvancedSearchCodeModeValidationSchema.parse(params),
      deferredParseError: undefined,
    };
  } catch (parseErr: unknown) {
    const canDefer =
      parseErr instanceof Error &&
      (shiftedSearchSource === "limit" ||
        shiftedSearchSource === "fuzzyThreshold") &&
      rawShiftedSearchParam !== undefined &&
      rawShiftedSearchParam.length <= 1000 &&
      isRecord(params);
    if (!canDefer) {
      throw parseErr;
    }
    return {
      input: AdvancedSearchCodeModeValidationSchema.parse({
        ...params,
        [shiftedSearchSource]: shiftedSearchSource === "limit" ? 100 : 0.6,
      }),
      deferredParseError: parseErr,
    };
  }
}

export async function findFirstExistingTable(
  adapter: SqliteAdapter,
  candidates: string[],
): Promise<{ candidateTable: string; tableCheck: AdvancedTableCheck } | undefined> {
  return candidates.reduce<
    Promise<{ candidateTable: string; tableCheck: AdvancedTableCheck } | undefined>
  >(async (prevPromise, candidateTable) => {
    const prev = await prevPromise;
    if (prev !== undefined) {
      return prev;
    }
    try {
      const tableCheck = await validateTableExists(adapter, candidateTable);
      return { candidateTable, tableCheck };
    } catch {
      return undefined;
    }
  }, Promise.resolve(undefined));
}

export function applyShiftedSearchSourceDefaults(
  input: AdvancedSearchInput,
  state: ShiftedSearchState,
): void {
  switch (state.shiftedSearchSource) {
    case "techniques":
      input.techniques = ["exact", "fuzzy", "phonetic"];
      state.techniques = ["exact", "fuzzy", "phonetic"];
      break;
    case "fuzzyThreshold":
      input.fuzzyThreshold = 0.6;
      break;
    case "limit":
      input.limit = 100;
      break;
    case "includeFacets":
      input.includeFacets = false;
      break;
    case "whereClause":
      if (input.conditions === undefined) {
        input.whereClause = undefined;
      }
      break;
    case undefined:
      break;
    default:
      break;
  }
}

function applyRecoveredTermOptions(
  input: AdvancedSearchInput,
  prevTerm: string,
): void {
  const trimmed = prevTerm.trim();
  if (/^(?:true|false)$/i.test(trimmed)) {
    input.includeFacets = trimmed.toLowerCase() === "true";
    return;
  }
  if (trimmed === "" || !Number.isFinite(Number(trimmed))) {
    return;
  }
  const numVal = Number(trimmed);
  if (numVal >= 0 && numVal < 1) {
    input.fuzzyThreshold = numVal;
  } else if (Number.isInteger(numVal) && numVal >= 1) {
    input.limit = numVal;
  }
}

async function resolveDottedTableCandidate(
  adapter: SqliteAdapter,
  input: AdvancedSearchInput,
  parsedTbl: { schema: string; table: string },
  err: unknown,
): Promise<AdvancedTableCheck> {
  const dbList = await adapter.executeReadQuery(
    "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
    [parsedTbl.table],
  );
  if ((dbList.rows ?? []).length > 0) {
    const swappedTable = buildAttachedCandidateTable(
      parsedTbl.table,
      parsedTbl.schema,
    );
    const swappedCheck = await validateTableExists(adapter, swappedTable);
    input.table = swappedTable;
    return swappedCheck;
  }
  if (input.schema !== undefined) {
    throw err;
  }
  const innerParsed = parsedTbl.table.includes(".")
    ? parseTableReference(parsedTbl.table)
    : undefined;
  const cleanColSchema = unquoteIdentifier(input.column.trim());
  const dbListCol =
    innerParsed === undefined && cleanColSchema !== ""
      ? await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanColSchema],
        )
      : { rows: [] };
  const isColAttachedSchema = (dbListCol.rows ?? []).length > 0;
  const innerSchema =
    innerParsed?.schema !== undefined && innerParsed.schema !== ""
      ? innerParsed.schema
      : undefined;
  const candidateTableRef =
    innerParsed !== undefined && innerSchema !== undefined
      ? buildAttachedCandidateTable(parsedTbl.schema, innerSchema)
      : isColAttachedSchema
        ? buildAttachedCandidateTable(cleanColSchema, parsedTbl.schema)
        : parsedTbl.schema;
  const candidateColName =
    innerParsed !== undefined && innerSchema !== undefined
      ? innerParsed.table
      : parsedTbl.table;
  const candidateTblCheck = await validateTableExists(adapter, candidateTableRef);
  const candidateCols = await getTableColumnSet(adapter, candidateTblCheck);
  if (!candidateCols.has(candidateColName.toLowerCase())) {
    throw err;
  }
  const prevCol = input.column;
  const prevTerm = input.searchTerm;
  input.table = candidateTableRef;
  input.column = candidateColName;
  if (!isColAttachedSchema && prevCol.toLowerCase() !== candidateColName.toLowerCase()) {
    input.searchTerm = prevCol;
    applyRecoveredTermOptions(input, prevTerm);
  }
  return candidateTblCheck;
}

function parseEffectiveTableReference(rawTable: string): {
  schema?: string;
  table: string;
} {
  let parsed = parseTableReference(rawTable);
  const trimmed = rawTable.trim();
  if (parsed.schema === undefined && unquoteIdentifier(trimmed) !== trimmed) {
    const inner = parseTableReference(unquoteIdentifier(trimmed));
    if (inner.schema !== undefined && inner.schema !== "") {
      parsed = inner;
    }
  }
  return parsed;
}

export async function resolveAdvancedTableFallback(
  adapter: SqliteAdapter,
  input: AdvancedSearchInput,
  state: ShiftedSearchState,
): Promise<AdvancedTableCheck> {
  try {
    return await validateTableExists(adapter, input.table);
  } catch (err: unknown) {
    const parsedTbl = parseEffectiveTableReference(input.table);
    if (parsedTbl.schema !== undefined && parsedTbl.schema !== "") {
      try {
        return await resolveDottedTableCandidate(
          adapter,
          input,
          { schema: parsedTbl.schema, table: parsedTbl.table },
          err,
        );
      } catch {
        throw err;
      }
    }
    if (input.schema !== undefined) {
      throw err;
    }
    const dottedColCheck = await tryResolveDottedColFallback(adapter, input);
    if (dottedColCheck !== undefined) {
      return dottedColCheck;
    }
    if (typeof state.rawShiftedSearchParam === "string") {
      const shiftedMatch = await findFirstExistingTable(adapter, [
        buildAttachedCandidateTable(input.table, input.column),
        buildAttachedCandidateTable(input.column, input.table),
      ]);
      if (shiftedMatch !== undefined) {
        const { candidateTable, tableCheck } = shiftedMatch;
        input.table =
          tableCheck.schema !== ""
            ? buildAttachedCandidateTable(tableCheck.schema, tableCheck.table)
            : candidateTable;
        input.column = input.searchTerm;
        input.searchTerm = state.rawShiftedSearchParam;
        state.didShiftSearchParam = true;
        applyShiftedSearchSourceDefaults(input, state);
        return tableCheck;
      }
    }
    throw err;
  }
}

async function tryResolveDottedColFallback(
  adapter: SqliteAdapter,
  input: AdvancedSearchInput,
): Promise<AdvancedTableCheck | undefined> {
  if (!input.column.includes(".")) {
    return undefined;
  }
  const parsedCol = parseTableReference(input.column);
  if (parsedCol.schema === undefined || parsedCol.table === "") {
    return undefined;
  }
  try {
    const candidateTable = buildAttachedCandidateTable(
      input.table,
      parsedCol.schema,
    );
    const resolvedCheck = await validateTableExists(adapter, candidateTable);
    input.table = candidateTable;
    input.column = parsedCol.table;
    return resolvedCheck;
  } catch {
    return undefined;
  }
}

export async function resolveAttachedColSchemaShift(
  adapter: SqliteAdapter,
  input: AdvancedSearchInput,
  state: ShiftedSearchState,
  tableCheck: AdvancedTableCheck,
): Promise<AdvancedTableCheck> {
  if (
    input.schema !== undefined ||
    typeof state.rawShiftedSearchParam !== "string" ||
    state.didShiftSearchParam ||
    parseTableReference(input.table).schema !== undefined
  ) {
    return tableCheck;
  }
  const initialCols = await getTableColumnSet(adapter, tableCheck);
  const cleanColSchema = unquoteIdentifier(input.column.trim());
  if (cleanColSchema === "" || initialCols.has(cleanColSchema.toLowerCase())) {
    return tableCheck;
  }
  try {
    const dbListCol = await adapter.executeReadQuery(
      "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
      [cleanColSchema],
    );
    if ((dbListCol.rows ?? []).length === 0) {
      return tableCheck;
    }
    const swappedTable = buildAttachedCandidateTable(cleanColSchema, input.table);
    const swappedCheck = await validateTableExists(adapter, swappedTable);
    input.table = swappedTable;
    input.column = input.searchTerm;
    input.searchTerm = state.rawShiftedSearchParam;
    state.didShiftSearchParam = true;
    applyShiftedSearchSourceDefaults(input, state);
    return swappedCheck;
  } catch {
    return tableCheck;
  }
}
