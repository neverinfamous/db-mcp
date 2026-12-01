/**
 * FTS5 Search & Headline Shared Helpers
 *
 * Target table/column qualification splitting, SELECT column list construction,
 * and swapped-schema positional fallback helpers for FTS5 tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  collectUnquotedDotIndices,
  loadExistingTableCatalog,
  tableCandidateExistsInCatalog,
  type ExistingTableCatalog,
} from "../core/convenience-dotted-helpers.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { isPositionalFtsSearchPayload } from "../../../../codemode/normalization/groups/text/fts-create-and-search.js";
import { isPositionalFtsMatchOrHeadlinePayload } from "../../../../codemode/normalization/groups/text/fts-match-and-headline.js";
import {
  resolveFtsTableTarget,
  verifyFts5Table,
} from "./fts-utils.js";
import { isSetInstance } from "./helpers-preprocess-core.js";

export interface FtsTableTargetContext {
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
  safeTableBaseName: string;
  safeTable: string;
  allCols: { name: string; index: number }[];
  validColumnsSearch: string[];
  derivedColumn?: string | undefined;
}

export function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function unwrapTupleCandidate(val: unknown): unknown[] | undefined {
  if (Array.isArray(val)) {
    return val.length === 1 ? unwrapTupleCandidate(val[0]) : val;
  }
  if (isSetInstance(val)) {
    const arr = Array.from(val);
    return arr.length === 1 ? unwrapTupleCandidate(arr[0]) : arr;
  }
  return undefined;
}

const EXPLICIT_FTS_QUERY_OR_COLUMN_KEYS = [
  "query",
  "search",
  "searchTerm",
  "search_term",
  "term",
  "q",
  "text",
  "match",
  "columns",
  "cols",
  "columnNames",
  "column_names",
  "column",
  "col",
  "field",
  "fields",
] as const;

function isTupleOrNestedTuplePositionalInput(params: unknown): boolean {
  const directTuple = unwrapTupleCandidate(params);
  if (directTuple !== undefined) {
    return directTuple.length >= 3 && typeof directTuple[2] === "string";
  }
  if (isPlainRecord(params)) {
    if (EXPLICIT_FTS_QUERY_OR_COLUMN_KEYS.some((k) => k in params)) {
      return false;
    }
    for (const tblKey of [
      "table",
      "tableName",
      "table_name",
      "ftsTable",
      "fts_table",
      "tbl",
    ]) {
      const nestedTuple = unwrapTupleCandidate(params[tblKey]);
      if (nestedTuple !== undefined && nestedTuple.length >= 3) {
        return typeof nestedTuple[2] === "string";
      }
    }
  }
  return false;
}

/**
 * Determine whether `params` originated from an unlabelled positional/tuple
 * `ftsSearch` call where `args[1]`/`args[2]` could be `(schema, query)` instead
 * of named `{ query, columns }` fields.
 */
export function isPositionalFtsSearchInput(params: unknown): boolean {
  if (isPositionalFtsSearchPayload(params)) {
    return !(
      isPlainRecord(params) &&
      (Array.isArray(params["columns"]) ||
        params["columns"] instanceof Set ||
        Object.prototype.toString.call(params["columns"]) === "[object Set]")
    );
  }
  return isTupleOrNestedTuplePositionalInput(params);
}

/**
 * Determine whether `params` originated from an unlabelled positional/tuple
 * `ftsMatchInfo` or `ftsHeadline` call.
 */
export function isPositionalFtsMatchOrHeadlineInput(params: unknown): boolean {
  return (
    isPositionalFtsMatchOrHeadlinePayload(params) ||
    isTupleOrNestedTuplePositionalInput(params)
  );
}

export function splitUnquotedDots(ref: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

interface FtsSplitCandidate {
  candidateTable: string;
  candidateCol: string;
}

interface FtsSplitMatch {
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
  derivedColumn?: string;
}

function buildFtsSplitCandidatesFromSource(s: string): FtsSplitCandidate[] {
  if (s === "" || s.endsWith(".")) return [];
  const dotIndices = collectUnquotedDotIndices(s);
  if (dotIndices.length === 0 || dotIndices[0] === 0 || dotIndices[dotIndices.length - 1] === s.length - 1) {
    return [];
  }
  for (let k = 1; k < dotIndices.length; k++) {
    if (s.slice((dotIndices[k - 1] ?? 0) + 1, dotIndices[k] ?? 0).trim() === "") return [];
  }
  const candidates: FtsSplitCandidate[] = [];
  for (let k = dotIndices.length - 1; k >= 0; k--) {
    const idx = dotIndices[k];
    if (idx === undefined) continue;
    const candidateTable = s.slice(0, idx).trim();
    const candidateCol = s.slice(idx + 1).trim();
    if (candidateTable !== "" && candidateCol !== "") {
      candidates.push({ candidateTable, candidateCol });
    }
  }
  return candidates;
}

export function splitQualifiedTableColumnCandidates(rawTable: string): FtsSplitCandidate[] {
  const trimmedTbl = rawTable.trim();
  const direct = buildFtsSplitCandidatesFromSource(trimmedTbl);
  if (direct.length > 0) return direct;
  const outerStripped = trimmedTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
  return outerStripped !== trimmedTbl ? buildFtsSplitCandidatesFromSource(outerStripped) : [];
}

export function splitQualifiedTableColumn(rawTable: string): FtsSplitCandidate | undefined {
  return splitQualifiedTableColumnCandidates(rawTable)[0];
}

function ftsCandidateInCatalog(
  candidateTable: string,
  catalog: ExistingTableCatalog,
  schemaRef: string | undefined,
  allowSwappedPositional: boolean,
): boolean {
  if (tableCandidateExistsInCatalog(candidateTable, catalog, allowSwappedPositional)) return true;
  if (schemaRef === undefined) return false;
  const tblLower = unquoteIdentifier(candidateTable).toLowerCase();
  const schemaLower = unquoteIdentifier(schemaRef.trim()).toLowerCase();
  return (
    catalog.pairsLower.has(`${schemaLower}\0${tblLower}`) ||
    (allowSwappedPositional && catalog.pairsLower.has(`${tblLower}\0${schemaLower}`))
  );
}

async function findFirstFtsSplitCandidate(
  adapter: SqliteAdapter,
  candidates: FtsSplitCandidate[],
  schemaRef: string | undefined,
  allowSwappedPositional: boolean,
  catalog: ExistingTableCatalog,
): Promise<FtsSplitMatch | undefined> {
  const eligible = candidates.filter(({ candidateTable }) =>
    ftsCandidateInCatalog(candidateTable, catalog, schemaRef, allowSwappedPositional),
  );
  if (eligible.length === 0) return undefined;
  return eligible.reduce<Promise<FtsSplitMatch | undefined>>(async (prevPromise, splitCandidate) => {
    const prev = await prevPromise;
    if (prev !== undefined) return prev;
    try {
      const resolved = await resolveFtsTableTarget(adapter, splitCandidate.candidateTable, schemaRef, allowSwappedPositional);
      const createSql = await verifyFts5Table(adapter, resolved.displayTable, resolved);
      return { resolved, createSql, derivedColumn: splitCandidate.candidateCol };
    } catch {
      return undefined;
    }
  }, Promise.resolve(undefined));
}

export async function resolveFtsTableOrQualifiedColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  rawSchema: string | undefined,
  allowSwappedPositional = false,
): Promise<FtsSplitMatch> {
  try {
    const resolved = await resolveFtsTableTarget(adapter, rawTable, rawSchema, allowSwappedPositional);
    const createSql = await verifyFts5Table(adapter, resolved.displayTable, resolved);
    return { resolved, createSql };
  } catch (err: unknown) {
    if (!(err instanceof ResourceNotFoundError)) throw err;
    const directCandidates = splitQualifiedTableColumnCandidates(rawTable);
    const swappedCandidates =
      allowSwappedPositional && rawSchema !== undefined ? splitQualifiedTableColumnCandidates(rawSchema) : [];
    if (directCandidates.length === 0 && swappedCandidates.length === 0) throw err;
    const catalog = await loadExistingTableCatalog(adapter);
    const directMatch = await findFirstFtsSplitCandidate(adapter, directCandidates, rawSchema, allowSwappedPositional, catalog);
    if (directMatch !== undefined) return directMatch;
    if (swappedCandidates.length > 0 && rawSchema !== undefined) {
      const swappedMatch = await findFirstFtsSplitCandidate(adapter, swappedCandidates, rawTable, true, catalog);
      if (swappedMatch !== undefined) return swappedMatch;
    }
    throw err;
  }
}

export function buildFtsSelectColumns(
  includeRowData: boolean,
  validColumns: string[],
  tableQualifier?: string,
): string {
  const prefix = tableQualifier !== undefined && tableQualifier !== "" ? `${tableQualifier}.` : "";
  const rowidCol = `${prefix}rowid`;
  const rowidSelect =
    `CASE WHEN typeof(${rowidCol}) = 'integer' AND (${rowidCol} > 9007199254740991 OR ${rowidCol} < -9007199254740991) THEN CAST(${rowidCol} AS TEXT) ELSE ${rowidCol} END AS rowid`;
  if (!includeRowData) {
    return rowidSelect;
  }
  if (validColumns.length === 0) {
    return `${rowidSelect}, ${prefix}*`;
  }
  const colSelects = validColumns.map((col) => {
    const qCol = quoteSingleIdentifier(col);
    const qualifiedCol = `${prefix}${qCol}`;
    return `CASE WHEN typeof(${qualifiedCol}) = 'integer' AND (${qualifiedCol} > 9007199254740991 OR ${qualifiedCol} < -9007199254740991) THEN CAST(${qualifiedCol} AS TEXT) ELSE ${qualifiedCol} END AS ${qCol}`;
  });
  return `${rowidSelect}, ${colSelects.join(", ")}`;
}

export async function loadFtsTableTargetContext(
  adapter: SqliteAdapter,
  resolved: { schema: string; table: string; displayTable: string },
  createSql: string,
  derivedColumn?: string,
): Promise<FtsTableTargetContext> {
  const safeTableBaseName = quoteSingleIdentifier(resolved.table);
  const safeTable = resolved.schema
    ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
    : safeTableBaseName;
  const pragmaSchema = resolved.schema
    ? `${quoteSingleIdentifier(resolved.schema)}.`
    : "";
  const colRes = await adapter.executeReadQuery(
    `PRAGMA ${pragmaSchema}table_info(${safeTableBaseName})`,
    [],
  );
  const allCols = (colRes.rows ?? []).map((r, i) => ({
    name: String(r["name"]),
    index: i,
  }));
  return {
    resolved,
    createSql,
    safeTableBaseName,
    safeTable,
    allCols,
    validColumnsSearch: allCols.map((c) => c.name),
    ...(derivedColumn !== undefined ? { derivedColumn } : {}),
  };
}

export async function trySwapSecondArgAsFtsSchema(
  adapter: SqliteAdapter,
  rawTable: string,
  rawQueryAsSchema: string,
): Promise<FtsTableTargetContext | undefined> {
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  const cleanSecond = rawQueryAsSchema
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();
  const isSecondKnownSchema = (dbList.rows ?? []).some((r) => {
    const s = typeof r["name"] === "string" ? r["name"].toLowerCase() : "";
    return s !== "" && s === cleanSecond;
  });
  if (!isSecondKnownSchema) {
    return undefined;
  }
  try {
    const swappedRes = await resolveFtsTableOrQualifiedColumn(
      adapter,
      rawTable,
      rawQueryAsSchema,
      true,
    );
    return await loadFtsTableTargetContext(
      adapter,
      swappedRes.resolved,
      swappedRes.createSql,
      swappedRes.derivedColumn,
    );
  } catch {
    return undefined;
  }
}

export async function resolveSwappedSchemaFallbackContext(
  adapter: SqliteAdapter,
  rawTable: string,
  rawQueryAsSchema: string,
  allowQualifiedColumn: boolean,
  fallbackError: unknown,
): Promise<FtsTableTargetContext> {
  if (allowQualifiedColumn) {
    let swappedRes: Awaited<ReturnType<typeof resolveFtsTableOrQualifiedColumn>>;
    try {
      swappedRes = await resolveFtsTableOrQualifiedColumn(
        adapter,
        rawTable,
        rawQueryAsSchema,
        true,
      );
    } catch {
      throw fallbackError;
    }
    return loadFtsTableTargetContext(
      adapter,
      swappedRes.resolved,
      swappedRes.createSql,
      swappedRes.derivedColumn,
    );
  }
  let swappedResolved: { schema: string; table: string; displayTable: string };
  try {
    swappedResolved = await resolveFtsTableTarget(
      adapter,
      rawTable,
      rawQueryAsSchema,
    );
  } catch {
    throw fallbackError;
  }
  const swappedCreateSql = await verifyFts5Table(
    adapter,
    swappedResolved.displayTable,
    swappedResolved,
  );
  return loadFtsTableTargetContext(adapter, swappedResolved, swappedCreateSql);
}
