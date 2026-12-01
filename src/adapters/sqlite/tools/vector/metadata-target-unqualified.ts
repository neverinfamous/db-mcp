/**
 * Unqualified Vector Metadata Target Resolution
 *
 * Resolve table and vector column targets when `vectorColumnInput === undefined`
 * plus shared `PRAGMA database_list` schema lookup helpers.
 */

import { resolveVectorColumn } from "./storage.js";
import {
  collectUnquotedDotIndices,
  loadExistingTableCatalog,
  type ExistingTableCatalog,
} from "../core/convenience-dotted-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

export async function getAttachedDatabaseNames(
  adapter: SqliteAdapter,
): Promise<string[]> {
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  return (dbList.rows ?? [])
    .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
    .filter(Boolean);
}

export function splitUnquotedDots(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && input[i + 1] === quoteChar) {
          current += input[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts.filter((p) => p !== "");
}

function buildDottedPairsFromIndices(
  source: string,
  dotIndices: number[],
): [string, string][] {
  const hasQuote =
    source.includes('"') ||
    source.includes("'") ||
    source.includes("`") ||
    source.includes("[");
  const candidatePairs: [string, string][] = [];
  const seen = new Set<string>();
  const pushUnique = (left: string, right: string): void => {
    const l = left.trim();
    const r = right.trim();
    if (l === "" || r === "") return;
    const key = `${l}\0${r}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidatePairs.push([l, r]);
    }
  };
  if (!hasQuote) {
    for (let i = dotIndices.length - 1; i >= 0; i--) {
      const idx = dotIndices[i];
      if (idx === undefined || idx <= 0 || idx >= source.length - 1) continue;
      pushUnique(source.slice(0, idx), source.slice(idx + 1));
    }
    return candidatePairs;
  }
  const segs: string[] = [];
  let segStart = 0;
  for (const dotIdx of dotIndices) {
    const part = source.slice(segStart, dotIdx).trim();
    if (part !== "") segs.push(unquoteIdentifier(part));
    segStart = dotIdx + 1;
  }
  const tailRaw = source.slice(segStart).trim();
  const tailParts = splitUnquotedDots(tailRaw).map((p) => unquoteIdentifier(p));
  segs.push(...tailParts);
  if (segs.length < 2) return [];
  const prefixes: string[] = new Array<string>(segs.length - 1);
  let curLeft = "";
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i] ?? "";
    curLeft = curLeft === "" ? s : `${curLeft}.${s}`;
    prefixes[i] = unquoteIdentifier(curLeft);
  }
  let curRight = segs[segs.length - 1] ?? "";
  for (let i = segs.length - 2; i >= 0; i--) {
    pushUnique(prefixes[i] ?? "", unquoteIdentifier(curRight));
    curRight = `${segs[i] ?? ""}.${curRight}`;
  }
  return candidatePairs;
}

export function extractDottedCandidatePairs(
  dottedTarget: string,
): [string, string][] {
  const trimmed = dottedTarget.trim();
  let dotIndices = collectUnquotedDotIndices(trimmed);
  let source = trimmed;
  if (dotIndices.length === 0) {
    const unquoted = unquoteIdentifier(trimmed).trim();
    if (unquoted !== trimmed && unquoted.includes(".")) {
      source = unquoted;
      dotIndices = collectUnquotedDotIndices(unquoted);
    }
  }
  if (dotIndices.length === 0) {
    return [];
  }
  return buildDottedPairsFromIndices(source, dotIndices);
}

export function catalogHasSchemaTable(
  catalog: ExistingTableCatalog,
  schemaName: string,
  tableName: string,
): boolean {
  return catalog.pairsLower.has(
    `${schemaName.toLowerCase()}\0${tableName.toLowerCase()}`,
  );
}

export interface VectorMetadataTargetTable {
  safeTable: string;
  schema?: string;
  table: string;
}

export interface UnqualifiedVectorMetadataTarget {
  resolvedTable: VectorMetadataTargetTable;
  vectorColumn: string | undefined;
  rawVectorCol: string | undefined;
  pragmaRows: Record<string, unknown>[] | undefined;
}

interface XinfoProbeMatch {
  resolvedTable: VectorMetadataTargetTable;
  pragmaRows: Record<string, unknown>[];
}

async function probeSchemaTableXinfo(
  adapter: SqliteAdapter,
  schemaName: string,
  tableName: string,
): Promise<XinfoProbeMatch | null> {
  const safeSchema = quoteSingleIdentifier(schemaName);
  const safeTableName = quoteSingleIdentifier(tableName);
  const altPragma = await adapter.executeReadQuery(
    `PRAGMA ${safeSchema}.table_xinfo(${safeTableName})`,
  );
  if (!altPragma.rows || altPragma.rows.length === 0) {
    return null;
  }
  return {
    resolvedTable: {
      safeTable: `${safeSchema}.${safeTableName}`,
      schema: schemaName,
      table: tableName,
    },
    pragmaRows: altPragma.rows,
  };
}

async function findTrailingSchemaTableMatch(
  adapter: SqliteAdapter,
  allPairs: [string, string][],
  dbNames: string[],
  catalog: ExistingTableCatalog,
): Promise<XinfoProbeMatch | null> {
  const candidates = allPairs
    .map(([candTbl, candRight]) => {
      const matchedSchema = dbNames.find(
        (n) => n.toLowerCase() === candRight.toLowerCase(),
      );
      return matchedSchema !== undefined &&
        catalogHasSchemaTable(catalog, matchedSchema, candTbl)
        ? { matchedSchema, candTbl }
        : null;
    })
    .filter((item): item is { matchedSchema: string; candTbl: string } => item !== null);
  if (candidates.length === 0) return null;
  return candidates.reduce<Promise<XinfoProbeMatch | null>>(
    async (accPromise, { matchedSchema, candTbl }) => {
      const found = await accPromise;
      if (found !== null) return found;
      return probeSchemaTableXinfo(adapter, matchedSchema, candTbl);
    },
    Promise.resolve(null),
  );
}

async function findQualifiedDottedColumnMatch(
  adapter: SqliteAdapter,
  schemaName: string,
  originalTable: string,
  catalog: ExistingTableCatalog,
): Promise<UnqualifiedVectorMetadataTarget | null> {
  const candidatePairs = extractDottedCandidatePairs(originalTable).filter(
    ([candTbl]) => catalogHasSchemaTable(catalog, schemaName, candTbl),
  );
  if (candidatePairs.length === 0) return null;
  return candidatePairs.reduce<Promise<UnqualifiedVectorMetadataTarget | null>>(
    async (accPromise, [candTbl, candCol]) => {
      const found = await accPromise;
      if (found !== null) return found;
      const match = await probeSchemaTableXinfo(adapter, schemaName, candTbl);
      if (match === null) return null;
      const extractedVc = await resolveVectorColumn(
        adapter,
        match.resolvedTable,
        candCol,
      );
      return {
        resolvedTable: match.resolvedTable,
        vectorColumn: extractedVc,
        rawVectorCol: unquoteIdentifier(extractedVc),
        pragmaRows: match.pragmaRows,
      };
    },
    Promise.resolve(null),
  );
}

async function findCrossSchemaDottedMatch(
  adapter: SqliteAdapter,
  allPairs: [string, string][],
  dbNames: string[],
  catalog: ExistingTableCatalog,
): Promise<UnqualifiedVectorMetadataTarget | null> {
  const searchSchemas = [
    "temp",
    "main",
    ...dbNames.filter(
      (n) => n.toLowerCase() !== "temp" && n.toLowerCase() !== "main",
    ),
  ];
  const validDbs = searchSchemas
    .map((s) => dbNames.find((n) => n.toLowerCase() === s.toLowerCase()))
    .filter((n): n is string => n !== undefined);

  const probes: { candTbl: string; candCol: string; foundDb: string }[] = [];
  for (const [candTbl, candCol] of allPairs) {
    for (const foundDb of validDbs) {
      if (catalogHasSchemaTable(catalog, foundDb, candTbl)) {
        probes.push({ candTbl, candCol, foundDb });
      }
    }
  }
  if (probes.length === 0) return null;

  return probes.reduce<Promise<UnqualifiedVectorMetadataTarget | null>>(
    async (accPromise, { candTbl, candCol, foundDb }) => {
      const found = await accPromise;
      if (found !== null) return found;
      const match = await probeSchemaTableXinfo(adapter, foundDb, candTbl);
      if (match === null) return null;
      const extractedVc = await resolveVectorColumn(
        adapter,
        match.resolvedTable,
        candCol,
      );
      return {
        resolvedTable: match.resolvedTable,
        vectorColumn: extractedVc,
        rawVectorCol: unquoteIdentifier(extractedVc),
        pragmaRows: match.pragmaRows,
      };
    },
    Promise.resolve(null),
  );
}

function splitOuterDottedTarget(
  initialResolvedTable: VectorMetadataTargetTable,
): { originalSchema: string | undefined; originalTable: string } {
  let originalSchema = initialResolvedTable.schema;
  let originalTable = initialResolvedTable.table;
  if (originalSchema === undefined && originalTable.includes(".")) {
    const splitOuter = parseTableReference(originalTable);
    if (
      splitOuter.schema !== undefined &&
      splitOuter.schema.trim() !== "" &&
      splitOuter.table.trim() !== ""
    ) {
      originalSchema = splitOuter.schema;
      originalTable = splitOuter.table;
    }
  }
  return { originalSchema, originalTable };
}

async function resolveFallbackUnqualifiedDotted(
  adapter: SqliteAdapter,
  initialResolvedTable: VectorMetadataTargetTable,
): Promise<UnqualifiedVectorMetadataTarget | null> {
  const { originalSchema, originalTable } =
    splitOuterDottedTarget(initialResolvedTable);
  if (originalSchema === undefined) {
    return null;
  }

  try {
    const fullDotted = `${originalSchema}.${originalTable}`;
    const allPairs = extractDottedCandidatePairs(fullDotted);
    const [dbNames, catalog] = await Promise.all([
      getAttachedDatabaseNames(adapter),
      loadExistingTableCatalog(adapter),
    ]);
    const schemaFromResolved = dbNames.find(
      (n) => n.toLowerCase() === originalSchema.toLowerCase(),
    );

    const trailingMatch = await findTrailingSchemaTableMatch(
      adapter,
      allPairs,
      dbNames,
      catalog,
    );
    if (trailingMatch !== null) {
      return {
        resolvedTable: trailingMatch.resolvedTable,
        vectorColumn: undefined,
        rawVectorCol: undefined,
        pragmaRows: trailingMatch.pragmaRows,
      };
    }

    if (schemaFromResolved !== undefined && originalTable.includes(".")) {
      const qualifiedMatch = await findQualifiedDottedColumnMatch(
        adapter,
        schemaFromResolved,
        originalTable,
        catalog,
      );
      if (qualifiedMatch !== null) {
        return qualifiedMatch;
      }
    }

    if (schemaFromResolved === undefined) {
      return await findCrossSchemaDottedMatch(
        adapter,
        allPairs,
        dbNames,
        catalog,
      );
    }
  } catch {
    // Fall through to let downstream query report TABLE_NOT_FOUND
  }
  return null;
}

export async function resolveUnqualifiedVectorMetadataTarget(
  adapter: SqliteAdapter,
  initialResolvedTable: VectorMetadataTargetTable,
  isCodeMode = false,
): Promise<UnqualifiedVectorMetadataTarget> {
  let pragmaRows: Record<string, unknown>[] | undefined;

  if (
    initialResolvedTable.schema !== undefined ||
    initialResolvedTable.table.includes(".")
  ) {
    const schemaPrefix =
      initialResolvedTable.schema !== undefined
        ? `${quoteSingleIdentifier(initialResolvedTable.schema)}.`
        : "";
    try {
      const pragmaResult = await adapter.executeReadQuery(
        `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(initialResolvedTable.table)})`,
      );
      pragmaRows = pragmaResult.rows;
    } catch {
      // Fall through to fallback resolution below
    }
    if (isCodeMode && (!pragmaRows || pragmaRows.length === 0)) {
      const fallback = await resolveFallbackUnqualifiedDotted(
        adapter,
        initialResolvedTable,
      );
      if (fallback !== null) {
        return fallback;
      }
    }
  }
  return {
    resolvedTable: initialResolvedTable,
    vectorColumn: undefined,
    rawVectorCol: undefined,
    pragmaRows,
  };
}
