/**
 * Unqualified Vector Metadata Target Resolution
 *
 * Resolve table and vector column targets when `vectorColumnInput === undefined`
 * plus shared `PRAGMA database_list` schema lookup helpers.
 */

import { resolveVectorColumn } from "./storage.js";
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

export function extractDottedCandidatePairs(
  dottedTarget: string,
): [string, string][] {
  const trimmed = dottedTarget.trim();
  let segments = splitUnquotedDots(trimmed);
  if (segments.length < 2) {
    const unquoted = unquoteIdentifier(trimmed).trim();
    if (unquoted !== trimmed && unquoted.includes(".")) {
      segments = splitUnquotedDots(unquoted);
    }
  }
  if (segments.length < 2) {
    return [];
  }
  const joinSegments = (segs: string[]): string =>
    unquoteIdentifier(segs.map((s) => unquoteIdentifier(s)).join("."));
  const candidatePairs: [string, string][] = [];
  const addPair = (left: string, right: string): void => {
    if (
      left.trim() !== "" &&
      right.trim() !== "" &&
      !candidatePairs.some(([l, r]) => l === left && r === right)
    ) {
      candidatePairs.push([left, right]);
    }
  };
  // Prefer rightmost splits (longest table name first), then first-dot split
  for (let i = segments.length - 1; i >= 1; i--) {
    addPair(
      joinSegments(segments.slice(0, i)),
      joinSegments(segments.slice(i)),
    );
  }
  return candidatePairs;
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
): Promise<XinfoProbeMatch | null> {
  return allPairs.reduce<Promise<XinfoProbeMatch | null>>(
    async (accPromise, [candTbl, candRight]) => {
      const found = await accPromise;
      if (found !== null) {
        return found;
      }
      const matchedSchema = dbNames.find(
        (n) => n.toLowerCase() === candRight.toLowerCase(),
      );
      if (matchedSchema === undefined) {
        return null;
      }
      return probeSchemaTableXinfo(adapter, matchedSchema, candTbl);
    },
    Promise.resolve(null),
  );
}

async function findQualifiedDottedColumnMatch(
  adapter: SqliteAdapter,
  schemaName: string,
  originalTable: string,
): Promise<UnqualifiedVectorMetadataTarget | null> {
  const candidatePairs = extractDottedCandidatePairs(originalTable);
  return candidatePairs.reduce<Promise<UnqualifiedVectorMetadataTarget | null>>(
    async (accPromise, [candTbl, candCol]) => {
      const found = await accPromise;
      if (found !== null) {
        return found;
      }
      const match = await probeSchemaTableXinfo(adapter, schemaName, candTbl);
      if (match === null) {
        return null;
      }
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
      probes.push({ candTbl, candCol, foundDb });
    }
  }

  return probes.reduce<Promise<UnqualifiedVectorMetadataTarget | null>>(
    async (accPromise, { candTbl, candCol, foundDb }) => {
      const found = await accPromise;
      if (found !== null) {
        return found;
      }
      const match = await probeSchemaTableXinfo(adapter, foundDb, candTbl);
      if (match === null) {
        return null;
      }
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
    const dbNames = await getAttachedDatabaseNames(adapter);
    const schemaFromResolved = dbNames.find(
      (n) => n.toLowerCase() === originalSchema.toLowerCase(),
    );

    const trailingMatch = await findTrailingSchemaTableMatch(
      adapter,
      allPairs,
      dbNames,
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
      );
      if (qualifiedMatch !== null) {
        return qualifiedMatch;
      }
    }

    if (schemaFromResolved === undefined) {
      return await findCrossSchemaDottedMatch(adapter, allPairs, dbNames);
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
