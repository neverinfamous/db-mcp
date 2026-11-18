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

export async function resolveUnqualifiedVectorMetadataTarget(
  adapter: SqliteAdapter,
  initialResolvedTable: { safeTable: string; schema?: string; table: string },
  isCodeMode = true,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  vectorColumn: string | undefined;
  rawVectorCol: string | undefined;
  pragmaRows: Record<string, unknown>[] | undefined;
}> {
  let resolvedTable = initialResolvedTable;
  let pragmaRows: Record<string, unknown>[] | undefined;

  if (
    resolvedTable.schema !== undefined ||
    resolvedTable.table.includes(".")
  ) {
    const schemaPrefix =
      resolvedTable.schema !== undefined
        ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
        : "";
    try {
      const pragmaResult = await adapter.executeReadQuery(
        `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
      );
      pragmaRows = pragmaResult.rows;
    } catch {
      // Fall through to fallback resolution below
    }
    if (isCodeMode && (!pragmaRows || pragmaRows.length === 0)) {
      let originalSchema = resolvedTable.schema;
      let originalTable = resolvedTable.table;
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
      if (originalSchema !== undefined) {
        try {
          const fullDotted = `${originalSchema}.${originalTable}`;
          const allPairs = extractDottedCandidatePairs(fullDotted);
          const dbNames = await getAttachedDatabaseNames(adapter);
          const schemaFromResolved = dbNames.find(
            (n) => n.toLowerCase() === originalSchema.toLowerCase(),
          );
          for (const [candTbl, candRight] of allPairs) {
            const matchedSchema = dbNames.find(
              (n) => n.toLowerCase() === candRight.toLowerCase(),
            );
            if (matchedSchema !== undefined) {
              const altPragma = await adapter.executeReadQuery(
                `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(candTbl)})`,
              );
              if (altPragma.rows && altPragma.rows.length > 0) {
                resolvedTable = {
                  safeTable: `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(candTbl)}`,
                  schema: matchedSchema,
                  table: candTbl,
                };
                pragmaRows = altPragma.rows;
                break;
              }
            }
          }
          if (
            (!pragmaRows || pragmaRows.length === 0) &&
            schemaFromResolved !== undefined &&
            originalTable.includes(".")
          ) {
            const candidatePairs = extractDottedCandidatePairs(originalTable);
            for (const [candTbl, candCol] of candidatePairs) {
              const altPragma = await adapter.executeReadQuery(
                `PRAGMA ${quoteSingleIdentifier(schemaFromResolved)}.table_xinfo(${quoteSingleIdentifier(candTbl)})`,
              );
              if (altPragma.rows && altPragma.rows.length > 0) {
                resolvedTable = {
                  safeTable: `${quoteSingleIdentifier(schemaFromResolved)}.${quoteSingleIdentifier(candTbl)}`,
                  schema: schemaFromResolved,
                  table: candTbl,
                };
                pragmaRows = altPragma.rows;
                const extractedVc = await resolveVectorColumn(
                  adapter,
                  resolvedTable,
                  candCol,
                );
                return {
                  resolvedTable,
                  vectorColumn: extractedVc,
                  rawVectorCol: unquoteIdentifier(extractedVc),
                  pragmaRows,
                };
              }
            }
          }
          if (
            (!pragmaRows || pragmaRows.length === 0) &&
            schemaFromResolved === undefined
          ) {
            const searchSchemas = [
              "temp",
              "main",
              ...dbNames.filter(
                (n) =>
                  n.toLowerCase() !== "temp" && n.toLowerCase() !== "main",
              ),
            ];
            for (const [candTbl, candCol] of allPairs) {
              for (const searchSchema of searchSchemas) {
                const foundDb = dbNames.find(
                  (n) => n.toLowerCase() === searchSchema.toLowerCase(),
                );
                if (foundDb === undefined) continue;
                const altPragma = await adapter.executeReadQuery(
                  `PRAGMA ${quoteSingleIdentifier(foundDb)}.table_xinfo(${quoteSingleIdentifier(candTbl)})`,
                );
                if (altPragma.rows && altPragma.rows.length > 0) {
                  resolvedTable = {
                    safeTable: `${quoteSingleIdentifier(foundDb)}.${quoteSingleIdentifier(candTbl)}`,
                    schema: foundDb,
                    table: candTbl,
                  };
                  pragmaRows = altPragma.rows;
                  const extractedVc = await resolveVectorColumn(
                    adapter,
                    resolvedTable,
                    candCol,
                  );
                  return {
                    resolvedTable,
                    vectorColumn: extractedVc,
                    rawVectorCol: unquoteIdentifier(extractedVc),
                    pragmaRows,
                  };
                }
              }
            }
          }
        } catch {
          // Fall through to let downstream query report TABLE_NOT_FOUND
        }
      }
    }
  }
  return {
    resolvedTable,
    vectorColumn: undefined,
    rawVectorCol: undefined,
    pragmaRows,
  };
}
