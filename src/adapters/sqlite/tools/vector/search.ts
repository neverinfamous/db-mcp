import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  cosineSimilarity,
  euclideanDistance,
  dotProduct,
  parseVector,
  getVectorSelectExpression,
} from "./helpers.js";
import {
  validateDimensions,
  resolveVectorTableTarget,
  resolveVectorColumn,
  resolveVectorConditions,
  tryResolveSwappedAttachedStoreTarget,
  verifyVectorColumnsExist,
} from "./storage.js";
/**
 * Vector Search Tool Implementations
 *
 * Similarity search and vector retrieval by ID.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  VectorSearchOutputSchema,
  VectorGetOutputSchema,
} from "../../schemas/vector.js";
import { VectorSearchSchema, VectorGetSchema } from "../../schemas/vector.js";

/**
 * Return a copy of `row` without the internal vector alias column and the
 * user-facing vector column (matched case-insensitively, first match only).
 */
function omitVectorColumns(
  row: Record<string, unknown>,
  vectorAlias: string,
  vectorColumn: string,
): Record<string, unknown> {
  const expectedVectorCol = unquoteIdentifier(vectorColumn).toLowerCase();
  const vectorKey = Object.keys(row).find(
    (k) => k !== vectorAlias && k.toLowerCase() === expectedVectorCol,
  );
  return Object.fromEntries(
    Object.entries(row).filter(([k]) => k !== vectorAlias && k !== vectorKey),
  );
}

/**
 * Vector similarity search
 */
export function createVectorSearchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_search",
    description:
      "Find similar vectors using cosine, euclidean, or dot product similarity.",
    group: "vector",
    inputSchema: VectorSearchSchema,
    outputSchema: VectorSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Search"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = VectorSearchSchema.parse(params);

        if (input.queryVector.length === 0) {
          throw new ValidationError(
            "queryVector is required and must be a non-empty array of numbers",
          );
        }

        // Validate and quote identifiers (supports literal dotted tables and quoted/qualified columns)
        let resolvedTable = await resolveVectorTableTarget(adapter, input.table);
        let table = resolvedTable.safeTable;
        let vectorColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.vectorColumn,
        );
        let rawVectorCol = unquoteIdentifier(vectorColumn);

        // Validate dimensions against table schema
        let expectedDims: number | undefined;
        let tableExists = false;
        let vecColExists = true;
        try {
          let dims = await validateDimensions(
            adapter,
            input.table,
            table,
            rawVectorCol,
          );
          if (!dims.tableExists || !dims.vecColExists) {
            const swapped = await tryResolveSwappedAttachedStoreTarget(
              adapter,
              resolvedTable,
              "id",
              rawVectorCol,
              true,
              false,
            );
            if (swapped) {
              resolvedTable = swapped.resolvedTable;
              table = resolvedTable.safeTable;
              vectorColumn = swapped.vectorColumn;
              rawVectorCol = swapped.rawVectorCol;
              dims = await validateDimensions(
                adapter,
                table,
                table,
                rawVectorCol,
              );
            }
          }
          expectedDims = dims.expectedDims;
          tableExists = dims.tableExists ?? false;
          vecColExists = dims.vecColExists ?? true;
        } catch {
          // Table lacks dimensions column — skip validation
        }

        if (tableExists && !vecColExists) {
          throw new ResourceNotFoundError(
            `Column '${rawVectorCol}' not found in table '${resolvedTable.table}'`,
            "COLUMN_NOT_FOUND",
            { resourceType: "column", resourceName: rawVectorCol },
          );
        }

        if (
          expectedDims !== undefined &&
          input.queryVector.length !== expectedDims
        ) {
          throw new ValidationError(
            `Dimension mismatch: queryVector has ${input.queryVector.length} dimensions but table expects ${expectedDims}`,
            "DIMENSION_MISMATCH"
          );
        }

        if (input.metric === "cosine") {
          let isZero = true;
          for (const val of input.queryVector) {
            if (val !== 0) {
              isZero = false;
              break;
            }
          }
          if (isZero) {
            throw new ValidationError(
              "Cannot perform cosine search with a zero query vector",
              "ZERO_VECTOR"
            );
          }
        }

        // Build select clause
        // Determine if vector column should be included in final results
        // Exclude by default to prevent massive payload bloat, unless explicitly requested

        const hasWildcardReturnCol =
          input.returnColumns?.some((c) => {
            const trimmed = unquoteIdentifier(c).trim();
            return trimmed === "*" || trimmed.endsWith(".*");
          }) ?? false;
        const effectiveReturnColumns =
          input.returnColumns &&
          input.returnColumns.length > 0 &&
          !hasWildcardReturnCol
            ? input.returnColumns
            : undefined;

        let selectCols = "*";
        let resolvedReturnCols: string[] | undefined;
        let explicitVectorInWildcard = false;
        if (effectiveReturnColumns) {
          resolvedReturnCols = [];
          const quotedCols: string[] = [];
          for (const c of effectiveReturnColumns) {
            const quoted = await resolveVectorColumn(
              adapter,
              resolvedTable,
              c,
            );
            const bare = unquoteIdentifier(quoted);
            resolvedReturnCols.push(bare);
            if (/^(rowid|_rowid_|oid)$/i.test(bare)) {
              quotedCols.push(`${quoted} AS ${quoted}`);
            } else {
              quotedCols.push(quoted);
            }
          }
          if (tableExists) {
            await verifyVectorColumnsExist(
              adapter,
              resolvedTable,
              resolvedReturnCols.map((rawCol) => ({
                rawCol,
                allowRowid: true,
              })),
            );
          }
          selectCols = quotedCols.join(", ");
        } else if (hasWildcardReturnCol && input.returnColumns) {
          const extraRowidCols: string[] = [];
          const nonWildcardCols: string[] = [];
          for (const c of input.returnColumns) {
            const trimmed = unquoteIdentifier(c).trim();
            if (trimmed === "*" || trimmed.endsWith(".*")) continue;
            const quoted = await resolveVectorColumn(
              adapter,
              resolvedTable,
              c,
            );
            const bare = unquoteIdentifier(quoted);
            nonWildcardCols.push(bare);
            if (bare.toLowerCase() === rawVectorCol.toLowerCase()) {
              explicitVectorInWildcard = true;
            }
            if (/^(rowid|_rowid_|oid)$/i.test(bare)) {
              extraRowidCols.push(`${quoted} AS ${quoted}`);
            }
          }
          if (tableExists && nonWildcardCols.length > 0) {
            await verifyVectorColumnsExist(
              adapter,
              resolvedTable,
              nonWildcardCols.map((rawCol) => ({
                rawCol,
                allowRowid: true,
              })),
            );
          }
          if (extraRowidCols.length > 0) {
            selectCols = `*, ${extraRowidCols.join(", ")}`;
          }
        }

        const vectorAlias = `__mcp_vec_${Math.random().toString(36).slice(2)}`;
        // Always fetch vector column for similarity calculation, but may remove from results
        let sql = `SELECT ${selectCols}, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table}`;
        let whereClausePart = "";
        if (input.conditions || input.whereClause) {
          const normalizedConditions = input.conditions
            ? await resolveVectorConditions(
                adapter,
                resolvedTable,
                input.conditions,
              )
            : undefined;
          if (
            tableExists &&
            normalizedConditions &&
            normalizedConditions.length > 0
          ) {
            const condColsToVerify: { rawCol: string; allowRowid?: boolean }[] =
              [];
            for (const cond of normalizedConditions) {
              if (!cond.isExpression) {
                condColsToVerify.push({
                  rawCol: unquoteIdentifier(cond.column),
                  allowRowid: true,
                });
              }
            }
            if (condColsToVerify.length > 0) {
              await verifyVectorColumnsExist(
                adapter,
                resolvedTable,
                condColsToVerify,
              );
            }
          }
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereClausePart = ` WHERE ${whereSql}`;
            sql += whereClausePart;
            queryParams.push(...whereParams);
          }
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        // Calculate similarities in JavaScript
        const queryVector = input.queryVector;
        let skipped = 0;
        const scored: (Record<string, unknown> & { _similarity: number; _distance?: number })[] =
          [];
        const scoredRowIndices = new WeakMap<Record<string, unknown>, number>();
        const scoredRawMetrics = new WeakMap<
          Record<string, unknown>,
          { similarity: number; distance: number }
        >();
        const rows = result.rows ?? [];

        // Validate metric and select scoring function before the loop
        let scoreFn: (v1: number[], v2: number[]) => { similarity: number; distance: number };
        switch (input.metric) {
          case "euclidean":
            scoreFn = (v1, v2) => {
              const dist = euclideanDistance(v1, v2);
              return { similarity: 1 / (1 + dist), distance: dist };
            };
            break;
          case "dot":
            scoreFn = (v1, v2) => {
              const sim = dotProduct(v1, v2);
              return { similarity: sim, distance: -sim };
            };
            break;
          case "cosine":
            scoreFn = (v1, v2) => {
              const sim = cosineSimilarity(v1, v2);
              const dist = Math.max(0, 1 - sim);
              return { similarity: sim, distance: dist };
            };
            break;
          default:
            throw new ValidationError(
              `Invalid metric '${String(input.metric)}'. Valid values: cosine, euclidean, dot`,
              "VALIDATION_ERROR"
            );
        }

        const round4 = (n: number): number => {
          const r = Math.round(n * 10000) / 10000;
          if (!Number.isFinite(r)) {
            return n;
          }
          return Object.is(r, -0) ? 0 : r;
        };

        for (let i = 0; i < rows.length; i++) {
          // Yield event loop every 500 rows to prevent blocking
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }

          const row = rows[i];
          if (!row) continue;
          try {
            const rawVector = row[vectorAlias];
            const storedVector = parseVector(rawVector);
            const { similarity, distance } = scoreFn(queryVector, storedVector);
            if (!Number.isFinite(similarity) || !Number.isFinite(distance)) {
              throw new Error("Score is not finite");
            }

            const roundedSimilarity = round4(similarity);
            const roundedDistance = round4(distance);

            if (input.minSimilarity !== undefined && roundedSimilarity < input.minSimilarity) {
              continue;
            }
            if (input.maxDistance !== undefined && roundedDistance > input.maxDistance) {
              continue;
            }

            const scoredItem = {
              ...row,
              _similarity: roundedSimilarity,
              _distance: roundedDistance,
            };
            scoredRowIndices.set(scoredItem, i);
            scoredRawMetrics.set(scoredItem, { similarity, distance });
            scored.push(scoredItem);
          } catch {
            skipped++;
          }
        }

        // Sort by similarity (descending), with distance (ascending) as tie-breaker, and limit
        // Note: For euclidean, similarity = 1 / (1 + distance), so descending similarity orders by lowest distance first.
        scored.sort((a, b) => {
          const roundedDiff =
            b._similarity - a._similarity ||
            (a._distance ?? 0) - (b._distance ?? 0);
          if (roundedDiff !== 0) {
            return roundedDiff;
          }
          const rawA = scoredRawMetrics.get(a);
          const rawB = scoredRawMetrics.get(b);
          if (rawA && rawB) {
            return (
              rawB.similarity - rawA.similarity ||
              rawA.distance - rawB.distance
            );
          }
          return 0;
        });
        const limited = scored.slice(0, input.limit);

        // Apply returnColumns and includeVector filtering
        const expectedVectorCol = rawVectorCol.toLowerCase();
        const unsafeIntColSet = new Set<string>();
        for (const row of limited) {
          for (const [k, v] of Object.entries(row)) {
            if (
              k !== vectorAlias &&
              k !== "_similarity" &&
              k !== "_distance" &&
              k.toLowerCase() !== expectedVectorCol &&
              typeof v === "number" &&
              Number.isInteger(v) &&
              !Number.isSafeInteger(v)
            ) {
              unsafeIntColSet.add(k);
            }
          }
        }
        if (unsafeIntColSet.size > 0) {
          try {
            const unsafeIntCols = Array.from(unsafeIntColSet);
            const selectTextCols = unsafeIntCols
              .map(
                (col, idx) =>
                  `CAST(${quoteSingleIdentifier(col)} AS TEXT) AS __mcp_u_${String(idx)}`,
              )
              .join(", ");
            const textRes = await adapter.executeReadQuery(
              `SELECT ${selectTextCols} FROM ${table}${whereClausePart}`,
              queryParams,
            );
            const textRows = textRes.rows ?? [];
            for (const row of limited) {
              const rowIdx = scoredRowIndices.get(row);
              const textRow = rowIdx !== undefined ? textRows[rowIdx] : undefined;
              if (textRow) {
                for (let idx = 0; idx < unsafeIntCols.length; idx++) {
                  const colName = unsafeIntCols[idx];
                  const textVal = textRow[`__mcp_u_${String(idx)}`];
                  if (
                    colName !== undefined &&
                    typeof row[colName] === "number" &&
                    !Number.isSafeInteger(row[colName]) &&
                    typeof textVal === "string"
                  ) {
                    row[colName] = textVal;
                  }
                }
              }
            }
          } catch {
            // Fall back to row values as-is
          }
        }

        const results = limited.map((row) => {
          const rowData = row;

          if (resolvedReturnCols) {
            // Build filtered result with only requested columns
            const filtered: Record<string, unknown> = {};
            for (const expectedCol of resolvedReturnCols) {
              const colKey = Object.keys(rowData).find(
                (k) => k.toLowerCase() === expectedCol.toLowerCase(),
              );
              if (colKey) {
                // If this is the vector column, return the parsed array instead of the raw string
                if (
                  expectedCol.toLowerCase() === expectedVectorCol &&
                  rowData[vectorAlias] !== undefined
                ) {
                  filtered[colKey] = parseVector(rowData[vectorAlias]);
                } else {
                  filtered[colKey] = rowData[colKey];
                }
              }
            }
            if (input.includeVector) {
              const vecKey = Object.keys(rowData).find(
                (k) => k.toLowerCase() === expectedVectorCol,
              );
              const targetKey = vecKey ?? rawVectorCol;
              if (
                filtered[targetKey] === undefined &&
                rowData[vectorAlias] !== undefined
              ) {
                filtered[targetKey] = parseVector(rowData[vectorAlias]);
              }
            }
            filtered["_similarity"] = row._similarity;
            if (row._distance !== undefined) {
              filtered["_distance"] = row._distance;
            }
            return filtered;
          }

          if (input.includeVector || explicitVectorInWildcard) {
            const res = Object.fromEntries(
              Object.entries(rowData).filter(([k]) => k !== vectorAlias),
            );
            const vecKey = Object.keys(res).find(
              (k) => k.toLowerCase() === expectedVectorCol,
            );
            if (vecKey && rowData[vectorAlias] !== undefined) {
              res[vecKey] = parseVector(rowData[vectorAlias]);
            }
            return res;
          }

          // No returnColumns specified and includeVector is false: include all except vector column
          return omitVectorColumns(rowData, vectorAlias, rawVectorCol);
        });

        const response: Record<string, unknown> = {
          success: true,
          metric: input.metric,
          count: results.length,
          rows: results,
        };

        if (skipped > 0) {
          response["skipped"] = skipped;
          response["warning"] =
            `${skipped} vector(s) skipped due to dimension mismatch or parse errors`;
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get a vector by ID
 */
export function createVectorGetTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_get",
    description: "Retrieve a vector by its ID.",
    group: "vector",
    inputSchema: VectorGetSchema,
    outputSchema: VectorGetOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Get Vector"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorGetSchema.parse(params);

        if (typeof input.id === "number" && !Number.isFinite(input.id)) {
          throw new ValidationError(
            "id must be a finite number",
            "VALIDATION_ERROR",
          );
        }

        // Validate and quote identifiers (supports literal dotted tables and quoted/qualified columns)
        let resolvedTable = await resolveVectorTableTarget(adapter, input.table);
        let table = resolvedTable.safeTable;
        let idColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.idColumn,
        );
        let vectorColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.vectorColumn,
        );
        let rawIdCol = unquoteIdentifier(idColumn);
        let rawVectorCol = unquoteIdentifier(vectorColumn);

        if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
          throw new ValidationError(
            "idColumn and vectorColumn cannot refer to the same column",
            "INVALID_IDENTIFIER",
          );
        }

        const vectorAlias = `__mcp_vec_${Math.random().toString(36).slice(2)}`;
        let sql = `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = ? LIMIT 1`;

        const checkColumnsExist = async (): Promise<void> => {
          const schemaPrefix = resolvedTable.schema
            ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
            : "";
          const pragma = await adapter.executeReadQuery(
            `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
          );
          if (
            pragma.rows &&
            pragma.rows.length > 0 &&
            pragma.rows[0]?.["name"] !== undefined
          ) {
            const cols = pragma.rows.map((r) => String(r["name"]));
            const vecExists = cols.some(
              (c) => c.toLowerCase() === rawVectorCol.toLowerCase(),
            );
            if (!vecExists) {
              const availableCols = cols.join(", ");
              throw new ValidationError(
                `Column '${rawVectorCol}' not found or contains NULL. Available columns: ${availableCols}`,
              );
            }
            const idInCols = cols.some(
              (c) => c.toLowerCase() === rawIdCol.toLowerCase(),
            );
            if (!idInCols) {
              if (["rowid", "_rowid_", "oid"].includes(rawIdCol.toLowerCase())) {
                try {
                  await adapter.executeReadQuery(
                    `SELECT rowid FROM ${table} LIMIT 0`,
                  );
                } catch {
                  throw new ResourceNotFoundError(
                    `Column '${rawIdCol}' not found in table '${resolvedTable.table}'`,
                    "COLUMN_NOT_FOUND",
                    { resourceType: "column", resourceName: rawIdCol },
                  );
                }
              } else {
                throw new ResourceNotFoundError(
                  `Column '${rawIdCol}' not found in table '${resolvedTable.table}'`,
                  "COLUMN_NOT_FOUND",
                  { resourceType: "column", resourceName: rawIdCol },
                );
              }
            }
          }
        };

        let matchedByCastInt = false;
        let lookupId: string | number = input.id;
        let matchedParam: string | number = lookupId;
        const runGetLookup = async (): Promise<
          Awaited<ReturnType<typeof adapter.executeReadQuery>>
        > => {
          matchedByCastInt = false;
          matchedParam = lookupId;
          let res = await adapter.executeReadQuery(sql, [lookupId]);
          if (
            (!res.rows || res.rows.length === 0) &&
            typeof lookupId === "number"
          ) {
            matchedParam = String(lookupId);
            res = await adapter.executeReadQuery(sql, [matchedParam]);
            if (
              (!res.rows || res.rows.length === 0) &&
              Number.isInteger(lookupId)
            ) {
              matchedParam = `${String(lookupId)}.0`;
              res = await adapter.executeReadQuery(sql, [matchedParam]);
            }
          } else if (
            (!res.rows || res.rows.length === 0) &&
            typeof lookupId === "string"
          ) {
            const trimmedId = lookupId.trim();
            if (
              trimmedId !== "" &&
              !/^0[xbo]/i.test(trimmedId) &&
              Number.isFinite(Number(trimmedId))
            ) {
              const isIntegerLiteral = /^[+-]?\d+$/.test(trimmedId);
              const numId = Number(trimmedId);
              if (!isIntegerLiteral || Number.isSafeInteger(numId)) {
                matchedParam = numId;
                res = await adapter.executeReadQuery(sql, [numId]);
                const canonicalStr = String(numId);
                if (
                  (!res.rows || res.rows.length === 0) &&
                  canonicalStr !== lookupId
                ) {
                  matchedParam = canonicalStr;
                  res = await adapter.executeReadQuery(sql, [canonicalStr]);
                }
                if (
                  (!res.rows || res.rows.length === 0) &&
                  Number.isInteger(numId)
                ) {
                  const floatStr = `${canonicalStr}.0`;
                  if (floatStr !== lookupId) {
                    matchedParam = floatStr;
                    res = await adapter.executeReadQuery(sql, [floatStr]);
                  }
                }
              } else {
                try {
                  const bigVal = BigInt(trimmedId);
                  if (
                    bigVal >= -9223372036854775808n &&
                    bigVal <= 9223372036854775807n
                  ) {
                    const canonicalInt = bigVal.toString();
                    if (canonicalInt !== lookupId) {
                      matchedParam = canonicalInt;
                      res = await adapter.executeReadQuery(sql, [
                        canonicalInt,
                      ]);
                    }
                    if (!res.rows || res.rows.length === 0) {
                      const castSql = `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = CAST(? AS INTEGER) LIMIT 1`;
                      matchedParam = canonicalInt;
                      matchedByCastInt = true;
                      res = await adapter.executeReadQuery(castSql, [
                        matchedParam,
                      ]);
                    }
                  }
                } catch {
                  // Not a valid BigInt
                }
              }
            }
          }
          return res;
        };

        const tryApplySwappedTarget = async (): Promise<boolean> => {
          const swapped = await tryResolveSwappedAttachedStoreTarget(
            adapter,
            resolvedTable,
            rawIdCol,
            rawVectorCol,
          );
          if (!swapped) return false;
          resolvedTable = swapped.resolvedTable;
          table = resolvedTable.safeTable;
          idColumn = swapped.idColumn;
          vectorColumn = swapped.vectorColumn;
          rawIdCol = swapped.rawIdCol;
          rawVectorCol = swapped.rawVectorCol;
          if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
            throw new ValidationError(
              "idColumn and vectorColumn cannot refer to the same column",
              "INVALID_IDENTIFIER",
            );
          }
          sql = `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = ? LIMIT 1`;
          return true;
        };

        const tryApplyCustomGetColumns = async (): Promise<boolean> => {
          const canRemapDefaultId =
            rawIdCol.toLowerCase() === "id" &&
            rawVectorCol.toLowerCase() !== "vector";
          const canRemapStringId = typeof lookupId === "string";
          if (!canRemapDefaultId && !canRemapStringId) {
            return false;
          }
          try {
            const schemaPrefix = resolvedTable.schema
              ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
              : "";
            const pragma = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
            );
            if (
              !pragma.rows ||
              pragma.rows.length === 0 ||
              pragma.rows[0]?.["name"] === undefined
            ) {
              return false;
            }
            const cols = pragma.rows.map((r) => String(r["name"]));
            const hasCol = (name: string): boolean =>
              cols.some((c) => c.toLowerCase() === name.toLowerCase());
            const findCol = (name: string): string =>
              cols.find((c) => c.toLowerCase() === name.toLowerCase()) ?? name;

            if (
              canRemapDefaultId &&
              !hasCol(rawIdCol) &&
              hasCol(rawVectorCol) &&
              hasCol("vector")
            ) {
              rawIdCol = findCol(rawVectorCol);
              rawVectorCol = findCol("vector");
              idColumn = quoteSingleIdentifier(rawIdCol);
              vectorColumn = quoteSingleIdentifier(rawVectorCol);
              sql = `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = ? LIMIT 1`;
              return true;
            }

            if (typeof lookupId === "string") {
              if (
                hasCol(rawIdCol) &&
                !hasCol(rawVectorCol) &&
                hasCol(lookupId) &&
                lookupId.toLowerCase() !== rawIdCol.toLowerCase()
              ) {
                const nextId = rawVectorCol;
                rawVectorCol = findCol(lookupId);
                vectorColumn = quoteSingleIdentifier(rawVectorCol);
                lookupId = nextId;
                sql = `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = ? LIMIT 1`;
                return true;
              }
              if (
                !hasCol(rawIdCol) &&
                hasCol(rawVectorCol) &&
                hasCol(lookupId) &&
                lookupId.toLowerCase() !== rawVectorCol.toLowerCase()
              ) {
                const nextId = rawIdCol;
                rawIdCol = findCol(lookupId);
                idColumn = quoteSingleIdentifier(rawIdCol);
                lookupId = nextId;
                sql = `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = ? LIMIT 1`;
                return true;
              }
            }
          } catch {
            // Ignore pragma errors
          }
          return false;
        };

        let result: Awaited<ReturnType<typeof adapter.executeReadQuery>>;
        try {
          result = await runGetLookup();
          const firstRow = result.rows?.[0];
          const missingExpectedCols =
            firstRow === undefined ||
            !Object.keys(firstRow).some(
              (k) =>
                k !== vectorAlias &&
                k.toLowerCase() === rawVectorCol.toLowerCase(),
            ) ||
            !Object.keys(firstRow).some(
              (k) =>
                k !== vectorAlias && k.toLowerCase() === rawIdCol.toLowerCase(),
            );
          if (missingExpectedCols) {
            if (
              resolvedTable.schema === undefined &&
              (await tryApplySwappedTarget())
            ) {
              result = await runGetLookup();
            } else if (await tryApplyCustomGetColumns()) {
              result = await runGetLookup();
            }
          }
        } catch (error: unknown) {
          const recovered =
            (await tryApplySwappedTarget()) ||
            (await tryApplyCustomGetColumns());
          if (recovered) {
            try {
              result = await runGetLookup();
            } catch (retryError: unknown) {
              try {
                await checkColumnsExist();
              } catch (innerError: unknown) {
                if (
                  innerError instanceof ValidationError ||
                  (innerError instanceof ResourceNotFoundError &&
                    innerError.code === "COLUMN_NOT_FOUND")
                ) {
                  throw innerError;
                }
              }
              throw retryError;
            }
          } else {
            // If vector column doesn't exist, check table schema to produce ValidationError with available columns
            try {
              await checkColumnsExist();
            } catch (innerError: unknown) {
              if (
                innerError instanceof ValidationError ||
                (innerError instanceof ResourceNotFoundError &&
                  innerError.code === "COLUMN_NOT_FOUND")
              ) {
                throw innerError;
              }
            }
            throw error;
          }
        }

        if (!result.rows || result.rows.length === 0) {
          await checkColumnsExist();
          throw new ResourceNotFoundError("Vector not found", "VECTOR_NOT_FOUND", { resourceType: "vector", resourceName: String(lookupId) });
        }

        const row = result.rows[0];
        if (!row) {
          throw new ResourceNotFoundError("Vector not found", "VECTOR_NOT_FOUND", { resourceType: "vector", resourceName: String(lookupId) });
        }

        const hasIdKey = Object.keys(row).some(
          (k) =>
            k !== vectorAlias && k.toLowerCase() === rawIdCol.toLowerCase(),
        );
        if (
          !hasIdKey &&
          (!["rowid", "_rowid_", "oid"].includes(rawIdCol.toLowerCase()) ||
            String(lookupId).toLowerCase() === rawIdCol.toLowerCase())
        ) {
          await checkColumnsExist();
        }

        const hasVectorKey = Object.keys(row).some(
          (k) =>
            k !== vectorAlias &&
            k.toLowerCase() === rawVectorCol.toLowerCase(),
        );
        const rawVector = row[vectorAlias];
        if (!hasVectorKey || rawVector === undefined || rawVector === null) {
          const availableCols = Object.keys(row).filter(k => k !== vectorAlias).join(", ");
          throw new ValidationError(
            `Column '${rawVectorCol}' not found or contains NULL. Available columns: ${availableCols}`
          );
        }
        const vectorData = parseVector(rawVector);

        let rowForMetadata: Record<string, unknown> = row;
        const unsafeIntCols = Object.entries(row)
          .filter(
            ([k, v]) =>
              k !== vectorAlias &&
              k.toLowerCase() !== rawVectorCol.toLowerCase() &&
              typeof v === "number" &&
              Number.isInteger(v) &&
              !Number.isSafeInteger(v),
          )
          .map(([k]) => k);
        if (unsafeIntCols.length > 0) {
          try {
            const selectTextCols = unsafeIntCols
              .map(
                (col, idx) =>
                  `CAST(${quoteSingleIdentifier(col)} AS TEXT) AS __mcp_u_${String(idx)}`,
              )
              .join(", ");
            const whereExpr = matchedByCastInt
              ? `${idColumn} = CAST(? AS INTEGER)`
              : `${idColumn} = ?`;
            const textRes = await adapter.executeReadQuery(
              `SELECT ${selectTextCols} FROM ${table} WHERE ${whereExpr} LIMIT 1`,
              [matchedParam],
            );
            const textRow = textRes.rows?.[0];
            if (textRow) {
              rowForMetadata = { ...row };
              for (let idx = 0; idx < unsafeIntCols.length; idx++) {
                const colName = unsafeIntCols[idx];
                const textVal = textRow[`__mcp_u_${String(idx)}`];
                if (colName !== undefined && typeof textVal === "string") {
                  rowForMetadata[colName] = textVal;
                }
              }
            }
          } catch {
            // Fall back to row as-is
          }
        }

        const metadata = omitVectorColumns(
          rowForMetadata,
          vectorAlias,
          rawVectorCol,
        );

        return {
          success: true,
          id: lookupId,
          dimensions: vectorData.length,
          vector: vectorData,
          metadata,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
