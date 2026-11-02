import {
  formatCellValue,
  validateTableExists,
  validateColumnExists,
  validateColumnsExist,
  formatStatTable,
  buildStatWhereClause,
  extractBareColumnName,
  splitDottedTableColumn,
} from "./helpers.js";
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
        let unsplitTableCandidate: string | undefined;
        let resolvedParams = params;
        if (
          typeof params === "object" &&
          params !== null &&
          !Array.isArray(params)
        ) {
          const rec = { ...(params as Record<string, unknown>) };
          const tableCandidate =
            rec["table"] ?? rec["tableName"] ?? rec["name"] ?? rec["tbl"];
          const strataCandidate =
            rec["strataColumn"] ??
            rec["strata"] ??
            rec["stratum"] ??
            rec["stratifyBy"] ??
            rec["strataCol"] ??
            rec["groupBy"] ??
            rec["groupByColumn"] ??
            rec["groupColumn"] ??
            rec["partitionBy"] ??
            rec["partition"] ??
            rec["partitionColumn"] ??
            rec["column"] ??
            rec["col"] ??
            rec["columnName"] ??
            rec["field"] ??
            rec["targetColumn"];
          if (
            tableCandidate === undefined &&
            typeof strataCandidate === "string"
          ) {
            const split = splitDottedTableColumn(strataCandidate);
            if (split !== null) {
              unsplitTableCandidate = strataCandidate;
              rec["table"] = split.table;
              rec["strataColumn"] = split.column;
              resolvedParams = rec;
            }
          }
        }
        const input = StatsSampleSchema.parse(resolvedParams);

        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              throw new ValidationError(
                "table: Invalid input: expected string, received undefined",
                "VALIDATION_ERROR",
              );
            }
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            const parsedFailed = parseTableReference(input.table);
            let recoveredFromDot = false;
            if (
              parsedFailed.schema !== undefined &&
              parsedFailed.schema !== "" &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
            ) {
              const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                parsedFailed.schema,
              )
                ? parsedFailed.schema
                : quoteSingleIdentifier(parsedFailed.schema);
              const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedSchemaTable,
                );
                input.table = swappedSchemaTable;
                recoveredFromDot = true;
              } catch {
                // fall through
              }
            }
            if (!recoveredFromDot) {
              const split = splitDottedTableColumn(input.table);
              if (split !== null) {
                if (
                  input.strataColumn === undefined &&
                  input.method === "stratified"
                ) {
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      split.table,
                    );
                    input.table = split.table;
                    input.strataColumn = split.column;
                    recoveredFromDot = true;
                  } catch {
                    // fall through
                  }
                }
                if (
                  !recoveredFromDot &&
                  input.strataColumn !== undefined &&
                  input.strataColumn.trim() !== ""
                ) {
                  const cleanStrataSchema = unquoteIdentifier(
                    input.strataColumn.trim(),
                  );
                  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanStrataSchema)) {
                    const schemaTableCandidate = `${cleanStrataSchema}.${split.table}`;
                    try {
                      tableCheck = await validateTableExists(
                        adapter,
                        schemaTableCandidate,
                      );
                      input.table = schemaTableCandidate;
                      input.strataColumn = split.column;
                      recoveredFromDot = true;
                    } catch {
                      // fall through
                    }
                  }
                }
                if (!recoveredFromDot && split.table.includes(".")) {
                  const innerSplit = splitDottedTableColumn(split.table);
                  const cleanTrailingSchema = unquoteIdentifier(
                    split.column.trim(),
                  );
                  if (
                    innerSplit !== null &&
                    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTrailingSchema)
                  ) {
                    const schemaTableCandidate = `${cleanTrailingSchema}.${innerSplit.table}`;
                    try {
                      tableCheck = await validateTableExists(
                        adapter,
                        schemaTableCandidate,
                      );
                      input.table = schemaTableCandidate;
                      input.strataColumn ??= innerSplit.column;
                      recoveredFromDot = true;
                    } catch {
                      // fall through
                    }
                  }
                }
              }
            }
            if (!recoveredFromDot) {
              throw err;
            }
            tableCheck ??= await validateTableExists(adapter, input.table);
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.strataColumn !== undefined &&
            input.strataColumn.trim() !== ""
          ) {
            const rawStrata = input.strataColumn;
            if (input.method !== "stratified") {
              const candidateTable = `${cleanSchemaCandidate}.${rawStrata.trim()}`;
              try {
                tableCheck = await validateTableExists(adapter, candidateTable);
                input.table = candidateTable;
                input.strataColumn = undefined;
              } catch {
                const swappedTable = `${unquoteIdentifier(rawStrata.trim())}.${input.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(adapter, swappedTable);
                  input.table = swappedTable;
                  input.strataColumn = undefined;
                } catch {
                  throw err;
                }
              }
            } else {
              const splitStrata = splitDottedTableColumn(rawStrata);
              if (splitStrata !== null) {
                const candidateTable = `${cleanSchemaCandidate}.${splitStrata.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    candidateTable,
                  );
                  input.table = candidateTable;
                  input.strataColumn = splitStrata.column;
                } catch {
                  throw err;
                }
              } else {
                throw err;
              }
            }
          } else {
            throw err;
          }
        }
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

        const isWildcardColumn = (col: string): boolean =>
          col === "*" ||
          (!/["'`\]]\s*$/.test(col) &&
            extractBareColumnName(col, tableCheck.table, tableCheck.schema) ===
              "*");

        const fetchTableColumns = async (): Promise<
          { name: string; type?: string }[]
        > => {
          const pragmaQuery = tableCheck.schema
            ? "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)"
            : "SELECT name, type, hidden FROM pragma_table_xinfo(?)";
          const pragmaParams: unknown[] = tableCheck.schema
            ? [tableCheck.table, tableCheck.schema]
            : [tableCheck.table];
          let cols: { name: string; type?: string }[];
          try {
            const pragmaRes = await adapter.executeReadQuery(
              pragmaQuery,
              pragmaParams,
            );
            cols = (pragmaRes.rows ?? [])
              .filter((r) => Number(r["hidden"] ?? 0) !== 1)
              .map((r) => ({
                name:
                  typeof r["name"] === "string"
                    ? r["name"]
                    : typeof r["name"] === "number"
                      ? String(r["name"])
                      : "",
                type: typeof r["type"] === "string" ? r["type"] : "",
              }))
              .filter((c) => c.name !== "");
          } catch {
            cols = [];
          }
          if (cols.length === 0) {
            try {
              const tableInfo = await adapter.describeTable(input.table);
              cols = tableInfo.columns ?? [];
            } catch {
              cols = [];
            }
          }
          return cols;
        };

        // Build column list
        let columnList = "*";
        let projectedCols: string[] = [];
        let hasWildcard = false;
        let hint: string | undefined;
        if (input.selectColumns && input.selectColumns.length > 0) {
          const trimmedCols = input.selectColumns.map((c) => c.trim());
          const colsToValidate = trimmedCols.filter(
            (c) => !isWildcardColumn(c),
          );
          let resolvedSelectCols: string[] = [];
          if (colsToValidate.length > 0) {
            resolvedSelectCols = await validateColumnsExist(
              adapter,
              input.table,
              colsToValidate,
            );
          }
          let resolvedIdx = 0;
          const seenCols = new Set<string>();
          const innerParts: string[] = [];
          let cachedWildcardCols: { name: string; type?: string }[] | undefined;
          for (const trimmed of trimmedCols) {
            if (isWildcardColumn(trimmed)) {
              cachedWildcardCols ??= await fetchTableColumns();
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
          // Auto-limit: exclude TEXT/BLOB columns likely to hold long content
          const cols = await fetchTableColumns();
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
            const isStrataCol = nameLower === resolvedStrataCol?.toLowerCase();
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
            if (
              included.length === 0 &&
              resolvedStrataCol !== undefined &&
              ["rowid", "_rowid_", "oid"].includes(
                resolvedStrataCol.toLowerCase(),
              )
            ) {
              included.push(resolvedStrataCol.toLowerCase());
            }
            if (included.length === 0) {
              throw new ValidationError(
                `All columns in table '${input.table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
                "VALIDATION_ERROR",
              );
            }
            projectedCols = included;
            columnList = included
              .map((col) => {
                const quotedCol = quoteSingleIdentifier(col);
                return `${quotedCol} AS ${quotedCol}`;
              })
              .join(", ");
            hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
          } else if (included.length > 0) {
            projectedCols = included;
            columnList = included
              .map((col) => {
                const quotedCol = quoteSingleIdentifier(col);
                return `${quotedCol} AS ${quotedCol}`;
              })
              .join(", ");
          } else {
            hasWildcard = true;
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
          table: input.table,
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
