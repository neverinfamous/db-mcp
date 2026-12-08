/**
 * Text Search Fallback Helpers
 *
 * Extracted helpers for detecting shifted fuzzy/phonetic arguments and
 * resolving attached-schema/dotted table fallbacks without deep nesting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  VALID_PHONETIC_ALGORITHMS,
  isOneOf,
  splitUnquotedDots,
} from "./helpers-preprocess-core.js";
import { validateTableExists } from "./helpers-columns.js";
import { tryResolvePhoneticAlgoFallback } from "./search-query.js";

export interface ShiftedSearchFallback {
  candidate: string;
  field: "maxDistance" | "tokenize" | "limit" | "includeRowData" | "algorithm";
  secondNumber?: number | undefined;
  thirdNumber?: number | undefined;
}

export interface SearchTableInput {
  schema?: string | undefined;
  table: string;
  column: string;
  search: string;
  maxDistance?: number | undefined;
  tokenize?: boolean | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  includeRowData?: boolean | undefined;
  algorithm?: string | undefined;
  conditions?: unknown;
  whereClause?: string | undefined;
}

export interface SearchTableCheck {
  schema: string;
  table: string;
}

export interface SearchShiftState {
  input: SearchTableInput;
  shiftedFallback: ShiftedSearchFallback | undefined;
  deferredError: Error | undefined;
  didShift: boolean;
}

export interface ResolvedDottedTableCol {
  tableCheck: SearchTableCheck;
  candidateTable: string;
  column: string;
}

const PHONETIC_ALGO_KEY_SET = new Set<string>([
  "algorithm",
  "algo",
  "method",
  "phoneticAlgorithm",
  "type",
  "mode",
]);

export function buildAttachedCandidateTable(
  schemaCandidate: string,
  tableCandidate: string,
): string {
  const sTrimmed = unquoteIdentifier(schemaCandidate.trim()).trim();
  const tTrimmed = unquoteIdentifier(tableCandidate.trim()).trim();
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sTrimmed) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tTrimmed);
  return isSimple
    ? `${sTrimmed}.${tTrimmed}`
    : `${quoteSingleIdentifier(sTrimmed)}.${quoteSingleIdentifier(tTrimmed)}`;
}

export async function hasDatabaseSchema(
  adapter: SqliteAdapter,
  schemaName: string,
): Promise<boolean> {
  const res = await adapter.executeReadQuery(
    "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
    [schemaName],
  );
  return (res.rows ?? []).length > 0;
}

export async function tryResolveSchemaAndDottedTableCol(
  adapter: SqliteAdapter,
  schemaCandidate: string,
  dottedRef: string,
): Promise<ResolvedDottedTableCol | undefined> {
  const checkTableAndCol = async (
    tbl: string,
    col: string,
  ): Promise<ResolvedDottedTableCol> => {
    const candidateTable = buildAttachedCandidateTable(schemaCandidate, tbl);
    const tableCheck = await validateTableExists(adapter, candidateTable);
    return { tableCheck, candidateTable, column: col };
  };
  try {
    const trimmed = dottedRef.trim();
    const unquoted = unquoteIdentifier(trimmed);
    let parsed = parseTableReference(trimmed);
    if (parsed.schema === undefined && unquoted !== trimmed) {
      parsed = parseTableReference(unquoted);
    }
    if (parsed.schema !== undefined && parsed.table !== "") {
      return await checkTableAndCol(parsed.schema, parsed.table);
    }
  } catch {
    try {
      const parts = splitUnquotedDots(unquoteIdentifier(dottedRef.trim())).filter(
        (p) => p !== "",
      );
      const tablePart = parts.slice(0, -1).join(".");
      const colPart = parts[parts.length - 1] ?? "";
      if (parts.length >= 2 && tablePart !== "" && colPart !== "") {
        return await checkTableAndCol(tablePart, colPart);
      }
    } catch {
      // Fall through
    }
  }
  return undefined;
}

function canUseShiftCandidate(
  v: unknown,
  hasRawWhereString: boolean,
): v is string | number | bigint | boolean {
  return (
    (typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "bigint" ||
      typeof v === "boolean") &&
    (!hasRawWhereString || typeof v === "string")
  );
}

function parseShiftNumberOpt(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export function extractFuzzyShiftedFallback(
  params: Record<string, unknown>,
  keys: string[],
  hasRawWhereString: boolean,
): ShiftedSearchFallback | undefined {
  const rawDist = params["maxDistance"];
  const rawTok = params["tokenize"];
  const distIdx = keys.indexOf("maxDistance");
  const tokIdx = keys.indexOf("tokenize");
  if (
    canUseShiftCandidate(rawTok, hasRawWhereString) &&
    params["limit"] === undefined &&
    params["offset"] === undefined &&
    (distIdx === -1 || (tokIdx !== -1 && tokIdx < distIdx))
  ) {
    return { candidate: String(rawTok), field: "tokenize" };
  }
  if (!canUseShiftCandidate(rawDist, hasRawWhereString)) {
    return undefined;
  }
  const parsedLim = parseShiftNumberOpt(params["limit"]);
  const parsedOff = parseShiftNumberOpt(params["offset"]);
  return {
    candidate: String(rawDist),
    field: "maxDistance",
    ...(parsedLim !== undefined ? { secondNumber: parsedLim } : {}),
    ...(parsedOff !== undefined ? { thirdNumber: parsedOff } : {}),
  };
}

export function extractPhoneticShiftedFallback(
  params: Record<string, unknown>,
  keys: string[],
  hasRawWhereString: boolean,
): ShiftedSearchFallback | undefined {
  const rawLim = params["limit"];
  const rawInc = params["includeRowData"];
  const rawAlgo =
    params["algorithm"] ??
    params["algo"] ??
    params["method"] ??
    params["phoneticAlgorithm"] ??
    params["type"] ??
    params["mode"];
  const limIdx = keys.indexOf("limit");
  const incIdx = keys.indexOf("includeRowData");
  const algoIdx = keys.findIndex((k) => PHONETIC_ALGO_KEY_SET.has(k));
  const candidates: { idx: number; fb: ShiftedSearchFallback }[] = [];

  if (limIdx !== -1 && canUseShiftCandidate(rawLim, hasRawWhereString)) {
    const parsedOff = parseShiftNumberOpt(params["offset"]);
    candidates.push({
      idx: limIdx,
      fb: {
        candidate: String(rawLim),
        field: "limit",
        ...(parsedOff !== undefined && parsedOff >= 1
          ? { secondNumber: parsedOff }
          : {}),
      },
    });
  }
  if (
    incIdx !== -1 &&
    canUseShiftCandidate(rawInc, hasRawWhereString) &&
    params["offset"] === undefined
  ) {
    candidates.push({
      idx: incIdx,
      fb: { candidate: String(rawInc), field: "includeRowData" },
    });
  }
  if (algoIdx !== -1 && typeof rawAlgo === "string") {
    const cleanedAlgo = rawAlgo
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (isOneOf(cleanedAlgo, VALID_PHONETIC_ALGORITHMS)) {
      candidates.push({
        idx: algoIdx,
        fb: { candidate: rawAlgo, field: "algorithm" },
      });
    }
  }
  candidates.sort((a, b) => a.idx - b.idx);
  return candidates[0]?.fb;
}

export function finishSearchTableCheck(
  check: SearchTableCheck,
  state: SearchShiftState,
): SearchTableCheck {
  if (state.deferredError !== undefined && !state.didShift) {
    throw state.deferredError;
  }
  return check;
}

function normalizePhoneticAlgoField(input: SearchTableInput): void {
  if (
    input.algorithm !== undefined &&
    !isOneOf(input.algorithm, VALID_PHONETIC_ALGORITHMS)
  ) {
    input.algorithm = "soundex";
  }
}

export function applyShiftedFourArg(
  state: SearchShiftState,
  resolvedTable: string,
): void {
  const { input, shiftedFallback } = state;
  state.didShift = true;
  input.table = resolvedTable;
  input.column = input.search;
  if (shiftedFallback !== undefined) {
    input.search = shiftedFallback.candidate;
    if (shiftedFallback.field === "maxDistance") {
      input.maxDistance = shiftedFallback.secondNumber ?? 3;
      input.limit = shiftedFallback.thirdNumber ?? 10;
      input.offset = undefined;
    } else if (shiftedFallback.field === "tokenize") {
      input.tokenize = true;
    } else if (shiftedFallback.field === "limit") {
      input.limit = shiftedFallback.secondNumber ?? 100;
      input.offset = undefined;
    } else if (shiftedFallback.field === "includeRowData") {
      input.includeRowData = false;
    } else {
      input.algorithm = "soundex";
    }
    normalizePhoneticAlgoField(input);
    return;
  }
  if (input.whereClause !== undefined && input.conditions === undefined) {
    input.search = input.whereClause;
    input.whereClause = undefined;
    normalizePhoneticAlgoField(input);
  }
}

export async function trySwappedSearchSchemaShift(
  adapter: SqliteAdapter,
  state: SearchShiftState,
  schemaRef: string,
  tableRef: string,
): Promise<SearchTableCheck | undefined> {
  try {
    const cleanSchema = unquoteIdentifier(schemaRef.trim());
    if (await hasDatabaseSchema(adapter, cleanSchema)) {
      const swappedTable = buildAttachedCandidateTable(cleanSchema, tableRef);
      const swappedCheck = await validateTableExists(adapter, swappedTable);
      applyShiftedFourArg(state, swappedTable);
      return swappedCheck;
    }
  } catch {
    // Fall through
  }
  return undefined;
}

function formatTableCheckRef(tableCheck: SearchTableCheck): string {
  return tableCheck.schema !== "" &&
    !["main", "temp"].includes(tableCheck.schema.toLowerCase())
    ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
    : quoteSingleIdentifier(tableCheck.table);
}

export async function resolveUnparsedSearchFallback(
  adapter: SqliteAdapter,
  state: SearchShiftState,
  canShiftFourArg: boolean,
): Promise<SearchTableCheck | undefined> {
  const { input } = state;
  if (input.column.includes(".")) {
    const resolved = await tryResolveSchemaAndDottedTableCol(
      adapter,
      input.table,
      input.column,
    );
    if (resolved !== undefined) {
      input.table = resolved.candidateTable;
      input.column = resolved.column;
      return finishSearchTableCheck(resolved.tableCheck, state);
    }
  }
  if (!canShiftFourArg) {
    return undefined;
  }
  const parsedCol = input.column.includes(".")
    ? parseTableReference(input.column)
    : undefined;
  const effectiveCol =
    parsedCol?.schema !== undefined &&
    parsedCol.table !== "" &&
    parsedCol.schema.toLowerCase() ===
      unquoteIdentifier(input.table.trim()).toLowerCase()
      ? parsedCol.table
      : input.column;
  try {
    const candidateTable = buildAttachedCandidateTable(input.table, effectiveCol);
    const tableCheck = await validateTableExists(adapter, candidateTable);
    applyShiftedFourArg(
      state,
      tableCheck.table.includes(".")
        ? formatTableCheckRef(tableCheck)
        : candidateTable,
    );
    return tableCheck;
  } catch {
    return trySwappedSearchSchemaShift(adapter, state, effectiveCol, input.table);
  }
}

export async function resolveDottedSearchFallback(
  adapter: SqliteAdapter,
  state: SearchShiftState,
  parsedTbl: { schema: string; table: string },
  canShiftFourArg: boolean,
): Promise<SearchTableCheck | undefined> {
  const { input } = state;
  try {
    if (await hasDatabaseSchema(adapter, parsedTbl.table)) {
      const swappedTable = buildAttachedCandidateTable(
        parsedTbl.table,
        parsedTbl.schema,
      );
      const tableCheck = await validateTableExists(adapter, swappedTable);
      input.table = swappedTable;
      return finishSearchTableCheck(tableCheck, state);
    }
  } catch {
    // Fall through
  }
  try {
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    if (await hasDatabaseSchema(adapter, cleanColSchema)) {
      const resolved = await tryResolveSchemaAndDottedTableCol(
        adapter,
        cleanColSchema,
        input.table,
      );
      if (resolved !== undefined) {
        input.table = resolved.candidateTable;
        input.column = resolved.column;
        return finishSearchTableCheck(resolved.tableCheck, state);
      }
    }
  } catch {
    // Fall through
  }
  if (canShiftFourArg) {
    try {
      const multiDotName = `${unquoteIdentifier(input.table.trim())}.${unquoteIdentifier(input.column.trim())}`;
      const multiDotTable = quoteSingleIdentifier(multiDotName);
      const tableCheck = await validateTableExists(adapter, multiDotTable);
      applyShiftedFourArg(state, formatTableCheckRef(tableCheck));
      return tableCheck;
    } catch {
      // Fall through
    }
  }
  const algoFallbackCheck = await tryResolvePhoneticAlgoFallback(adapter, input);
  return algoFallbackCheck !== undefined
    ? finishSearchTableCheck(algoFallbackCheck, state)
    : undefined;
}
