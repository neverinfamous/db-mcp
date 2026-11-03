import {
  validateColumnExists,
  validateTableExists,
  extractBareColumnName,
  formatStatTable,
  buildStatWhereClause,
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
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsCountOutputSchema,
  StatsCountSchema,
} from "../../schemas/stats.js";

/**
 * Count rows
 */
export function createCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_count",
    description: "Count rows, optionally distinct values in a column.",
    group: "stats",
    inputSchema: StatsCountSchema,
    outputSchema: StatsCountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Rows"),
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
        });
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split =
              splitDottedTableColumn(rec["column"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["column"]));
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = StatsCountSchema.parse(aliasedParams);

        let effectiveTable = input.table;
        let normalizedInputCol = input.column;
        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, effectiveTable);
        } catch (tableErr: unknown) {
          let recovered: { schema: string; table: string } | undefined;
          if (
            normalizedInputCol !== undefined &&
            normalizedInputCol !== "*" &&
            normalizedInputCol !== "1" &&
            !effectiveTable.includes(".")
          ) {
            const initialCol = normalizedInputCol;
            for (const candidate of [
              `${effectiveTable}.${initialCol}`,
              `${initialCol}.${effectiveTable}`,
            ]) {
              try {
                recovered = await validateTableExists(adapter, candidate);
                effectiveTable = candidate;
                normalizedInputCol = undefined;
                break;
              } catch {
                // try next candidate
              }
            }
            if (!recovered && initialCol.includes(".")) {
              const splitCol =
                splitDottedTableColumn(initialCol) ??
                splitDottedTableColumn(unquoteIdentifier(initialCol));
              if (splitCol !== null) {
                for (const candidate of [
                  `${effectiveTable}.${splitCol.table}`,
                  `${splitCol.table}.${effectiveTable}`,
                ]) {
                  try {
                    const candTbl = await validateTableExists(
                      adapter,
                      candidate,
                    );
                    if (splitCol.column !== "*" && splitCol.column !== "1") {
                      await validateColumnExists(
                        adapter,
                        candidate,
                        splitCol.column,
                      );
                    }
                    recovered = candTbl;
                    effectiveTable = candidate;
                    normalizedInputCol = splitCol.column;
                    break;
                  } catch {
                    // ignore
                  }
                }
              }
            }
          } else if (effectiveTable.includes(".")) {
            const splitTbl =
              splitDottedTableColumn(effectiveTable) ??
              splitDottedTableColumn(unquoteIdentifier(effectiveTable));
            const dotIdx = effectiveTable.indexOf(".");
            const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
            const partB =
              splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
            const swapped = `${partB}.${partA}`;
            try {
              recovered = await validateTableExists(adapter, swapped);
              effectiveTable = swapped;
            } catch {
              if (
                normalizedInputCol !== undefined &&
                !normalizedInputCol.includes(".")
              ) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${normalizedInputCol}.${partA}`,
                  );
                  effectiveTable = `${normalizedInputCol}.${partA}`;
                  normalizedInputCol = partB;
                } catch {
                  // ignore
                }
              }
            }
            if (
              !recovered &&
              typeof params === "object" &&
              params !== null &&
              Reflect.get(params, "_speculativeSchemaCombine") === true
            ) {
              let partAExists = false;
              try {
                await validateTableExists(adapter, partA);
                partAExists = true;
              } catch {
                // ignore
              }
              if (partAExists) {
                StatsCountSchema.parse({
                  ...(typeof aliasedParams === "object" &&
                  aliasedParams !== null
                    ? aliasedParams
                    : {}),
                  table: partA,
                  column: partB,
                  distinct: normalizedInputCol,
                });
              }
            }
            if (!recovered && normalizedInputCol === undefined) {
              let split =
                splitDottedTableColumn(effectiveTable) ??
                splitDottedTableColumn(unquoteIdentifier(effectiveTable));
              if (split !== null) {
                let candTbl: { schema: string; table: string } | undefined;
                try {
                  candTbl = await validateTableExists(adapter, split.table);
                } catch {
                  const innerSplit = splitDottedTableColumn(
                    unquoteIdentifier(split.column),
                  );
                  if (innerSplit !== null) {
                    const combinedTable = `${split.table}.${innerSplit.table}`;
                    try {
                      candTbl = await validateTableExists(
                        adapter,
                        combinedTable,
                      );
                      split = {
                        table: combinedTable,
                        column: innerSplit.column,
                      };
                    } catch {
                      // ignore
                    }
                  }
                }
                if (candTbl !== undefined) {
                  try {
                    if (split.column !== "*" && split.column !== "1") {
                      await validateColumnExists(
                        adapter,
                        split.table,
                        split.column,
                      );
                    }
                    recovered = candTbl;
                    effectiveTable = split.table;
                    normalizedInputCol = split.column;
                  } catch {
                    // ignore
                  }
                }
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
        if (
          normalizedInputCol &&
          normalizedInputCol !== "*" &&
          normalizedInputCol !== "1" &&
          !/["'`\]]\s*$/.test(normalizedInputCol) &&
          extractBareColumnName(
            normalizedInputCol,
            tableCheck.table,
            tableCheck.schema,
          ) === "*"
        ) {
          normalizedInputCol = "*";
        }
        let resolvedCol: string | undefined;
        if (
          normalizedInputCol &&
          normalizedInputCol !== "*" &&
          normalizedInputCol !== "1"
        ) {
          resolvedCol = await validateColumnExists(
            adapter,
            effectiveTable,
            normalizedInputCol,
          );
        }

        const table = formatStatTable(effectiveTable, tableCheck);

        if (
          input.distinct &&
          (normalizedInputCol === undefined ||
            normalizedInputCol === null ||
            normalizedInputCol === "*" ||
            normalizedInputCol === "1")
        ) {
          throw new ValidationError(
            "Distinct count requires a specific column name to be specified (cannot use *)",
            "VALIDATION_ERROR",
            {
              suggestion:
                "Provide a specific column name when distinct is true",
            },
          );
        }

        let countExpr: string;
        if (resolvedCol !== undefined) {
          const colIdentifier = quoteSingleIdentifier(resolvedCol);
          countExpr = input.distinct
            ? `COUNT(DISTINCT ${colIdentifier})`
            : `COUNT(${colIdentifier})`;
        } else if (normalizedInputCol === "1") {
          countExpr = "COUNT(1)";
        } else {
          countExpr = "COUNT(*)";
        }

        let sql = `SELECT ${countExpr} as count FROM ${table}`;
        const { whereSql: whereClauseSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
            tableCheck.table,
            input,
          );
        if (whereClauseSql !== "") {
          sql += ` WHERE ${whereClauseSql}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          count: Number(result.rows?.[0]?.["count"] ?? 0),
          distinct: input.distinct,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
