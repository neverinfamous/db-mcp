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

export function extractDottedCandidatePairs(
  dottedTarget: string,
): [string, string][] {
  let subParsed = parseTableReference(dottedTarget);
  if (subParsed.schema === undefined && subParsed.table.includes(".")) {
    subParsed = parseTableReference(subParsed.table);
  }
  if (
    subParsed.schema === undefined ||
    subParsed.schema.trim() === "" ||
    subParsed.table.trim() === ""
  ) {
    return [];
  }
  const lastDotIdx = dottedTarget.lastIndexOf(".");
  const candidatePairs: [string, string][] = [
    [subParsed.schema, subParsed.table],
  ];
  if (lastDotIdx > 0 && lastDotIdx < dottedTarget.length - 1) {
    const leftPart = unquoteIdentifier(dottedTarget.slice(0, lastDotIdx).trim());
    const rightPart = dottedTarget.slice(lastDotIdx + 1).trim();
    if (leftPart !== subParsed.schema) {
      candidatePairs.push([leftPart, rightPart]);
    }
  }
  return candidatePairs;
}

export async function resolveUnqualifiedVectorMetadataTarget(
  adapter: SqliteAdapter,
  initialResolvedTable: { safeTable: string; schema?: string; table: string },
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
    if (!pragmaRows || pragmaRows.length === 0) {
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
          const dbNames = await getAttachedDatabaseNames(adapter);
          const schemaFromResolved = dbNames.find(
            (n) => n.toLowerCase() === originalSchema.toLowerCase(),
          );
          const schemaFromTable = dbNames.find(
            (n) => n.toLowerCase() === originalTable.toLowerCase(),
          );
          if (schemaFromTable !== undefined) {
            const candidateTable = originalSchema;
            const altPragma = await adapter.executeReadQuery(
              `PRAGMA ${quoteSingleIdentifier(schemaFromTable)}.table_xinfo(${quoteSingleIdentifier(candidateTable)})`,
            );
            if (altPragma.rows && altPragma.rows.length > 0) {
              resolvedTable = {
                safeTable: `${quoteSingleIdentifier(schemaFromTable)}.${quoteSingleIdentifier(candidateTable)}`,
                schema: schemaFromTable,
                table: candidateTable,
              };
              pragmaRows = altPragma.rows;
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
            schemaFromResolved === undefined &&
            !originalTable.includes(".")
          ) {
            for (const searchSchema of ["temp", "main"]) {
              const foundDb = dbNames.find(
                (n) => n.toLowerCase() === searchSchema,
              );
              if (foundDb === undefined) continue;
              const altPragma = await adapter.executeReadQuery(
                `PRAGMA ${quoteSingleIdentifier(foundDb)}.table_xinfo(${quoteSingleIdentifier(originalSchema)})`,
              );
              if (altPragma.rows && altPragma.rows.length > 0) {
                resolvedTable = {
                  safeTable: `${quoteSingleIdentifier(foundDb)}.${quoteSingleIdentifier(originalSchema)}`,
                  schema: foundDb,
                  table: originalSchema,
                };
                pragmaRows = altPragma.rows;
                const extractedVc = await resolveVectorColumn(
                  adapter,
                  resolvedTable,
                  originalTable,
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
