/**
 * Vector Count and Stats Tool Implementations
 *
 * Table-scanning vector metadata tools (`sqlite_vector_count` and `sqlite_vector_stats`).
 */

import {
  getBlobVectorValidCondition,
  getJsonArrayValidCondition,
  getVectorSelectExpression,
  parseVector,
  vectorMagnitude,
} from "./helpers.js";
import {
  validateDimensions,
  resolveVectorConditions,
  resolveVectorDatabaseNotFound,
  verifyVectorColumnsExist,
} from "./storage.js";
import { resolveVectorMetadataTarget } from "./metadata-target.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  buildWhereClause,
  getWhereClause,
} from "../../../../utils/where-clause.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  VECTOR_COUNT_ALIASES,
  VECTOR_STATS_ALIASES,
  VectorCountSchema,
  VectorCountValidationSchema,
  VectorCountDirectValidationSchema,
  VectorCountOutputSchema,
  VectorStatsSchema,
  VectorStatsValidationSchema,
  VectorStatsDirectValidationSchema,
  VectorStatsOutputSchema,
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
} from "../../schemas/vector.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      const queryParams: unknown[] = [];
      let explicitSchema: string | undefined;
      try {
        const isCodeMode = context.isCodeMode === true;
        explicitSchema = isCodeMode
          ? extractExplicitVectorSchema(
              params,
              (p) => unwrapVectorTupleOrMapParams(p, "count", "table"),
              VECTOR_COUNT_ALIASES,
              true,
            )
          : extractDirectExplicitVectorSchema(params);
        const input = (
          isCodeMode
            ? VectorCountValidationSchema
            : VectorCountDirectValidationSchema
        ).parse(params);

        // Validate and quote table and optional vectorColumn (supports literal dotted tables, quoted/qualified columns, and positional schema+table in Code Mode)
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
          isCodeMode,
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
        return await resolveVectorDatabaseNotFound(
          adapter,
          explicitSchema,
          error,
        );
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
    handler: async (params: unknown, context: RequestContext) => {
      let explicitSchema: string | undefined;
      try {
        const isCodeMode = context.isCodeMode === true;
        explicitSchema = isCodeMode
          ? extractExplicitVectorSchema(
              params,
              (p) => unwrapVectorTupleOrMapParams(p, "stats", "table"),
              VECTOR_STATS_ALIASES,
              true,
            )
          : extractDirectExplicitVectorSchema(params);
        const input = (
          isCodeMode
            ? VectorStatsValidationSchema
            : VectorStatsDirectValidationSchema
        ).parse(params);
        const queryParams: unknown[] = [];

        // Validate and quote identifiers (supports literal dotted tables, quoted/qualified columns, and positional schema+table in Code Mode)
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
          isCodeMode,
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

        const resolvedDimensions =
          expectedDims ??
          (uniformDims && inferredDims !== null ? inferredDims : undefined);

        return {
          success: true,
          sampleSize: validCount,
          ...(resolvedDimensions !== undefined
            ? { dimensions: resolvedDimensions }
            : {}),
          magnitudeStats: {
            min: minMag,
            max: maxMag,
            avg: Math.min(maxMag, Math.max(minMag, avgMag)),
          },
        };
      } catch (error: unknown) {
        return await resolveVectorDatabaseNotFound(
          adapter,
          explicitSchema,
          error,
        );
      }
    },
  };
}
