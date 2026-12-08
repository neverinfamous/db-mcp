/**
 * Text Validation Table Fallback Helpers
 *
 * Extracted helpers for attached-DB disambiguation, multi-dot table/column
 * splits, and shifted positional recovery in text validation tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { splitUnquotedDots } from "./helpers-preprocess-core.js";
import {
  collectUnquotedDotIndices,
  loadExistingTableCatalog,
  tableCandidateExistsInCatalog,
} from "../core/convenience-dotted-helpers.js";
import {
  getTableColumnSet,
  validateColumnExists,
  validateTableExists,
} from "./helpers-columns.js";
import { buildAttachedCandidateTable } from "./helpers-table-resolution.js";

export interface ValidateTableCheck {
  schema: string;
  table: string;
}

export interface ValidateTableInput {
  table: string;
  column: string;
  pattern?: string | undefined;
  flags?: string | undefined;
  delimiter?: string | undefined;
  whereClause?: string | undefined;
  trim?: boolean | undefined;
  limit?: number | undefined;
}

export interface PhoneticAlgoInput {
  table: string;
  column: string;
  search: string;
  algorithm: string;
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

function formatValidatedTableRef(tableCheck: ValidateTableCheck): string {
  return tableCheck.schema !== "" &&
    !["main", "temp"].includes(tableCheck.schema.toLowerCase())
    ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
    : quoteSingleIdentifier(tableCheck.table);
}

export async function tryResolvePhoneticAttachedShift(
  adapter: SqliteAdapter,
  input: PhoneticAlgoInput,
): Promise<boolean> {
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
    input.table = tableCheck.table.includes(".")
      ? formatValidatedTableRef(tableCheck)
      : candidateTable;
    input.column = input.search;
    input.search = input.algorithm;
    input.algorithm = "soundex";
    return true;
  } catch {
    try {
      const cleanColSchema = unquoteIdentifier(effectiveCol.trim());
      if (await hasDatabaseSchema(adapter, cleanColSchema)) {
        const swappedTable = buildAttachedCandidateTable(
          cleanColSchema,
          input.table,
        );
        await validateTableExists(adapter, swappedTable);
        input.table = swappedTable;
        input.column = input.search;
        input.search = input.algorithm;
        input.algorithm = "soundex";
        return true;
      }
    } catch {
      // Keep original algorithm so ValidationError is thrown
    }
  }
  return false;
}

export async function tryResolvePhoneticMultiDotShift(
  adapter: SqliteAdapter,
  input: PhoneticAlgoInput,
): Promise<boolean> {
  try {
    const multiDotName = `${unquoteIdentifier(input.table.trim())}.${unquoteIdentifier(input.column.trim())}`;
    const multiDotTable = quoteSingleIdentifier(multiDotName);
    const tableCheck = await validateTableExists(adapter, multiDotTable);
    input.table = formatValidatedTableRef(tableCheck);
    input.column = input.search;
    input.search = input.algorithm;
    input.algorithm = "soundex";
    return true;
  } catch {
    return false;
  }
}

async function tryUnparsedDottedCol(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
): Promise<ValidateTableCheck | undefined> {
  try {
    let parsedCol = parseTableReference(input.column);
    if (
      parsedCol.schema === undefined &&
      unquoteIdentifier(input.column.trim()) !== input.column.trim()
    ) {
      parsedCol = parseTableReference(unquoteIdentifier(input.column.trim()));
    }
    if (parsedCol.schema !== undefined && parsedCol.table !== "") {
      const candidateTable = buildAttachedCandidateTable(
        input.table,
        parsedCol.schema,
      );
      const tableCheck = await validateTableExists(adapter, candidateTable);
      input.table = candidateTable;
      input.column = parsedCol.table;
      return tableCheck;
    }
  } catch {
    try {
      const cleanCol = unquoteIdentifier(input.column.trim());
      const colParts = splitUnquotedDots(cleanCol).filter((p) => p !== "");
      const tablePart = colParts.slice(0, -1).join(".");
      const colPart = colParts[colParts.length - 1] ?? "";
      if (colParts.length >= 2 && tablePart !== "" && colPart !== "") {
        const candidateTable = buildAttachedCandidateTable(
          input.table,
          tablePart,
        );
        const tableCheck = await validateTableExists(adapter, candidateTable);
        input.table = candidateTable;
        input.column = colPart;
        return tableCheck;
      }
    } catch {
      // Fall through
    }
  }
  return undefined;
}

async function tryUnparsedShiftedPattern(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
): Promise<ValidateTableCheck | undefined> {
  if (typeof input.pattern !== "string" || input.flags === undefined) {
    return undefined;
  }
  try {
    const candidateTable = buildAttachedCandidateTable(
      input.table,
      input.column,
    );
    const tableCheck = await validateTableExists(adapter, candidateTable);
    await validateColumnExists(adapter, candidateTable, input.pattern);
    const shiftedPattern = input.flags;
    input.table = candidateTable;
    input.column = input.pattern;
    input.pattern = shiftedPattern;
    input.flags = undefined;
    return tableCheck;
  } catch {
    return undefined;
  }
}

async function tryUnparsedShiftedDelimiter(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
): Promise<ValidateTableCheck | undefined> {
  if (typeof input.delimiter !== "string") {
    return undefined;
  }
  try {
    const candidateTable = buildAttachedCandidateTable(
      input.table,
      input.column,
    );
    const tableCheck = await validateTableExists(adapter, candidateTable);
    await validateColumnExists(adapter, candidateTable, input.delimiter);
    const shiftedCol = input.delimiter;
    if (typeof input.whereClause === "string") {
      input.delimiter = input.whereClause;
      input.whereClause = undefined;
    } else if (input.trim === true) {
      input.delimiter = "true";
      input.trim = false;
    } else if (input.limit !== undefined && input.limit !== 100) {
      input.delimiter = String(input.limit);
      input.limit = 100;
    }
    input.table = candidateTable;
    input.column = shiftedCol;
    return tableCheck;
  } catch {
    return undefined;
  }
}

export async function resolveUnparsedValidateFallback(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
): Promise<ValidateTableCheck | undefined> {
  if (input.column.includes(".")) {
    return tryUnparsedDottedCol(adapter, input);
  }
  const patternMatch = await tryUnparsedShiftedPattern(adapter, input);
  if (patternMatch !== undefined) {
    return patternMatch;
  }
  return tryUnparsedShiftedDelimiter(adapter, input);
}

async function tryDottedSwappedSchema(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
  parsedTbl: { schema: string; table: string },
): Promise<ValidateTableCheck | undefined> {
  try {
    if (await hasDatabaseSchema(adapter, parsedTbl.table)) {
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
  return undefined;
}

async function tryDottedColAttachedSchema(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
  parsedTbl: { schema: string; table: string },
): Promise<ValidateTableCheck | undefined> {
  try {
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    if (!(await hasDatabaseSchema(adapter, cleanColSchema))) {
      return undefined;
    }
    try {
      const candidateTable = buildAttachedCandidateTable(
        cleanColSchema,
        parsedTbl.schema,
      );
      const tableCheck = await validateTableExists(adapter, candidateTable);
      input.table = candidateTable;
      input.column = parsedTbl.table;
      return tableCheck;
    } catch {
      const cleanTbl = unquoteIdentifier(input.table.trim());
      const tblParts = splitUnquotedDots(cleanTbl).filter((p) => p !== "");
      const tablePart = tblParts.slice(0, -1).join(".");
      const colPart = tblParts[tblParts.length - 1] ?? "";
      if (tblParts.length >= 2 && tablePart !== "" && colPart !== "") {
        const candidateTable = buildAttachedCandidateTable(
          cleanColSchema,
          tablePart,
        );
        const tableCheck = await validateTableExists(adapter, candidateTable);
        input.table = candidateTable;
        input.column = colPart;
        return tableCheck;
      }
    }
  } catch {
    // Fall through
  }
  return undefined;
}

async function tryDottedShiftedDelimiter(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
  parsedTbl: { schema: string; table: string },
): Promise<ValidateTableCheck | undefined> {
  if (typeof input.delimiter !== "string") {
    return undefined;
  }
  const cleanedDelim = input.delimiter
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  const isNumStr = /^[+-]?\d+$/.test(cleanedDelim);
  const isBoolStr = /^(?:true|false|1|0|yes|no|on|off)$/i.test(cleanedDelim);
  if (!isNumStr && !isBoolStr) {
    return undefined;
  }
  try {
    const tableCheck = await validateTableExists(adapter, parsedTbl.schema);
    await validateColumnExists(adapter, parsedTbl.schema, parsedTbl.table);
    if (isNumStr && (input.limit === undefined || input.limit === 100)) {
      const numVal = Number(cleanedDelim);
      if (numVal >= 1 && numVal <= 10000) {
        input.limit = numVal;
      }
    } else if (isBoolStr && !input.trim) {
      input.trim = /^(?:true|1|yes|on)$/i.test(cleanedDelim);
    }
    input.delimiter = input.column;
    input.table = parsedTbl.schema;
    input.column = parsedTbl.table;
    return tableCheck;
  } catch {
    return undefined;
  }
}

async function tryDottedShiftedPattern(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
  parsedTbl: { schema: string; table: string },
): Promise<ValidateTableCheck | undefined> {
  if (typeof input.pattern !== "string" || input.flags !== undefined) {
    return undefined;
  }
  const cleanedFlags = input.pattern
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  if (
    !/^[gimsuy]+$/.test(cleanedFlags) &&
    !("includeRowData" in input && cleanedFlags !== "")
  ) {
    return undefined;
  }
  try {
    const tableCheck = await validateTableExists(adapter, parsedTbl.schema);
    await validateColumnExists(adapter, parsedTbl.schema, parsedTbl.table);
    input.flags = cleanedFlags;
    input.pattern = input.column;
    input.table = parsedTbl.schema;
    input.column = parsedTbl.table;
    return tableCheck;
  } catch {
    return undefined;
  }
}

async function tryDottedReverseColSplit(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
): Promise<ValidateTableCheck | undefined> {
  const rawTblUnquoted = unquoteIdentifier(input.table.trim());
  const dotIndices = collectUnquotedDotIndices(rawTblUnquoted);
  if (dotIndices.length === 0) {
    return undefined;
  }
  const cleanOrigCol = unquoteIdentifier(input.column.trim());
  const origColSuffix = cleanOrigCol
    .toLowerCase()
    .startsWith(`${rawTblUnquoted.toLowerCase()}.`)
    ? unquoteIdentifier(cleanOrigCol.slice(rawTblUnquoted.length + 1))
    : cleanOrigCol;

  const catalog = await loadExistingTableCatalog(adapter);
  const candidates: { candidateTbl: string; candidateCol: string }[] = [];
  for (let j = dotIndices.length - 1; j >= 0; j--) {
    const idx = dotIndices[j];
    if (idx === undefined || idx <= 0 || idx >= rawTblUnquoted.length - 1) continue;
    const candidateTbl = rawTblUnquoted.slice(0, idx).trim();
    if (candidateTbl === "" || !tableCandidateExistsInCatalog(candidateTbl, catalog, true)) {
      continue;
    }
    const restParts = splitUnquotedDots(rawTblUnquoted.slice(idx + 1).trim())
      .filter((p) => p !== "")
      .map((p) => unquoteIdentifier(p));
    if (restParts.length === 0) continue;
    candidates.push({
      candidateTbl,
      candidateCol: `${restParts.join(".")}.${origColSuffix}`,
    });
  }

  return candidates.reduce<Promise<ValidateTableCheck | undefined>>(
    async (prevPromise, { candidateTbl, candidateCol }) => {
      const prev = await prevPromise;
      if (prev !== undefined) return prev;
      try {
        const tableCheck = await validateTableExists(adapter, candidateTbl);
        const cols = await getTableColumnSet(adapter, tableCheck);
        if (!cols.has(candidateCol.toLowerCase())) return undefined;
        await validateColumnExists(adapter, candidateTbl, candidateCol);
        input.table = candidateTbl;
        input.column = quoteSingleIdentifier(candidateCol);
        return tableCheck;
      } catch {
        return undefined;
      }
    },
    Promise.resolve(undefined),
  );
}

export async function resolveDottedValidateFallback(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
  parsedTbl: { schema: string; table: string },
): Promise<ValidateTableCheck | undefined> {
  return (
    (await tryDottedSwappedSchema(adapter, input, parsedTbl)) ??
    (await tryDottedColAttachedSchema(adapter, input, parsedTbl)) ??
    (await tryDottedShiftedDelimiter(adapter, input, parsedTbl)) ??
    (await tryDottedShiftedPattern(adapter, input, parsedTbl)) ??
    (await tryDottedReverseColSplit(adapter, input))
  );
}
