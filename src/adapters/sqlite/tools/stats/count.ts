import {
  validateColumnExists,
  validateTableExists,
  extractBareColumnName,
  formatStatTable,
  buildStatWhereClause,
  unwrapStatsTupleOrMapParams,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";
import { resolveExplicitStatsSchemaTarget } from "./basic-count-target.js";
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
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  StatsCountOutputSchema,
  StatsCountSchema,
  StatsCountValidationSchema,
  preprocessStatsCountInput,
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
        const unwrappedRaw = unwrapStatsTupleOrMapParams(params, "statsCount");
        const isUnsetStr = (v: unknown): boolean =>
          v === undefined ||
          v === null ||
          (typeof v === "string" && v.trim() === "");
        let candidateParams: unknown = params;

        if (isRecord(unwrappedRaw)) {
          const rawTable =
            unwrappedRaw["table"] ??
            unwrappedRaw["tableName"] ??
            unwrappedRaw["tbl"] ??
            unwrappedRaw["name"] ??
            unwrappedRaw["table_name"];
          const rawCol =
            unwrappedRaw["column"] ??
            unwrappedRaw["columnName"] ??
            unwrappedRaw["col"] ??
            unwrappedRaw["field"] ??
            unwrappedRaw["valueColumn"] ??
            unwrappedRaw["targetColumn"] ??
            unwrappedRaw["column_name"] ??
            unwrappedRaw["value_column"] ??
            unwrappedRaw["target_column"];
          if (
            typeof rawCol === "string" &&
            isUnsetStr(rawTable) &&
            rawCol.includes(".")
          ) {
            const split = await resolveDottedTableAndColumn(adapter, rawCol);
            if (split !== null) {
              const pre = preprocessStatsCountInput(params);
              if (isRecord(pre)) {
                candidateParams = {
                  ...pre,
                  table: split.table,
                  column: split.column,
                };
              }
            }
          }
        }

        const input = StatsCountValidationSchema.parse(candidateParams);

        let effectiveTable = input.table;
        let normalizedInputCol = input.column;
        let tableCheck: { schema: string; table: string };
        if (input.schema !== undefined) {
          const explicitTarget = await resolveExplicitStatsSchemaTarget(
            adapter,
            input.schema,
            effectiveTable,
            normalizedInputCol,
          );
          effectiveTable = explicitTarget.effectiveTable;
          normalizedInputCol = explicitTarget.effectiveColumn;
          tableCheck = explicitTarget.tableCheck;
        } else {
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
              const resolvedSchemaDotted = await resolveDottedTableAndColumn(
                adapter,
                `${unquoteIdentifier(effectiveTable)}.${initialCol}`,
              );
              if (resolvedSchemaDotted !== null) {
                try {
                  const candTbl = await validateTableExists(
                    adapter,
                    resolvedSchemaDotted.table,
                  );
                  if (
                    resolvedSchemaDotted.column !== "*" &&
                    resolvedSchemaDotted.column !== "1"
                  ) {
                    await validateColumnExists(
                      adapter,
                      resolvedSchemaDotted.table,
                      resolvedSchemaDotted.column,
                    );
                  }
                  recovered = candTbl;
                  effectiveTable = resolvedSchemaDotted.table;
                  normalizedInputCol = resolvedSchemaDotted.column;
                } catch {
                  // ignore
                }
              }
              const splitCol =
                !recovered
                  ? (splitDottedTableColumn(initialCol) ??
                    splitDottedTableColumn(unquoteIdentifier(initialCol)))
                  : null;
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
                const resolvedSwappedDotted = await resolveDottedTableAndColumn(
                  adapter,
                  `${unquoteIdentifier(normalizedInputCol)}.${effectiveTable}`,
                );
                if (resolvedSwappedDotted !== null) {
                  try {
                    const candTbl = await validateTableExists(
                      adapter,
                      resolvedSwappedDotted.table,
                    );
                    if (
                      resolvedSwappedDotted.column !== "*" &&
                      resolvedSwappedDotted.column !== "1"
                    ) {
                      await validateColumnExists(
                        adapter,
                        resolvedSwappedDotted.table,
                        resolvedSwappedDotted.column,
                      );
                    }
                    recovered = candTbl;
                    effectiveTable = resolvedSwappedDotted.table;
                    normalizedInputCol = resolvedSwappedDotted.column;
                  } catch {
                    // ignore
                  }
                }
                if (!recovered) {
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
                const preSpec = preprocessStatsCountInput(candidateParams);
                StatsCountValidationSchema.parse({
                  ...(isRecord(preSpec) ? preSpec : {}),
                  table: partA,
                  column: partB,
                  distinct: normalizedInputCol,
                });
              }
            }
            if (!recovered && normalizedInputCol === undefined) {
              let split =
                (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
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
          try {
            resolvedCol = await validateColumnExists(
              adapter,
              effectiveTable,
              normalizedInputCol,
            );
          } catch (colErr: unknown) {
            if (
              !effectiveTable.includes(".") &&
              !normalizedInputCol.includes(".")
            ) {
              const cleanCandSchema = unquoteIdentifier(
                normalizedInputCol.trim(),
              ).trim();
              const combinedSwapped = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                effectiveTable.trim(),
              )
                ? `${cleanCandSchema}.${effectiveTable.trim()}`
                : `"${cleanCandSchema}"."${unquoteIdentifier(effectiveTable.trim()).replace(/"/g, '""')}"`;
              try {
                const swappedTbl = await validateTableExists(
                  adapter,
                  combinedSwapped,
                );
                effectiveTable = combinedSwapped;
                tableCheck = swappedTbl;
                normalizedInputCol = undefined;
              } catch {
                throw colErr;
              }
            } else {
              throw colErr;
            }
          }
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
