import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { formatCellValue } from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  StatsSampleOutputSchema,
  StatsSampleSchema,
} from "../../schemas/stats.js";
import { rowNumber } from "../../../../utils/row-accessors.js";
import { validateTableExists, validateColumnExists } from "../column-validation.js";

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
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          size: "sampleSize",
          samplingMethod: "method",
          strata: "strataColumn",
          stratum: "strataColumn",
          ratio: "fraction",
          percent: "percentage",
        });
        const input = StatsSampleSchema.parse(aliasedParams);

        const tableCheck = await validateTableExists(adapter, input.table);
        const table = tableCheck.schema !== "" && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        if (input.method === "stratified") {
          if (input.strataColumn === undefined || input.strataColumn === "") {
            throw new ValidationError(
              "strataColumn is required when method is 'stratified'",
              "VALIDATION_ERROR"
            );
          }
          await validateColumnExists(adapter, input.table, input.strataColumn);
        }

        // Build column list
        let columnList = "*";
        let hint: string | undefined;
        if (input.selectColumns && input.selectColumns.length > 0) {
          columnList = input.selectColumns
            .map((c) => (c === "*" ? "*" : quoteIdentifier(c)))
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
              [tableCheck.table]
            );
            cols = (pragmaRows.rows ?? []).map((r) => {
              const nameVal = r["name"];
              const typeVal = r["type"];
              return {
                name: typeof nameVal === "string" ? nameVal : typeof nameVal === "number" ? String(nameVal) : "",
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
            "embedding",
            "vector"
          ];
          const excluded: string[] = [];
          const included: string[] = [];

          for (const c of cols) {
            const typeLower = (c.type ?? "").toLowerCase();
            const nameLower = c.name.toLowerCase();
            const isText = [...TEXT_TYPES].some(
              (t) => typeLower === t || typeLower.startsWith(t),
            );
            const isLongContent = LONG_CONTENT_PATTERNS.some(
              (p) =>
                nameLower === p ||
                nameLower.endsWith(`_${p}`) ||
                nameLower.startsWith(`${p}_`),
            );

            if (isText && isLongContent) {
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
                "VALIDATION_ERROR"
              );
            }
            columnList = included
              .map((col) => quoteIdentifier(col))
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
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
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
          requestedSize = Math.max(1, Math.round(totalRows * (input.percentage / 100)));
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
          if (input.fraction !== undefined) emptyResponse["fraction"] = input.fraction;
          if (input.percentage !== undefined) emptyResponse["percentage"] = input.percentage;
          if (input.strataColumn !== undefined) emptyResponse["strataColumn"] = input.strataColumn;
          if (input.seed !== undefined) emptyResponse["seed"] = input.seed;
          if (hint !== undefined) emptyResponse["hint"] = hint;
          return emptyResponse;
        }

        let sql: string;
        const sampleQueryParams: unknown[] = [...countQueryParams];
        const method = input.method;

        if (method === "systematic") {
          const k = Math.max(1, Math.floor(totalRows / Math.max(1, effectiveSize)));
          const s = input.seed !== undefined ? Math.abs(Math.floor(input.seed)) % k : 0;
          sql = `SELECT ${columnList} FROM (SELECT *, row_number() over () as __rn FROM ${table}${whereSqlStr}) WHERE (__rn - 1 - ${s}) % ${k} = 0 LIMIT ${effectiveSize}`;
        } else if (method === "bernoulli") {
          const p = input.fraction ?? (input.percentage !== undefined ? input.percentage / 100 : effectiveSize / Math.max(1, totalRows));
          const threshold = Math.floor(Math.min(1, Math.max(0, p)) * 1000000);
          const randExpr = input.seed !== undefined
            ? `((row_number() over () * 2654435761 + ${Math.floor(input.seed)}) % 1000000)`
            : `(abs(random()) % 1000000)`;
          sql = `SELECT ${columnList} FROM ${table}${whereSqlStr !== "" ? whereSqlStr + " AND" : " WHERE"} ${randExpr} < ${threshold} LIMIT ${MAX_SAMPLE_SIZE}`;
        } else if (method === "stratified") {
          const strataCol = quoteSingleIdentifier(unquoteIdentifier(input.strataColumn ?? ""));
          const distinctResult = await adapter.executeReadQuery(
            `SELECT COUNT(DISTINCT ${strataCol}) as num_strata FROM ${table}${whereSqlStr}`,
            [...countQueryParams]
          );
          const numStrata = Math.max(1, rowNumber(distinctResult.rows?.[0], "num_strata", 1));
          const perStratum = Math.max(1, Math.ceil(effectiveSize / numStrata));
          const orderExpr = input.seed !== undefined
            ? `((row_number() over () * 2654435761 + ${Math.floor(input.seed)}) % 4294967296)`
            : `RANDOM()`;
          sql = `SELECT ${columnList} FROM (
            SELECT *, row_number() over (PARTITION BY ${strataCol} ORDER BY ${orderExpr}) as __rn
            FROM ${table}${whereSqlStr}
          ) WHERE __rn <= ${perStratum} LIMIT ${effectiveSize}`;
        } else {
          // random / reservoir
          if (input.seed !== undefined) {
            const seedInt = Math.floor(input.seed);
            sql = `SELECT ${columnList} FROM ${table}${whereSqlStr} ORDER BY ((row_number() over () * 2654435761 + ${seedInt}) % 4294967296) LIMIT ${effectiveSize}`;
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
          rows: result.rows?.map((row) => {
            const formattedRow: Record<string, unknown> = {};
            for (const key in row) {
              if (key === "__rn") continue;
              formattedRow[key] = formatCellValue(row[key]);
            }
            return formattedRow;
          }) ?? [],
        };
        if (input.fraction !== undefined) response["fraction"] = input.fraction;
        if (input.percentage !== undefined) response["percentage"] = input.percentage;
        if (input.strataColumn !== undefined) response["strataColumn"] = input.strataColumn;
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
