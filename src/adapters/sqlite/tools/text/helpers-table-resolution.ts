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
import { VALID_PHONETIC_ALGORITHMS } from "./helpers-preprocess-core.js";
import {
  validateTableExists,
  getTableColumnSet,
} from "./helpers-columns.js";

export function buildAttachedCandidateTable(
  schemaCandidate: string,
  tableCandidate: string,
): string {
  const sTrimmed = schemaCandidate.trim();
  const tTrimmed = tableCandidate.trim();
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sTrimmed) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tTrimmed);
  return isSimple
    ? `${sTrimmed}.${tTrimmed}`
    : `${quoteSingleIdentifier(sTrimmed)}.${quoteSingleIdentifier(tTrimmed)}`;
}

export interface ShiftedSearchFallback {
  candidate: string;
  field:
    | "maxDistance"
    | "tokenize"
    | "limit"
    | "includeRowData"
    | "algorithm";
  secondNumber?: number | undefined;
  thirdNumber?: number | undefined;
}

function isPrimitiveSearchCandidate(
  v: unknown,
): v is string | number | bigint | boolean {
  return (
    typeof v === "string" ||
    typeof v === "number" ||
    typeof v === "bigint" ||
    typeof v === "boolean"
  );
}

export function extractShiftedSearchFallback(
  params: unknown,
  toolKind: "fuzzy" | "phonetic",
): ShiftedSearchFallback | undefined {
  if (!isRecord(params)) return undefined;
  const hasWhere =
    params["conditions"] !== undefined ||
    params["whereClause"] !== undefined ||
    params["where"] !== undefined ||
    params["filter"] !== undefined ||
    params["condition"] !== undefined;
  if (hasWhere) return undefined;
  const keys = Object.keys(params);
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
      isPrimitiveSearchCandidate(rawTok) &&
      params["limit"] === undefined &&
      params["offset"] === undefined &&
      (distIdx === -1 || (tokIdx !== -1 && tokIdx < distIdx))
    ) {
      return {
        candidate: String(rawTok),
        field: "tokenize",
      };
    }
    if (isPrimitiveSearchCandidate(rawDist)) {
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
      [
        "algorithm",
        "algo",
        "method",
        "phoneticAlgorithm",
        "type",
        "mode",
      ].includes(k),
    );
    const candidates: {
      idx: number;
      fb: ShiftedSearchFallback;
    }[] = [];
    if (limIdx !== -1 && isPrimitiveSearchCandidate(rawLim)) {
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
      isPrimitiveSearchCandidate(rawInc) &&
      params["offset"] === undefined
    ) {
      candidates.push({
        idx: incIdx,
        fb: {
          candidate: String(rawInc),
          field: "includeRowData",
        },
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
          fb: {
            candidate: rawAlgo,
            field: "algorithm",
          },
        });
      }
    }
    candidates.sort((a, b) => a.idx - b.idx);
    return candidates[0]?.fb;
  }
  return undefined;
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
): Promise<{ schema: string; table: string }> {
  const applyShiftedFourArg = (resolvedTable: string): void => {
    input.table = resolvedTable;
    input.column = input.search;
    if (input.whereClause !== undefined && input.conditions === undefined) {
      input.search = input.whereClause;
      delete input.whereClause;
      if (
        input.algorithm !== undefined &&
        !VALID_PHONETIC_ALGORITHMS.includes(
          input.algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
        )
      ) {
        input.algorithm = "soundex";
      }
      return;
    }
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
      if (
        input.algorithm !== undefined &&
        !VALID_PHONETIC_ALGORITHMS.includes(
          input.algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
        )
      ) {
        input.algorithm = "soundex";
      }
    }
  };
  const canShiftFourArg =
    (input.whereClause !== undefined && input.conditions === undefined) ||
    shiftedFallback !== undefined;

  try {
    const tableCheck = await validateTableExists(adapter, input.table);
    if (
      parseTableReference(input.table).schema === undefined &&
      canShiftFourArg
    ) {
      const existingCols = await getTableColumnSet(adapter, tableCheck);
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      if (!existingCols.has(cleanColSchema.toLowerCase())) {
        try {
          const dbListCol = await adapter.executeReadQuery(
            "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
            [cleanColSchema],
          );
          if ((dbListCol.rows ?? []).length > 0) {
            const swappedTable = buildAttachedCandidateTable(
              cleanColSchema,
              input.table,
            );
            const swappedCheck = await validateTableExists(
              adapter,
              swappedTable,
            );
            applyShiftedFourArg(swappedTable);
            return swappedCheck;
          }
        } catch {
          // Keep original tableCheck
        }
      }
    }
    return tableCheck;
  } catch (err: unknown) {
    const parsedTbl = parseTableReference(input.table);
    if (parsedTbl.schema === undefined) {
      if (input.column.includes(".")) {
        try {
          const parsedCol = parseTableReference(input.column);
          if (parsedCol.schema !== undefined && parsedCol.table !== "") {
            const candidateTable = buildAttachedCandidateTable(
              input.table,
              parsedCol.schema,
            );
            const tableCheck = await validateTableExists(
              adapter,
              candidateTable,
            );
            input.table = candidateTable;
            input.column = parsedCol.table;
            return tableCheck;
          }
        } catch {
          // Fall through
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
          const resolvedRef = tableCheck.table.includes(".")
            ? tableCheck.schema !== "" &&
              !["main", "temp"].includes(tableCheck.schema.toLowerCase())
              ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
              : quoteSingleIdentifier(tableCheck.table)
            : candidateTable;
          applyShiftedFourArg(resolvedRef);
          return tableCheck;
        } catch {
          try {
            const cleanColSchema = unquoteIdentifier(effectiveCol.trim());
            const dbListCol = await adapter.executeReadQuery(
              "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
              [cleanColSchema],
            );
            if ((dbListCol.rows ?? []).length > 0) {
              const swappedTable = buildAttachedCandidateTable(
                cleanColSchema,
                input.table,
              );
              const tableCheck = await validateTableExists(
                adapter,
                swappedTable,
              );
              applyShiftedFourArg(swappedTable);
              return tableCheck;
            }
          } catch {
            // Fall through
          }
        }
      }
    } else if (parsedTbl.schema !== "") {
      try {
        const dbList = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [parsedTbl.table],
        );
        if ((dbList.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(
            parsedTbl.table,
            parsedTbl.schema,
          );
          const tableCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          return tableCheck;
        }
      } catch {
        // Fall through
      }
      try {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        const dbListCol = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanColSchema],
        );
        if ((dbListCol.rows ?? []).length > 0) {
          const candidateTable = buildAttachedCandidateTable(
            cleanColSchema,
            parsedTbl.schema,
          );
          const tableCheck = await validateTableExists(adapter, candidateTable);
          input.table = candidateTable;
          input.column = parsedTbl.table;
          return tableCheck;
        }
      } catch {
        // Fall through
      }
    }
    throw err;
  }
}
