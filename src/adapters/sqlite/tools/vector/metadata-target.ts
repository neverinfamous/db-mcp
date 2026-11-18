/**
 * Vector Metadata Target Resolution
 *
 * Resolve table and vector column targets for count, stats, and dimensions tools,
 * handling literal dotted identifiers and positional schema/table/column swaps.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
} from "./storage.js";
import {
  getAttachedDatabaseNames,
  extractDottedCandidatePairs,
  resolveUnqualifiedVectorMetadataTarget,
} from "./metadata-target-unqualified.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

export async function resolveVectorMetadataTarget(
  adapter: SqliteAdapter,
  tableInput: string,
  vectorColumnInput: string | undefined,
  defaultColWhenSwapped: string | undefined,
  isCodeMode = true,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  vectorColumn: string | undefined;
  rawVectorCol: string | undefined;
  pragmaRows: Record<string, unknown>[] | undefined;
}> {
  let resolvedTable = await resolveVectorTableTarget(
    adapter,
    tableInput,
    isCodeMode,
  );
  if (vectorColumnInput === undefined) {
    return resolveUnqualifiedVectorMetadataTarget(
      adapter,
      resolvedTable,
      isCodeMode,
    );
  }

  let vc: string | undefined = await resolveVectorColumn(
    adapter,
    resolvedTable,
    vectorColumnInput,
  );
  let rawVectorCol: string | undefined = unquoteIdentifier(vc);
  const schemaPrefix = resolvedTable.schema
    ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
    : "";
  let pragmaResult:
    | Awaited<ReturnType<typeof adapter.executeReadQuery>>
    | undefined;
  try {
    pragmaResult = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
    );
  } catch {
    // Fall through to fallback resolution below
  }

  if (
    isCodeMode &&
    (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
    (resolvedTable.schema !== undefined || resolvedTable.table.includes("."))
  ) {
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
        const schemaFromVecCol =
          rawVectorCol !== undefined
            ? dbNames.find(
                (n) => n.toLowerCase() === rawVectorCol?.toLowerCase(),
              )
            : undefined;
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
              pragmaResult = altPragma;
              vc = await resolveVectorColumn(
                adapter,
                resolvedTable,
                vectorColumnInput,
              );
              rawVectorCol = unquoteIdentifier(vc);
              break;
            }
          }
        }
        if (
          (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
          schemaFromVecCol !== undefined
        ) {
          for (const [candTbl, candCol] of allPairs) {
            const altPragma = await adapter.executeReadQuery(
              `PRAGMA ${quoteSingleIdentifier(schemaFromVecCol)}.table_xinfo(${quoteSingleIdentifier(candTbl)})`,
            );
            if (altPragma.rows && altPragma.rows.length > 0) {
              resolvedTable = {
                safeTable: `${quoteSingleIdentifier(schemaFromVecCol)}.${quoteSingleIdentifier(candTbl)}`,
                schema: schemaFromVecCol,
                table: candTbl,
              };
              pragmaResult = altPragma;
              vc = await resolveVectorColumn(
                adapter,
                resolvedTable,
                candCol,
              );
              rawVectorCol = unquoteIdentifier(vc);
              break;
            }
          }
        }
        if (
          (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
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
              pragmaResult = altPragma;
              const colToResolve =
                defaultColWhenSwapped === undefined ||
                rawVectorCol?.toLowerCase() ===
                  defaultColWhenSwapped.toLowerCase()
                  ? candCol
                  : vectorColumnInput;
              vc = await resolveVectorColumn(
                adapter,
                resolvedTable,
                colToResolve,
              );
              rawVectorCol = unquoteIdentifier(vc);
              break;
            }
          }
        }
        if (
          (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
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
            let resolvedPair = false;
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
                pragmaResult = altPragma;
                const colToResolve =
                  defaultColWhenSwapped === undefined ||
                  rawVectorCol?.toLowerCase() ===
                    defaultColWhenSwapped.toLowerCase()
                    ? candCol
                    : vectorColumnInput;
                vc = await resolveVectorColumn(
                  adapter,
                  resolvedTable,
                  colToResolve,
                );
                rawVectorCol = unquoteIdentifier(vc);
                resolvedPair = true;
                break;
              }
            }
            if (resolvedPair) break;
          }
        }
      } catch {
        // Fall through to let downstream query report TABLE_NOT_FOUND
      }
    }
  }

  if (
    isCodeMode &&
    (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
    resolvedTable.schema === undefined
  ) {
    try {
      const dbNames = await getAttachedDatabaseNames(adapter);
      const matchedSchema = dbNames.find(
        (n) => n.toLowerCase() === resolvedTable.table.toLowerCase(),
      );
      if (matchedSchema !== undefined) {
        const candidateTable = unquoteIdentifier(vectorColumnInput.trim());
        const altPragma = await adapter.executeReadQuery(
          `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(candidateTable)})`,
        );
        if (altPragma.rows && altPragma.rows.length > 0) {
          resolvedTable = {
            safeTable: `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(candidateTable)}`,
            schema: matchedSchema,
            table: candidateTable,
          };
          pragmaResult = altPragma;
          rawVectorCol = defaultColWhenSwapped;
          vc =
            defaultColWhenSwapped !== undefined
              ? quoteSingleIdentifier(defaultColWhenSwapped)
              : undefined;
        } else if (vectorColumnInput.includes(".")) {
          const rawColTrimmed = vectorColumnInput.trim();
          const unquotedColFull = unquoteIdentifier(rawColTrimmed);
          const candidatePairs = extractDottedCandidatePairs(unquotedColFull);
          for (const [candTbl, candCol] of candidatePairs) {
            const dotPragma = await adapter.executeReadQuery(
              `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(candTbl)})`,
            );
            if (dotPragma.rows && dotPragma.rows.length > 0) {
              resolvedTable = {
                safeTable: `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(candTbl)}`,
                schema: matchedSchema,
                table: candTbl,
              };
              pragmaResult = dotPragma;
              vc = await resolveVectorColumn(
                adapter,
                resolvedTable,
                candCol,
              );
              rawVectorCol = unquoteIdentifier(vc);
              break;
            }
          }
        }
      }
    } catch {
      // Fall through to standard TABLE_NOT_FOUND
    }
  } else if (
    isCodeMode &&
    pragmaResult?.rows &&
    pragmaResult.rows.length > 0 &&
    (resolvedTable.schema === undefined || resolvedTable.table.includes("."))
  ) {
    const colExists = pragmaResult.rows.some(
      (r: unknown) =>
        typeof r === "object" &&
        r !== null &&
        "name" in r &&
        typeof r.name === "string" &&
        r.name.toLowerCase() === rawVectorCol?.toLowerCase(),
    );
    if (!colExists) {
      try {
        const dbNames = await getAttachedDatabaseNames(adapter);
        const matchedSchema = dbNames.find(
          (n) => n.toLowerCase() === rawVectorCol?.toLowerCase(),
        );
        if (matchedSchema !== undefined) {
          const altPragma = await adapter.executeReadQuery(
            `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
          );
          if (altPragma.rows && altPragma.rows.length > 0) {
            resolvedTable = {
              safeTable: `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(resolvedTable.table)}`,
              schema: matchedSchema,
              table: resolvedTable.table,
            };
            pragmaResult = altPragma;
            rawVectorCol = defaultColWhenSwapped;
            vc =
              defaultColWhenSwapped !== undefined
                ? quoteSingleIdentifier(defaultColWhenSwapped)
                : undefined;
          }
        }
      } catch {
        // Fall through to standard COLUMN_NOT_FOUND
      }
    }
  }

  return {
    resolvedTable,
    vectorColumn: vc,
    rawVectorCol,
    pragmaRows: pragmaResult?.rows,
  };
}
