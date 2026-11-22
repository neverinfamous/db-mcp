import {
  formatCellValue,
  validateColumnsExist,
  formatStatTable,
  buildStatWhereClause,
  extractBareColumnName,
} from "./helpers.js";
import {
  isWildcardColumn,
  fetchTableColumns,
  resolveSampleInputAndTarget,
  filterLongContentColumns,
} from "./sample-helpers.js";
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
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  StatsSampleOutputSchema,
  StatsSampleSchema,
} from "../../schemas/stats.js";
import { rowNumber } from "../../../../utils/row-accessors.js";

/** Hard cap for sample size to prevent excessive memory usage */
const MAX_SAMPLE_SIZE = 50;

/**
 * Random sample
 */
export function createSampleTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_sample",
    description:
      "Get a random sample of rows for exploratory analysis. Uses ORDER BY RANDOM() which is O(N) — may be slow on very large tables (>1M rows).",
    group: "stats",
    inputSchema: StatsSampleSchema,
    outputSchema: StatsSampleOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Random Sample"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const resolvedSample = await resolveSampleInputAndTarget(
          adapter,
          params,
          isCodeMode,
        );
        const { input, tableCheck, resolvedStrataCol } = resolvedSample;
        let { outputTableName } = resolvedSample;
        const table = formatStatTable(input.table, tableCheck);

        // Build column list
        let columnList = "*";
        let projectedCols: string[] = [];
        let hasWildcard = false;
        let hint: string | undefined;
        let resolvedSelectCols: string[] = [];
        if (input.selectColumns && input.selectColumns.length > 0) {
          const trimmedCols = input.selectColumns.map((c) => c.trim());
          const colsToValidate = trimmedCols.filter(
            (c) => !isWildcardColumn(c, tableCheck),
          );
          if (colsToValidate.length > 0) {
            try {
              resolvedSelectCols = await validateColumnsExist(
                adapter,
                input.table,
                colsToValidate,
                isCodeMode,
              );
            } catch (selectErr: unknown) {
              if (
                isCodeMode &&
                colsToValidate.length === 1 &&
                tableCheck.schema !== "" &&
                unquoteIdentifier(colsToValidate[0] ?? "").toLowerCase() ===
                  tableCheck.schema.toLowerCase()
              ) {
                input.table = `${tableCheck.schema}.${tableCheck.table}`;
                outputTableName = input.table;
                Reflect.deleteProperty(input, "selectColumns");
              } else {
                throw selectErr;
              }
            }
          }
        }
        if (input.selectColumns && input.selectColumns.length > 0) {
          const trimmedCols = input.selectColumns.map((c) => c.trim());
          let resolvedIdx = 0;
          const seenCols = new Set<string>();
          const innerParts: string[] = [];
          let cachedWildcardCols: { name: string; type?: string }[] | undefined;
          for (const trimmed of trimmedCols) {
            if (isWildcardColumn(trimmed, tableCheck)) {
              cachedWildcardCols ??= await fetchTableColumns(
                adapter,
                input.table,
                tableCheck,
              );
              if (cachedWildcardCols.length > 0) {
                for (const wc of cachedWildcardCols) {
                  const lowerWc = wc.name.toLowerCase();
                  if (seenCols.has(lowerWc)) continue;
                  seenCols.add(lowerWc);
                  projectedCols.push(wc.name);
                  const quotedWc = quoteSingleIdentifier(wc.name);
                  innerParts.push(`${quotedWc} AS ${quotedWc}`);
                }
              } else if (!hasWildcard) {
                hasWildcard = true;
                innerParts.push("*");
              }
              continue;
            }
            const resolvedCol =
              resolvedSelectCols[resolvedIdx++] ??
              extractBareColumnName(
                trimmed,
                tableCheck.table,
                tableCheck.schema,
              );
            const lowerCol = resolvedCol.toLowerCase();
            if (seenCols.has(lowerCol)) continue;
            seenCols.add(lowerCol);
            projectedCols.push(resolvedCol);
            const quotedCol = quoteSingleIdentifier(resolvedCol);
            innerParts.push(`${quotedCol} AS ${quotedCol}`);
          }
          columnList = innerParts.join(", ");
        } else {
          const cols = await fetchTableColumns(
            adapter,
            input.table,
            tableCheck,
          );
          const filtered = filterLongContentColumns(
            cols,
            outputTableName,
            resolvedStrataCol,
          );
          columnList = filtered.columnList;
          projectedCols = filtered.projectedCols;
          hasWildcard = filtered.hasWildcard;
          hint = filtered.hint;
        }

        // Get total row count for context
        const countQueryParams: unknown[] = [];
        let countSql = `SELECT COUNT(*) as total FROM ${table}`;
        let whereSqlStr = "";
        if (input.conditions || input.whereClause) {
          const { whereSql, whereParams } = await buildStatWhereClause(
            adapter,
            input.table,
            tableCheck.table,
            input,
            isCodeMode,
          );
          if (whereSql !== "") {
            whereSqlStr = ` WHERE ${whereSql}`;
            countSql += whereSqlStr;
            countQueryParams.push(...whereParams);
          }
        }
        const countResult = await adapter.executeReadQuery(
          countSql,
          countQueryParams,
        );
        const totalRows = rowNumber(countResult.rows?.[0], "total", 0);

        let requestedSize: number;
        if (input.fraction !== undefined) {
          requestedSize = Math.max(1, Math.round(totalRows * input.fraction));
        } else if (input.percentage !== undefined) {
          requestedSize = Math.max(
            1,
            Math.round(totalRows * (input.percentage / 100)),
          );
        } else {
          requestedSize = input.sampleSize ?? 20;
        }

        const effectiveSize = Math.min(requestedSize, MAX_SAMPLE_SIZE);

        if (requestedSize > MAX_SAMPLE_SIZE) {
          const capHint = `Requested sample size ${requestedSize} was capped at maximum allowed limit of ${MAX_SAMPLE_SIZE}.`;
          hint = hint !== undefined ? `${hint} ${capHint}` : capHint;
        }

        if (totalRows === 0) {
          const emptyResponse: Record<string, unknown> = {
            success: true,
            table: outputTableName,
            method: input.method,
            sampleSize: 0,
            totalRows: 0,
            rows: [],
          };
          if (input.fraction !== undefined)
            emptyResponse["fraction"] = input.fraction;
          if (input.percentage !== undefined)
            emptyResponse["percentage"] = input.percentage;
          if (input.strataColumn !== undefined)
            emptyResponse["strataColumn"] =
              resolvedStrataCol ?? input.strataColumn;
          if (input.seed !== undefined) emptyResponse["seed"] = input.seed;
          if (hint !== undefined) emptyResponse["hint"] = hint;
          return emptyResponse;
        }

        let innerSql: string;
        const sampleQueryParams: unknown[] = [...countQueryParams];
        const method = input.method;

        let seedMult = 1103515245;
        let seedAdd = 12345;
        if (input.seed !== undefined) {
          const rawSeed = BigInt(Math.trunc(input.seed));
          const seedNorm = Number(
            ((rawSeed % 2147483647n) + 2147483647n) % 2147483647n,
          );
          seedMult =
            1103515245 + Number((BigInt(seedNorm) * 654435747n) % 1000000007n);
          seedAdd = Number(
            (BigInt(seedNorm) * 123456789n + 987654321n) % 2147483647n,
          );
        }

        const usedColsLower = new Set(
          projectedCols
            .map((c) => c.toLowerCase())
            .concat(
              resolvedStrataCol !== undefined
                ? [resolvedStrataCol.toLowerCase()]
                : [],
            ),
        );
        const pickSafeAlias = (base: string): string => {
          let candidate = base;
          let suffix = 2;
          while (usedColsLower.has(candidate.toLowerCase())) {
            candidate = `${base}${suffix++}`;
          }
          usedColsLower.add(candidate.toLowerCase());
          return candidate;
        };
        const rnAlias = pickSafeAlias("_mcp_rn_");
        const rnBaseAlias = pickSafeAlias("_mcp_rn_base_");
        const strataAlias = pickSafeAlias("_mcp_strata_");

        if (method === "systematic") {
          const k = Math.max(
            1,
            Math.floor(totalRows / Math.max(1, effectiveSize)),
          );
          const kBig = BigInt(k);
          const s =
            input.seed !== undefined
              ? Number(((BigInt(Math.trunc(input.seed)) % kBig) + kBig) % kBig)
              : 0;
          innerSql = `SELECT * FROM (SELECT ${columnList}, row_number() over () as ${rnAlias} FROM ${table}${whereSqlStr}) WHERE (${rnAlias} - 1 - ${s}) % ${k} = 0 LIMIT ${effectiveSize}`;
        } else if (method === "bernoulli") {
          const p =
            input.fraction ??
            (input.percentage !== undefined
              ? input.percentage / 100
              : effectiveSize / Math.max(1, totalRows));
          const threshold = Math.floor(Math.min(1, Math.max(0, p)) * 1000000);
          if (input.seed !== undefined) {
            innerSql = `SELECT * FROM (SELECT ${columnList}, row_number() over () as ${rnAlias} FROM ${table}${whereSqlStr}) WHERE (((${rnAlias} * ${seedMult} + ${seedAdd}) % 2147483647) % 1000000) < ${threshold} LIMIT ${MAX_SAMPLE_SIZE}`;
          } else {
            innerSql = `SELECT * FROM (SELECT ${columnList} FROM ${table}${whereSqlStr}) WHERE (abs(random()) % 1000000) < ${threshold} LIMIT ${MAX_SAMPLE_SIZE}`;
          }
        } else if (method === "stratified") {
          const strataCol = quoteSingleIdentifier(
            resolvedStrataCol ?? input.strataColumn ?? "",
          );
          const distinctResult = await adapter.executeReadQuery(
            `SELECT COUNT(*) as num_strata FROM (SELECT DISTINCT ${strataCol} FROM ${table}${whereSqlStr})`,
            [...countQueryParams],
          );
          const numStrata = Math.max(
            1,
            rowNumber(distinctResult.rows?.[0], "num_strata", 1),
          );
          const perStratum = Math.max(1, Math.ceil(effectiveSize / numStrata));
          if (input.seed !== undefined) {
            const orderExpr = `((${rnBaseAlias} * ${seedMult} + ${seedAdd}) % 2147483647)`;
            innerSql = `SELECT * FROM (
              SELECT *, row_number() over (PARTITION BY ${strataAlias} ORDER BY ${orderExpr}) as ${rnAlias}
              FROM (
                SELECT ${columnList}, ${strataCol} as ${strataAlias}, row_number() over () as ${rnBaseAlias}
                FROM ${table}${whereSqlStr}
              )
            ) WHERE ${rnAlias} <= ${perStratum} ORDER BY ${rnAlias}, ${strataAlias} LIMIT ${effectiveSize}`;
          } else {
            innerSql = `SELECT * FROM (
              SELECT ${columnList}, row_number() over (PARTITION BY ${strataCol} ORDER BY RANDOM()) as ${rnAlias}
              FROM ${table}${whereSqlStr}
            ) WHERE ${rnAlias} <= ${perStratum} ORDER BY ${rnAlias} LIMIT ${effectiveSize}`;
          }
        } else {
          // random / reservoir
          if (input.seed !== undefined) {
            innerSql = `SELECT * FROM (SELECT ${columnList}, row_number() over () as ${rnAlias} FROM ${table}${whereSqlStr}) ORDER BY ((${rnAlias} * ${seedMult} + ${seedAdd}) % 2147483647) LIMIT ${effectiveSize}`;
          } else {
            innerSql = `SELECT ${columnList} FROM ${table}${whereSqlStr} ORDER BY RANDOM() LIMIT ${effectiveSize}`;
          }
        }

        const uniqueProjectedCols = [...new Set(projectedCols)];
        const sql =
          !hasWildcard && uniqueProjectedCols.length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((col) => {
                  const qc = quoteSingleIdentifier(col);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .join(", ")} FROM (${innerSql})`
            : innerSql;

        const result = await adapter.executeReadQuery(sql, sampleQueryParams);

        const response: Record<string, unknown> = {
          success: true,
          table: outputTableName,
          method,
          sampleSize: result.rows?.length ?? 0,
          totalRows,
          rows:
            result.rows?.map((row) => {
              const formattedRow: Record<string, unknown> = {};
              for (const key in row) {
                if (
                  key === rnAlias ||
                  key === rnBaseAlias ||
                  key === strataAlias
                ) {
                  continue;
                }
                formattedRow[key] = formatCellValue(row[key]);
              }
              return formattedRow;
            }) ?? [],
        };
        if (input.fraction !== undefined) response["fraction"] = input.fraction;
        if (input.percentage !== undefined)
          response["percentage"] = input.percentage;
        if (input.strataColumn !== undefined)
          response["strataColumn"] = resolvedStrataCol ?? input.strataColumn;
        if (input.seed !== undefined) response["seed"] = input.seed;
        if (hint !== undefined) {
          response["hint"] = hint;
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
