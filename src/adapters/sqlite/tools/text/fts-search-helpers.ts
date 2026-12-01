/**
 * FTS5 Search & Headline Shared Helpers
 *
 * Target table/column qualification splitting, SELECT column list construction,
 * and swapped-schema positional fallback helpers for FTS5 tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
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

export function splitQualifiedTableColumnCandidates(
  rawTable: string,
): { candidateTable: string; candidateCol: string }[] {
  const trimmedTbl = rawTable.trim();
  let dotParts = splitUnquotedDots(trimmedTbl);
  if (
    dotParts.length === 1 &&
    trimmedTbl.replace(/^["'`[]|["'`\]]$/g, "").trim() !== trimmedTbl
  ) {
    dotParts = splitUnquotedDots(
      trimmedTbl.replace(/^["'`[]|["'`\]]$/g, "").trim(),
    );
  }
  const candidates: { candidateTable: string; candidateCol: string }[] = [];
  if (
    dotParts.length >= 2 &&
    dotParts.every((p) => p !== undefined && p !== "")
  ) {
    for (let k = dotParts.length - 1; k >= 1; k--) {
      const candidateTable = dotParts.slice(0, k).join(".");
      const candidateCol = dotParts.slice(k).join(".");
      if (candidateTable !== "" && candidateCol !== "") {
        candidates.push({ candidateTable, candidateCol });
      }
    }
  }
  return candidates;
}

export function splitQualifiedTableColumn(
  rawTable: string,
): { candidateTable: string; candidateCol: string } | undefined {
  return splitQualifiedTableColumnCandidates(rawTable)[0];
}

async function findFirstFtsSplitCandidate(
  adapter: SqliteAdapter,
  candidates: { candidateTable: string; candidateCol: string }[],
  schemaRef: string | undefined,
  allowSwappedPositional: boolean,
): Promise<
  | {
      resolved: { schema: string; table: string; displayTable: string };
      createSql: string;
      derivedColumn?: string;
    }
  | undefined
> {
  return candidates.reduce<
    Promise<
      | {
          resolved: { schema: string; table: string; displayTable: string };
          createSql: string;
          derivedColumn?: string;
        }
      | undefined
    >
  >(async (prevPromise, splitCandidate) => {
    const prev = await prevPromise;
    if (prev !== undefined) {
      return prev;
    }
    try {
      const resolved = await resolveFtsTableTarget(
        adapter,
        splitCandidate.candidateTable,
        schemaRef,
        allowSwappedPositional,
      );
      const createSql = await verifyFts5Table(
        adapter,
        resolved.displayTable,
        resolved,
      );
      return {
        resolved,
        createSql,
        derivedColumn: splitCandidate.candidateCol,
      };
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
): Promise<{
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
  derivedColumn?: string;
}> {
  try {
    const resolved = await resolveFtsTableTarget(
      adapter,
      rawTable,
      rawSchema,
      allowSwappedPositional,
    );
    const createSql = await verifyFts5Table(
      adapter,
      resolved.displayTable,
      resolved,
    );
    return { resolved, createSql };
  } catch (err: unknown) {
    if (!(err instanceof ResourceNotFoundError)) {
      throw err;
    }
    const directMatch = await findFirstFtsSplitCandidate(
      adapter,
      splitQualifiedTableColumnCandidates(rawTable),
      rawSchema,
      allowSwappedPositional,
    );
    if (directMatch !== undefined) {
      return directMatch;
    }
    if (allowSwappedPositional && rawSchema !== undefined) {
      const swappedMatch = await findFirstFtsSplitCandidate(
        adapter,
        splitQualifiedTableColumnCandidates(rawSchema),
        rawTable,
        true,
      );
      if (swappedMatch !== undefined) {
        return swappedMatch;
      }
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
