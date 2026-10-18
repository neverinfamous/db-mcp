import {
  formatCellValue,
  validateTableExists,
  validateColumnExists,
  validateColumnsExist,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = StatsSampleSchema.parse(params);

        const tableCheck = await validateTableExists(adapter, input.table);
        const table = formatStatTable(input.table, tableCheck);

        let resolvedStrataCol: string | undefined;
        if (input.method === "stratified") {
          if (input.strataColumn === undefined || input.strataColumn === "") {
            throw new ValidationError(
              "strataColumn is required when method is 'stratified'",
              "VALIDATION_ERROR",
            );
          }
          resolvedStrataCol = await validateColumnExists(
            adapter,
            input.table,
            input.strataColumn,
          );
        }

        // Build column list
        let columnList = "*";
        let hint: string | undefined;
        if (input.selectColumns && input.selectColumns.length > 0) {
          const colsToValidate = input.selectColumns
            .map((c) => c.trim())
            .filter((c) => c !== "*");
          let resolvedSelectCols: string[] = [];
          if (colsToValidate.length > 0) {
            resolvedSelectCols = await validateColumnsExist(
              adapter,
              input.table,
              colsToValidate,
            );
          }
          let resolvedIdx = 0;
          columnList = input.selectColumns
            .map((c) => {
              const trimmed = c.trim();
              if (trimmed === "*") return "*";
              return quoteSingleIdentifier(
                resolvedSelectCols[resolvedIdx++] ?? trimmed,
              );
            })
            .join(", ");
        } else {
          // Auto-limit: exclude TEXT/BLOB columns likely to hold long content
          let cols: { name: string; type?: string }[] = [];
          try {
            const tableInfo = await adapter.describeTable(input.table);
            cols = tableInfo.columns ?? [];
          } catch {
            const pragmaRows = await adapter.executeReadQuery(
              `SELECT name, type FROM pragma_table_info(?)`,
              [tableCheck.table],
            );
            cols = (pragmaRows.rows ?? []).map((r) => {
              const nameVal = r["name"];
              const typeVal = r["type"];
              return {
                name:
                  typeof nameVal === "string"
                    ? nameVal
                    : typeof nameVal === "number"
                      ? String(nameVal)
                      : "",
                type: typeof typeVal === "string" ? typeVal : "",
              };
            });
          }
          const TEXT_TYPES = new Set([
            "text",
            "blob",
            "clob",
            "varchar",
            "nvarchar",
            "char",
            "json",
            "jsonb",
          ]);
          const LONG_CONTENT_PATTERNS = [
            "description",
            "body",
            "bio",
            "content",
            "notes",
            "summary",
            "comment",
            "details",
            "html",
            "markdown",
            "text",
            "message",
            "payload",
            "raw",
            "data",
            "log",
            "blob",
            "doc",
            "json",
            "jsonb",
            "metadata",
            "embedding",
            "vector",
          ];
          const excluded: string[] = [];
          const included: string[] = [];

          for (const c of cols) {
            const typeLower = (c.type ?? "").toLowerCase();
            const nameLower = c.name.toLowerCase();
            const isStrataCol =
              nameLower === resolvedStrataCol?.toLowerCase();
            const isBlob =
              typeLower === "blob" ||
              typeLower === "clob" ||
              typeLower.includes("blob");
            const isText = [...TEXT_TYPES].some(
              (t) => typeLower === t || typeLower.startsWith(t),
            );
            const isLongContent = LONG_CONTENT_PATTERNS.some(
              (p) =>
                nameLower === p ||
                nameLower.endsWith(`_${p}`) ||
                nameLower.startsWith(`${p}_`),
            );

            if (!isStrataCol && (isBlob || (isText && isLongContent))) {
              excluded.push(c.name);
            } else {
              included.push(c.name);
            }
          }

          if (included.length > 10) {
            throw new ValidationError(
              `Table '${input.table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
              "VALIDATION_ERROR",
            );
          }

          if (excluded.length > 0) {
            if (included.length === 0) {
              throw new ValidationError(
                `All columns in table '${input.table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
                "VALIDATION_ERROR",
              );
            }
            columnList = included
              .map((col) => quoteSingleIdentifier(col))
              .join(", ");
            hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
          } else {
            columnList = "*";
          }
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
            table: input.table,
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
            emptyResponse["strataColumn"] = input.strataColumn;
          if (input.seed !== undefined) emptyResponse["seed"] = input.seed;
          if (hint !== undefined) emptyResponse["hint"] = hint;
          return emptyResponse;
        }

        let sql: string;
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
            1103515245 +
            Number((BigInt(seedNorm) * 654435747n) % 1000000007n);
          seedAdd = Number(
            (BigInt(seedNorm) * 123456789n + 987654321n) % 2147483647n,
          );
        }

        if (method === "systematic") {
          const k = Math.max(
            1,
            Math.floor(totalRows / Math.max(1, effectiveSize)),
          );
          const s =
            input.seed !== undefined
              ? ((Math.trunc(input.seed) % k) + k) % k
              : 0;
          sql = `SELECT * FROM (SELECT ${columnList}, row_number() over () as __rn FROM ${table}${whereSqlStr}) WHERE (__rn - 1 - ${s}) % ${k} = 0 LIMIT ${effectiveSize}`;
        } else if (method === "bernoulli") {
          const p =
            input.fraction ??
            (input.percentage !== undefined
              ? input.percentage / 100
              : effectiveSize / Math.max(1, totalRows));
          const threshold = Math.floor(Math.min(1, Math.max(0, p)) * 1000000);
          if (input.seed !== undefined) {
            sql = `SELECT * FROM (SELECT ${columnList}, row_number() over () as __rn FROM ${table}${whereSqlStr}) WHERE (((__rn * ${seedMult} + ${seedAdd}) % 2147483647) % 1000000) < ${threshold} LIMIT ${MAX_SAMPLE_SIZE}`;
          } else {
            sql = `SELECT * FROM (SELECT ${columnList} FROM ${table}${whereSqlStr}) WHERE (abs(random()) % 1000000) < ${threshold} LIMIT ${MAX_SAMPLE_SIZE}`;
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
            const orderExpr = `((__rn_base * ${seedMult} + ${seedAdd}) % 2147483647)`;
            sql = `SELECT * FROM (
              SELECT *, row_number() over (PARTITION BY __strata ORDER BY ${orderExpr}) as __rn
              FROM (
                SELECT ${columnList}, ${strataCol} as __strata, row_number() over () as __rn_base
                FROM ${table}${whereSqlStr}
              )
            ) WHERE __rn <= ${perStratum} ORDER BY __rn, __strata LIMIT ${effectiveSize}`;
          } else {
            sql = `SELECT * FROM (
              SELECT ${columnList}, row_number() over (PARTITION BY ${strataCol} ORDER BY RANDOM()) as __rn
              FROM ${table}${whereSqlStr}
            ) WHERE __rn <= ${perStratum} ORDER BY __rn LIMIT ${effectiveSize}`;
          }
        } else {
          // random / reservoir
          if (input.seed !== undefined) {
            sql = `SELECT * FROM (SELECT ${columnList}, row_number() over () as __rn FROM ${table}${whereSqlStr}) ORDER BY ((__rn * ${seedMult} + ${seedAdd}) % 2147483647) LIMIT ${effectiveSize}`;
          } else {
            sql = `SELECT ${columnList} FROM ${table}${whereSqlStr} ORDER BY RANDOM() LIMIT ${effectiveSize}`;
          }
        }

        const result = await adapter.executeReadQuery(sql, sampleQueryParams);

        const response: Record<string, unknown> = {
          success: true,
          table: input.table,
          method,
          sampleSize: result.rows?.length ?? 0,
          totalRows,
          rows:
            result.rows?.map((row) => {
              const formattedRow: Record<string, unknown> = {};
              for (const key in row) {
                if (
                  key === "__rn" ||
                  key === "__rn_base" ||
                  key === "__strata"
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
          response["strataColumn"] = input.strataColumn;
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
