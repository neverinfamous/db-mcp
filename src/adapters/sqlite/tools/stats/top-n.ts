import {
  validateColumnExists,
  validateColumnsExist,
  validateTableExists,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  extractBareColumnName,
  resolveStatWhereAliases,
  splitDottedTableColumn,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { resolveAliasesMoved } from "../../types.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsTopNOutputSchema,
  TopNSchema,
} from "../../schemas/stats.js";

/**
 * Top N values
 */
export function createTopNTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_top_n",
    description: "Get top N values from a column.",
    group: "stats",
    inputSchema: TopNSchema,
    outputSchema: StatsTopNOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Top N Values"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let aliasedParams = resolveAliasesMoved(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          valueColumn: "column",
          targetColumn: "column",
          limit: "n",
          top: "n",
          count: "n",
          max: "n",
          maxResults: "n",
          maxRows: "n",
          order: "orderDirection",
          sort: "orderDirection",
          sortOrder: "orderDirection",
          dir: "orderDirection",
          columns: "selectColumns",
          select: "selectColumns",
          returnColumns: "selectColumns",
          cols: "selectColumns",
          fields: "selectColumns",
          columnNames: "selectColumns",
          selectColumn: "selectColumns",
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split =
              splitDottedTableColumn(rec["column"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["column"]));
            if (split !== null) {
              unsplitTableCandidate = rec["column"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = TopNSchema.parse(aliasedParams);

        let tableName = input.table;
        let columnName = input.column;

        if (tableName === undefined || tableName === null) throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null) throw new ValidationError("column is required");

        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, tableName);
        } catch (tableErr: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              TopNSchema.parse({
                ...(typeof aliasedParams === "object" && aliasedParams !== null
                  ? aliasedParams
                  : {}),
                table: unsplitTableCandidate,
                column: undefined,
              });
            }
          }
          let recovered: { schema: string; table: string } | undefined;
          const specDot: unknown =
            typeof params === "object" && params !== null
              ? Reflect.get(params, "_speculativeDotSplit")
              : undefined;
          if (typeof specDot === "object" && specDot !== null) {
            const origTbl: unknown = Reflect.get(specDot, "table");
            const origCol: unknown = Reflect.get(specDot, "column");
            const origDir: unknown = Reflect.get(specDot, "orderDirection");
            if (typeof origTbl === "string" && typeof origCol === "string") {
              try {
                recovered = await validateTableExists(adapter, origTbl);
                tableName = origTbl;
                columnName = origCol;
                input.orderDirection = origDir === "asc" ? "asc" : "desc";
                input.direction = undefined;
              } catch { /* ignore */ }
            }
          }
          if (!recovered && !tableName.includes(".") && columnName.includes(".")) {
            const splitCol = splitDottedTableColumn(columnName);
            if (splitCol !== null) {
              for (const cand of [`${tableName}.${splitCol.table}`, `${splitCol.table}.${tableName}`]) {
                try {
                  recovered = await validateTableExists(adapter, cand);
                  tableName = cand;
                  columnName = splitCol.column;
                  break;
                } catch { /* ignore */ }
              }
            }
          }
          if (!recovered && tableName.includes(".")) {
            const dotIdx = tableName.indexOf(".");
            const partA = tableName.slice(0, dotIdx);
            const partB = tableName.slice(dotIdx + 1);
            try {
              recovered = await validateTableExists(adapter, `${partB}.${partA}`);
              tableName = `${partB}.${partA}`;
            } catch {
              if (!columnName.includes(".")) {
                try {
                  recovered = await validateTableExists(adapter, `${columnName}.${partA}`);
                  tableName = `${columnName}.${partA}`;
                  columnName = partB;
                } catch { /* ignore */ }
              }
            }
            if (
              !recovered &&
              typeof params === "object" &&
              params !== null &&
              Reflect.get(params, "_speculativeSchemaCombine") === true
            ) {
              let partACheck: { schema: string; table: string } | undefined;
              try {
                partACheck = await validateTableExists(adapter, partA);
              } catch {
                // ignore
              }
              if (partACheck) {
                const splitColOrig: unknown = Reflect.get(
                  params,
                  "_speculativeSplitCol",
                );
                if (typeof splitColOrig === "string") {
                  recovered = partACheck;
                  tableName = partA;
                  columnName = splitColOrig;
                } else {
                  TopNSchema.parse({
                    ...(typeof aliasedParams === "object" &&
                    aliasedParams !== null
                      ? aliasedParams
                      : {}),
                    table: partA,
                    column: partB,
                    n: columnName,
                  });
                }
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
        const rawRankColName = await validateColumnExists(
          adapter,
          tableName,
          columnName,
        );
        const isWildcardColumn = (col: string): boolean =>
          col === "*" ||
          (!/["'`\]]\s*$/.test(col) &&
            extractBareColumnName(col, tableCheck.table, tableCheck.schema) ===
              "*");

        let resolvedSelectCols: string[] = [];
        if (input.selectColumns && input.selectColumns.length > 0) {
          const colsToValidate = input.selectColumns.filter(
            (c) => !isWildcardColumn(c),
          );
          if (colsToValidate.length > 0) {
            resolvedSelectCols = await validateColumnsExist(
              adapter,
              tableName,
              colsToValidate,
            );
          }
        }

        const table = formatStatTable(tableName, tableCheck);
        const column = quoteSingleIdentifier(rawRankColName);
        const order = (input.direction ?? input.orderDirection).toUpperCase();

        let innerColumnList: string;
        let projectedCols: string[] = [];
        let hasWildcard = false;
        let hint: string | undefined;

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
                  typeof r["name"] === "string" || typeof r["name"] === "number"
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
              const tableInfo = await adapter.describeTable(tableName);
              cols = tableInfo.columns ?? [];
            } catch {
              cols = [];
            }

          }
          return cols;
        };

        if (input.selectColumns && input.selectColumns.length > 0) {
          // Explicit column selection — use resolved column names
          let resolvedIdx = 0;
          const seenCols = new Set<string>();
          const innerParts: string[] = [];
          let cachedWildcardCols: { name: string; type?: string }[] | undefined;
          for (const col of input.selectColumns) {
            if (isWildcardColumn(col)) {
              cachedWildcardCols ??= await fetchTableColumns();
              if (cachedWildcardCols.length > 0) {
                for (const wc of cachedWildcardCols) {
                  const lowerWc = wc.name.toLowerCase();
                  if (seenCols.has(lowerWc)) {
                    continue;
                  }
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
              extractBareColumnName(col, tableCheck.table, tableCheck.schema);
            const lowerCol = resolvedCol.toLowerCase();
            if (seenCols.has(lowerCol)) {
              continue;
            }
            seenCols.add(lowerCol);
            projectedCols.push(resolvedCol);
            const quotedCol = quoteSingleIdentifier(resolvedCol);
            innerParts.push(`${quotedCol} AS ${quotedCol}`);
          }
          innerColumnList = innerParts.join(", ");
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
            "embedding",
            "vector",
            "metadata"
          ];
          const excluded: string[] = [];
          const included: string[] = [];

          for (const c of cols) {
            const typeLower = (c.type ?? "").toLowerCase();
            const nameLower = c.name.toLowerCase();
            const isBlob =
              typeLower === "blob" ||
              typeLower === "clob" ||
              typeLower.includes("blob");
            const isText = [...TEXT_TYPES].some(
              (t) => typeLower === t || typeLower.startsWith(t),
            );
            const isRankCol = nameLower === rawRankColName.toLowerCase();
            const isLongContent =
              LONG_CONTENT_PATTERNS.some(
                (p) =>
                  nameLower === p ||
                  nameLower.endsWith(`_${p}`) ||
                  nameLower.startsWith(`${p}_`),
              ) || isBlob;

            if (!isRankCol && (isBlob || (isText && isLongContent))) {
              excluded.push(c.name);
            } else {
              included.push(c.name);
            }
          }

          if (included.length > 10) {
            throw new ValidationError(
              `Table '${tableName}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
              "VALIDATION_ERROR",
            );
          }

          if (excluded.length > 0) {
            if (
              included.length === 0 &&
              ["rowid", "_rowid_", "oid"].includes(rawRankColName.toLowerCase())
            ) {
              included.push(rawRankColName.toLowerCase());
            }
            if (included.length === 0) {
              throw new ValidationError(
                `All columns in table '${tableName}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
                "VALIDATION_ERROR"
              );
            }
            projectedCols = included;
            innerColumnList = included
              .map((col) => {
                const quotedCol = quoteSingleIdentifier(col);
                return `${quotedCol} AS ${quotedCol}`;
              })
              .join(", ");
            hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
          } else if (included.length > 0) {
            projectedCols = included;
            innerColumnList = included
              .map((col) => {
                const quotedCol = quoteSingleIdentifier(col);
                return `${quotedCol} AS ${quotedCol}`;
              })
              .join(", ");
          } else {
            hasWildcard = true;
            innerColumnList = "*";
          }
        }

        let innerSql = `SELECT ${innerColumnList} FROM ${table}`;
        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            tableName,
            tableCheck.table,
            input,
          );
        if (whereSql !== "") {
          innerSql += ` WHERE ${whereSql}`;
        }
        innerSql += ` ORDER BY ${column} ${order} NULLS LAST LIMIT ${input.n}`;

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

        const result = await adapter.executeReadQuery(sql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          column: rawRankColName,
          direction: input.direction ?? input.orderDirection,
          count: result.rows?.length ?? 0,
          rows: result.rows?.map(row => {
            const newRow: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(row)) {
              newRow[k] = formatCellValue(v);
            }
            return newRow;
          }),
        };
        if (hint) {
          response["hint"] = hint;
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
