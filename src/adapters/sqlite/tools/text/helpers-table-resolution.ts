/**
 * Text Search Table Resolution Helpers
 *
 * Attached-database candidate table building, shifted positional argument
 * fallback extraction, and fuzzy/phonetic table resolution.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  VALID_PHONETIC_ALGORITHMS,
  splitUnquotedDots,
  unwrapTextTupleOrMapParams,
} from "./helpers-preprocess-core.js";
import { validateTableExists, getTableColumnSet } from "./helpers-columns.js";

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

async function hasDatabaseSchema(
  adapter: SqliteAdapter,
  schemaName: string,
): Promise<boolean> {
  const res = await adapter.executeReadQuery(
    "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
    [schemaName],
  );
  return (res.rows ?? []).length > 0;
}

interface ResolvedDottedTableCol {
  tableCheck: { schema: string; table: string };
  candidateTable: string;
  column: string;
}

async function tryResolveSchemaAndDottedTableCol(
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

export interface ShiftedSearchFallback {
  candidate: string;
  field: "maxDistance" | "tokenize" | "limit" | "includeRowData" | "algorithm";
  secondNumber?: number | undefined;
  thirdNumber?: number | undefined;
}

const PHONETIC_ALGO_KEYS = [
  "algorithm",
  "algo",
  "method",
  "phoneticAlgorithm",
  "type",
  "mode",
] as const;

export function extractShiftedSearchFallback(
  rawParams: unknown,
  toolKind: "fuzzy" | "phonetic",
): ShiftedSearchFallback | undefined {
  const params = unwrapTextTupleOrMapParams(
    rawParams,
    toolKind === "fuzzy" ? "fuzzyMatch" : "phoneticMatch",
  );
  if (!isRecord(params)) return undefined;
  const hasRawWhereString =
    (typeof params["whereClause"] === "string" ||
      typeof params["where"] === "string") &&
    params["conditions"] === undefined &&
    params["condition"] === undefined &&
    params["filter"] === undefined;
  const keys = Object.keys(params);
  const canUseCandidate = (v: unknown): v is string | number | bigint | boolean =>
    (typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "bigint" ||
      typeof v === "boolean") &&
    (!hasRawWhereString || typeof v === "string");
  const parseNumOpt = (v: unknown): number | undefined => {
    if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
    if (typeof v === "bigint") return Number(v);
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v.trim());
      return Number.isFinite(n) ? n : undefined;
    }
    return undefined;
  };
  if (toolKind === "fuzzy") {
    const rawDist = params["maxDistance"];
    const rawTok = params["tokenize"];
    const distIdx = keys.indexOf("maxDistance");
    const tokIdx = keys.indexOf("tokenize");
    if (
      canUseCandidate(rawTok) &&
      params["limit"] === undefined &&
      params["offset"] === undefined &&
      (distIdx === -1 || (tokIdx !== -1 && tokIdx < distIdx))
    ) {
      return { candidate: String(rawTok), field: "tokenize" };
    }
    if (canUseCandidate(rawDist)) {
      const parsedLim = parseNumOpt(params["limit"]);
      const parsedOff = parseNumOpt(params["offset"]);
      return {
        candidate: String(rawDist),
        field: "maxDistance",
        ...(parsedLim !== undefined ? { secondNumber: parsedLim } : {}),
        ...(parsedOff !== undefined ? { thirdNumber: parsedOff } : {}),
      };
    }
  } else {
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
    const algoIdx = keys.findIndex((k) =>
      (PHONETIC_ALGO_KEYS as readonly string[]).includes(k),
    );
    const candidates: { idx: number; fb: ShiftedSearchFallback }[] = [];
    if (limIdx !== -1 && canUseCandidate(rawLim)) {
      const parsedOff = parseNumOpt(params["offset"]);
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
      canUseCandidate(rawInc) &&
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
      if (
        VALID_PHONETIC_ALGORITHMS.includes(
          cleanedAlgo as (typeof VALID_PHONETIC_ALGORITHMS)[number],
        )
      ) {
        candidates.push({
          idx: algoIdx,
          fb: { candidate: rawAlgo, field: "algorithm" },
        });
      }
    }
    candidates.sort((a, b) => a.idx - b.idx);
    return candidates[0]?.fb;
  }
  return undefined;
}

export function parseSearchInputWithFallback<T>(
  schema: { parse: (data: unknown) => T },
  preprocessed: unknown,
  shiftedFallback: ShiftedSearchFallback | undefined,
): { input: T; deferredError?: Error | undefined } {
  try {
    return { input: schema.parse(preprocessed) };
  } catch (err: unknown) {
    const inRange = (n: number | undefined, min: number, max: number): boolean =>
      n === undefined || (Number.isInteger(n) && n >= min && n <= max);
    if (
      err instanceof Error &&
      shiftedFallback !== undefined &&
      shiftedFallback.candidate.length <= 1000 &&
      isRecord(preprocessed)
    ) {
      if (
        shiftedFallback.field === "maxDistance" &&
        inRange(shiftedFallback.secondNumber, 0, 100) &&
        inRange(shiftedFallback.thirdNumber, 1, 1000)
      ) {
        return {
          input: schema.parse({
            ...preprocessed,
            maxDistance: 3,
            limit: 10,
            offset: undefined,
          }),
          deferredError: err,
        };
      }
      if (
        shiftedFallback.field === "limit" &&
        inRange(shiftedFallback.secondNumber, 1, 1000)
      ) {
        return {
          input: schema.parse({
            ...preprocessed,
            limit: 100,
            offset: undefined,
          }),
          deferredError: err,
        };
      }
    }
    throw err;
  }
}

function formatTableCheckRef(tableCheck: { schema: string; table: string }): string {
  return tableCheck.schema !== "" &&
    !["main", "temp"].includes(tableCheck.schema.toLowerCase())
    ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
    : quoteSingleIdentifier(tableCheck.table);
}

export async function resolveSearchTableExists(
  adapter: SqliteAdapter,
  input: {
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
  },
  shiftedFallback?: ShiftedSearchFallback,
  deferredError?: Error,
): Promise<{ schema: string; table: string }> {
  let didShift = false;
  const finishTableCheck = (check: {
    schema: string;
    table: string;
  }): { schema: string; table: string } => {
    if (deferredError !== undefined && !didShift) throw deferredError;
    return check;
  };
  const normalizePhoneticAlgo = (): void => {
    if (
      input.algorithm !== undefined &&
      !VALID_PHONETIC_ALGORITHMS.includes(
        input.algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
      )
    ) {
      input.algorithm = "soundex";
    }
  };
  const applyShiftedFourArg = (resolvedTable: string): void => {
    didShift = true;
    input.table = resolvedTable;
    input.column = input.search;
    if (shiftedFallback !== undefined) {
      input.search = shiftedFallback.candidate;
      if (shiftedFallback.field === "maxDistance") {
        input.maxDistance = shiftedFallback.secondNumber ?? 3;
        input.limit = shiftedFallback.thirdNumber ?? 10;
        delete input.offset;
      } else if (shiftedFallback.field === "tokenize") {
        input.tokenize = true;
      } else if (shiftedFallback.field === "limit") {
        input.limit = shiftedFallback.secondNumber ?? 100;
        delete input.offset;
      } else if (shiftedFallback.field === "includeRowData") {
        input.includeRowData = false;
      } else {
        input.algorithm = "soundex";
      }
      normalizePhoneticAlgo();
      return;
    }
    if (input.whereClause !== undefined && input.conditions === undefined) {
      input.search = input.whereClause;
      delete input.whereClause;
      normalizePhoneticAlgo();
    }
  };
  const canShiftFourArg =
    (input.whereClause !== undefined && input.conditions === undefined) ||
    shiftedFallback !== undefined;
  const trySwappedSchemaShift = async (
    schemaRef: string,
    tableRef: string,
  ): Promise<{ schema: string; table: string } | undefined> => {
    try {
      const cleanSchema = unquoteIdentifier(schemaRef.trim());
      if (await hasDatabaseSchema(adapter, cleanSchema)) {
        const swappedTable = buildAttachedCandidateTable(cleanSchema, tableRef);
        const swappedCheck = await validateTableExists(adapter, swappedTable);
        applyShiftedFourArg(swappedTable);
        return swappedCheck;
      }
    } catch {
      // Fall through
    }
    return undefined;
  };

  try {
    const tableCheck = await validateTableExists(adapter, input.table);
    if (
      parseTableReference(input.table).schema === undefined &&
      canShiftFourArg
    ) {
      const existingCols = await getTableColumnSet(adapter, tableCheck);
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      if (!existingCols.has(cleanColSchema.toLowerCase())) {
        const swapped = await trySwappedSchemaShift(cleanColSchema, input.table);
        if (swapped !== undefined) return swapped;
      }
    }
    return finishTableCheck(tableCheck);
  } catch (err: unknown) {
    let parsedTbl = parseTableReference(input.table);
    if (
      parsedTbl.schema === undefined &&
      input.table.includes(".") &&
      unquoteIdentifier(input.table.trim()) !== input.table.trim()
    ) {
      parsedTbl = parseTableReference(unquoteIdentifier(input.table.trim()));
    }
    if (parsedTbl.schema === undefined) {
      if (input.column.includes(".")) {
        const resolved = await tryResolveSchemaAndDottedTableCol(
          adapter,
          input.table,
          input.column,
        );
        if (resolved !== undefined) {
          input.table = resolved.candidateTable;
          input.column = resolved.column;
          return finishTableCheck(resolved.tableCheck);
        }
      }
      if (canShiftFourArg) {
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
          const candidateTable = buildAttachedCandidateTable(
            input.table,
            effectiveCol,
          );
          const tableCheck = await validateTableExists(adapter, candidateTable);
          applyShiftedFourArg(
            tableCheck.table.includes(".")
              ? formatTableCheckRef(tableCheck)
              : candidateTable,
          );
          return tableCheck;
        } catch {
          const swapped = await trySwappedSchemaShift(effectiveCol, input.table);
          if (swapped !== undefined) return swapped;
        }
      }
    } else if (parsedTbl.schema !== "") {
      try {
        if (await hasDatabaseSchema(adapter, parsedTbl.table)) {
          const swappedTable = buildAttachedCandidateTable(
            parsedTbl.table,
            parsedTbl.schema,
          );
          const tableCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          return finishTableCheck(tableCheck);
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
            return finishTableCheck(resolved.tableCheck);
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
          applyShiftedFourArg(formatTableCheckRef(tableCheck));
          return tableCheck;
        } catch {
          // Fall through
        }
      }
      if (
        input.algorithm !== undefined &&
        /^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i.test(input.search.trim())
      ) {
        try {
          const tableCheck = await validateTableExists(adapter, parsedTbl.schema);
          input.algorithm = input.search;
          input.search = input.column;
          input.table = parsedTbl.schema;
          input.column = parsedTbl.table;
          return finishTableCheck(tableCheck);
        } catch {
          // Fall through
        }
      }
    }
    throw err;
  }
}
