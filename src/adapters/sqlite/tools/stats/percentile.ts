import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { resolveAliasesMoved } from "../../types.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,

} from "../../../../utils/index.js";
import {
  formatHandlerError,
} from "../../../../utils/errors/index.js";
import {
  StatsPercentileOutputSchema,
  PercentileSchema,
} from "../../schemas/stats.js";

/**
 * Percentiles
 */
export function createPercentileTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_percentile",
    description:
      "Calculate percentiles (median, quartiles, etc.) for a column.",
    group: "stats",
    inputSchema: PercentileSchema,
    outputSchema: StatsPercentileOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Percentile"),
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
          percentile: "percentiles",
          p: "percentiles",
          pct: "percentiles",
          pcts: "percentiles",
          pts: "percentiles",
          q: "percentiles",
          quantiles: "percentiles",
          quantile: "percentiles",
        });
        aliasedParams = resolveAliasesMoved(
          unwrapStatsTupleOrMapParams(aliasedParams, "statsPercentile"),
          {
            tableName: "table",
            name: "table",
            tbl: "table",
            columnName: "column",
            col: "column",
            field: "column",
            valueColumn: "column",
            targetColumn: "column",
            percentile: "percentiles",
            p: "percentiles",
            pct: "percentiles",
            pcts: "percentiles",
            pts: "percentiles",
            q: "percentiles",
            quantiles: "percentiles",
            quantile: "percentiles",
          },
        );
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          for (const k of [
            "table",
            "column",
            "schema",
            "database",
            "db",
            "alias",
          ] as const) {
            const v =
              rec[k] instanceof Set ||
              Object.prototype.toString.call(rec[k]) === "[object Set]"
                ? Array.from(rec[k] as Iterable<unknown>)
                : rec[k];
            if (Array.isArray(v) && v.length === 1) rec[k] = v[0];
          }
          const isUnsetStr = (v: unknown): boolean =>
            v === undefined ||
            v === null ||
            (typeof v === "string" &&
              unquoteIdentifier(v.trim()).trim() === "");
          const schemaHint =
            rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
          const cleanSchemaHint =
            typeof schemaHint === "string" && schemaHint.trim() !== ""
              ? unquoteIdentifier(schemaHint.trim()).trim()
              : "";
          if (
            typeof rec["table"] === "string" &&
            !isUnsetStr(rec["table"]) &&
            isUnsetStr(rec["column"])
          ) {
            const rawTbl = rec["table"];
            const split =
              (cleanSchemaHint !== ""
                ? await resolveDottedTableAndColumn(
                    adapter,
                    `${cleanSchemaHint}.${unquoteIdentifier(rawTbl)}`,
                  )
                : null) ??
              (await resolveDottedTableAndColumn(adapter, rawTbl)) ??
              splitDottedTableColumn(rawTbl) ??
              splitDottedTableColumn(unquoteIdentifier(rawTbl));
            if (split !== null) {
              unsplitTableCandidate = rawTbl;
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            !isUnsetStr(rec["column"]) &&
            isUnsetStr(rec["table"])
          ) {
            const rawCol = rec["column"];
            const split =
              (cleanSchemaHint !== ""
                ? await resolveDottedTableAndColumn(
                    adapter,
                    `${cleanSchemaHint}.${unquoteIdentifier(rawCol)}`,
                  )
                : null) ??
              (await resolveDottedTableAndColumn(adapter, rawCol)) ??
              splitDottedTableColumn(rawCol) ??
              splitDottedTableColumn(unquoteIdentifier(rawCol));
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = PercentileSchema.parse(aliasedParams);

        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, input.table);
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
              PercentileSchema.parse({
                ...(typeof aliasedParams === "object" && aliasedParams !== null
                  ? aliasedParams
                  : {}),
                table: unsplitTableCandidate,
                column: undefined,
              });
            }
          }
          const fmtRef = (s: string): string =>
            s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
              ? quoteSingleIdentifier(unquoteIdentifier(s))
              : s;
          let recovered: { schema: string; table: string } | undefined;
          if (!input.table.includes(".") && input.column.includes(".")) {
            const resolvedFromSchemaAndCol = await resolveDottedTableAndColumn(
              adapter,
              `${unquoteIdentifier(input.table)}.${unquoteIdentifier(input.column)}`,
            );
            if (resolvedFromSchemaAndCol !== null) {
              try {
                recovered = await validateTableExists(
                  adapter,
                  resolvedFromSchemaAndCol.table,
                );
                input.table = resolvedFromSchemaAndCol.table;
                input.column = resolvedFromSchemaAndCol.column;
              } catch {
                // ignore
              }
            }
            if (!recovered) {
              const splitCol =
                (await resolveDottedTableAndColumn(adapter, input.column)) ??
                splitDottedTableColumn(input.column) ??
                splitDottedTableColumn(unquoteIdentifier(input.column));
              if (splitCol !== null) {
                const colTblRef = fmtRef(splitCol.table);
                for (const candidate of [
                  `${input.table}.${colTblRef}`,
                  `${colTblRef}.${input.table}`,
                ]) {
                  try {
                    recovered = await validateTableExists(adapter, candidate);
                    input.table = candidate;
                    input.column = splitCol.column;
                    break;
                  } catch {
                    // ignore
                  }
                }
              }
            }
          }
          if (!recovered && input.table.includes(".")) {
            if (!input.column.includes(".")) {
              const resolvedFromColSchemaAndTbl =
                await resolveDottedTableAndColumn(
                  adapter,
                  `${unquoteIdentifier(input.column)}.${unquoteIdentifier(input.table)}`,
                );
              if (resolvedFromColSchemaAndTbl !== null) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    resolvedFromColSchemaAndTbl.table,
                  );
                  input.table = resolvedFromColSchemaAndTbl.table;
                  input.column = resolvedFromColSchemaAndTbl.column;
                } catch {
                  // ignore
                }
              }
            }
            if (!recovered) {
              const splitTbl =
                splitDottedTableColumn(input.table) ??
                splitDottedTableColumn(unquoteIdentifier(input.table));
              const dotIdx = input.table.indexOf(".");
              const partA = splitTbl?.table ?? input.table.slice(0, dotIdx);
              const partB = splitTbl?.column ?? input.table.slice(dotIdx + 1);
              try {
                const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
                recovered = await validateTableExists(adapter, swappedTbl);
                input.table = swappedTbl;
              } catch {
                if (!input.column.includes(".")) {
                  try {
                    const schemaQualifiedTbl = `${input.column}.${fmtRef(partA)}`;
                    recovered = await validateTableExists(
                      adapter,
                      schemaQualifiedTbl,
                    );
                    input.table = schemaQualifiedTbl;
                    input.column = partB;
                  } catch {
                    // ignore
                  }
                }
                if (!recovered) {
                  const resolvedCombined = await resolveDottedTableAndColumn(
                    adapter,
                    `${input.table}.${input.column}`,
                  );
                  if (resolvedCombined !== null) {
                    try {
                      recovered = await validateTableExists(
                        adapter,
                        resolvedCombined.table,
                      );
                      input.table = resolvedCombined.table;
                      input.column = resolvedCombined.column;
                    } catch {
                      // ignore
                    }
                  }
                }
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
        const resolvedCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        await validateNumericColumn(adapter, input.table, input.column);

        const table = formatStatTable(input.table, tableCheck);
        const column = quoteSingleIdentifier(resolvedCol);

        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            input.table,
            tableCheck.table,
            input,
          );

        let countSql = `SELECT COUNT(${column}) as count FROM ${table} WHERE ${column} IS NOT NULL AND typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999`;
        if (whereSql !== "") {
          countSql += ` AND (${whereSql})`;
        }

        const countResult = await adapter.executeReadQuery(
          countSql,
          queryParams,
        );
        const count = Number(countResult.rows?.[0]?.["count"] ?? 0);

        if (count === 0) {
          return {
            success: true,
            column: resolvedCol,
            count: 0,
            percentiles: input.percentiles.map((p) => ({
              percentile: p === 0 ? 0 : p,
              value: null,
            })),
          };
        }

        const percentiles = [];
        if (input.percentiles.length > 0) {
          const selectParts = input.percentiles.map((p, i) => {
            const index = Math.ceil((p / 100) * count) - 1;
            const safeIndex = Math.max(0, Math.min(index, count - 1));

            let pSql = `SELECT ${column} FROM ${table} WHERE ${column} IS NOT NULL AND typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999`;
            if (whereSql !== "") {
              pSql += ` AND (${whereSql})`;
            }
            pSql += ` ORDER BY ${column} LIMIT 1 OFFSET ${safeIndex}`;
            return `(${pSql}) as p${i}`;
          });

          const multiQueryParams: unknown[] = [];
          input.percentiles.forEach(() => {
            multiQueryParams.push(...queryParams);
          });

          const pResult = await adapter.executeReadQuery(
            `SELECT ${selectParts.join(", ")}`,
            multiQueryParams,
          );
          const pRow = pResult.rows?.[0];

          for (let i = 0; i < input.percentiles.length; i++) {
            const p = input.percentiles[i];
            const rawVal = pRow ? pRow[`p${i}`] : null;
            let finalVal: number | null = null;
            if (rawVal !== null && rawVal !== undefined) {
              const numVal = Number(rawVal);
              if (Number.isFinite(numVal)) {
                finalVal = numVal === 0 ? 0 : numVal;
              }
            }
            percentiles.push({
              percentile: p === 0 ? 0 : p,
              value: finalVal,
            });
          }
        }

        return {
          success: true,
          column: resolvedCol,
          count: count,
          percentiles,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

