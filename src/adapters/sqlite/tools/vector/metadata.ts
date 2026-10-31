import {
  euclideanDistance,
  dotProduct,
  cosineSimilarity,
  getBlobVectorValidCondition,
  getJsonArrayValidCondition,
  getVectorSelectExpression,
  normalizeVector,
  parseVector,
  vectorMagnitude,
} from "./helpers.js";
import {
  validateDimensions,
  resolveVectorTableTarget,
  resolveVectorColumn,
  resolveVectorConditions,
  verifyVectorColumnsExist,
} from "./storage.js";
/**
 * Vector Metadata Tool Implementations
 *
 * Count, stats, dimensions, normalize, and distance tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  buildWhereClause,
  getWhereClause,
} from "../../../../utils/where-clause.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  VectorCountOutputSchema,
  VectorStatsOutputSchema,
  VectorDimensionsOutputSchema,
  VectorNormalizeOutputSchema,
  VectorDistanceOutputSchema,
} from "../../schemas/vector.js";
import {
  VectorNormalizeSchema,
  VectorDistanceSchema,
  VectorCountSchema,
  VectorStatsSchema,
  VectorDimensionsSchema,
} from "../../schemas/vector.js";

async function resolveVectorMetadataTarget(
  adapter: SqliteAdapter,
  tableInput: string,
  vectorColumnInput: string | undefined,
  defaultColWhenSwapped: string | undefined,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  vectorColumn: string | undefined;
  rawVectorCol: string | undefined;
  pragmaRows: Record<string, unknown>[] | undefined;
}> {
  let resolvedTable = await resolveVectorTableTarget(adapter, tableInput);
  if (vectorColumnInput === undefined) {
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
            const dbList =
              await adapter.executeReadQuery("PRAGMA database_list");
            const dbNames = (dbList.rows ?? [])
              .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
              .filter(Boolean);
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
              let subParsed = parseTableReference(originalTable);
              if (
                subParsed.schema === undefined &&
                subParsed.table.includes(".")
              ) {
                subParsed = parseTableReference(subParsed.table);
              }
              if (
                subParsed.schema !== undefined &&
                subParsed.schema.trim() !== "" &&
                subParsed.table.trim() !== ""
              ) {
                const lastDotIdx = originalTable.lastIndexOf(".");
                const candidatePairs: [string, string][] = [
                  [subParsed.schema, subParsed.table],
                ];
                if (lastDotIdx > 0 && lastDotIdx < originalTable.length - 1) {
                  const leftPart = unquoteIdentifier(
                    originalTable.slice(0, lastDotIdx).trim(),
                  );
                  const rightPart = originalTable.slice(lastDotIdx + 1).trim();
                  if (leftPart !== subParsed.schema) {
                    candidatePairs.push([leftPart, rightPart]);
                  }
                }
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
        const dbList = await adapter.executeReadQuery("PRAGMA database_list");
        const dbNames = (dbList.rows ?? [])
          .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
          .filter(Boolean);
        const schemaFromResolved = dbNames.find(
          (n) => n.toLowerCase() === originalSchema.toLowerCase(),
        );
        const schemaFromTable = dbNames.find(
          (n) => n.toLowerCase() === originalTable.toLowerCase(),
        );
        const schemaFromVecCol =
          rawVectorCol !== undefined
            ? dbNames.find(
                (n) => n.toLowerCase() === rawVectorCol?.toLowerCase(),
              )
            : undefined;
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
            pragmaResult = altPragma;
            vc = await resolveVectorColumn(
              adapter,
              resolvedTable,
              vectorColumnInput,
            );
            rawVectorCol = unquoteIdentifier(vc);
          }
        }
        if (
          (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
          schemaFromVecCol !== undefined
        ) {
          const candidateTable = originalSchema;
          const candidateCol = originalTable;
          const altPragma = await adapter.executeReadQuery(
            `PRAGMA ${quoteSingleIdentifier(schemaFromVecCol)}.table_xinfo(${quoteSingleIdentifier(candidateTable)})`,
          );
          if (altPragma.rows && altPragma.rows.length > 0) {
            resolvedTable = {
              safeTable: `${quoteSingleIdentifier(schemaFromVecCol)}.${quoteSingleIdentifier(candidateTable)}`,
              schema: schemaFromVecCol,
              table: candidateTable,
            };
            pragmaResult = altPragma;
            vc = await resolveVectorColumn(
              adapter,
              resolvedTable,
              candidateCol,
            );
            rawVectorCol = unquoteIdentifier(vc);
          }
        }
        if (
          (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
          schemaFromResolved !== undefined &&
          originalTable.includes(".")
        ) {
          let subParsed = parseTableReference(originalTable);
          if (
            subParsed.schema === undefined &&
            subParsed.table.includes(".")
          ) {
            subParsed = parseTableReference(subParsed.table);
          }
          if (
            subParsed.schema !== undefined &&
            subParsed.schema.trim() !== "" &&
            subParsed.table.trim() !== ""
          ) {
            const lastDotIdx = originalTable.lastIndexOf(".");
            const candidatePairs: [string, string][] = [
              [subParsed.schema, subParsed.table],
            ];
            if (lastDotIdx > 0 && lastDotIdx < originalTable.length - 1) {
              const leftPart = unquoteIdentifier(
                originalTable.slice(0, lastDotIdx).trim(),
              );
              const rightPart = originalTable.slice(lastDotIdx + 1).trim();
              if (leftPart !== subParsed.schema) {
                candidatePairs.push([leftPart, rightPart]);
              }
            }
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
        }
        if (
          (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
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
              pragmaResult = altPragma;
              const colToResolve =
                defaultColWhenSwapped === undefined ||
                rawVectorCol?.toLowerCase() ===
                  defaultColWhenSwapped.toLowerCase()
                  ? originalTable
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
      } catch {
        // Fall through to let downstream query report TABLE_NOT_FOUND
      }
    }
  }

  if (
    (!pragmaResult?.rows || pragmaResult.rows.length === 0) &&
    resolvedTable.schema === undefined &&
    rawVectorCol.toLowerCase() !== "vector"
  ) {
    try {
      const dbList = await adapter.executeReadQuery("PRAGMA database_list");
      const dbNames = (dbList.rows ?? [])
        .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
        .filter(Boolean);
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
          let parsedCol = parseTableReference(rawColTrimmed);
          if (
            parsedCol.schema === undefined &&
            parsedCol.table.includes(".")
          ) {
            parsedCol = parseTableReference(parsedCol.table);
          }
          if (
            parsedCol.schema !== undefined &&
            parsedCol.schema.trim() !== "" &&
            parsedCol.table.trim() !== ""
          ) {
            const unquotedColFull = unquoteIdentifier(rawColTrimmed);
            const lastDotIdx = unquotedColFull.lastIndexOf(".");
            const candidatePairs: [string, string][] = [
              [parsedCol.schema, parsedCol.table],
            ];
            if (lastDotIdx > 0 && lastDotIdx < unquotedColFull.length - 1) {
              const leftPart = unquoteIdentifier(
                unquotedColFull.slice(0, lastDotIdx).trim(),
              );
              const rightPart = unquotedColFull.slice(lastDotIdx + 1).trim();
              if (leftPart !== parsedCol.schema) {
                candidatePairs.push([leftPart, rightPart]);
              }
            }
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
      }
    } catch {
      // Fall through to standard TABLE_NOT_FOUND
    }
  } else if (
    pragmaResult?.rows &&
    pragmaResult.rows.length > 0 &&
    resolvedTable.schema === undefined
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
        const dbList = await adapter.executeReadQuery("PRAGMA database_list");
        const dbNames = (dbList.rows ?? [])
          .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
          .filter(Boolean);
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

/**
 * Count vectors
 */
export function createVectorCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_count",
    description: "Count vectors in a table.",
    group: "vector",
    inputSchema: VectorCountSchema,
    outputSchema: VectorCountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Vectors"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = VectorCountSchema.parse(params);

        // Validate and quote table and optional vectorColumn (supports literal dotted tables, quoted/qualified columns, and positional schema+table)
        const {
          resolvedTable,
          vectorColumn: initialVc,
          rawVectorCol,
          pragmaRows,
        } = await resolveVectorMetadataTarget(
          adapter,
          input.table,
          input.vectorColumn,
          undefined,
        );
        const table = resolvedTable.safeTable;
        let vc = initialVc;

        const whereParts: string[] = [];
        let blobCond: string | undefined;

        if (input.dimensions !== undefined) {
          if (vc !== undefined) {
            blobCond = `${getBlobVectorValidCondition(vc)} AND length(${vc}) = ${input.dimensions * 4}`;
            whereParts.push(
              `CASE WHEN ${getJsonArrayValidCondition(vc)} THEN json_array_length(${vc}) = ${input.dimensions} AND NOT EXISTS (SELECT 1 FROM json_each(${vc}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(vc)} THEN length(${vc}) = ${input.dimensions * 4} ELSE 0 END`,
            );
          } else {
            // Verify table has a dimensions column (or fallback 'vector' column) before querying
            let dims:
              | Awaited<ReturnType<typeof validateDimensions>>
              | undefined;
            try {
              dims = await validateDimensions(
                adapter,
                resolvedTable.table,
                table,
                rawVectorCol,
              );
            } catch {
              // Fall through to SELECT 1 FROM table LIMIT 0 so missing tables report TABLE_NOT_FOUND
            }
            if (dims?.hasStandardVectorCol === true) {
              const stdVec = quoteSingleIdentifier("vector");
              vc = stdVec;
              blobCond = `${getBlobVectorValidCondition(stdVec)} AND length(${stdVec}) = ${input.dimensions * 4}`;
              whereParts.push(
                `CASE WHEN ${getJsonArrayValidCondition(stdVec)} THEN json_array_length(${stdVec}) = ${input.dimensions} AND NOT EXISTS (SELECT 1 FROM json_each(${stdVec}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(stdVec)} THEN length(${stdVec}) = ${input.dimensions * 4} ELSE 0 END`,
              );
            } else if (dims?.hasDimsColumn === true) {
              whereParts.push(`dimensions = ${input.dimensions}`);
            } else {
              // Ensure table actually exists so missing tables report TABLE_NOT_FOUND
              await adapter.executeReadQuery(`SELECT 1 FROM ${table} LIMIT 0`);
              throw new ValidationError(
                `Cannot filter by dimensions: table '${resolvedTable.table}' does not have a 'dimensions' column and 'vectorColumn' was not provided`,
              );
            }
          }
        } else if (vc !== undefined) {
          blobCond = `${getBlobVectorValidCondition(vc)} AND length(${vc}) % 4 = 0 AND length(${vc}) > 0`;
          whereParts.push(
            `CASE WHEN ${getJsonArrayValidCondition(vc)} THEN json_array_length(${vc}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${vc}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(vc)} THEN length(${vc}) % 4 = 0 AND length(${vc}) > 0 ELSE 0 END`,
          );
        }

        let userWhereSql = "";
        let normalizedConditions: typeof input.conditions;
        if (input.conditions || input.whereClause) {
          normalizedConditions = input.conditions
            ? await resolveVectorConditions(
                adapter,
                resolvedTable,
                input.conditions,
              )
            : undefined;
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            userWhereSql = whereSql;
            whereParts.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }

        let sql =
          blobCond !== undefined
            ? `SELECT COUNT(*) as count, COALESCE(SUM(CASE WHEN ${blobCond} THEN 1 ELSE 0 END), 0) as _blob_count FROM ${table}`
            : `SELECT COUNT(*) as count FROM ${table}`;

        if (whereParts.length > 0) {
          sql += ` WHERE ${whereParts.join(" AND ")}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);
        let count = Number(result.rows?.[0]?.["count"] ?? 0);
        const blobCount = Number(result.rows?.[0]?.["_blob_count"] ?? 0);

        if (
          rawVectorCol !== undefined ||
          (normalizedConditions !== undefined &&
            normalizedConditions.length > 0)
        ) {
          const colsToVerify: { rawCol: string; allowRowid?: boolean }[] = [];
          if (rawVectorCol !== undefined) {
            colsToVerify.push({ rawCol: rawVectorCol });
          }
          if (normalizedConditions !== undefined) {
            for (const cond of normalizedConditions) {
              if (!cond.isExpression) {
                colsToVerify.push({
                  rawCol: unquoteIdentifier(cond.column),
                  allowRowid: true,
                });
              }
            }
          }
          await verifyVectorColumnsExist(
            adapter,
            resolvedTable,
            colsToVerify,
            pragmaRows,
          );
        }

        if (vc !== undefined && blobCond !== undefined && blobCount > 0) {
          const blobWhereParts = [
            blobCond,
            ...(userWhereSql !== "" ? [`(${userWhereSql})`] : []),
          ];
          const blobSql = `SELECT ${vc} as _vec FROM ${table} WHERE ${blobWhereParts.join(" AND ")}`;
          const blobRows = await adapter.executeReadQuery(blobSql, queryParams);
          for (const row of blobRows.rows ?? []) {
            try {
              const parsed = parseVector(row["_vec"]);
              if (
                input.dimensions !== undefined &&
                parsed.length !== input.dimensions
              ) {
                count--;
              }
            } catch {
              count--;
            }
          }
        }

        return {
          success: true,
          count,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Vector statistics
 */
export function createVectorStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_stats",
    description: "Get statistics about vectors in a table.",
    group: "vector",
    inputSchema: VectorStatsSchema,
    outputSchema: VectorStatsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorStatsSchema.parse(params);
        const queryParams: unknown[] = [];

        // Validate and quote identifiers (supports literal dotted tables, quoted/qualified columns, and positional schema+table)
        const {
          resolvedTable,
          vectorColumn: resolvedVecCol,
          rawVectorCol: resolvedRawCol,
          pragmaRows,
        } = await resolveVectorMetadataTarget(
          adapter,
          input.table,
          input.vectorColumn,
          "vector",
        );
        const table = resolvedTable.safeTable;
        const vectorColumn =
          resolvedVecCol ?? quoteSingleIdentifier(input.vectorColumn);
        const rawVectorCol = resolvedRawCol ?? unquoteIdentifier(vectorColumn);

        // Get expected dimensions first
        let expectedDims: number | undefined;
        try {
          const dims = await validateDimensions(
            adapter,
            resolvedTable.table,
            table,
            rawVectorCol,
          );
          if (dims.expectedDims !== undefined && !dims.inferred) {
            expectedDims = dims.expectedDims;
          }
        } catch {
          // Ignore validation errors, fall back to inferring dimensions
        }

        const condition =
          expectedDims !== undefined
            ? `CASE WHEN ${getJsonArrayValidCondition(vectorColumn)} THEN json_array_length(${vectorColumn}) = ${expectedDims} AND NOT EXISTS (SELECT 1 FROM json_each(${vectorColumn}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(vectorColumn)} THEN length(${vectorColumn}) = ${expectedDims * 4} ELSE 0 END`
            : `CASE WHEN ${getJsonArrayValidCondition(vectorColumn)} THEN json_array_length(${vectorColumn}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${vectorColumn}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(vectorColumn)} THEN length(${vectorColumn}) % 4 = 0 AND length(${vectorColumn}) > 0 ELSE 0 END`;

        const whereParts: string[] = [condition];
        let normalizedConditions: typeof input.conditions;
        if (input.conditions || input.whereClause) {
          normalizedConditions = input.conditions
            ? await resolveVectorConditions(
                adapter,
                resolvedTable,
                input.conditions,
              )
            : undefined;
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereParts.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }

        // Fetch sample of vectors (allowing headroom in case binary BLOBs contain non-finite floats)
        const fetchLimit = Math.min(Math.max(input.sampleSize * 2, 50), 100000);
        const sql = `SELECT ${getVectorSelectExpression(vectorColumn)} as _vec FROM ${table} WHERE ${whereParts.join(" AND ")} LIMIT ${fetchLimit}`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        let validCount = 0;
        let minMag = Infinity;
        let maxMag = -Infinity;
        let avgMag = 0;
        let inferredDims: number | null = null;
        let uniformDims = true;

        const rows = result.rows ?? [];

        const colsToVerify: { rawCol: string; allowRowid?: boolean }[] = [
          { rawCol: rawVectorCol },
        ];
        if (normalizedConditions !== undefined) {
          for (const cond of normalizedConditions) {
            if (!cond.isExpression) {
              colsToVerify.push({
                rawCol: unquoteIdentifier(cond.column),
                allowRowid: true,
              });
            }
          }
        }
        await verifyVectorColumnsExist(
          adapter,
          resolvedTable,
          colsToVerify,
          pragmaRows,
        );

        for (let i = 0; i < rows.length && validCount < input.sampleSize; i++) {
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          const row = rows[i];
          if (!row) continue;
          try {
            const rawVector = row["_vec"];
            const v = parseVector(rawVector);

            if (expectedDims !== undefined && v.length !== expectedDims) {
              continue; // Skip vectors that don't match the expected schema dimension
            }

            if (inferredDims === null) {
              inferredDims = v.length;
            } else if (inferredDims !== v.length) {
              uniformDims = false;
            }

            const mag = vectorMagnitude(v);
            if (Number.isFinite(mag)) {
              validCount++;
              avgMag += (mag - avgMag) / validCount;
              if (mag < minMag) minMag = mag;
              if (mag > maxMag) maxMag = mag;
            }
          } catch {
            // Ignore malformed vectors in stats
          }
        }

        if (validCount === 0) {
          return {
            success: true,
            sampleSize: 0,
            ...(expectedDims !== undefined ? { dimensions: expectedDims } : {}),
            message: "No valid vectors found with finite magnitudes",
          };
        }

        return {
          success: true,
          sampleSize: validCount,
          dimensions: expectedDims ?? (uniformDims ? inferredDims : undefined),
          magnitudeStats: {
            min: minMag,
            max: maxMag,
            avg: Math.min(maxMag, Math.max(minMag, avgMag)),
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get vector dimensions
 */
export function createVectorDimensionsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_vector_dimensions",
    description: "Get the dimensions of vectors in a table.",
    group: "vector",
    inputSchema: VectorDimensionsSchema,
    outputSchema: VectorDimensionsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Dimensions"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorDimensionsSchema.parse(params);

        // Validate table and column exist before returning inferred dimensions (supports literal dotted tables, quoted/qualified columns, and positional schema+table)
        const {
          resolvedTable,
          rawVectorCol: resolvedRawCol,
          pragmaRows,
        } = await resolveVectorMetadataTarget(
          adapter,
          input.table,
          input.vectorColumn,
          "vector",
        );
        const rawVectorCol = resolvedRawCol ?? unquoteIdentifier(input.vectorColumn);

        if (!pragmaRows || pragmaRows.length === 0) {
          throw new ResourceNotFoundError(
            `Table '${input.table}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: input.table },
          );
        }

        const colExists = pragmaRows.some(
          (r: unknown) =>
            typeof r === "object" &&
            r !== null &&
            "name" in r &&
            typeof r.name === "string" &&
            r.name.toLowerCase() === rawVectorCol.toLowerCase(),
        );
        if (!colExists) {
          throw new ResourceNotFoundError(
            `Column '${rawVectorCol}' not found in table '${resolvedTable.table}'`,
            "COLUMN_NOT_FOUND",
            { resourceType: "column", resourceName: rawVectorCol },
          );
        }

        const { expectedDims, uniform } = await validateDimensions(
          adapter,
          resolvedTable.table,
          resolvedTable.safeTable,
          rawVectorCol,
        );

        if (expectedDims === undefined) {
          if (uniform === false) {
            return {
              success: true,
              dimensions: null,
              message: "Vectors found but they have mixed dimensions",
            };
          }
          return {
            success: true,
            dimensions: null,
            message: "No vectors found and no default dimensions specified in schema",
          };
        }

        return {
          success: true,
          dimensions: expectedDims,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Normalize a vector
 */
export function createVectorNormalizeTool(): ToolDefinition {
  return {
    name: "sqlite_vector_normalize",
    description: "Normalize a vector to unit length.",
    group: "vector",
    inputSchema: VectorNormalizeSchema,
    outputSchema: VectorNormalizeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Normalize Vector"),
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorNormalizeSchema.parse(params);
        //       const queryParams: unknown[] = [];

        if (input.vector.length === 0) {
          throw new ValidationError(
            "vector is required and must be a non-empty array of numbers",
          );
        }

        const normalized = normalizeVector(input.vector);

        const originalMagnitude = vectorMagnitude(input.vector);
        const result = {
          success: true,
          original: input.vector,
          normalized,
          ...(Number.isFinite(originalMagnitude) ? { originalMagnitude } : {})
        };

        return Promise.resolve(result);
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Calculate distance between two vectors
 */
export function createVectorDistanceTool(): ToolDefinition {
  return {
    name: "sqlite_vector_distance",
    description: "Calculate distance or similarity between two vectors.",
    group: "vector",
    inputSchema: VectorDistanceSchema,
    outputSchema: VectorDistanceOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Distance"),
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorDistanceSchema.parse(params);
        //       const queryParams: unknown[] = [];

        if (input.vector1.length === 0 || input.vector2.length === 0) {
          throw new ValidationError(
            "vector1 and vector2 are required and must be non-empty arrays of numbers",
          );
        }

        if (input.vector1.length !== input.vector2.length) {
          throw new ValidationError("Vector dimensions must match", "DIMENSION_MISMATCH");
        }

        let result: number;
        switch (input.metric) {
          case "euclidean":
            result = euclideanDistance(input.vector1, input.vector2);
            break;
          case "dot":
            result = dotProduct(input.vector1, input.vector2);
            break;
          case "cosine":
            result = 1 - cosineSimilarity(input.vector1, input.vector2);
            if (result < 0 || Object.is(result, -0) || result <= 1e-9) {
              result = 0;
            } else if (Math.abs(result - 2) <= 1e-9) {
              result = 2;
            } else if (Math.abs(result - 1) <= 1e-12) {
              result = 1;
            }
            break;
        }

        if (!Number.isFinite(result)) {
          throw new ValidationError(
            "Distance calculation resulted in a non-finite value (e.g. overflow)",
            "VECTOR_CALCULATION_ERROR"
          );
        }

        return Promise.resolve({
          success: true,
          metric: input.metric,
          distance: result,
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}
