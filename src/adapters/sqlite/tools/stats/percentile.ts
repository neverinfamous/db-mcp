import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";
import {
  assertDynamicNumericColumn,
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";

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
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { rowNumber } from "../../../../utils/row-accessors.js";
import { unwrapSingleStatsValue } from "../../schemas/stats/basic-count-preprocess.js";
import {
  StatsPercentileOutputSchema,
  PercentileSchema,
  PercentileValidationSchema,
  preprocessPercentileInput,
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
        const unwrappedRaw = unwrapStatsTupleOrMapParams(
          params,
          "statsPercentile",
        );
        const isUnsetStr = (v: unknown): boolean =>
          v === undefined ||
          v === null ||
          (typeof v === "string" &&
            v
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim() === "");
        let unsplitTableOrColumnInput: string | undefined;
        let candidateParams: unknown = params;

        if (isRecord(unwrappedRaw)) {
          const pickFirstNonBlank = (keys: readonly string[]): unknown => {
            for (const k of keys) {
              const val = unwrapSingleStatsValue(unwrappedRaw[k]);
              if (!isUnsetStr(val)) return val;
            }
            return undefined;
          };
          const rawTable = pickFirstNonBlank([
            "table",
            "tableName",
            "tbl",
            "name",
            "table_name",
          ]);
          const rawCol = pickFirstNonBlank([
            "column",
            "columnName",
            "col",
            "field",
            "valueColumn",
            "targetColumn",
            "column_name",
            "value_column",
            "target_column",
          ]);
          const rawSchema = pickFirstNonBlank([
            "schema",
            "database",
            "db",
            "alias",
          ]);
          if (
            typeof rawTable === "string" &&
            rawCol === undefined &&
            rawTable.includes(".")
          ) {
            unsplitTableOrColumnInput = rawTable;
            const split = await resolveDottedWithOptionalSchema(
              adapter,
              rawTable,
              rawSchema,
            );
            if (split !== null) {
              const pre = preprocessPercentileInput(params);
              if (isRecord(pre)) {
                candidateParams = {
                  ...pre,
                  table: split.table,
                  column: split.column,
                };
              }
            }
          } else if (
            typeof rawCol === "string" &&
            rawTable === undefined &&
            rawCol.includes(".")
          ) {
            unsplitTableOrColumnInput = rawCol;
            const split = await resolveDottedWithOptionalSchema(
              adapter,
              rawCol,
              rawSchema,
            );
            if (split !== null) {
              const pre = preprocessPercentileInput(params);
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

        const input = PercentileValidationSchema.parse(candidateParams);

        let effectiveTable = input.table;
        let effectiveColumn = input.column;
        let tableCheck: { schema: string; table: string };
        if (input.schema !== undefined) {
          try {
            const explicitTarget = await resolveExplicitStatsSchemaTarget(
              adapter,
              input.schema,
              effectiveTable,
              effectiveColumn,
            );
            effectiveTable = explicitTarget.effectiveTable;
            if (explicitTarget.effectiveColumn !== undefined) {
              effectiveColumn = explicitTarget.effectiveColumn;
            }
            tableCheck = explicitTarget.tableCheck;
          } catch (schemaErr: unknown) {
            if (
              unsplitTableOrColumnInput !== undefined &&
              schemaErr instanceof ResourceNotFoundError &&
              schemaErr.code === "TABLE_NOT_FOUND"
            ) {
              let unsplitExists = false;
              try {
                await resolveExplicitStatsSchemaTarget(
                  adapter,
                  input.schema,
                  unsplitTableOrColumnInput,
                  "*",
                );
                unsplitExists = true;
              } catch {
                // ignore
              }
              if (unsplitExists) {
                throw new ValidationError(
                  "column: Invalid input: expected string, received undefined",
                );
              }
            }
            throw schemaErr;
          }
        } else {
          try {
            tableCheck = await validateTableExists(adapter, effectiveTable);
          } catch (tableErr: unknown) {
            if (unsplitTableOrColumnInput !== undefined) {
              let unsplitExists = false;
              try {
                await validateTableExists(adapter, unsplitTableOrColumnInput);
                unsplitExists = true;
              } catch {
                // ignore
              }
              if (unsplitExists) {
                throw new ValidationError(
                  "column: Invalid input: expected string, received undefined",
                );
              }
            }
            const fmtRef = (s: string): string =>
              s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
                ? quoteSingleIdentifier(unquoteIdentifier(s))
                : s;
            let recovered: { schema: string; table: string } | undefined;
            if (
              !effectiveTable.includes(".") &&
              effectiveColumn.includes(".")
            ) {
              const resolvedFromSchemaAndCol =
                await resolveDottedTableAndColumn(
                  adapter,
                  `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(effectiveColumn)}`,
                );
              if (resolvedFromSchemaAndCol !== null) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    resolvedFromSchemaAndCol.table,
                  );
                  effectiveTable = resolvedFromSchemaAndCol.table;
                  effectiveColumn = resolvedFromSchemaAndCol.column;
                } catch {
                  // ignore
                }
              }
              if (!recovered) {
                const splitCol =
                  (await resolveDottedTableAndColumn(
                    adapter,
                    effectiveColumn,
                  )) ??
                  splitDottedTableColumn(effectiveColumn) ??
                  splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
                if (splitCol !== null) {
                  const colTblRef = fmtRef(splitCol.table);
                  for (const candidate of [
                    `${effectiveTable}.${colTblRef}`,
                    `${colTblRef}.${effectiveTable}`,
                  ]) {
                    try {
                      recovered = await validateTableExists(adapter, candidate);
                      effectiveTable = candidate;
                      effectiveColumn = splitCol.column;
                      break;
                    } catch {
                      // ignore
                    }
                  }
                }
              }
            }
            if (!recovered && effectiveTable.includes(".")) {
              if (!effectiveColumn.includes(".")) {
                const resolvedFromColSchemaAndTbl =
                  await resolveDottedTableAndColumn(
                    adapter,
                    `${unquoteIdentifier(effectiveColumn)}.${unquoteIdentifier(effectiveTable)}`,
                  );
                if (resolvedFromColSchemaAndTbl !== null) {
                  try {
                    recovered = await validateTableExists(
                      adapter,
                      resolvedFromColSchemaAndTbl.table,
                    );
                    effectiveTable = resolvedFromColSchemaAndTbl.table;
                    effectiveColumn = resolvedFromColSchemaAndTbl.column;
                  } catch {
                    // ignore
                  }
                }
              }
              if (!recovered) {
                const splitTbl =
                  splitDottedTableColumn(effectiveTable) ??
                  splitDottedTableColumn(unquoteIdentifier(effectiveTable));
                const dotIdx = effectiveTable.indexOf(".");
                const partA =
                  splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
                const partB =
                  splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
                try {
                  const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
                  recovered = await validateTableExists(adapter, swappedTbl);
                  effectiveTable = swappedTbl;
                } catch {
                  if (!effectiveColumn.includes(".")) {
                    try {
                      const schemaQualifiedTbl = `${effectiveColumn}.${fmtRef(partA)}`;
                      recovered = await validateTableExists(
                        adapter,
                        schemaQualifiedTbl,
                      );
                      effectiveTable = schemaQualifiedTbl;
                      effectiveColumn = partB;
                    } catch {
                      // ignore
                    }
                  }
                  if (!recovered) {
                    const resolvedCombined = await resolveDottedTableAndColumn(
                      adapter,
                      `${effectiveTable}.${effectiveColumn}`,
                    );
                    if (resolvedCombined !== null) {
                      try {
                        const candidateCheck = await validateTableExists(
                          adapter,
                          resolvedCombined.table,
                        );
                        await validateColumnExists(
                          adapter,
                          resolvedCombined.table,
                          resolvedCombined.column,
                        );
                        recovered = candidateCheck;
                        effectiveTable = resolvedCombined.table;
                        effectiveColumn = resolvedCombined.column;
                      } catch {
                        // ignore
                      }
                    }
                    if (!recovered) {
                      const specSplit =
                        (await resolveDottedTableAndColumn(
                          adapter,
                          effectiveTable,
                        )) ?? splitDottedTableColumn(effectiveTable);
                      if (specSplit !== null) {
                        let specTableExists = false;
                        try {
                          await validateTableExists(adapter, specSplit.table);
                          specTableExists = true;
                        } catch {
                          // ignore
                        }
                        if (specTableExists) {
                          await validateColumnExists(
                            adapter,
                            specSplit.table,
                            specSplit.column,
                          );
                          await validateNumericColumn(
                            adapter,
                            specSplit.table,
                            specSplit.column,
                          );
                          throw new ValidationError(
                            `percentiles: Invalid input '${effectiveColumn}' (expected percentile number/array between 0 and 100 or a valid WHERE clause)`,
                          );
                        }
                      }
                    }
                  }
                }
              }
            }
            if (!recovered) throw tableErr;
            tableCheck = recovered;
          }
        }
        const resolvedCol = await validateColumnExists(
          adapter,
          effectiveTable,
          effectiveColumn,
        );
        await validateNumericColumn(adapter, effectiveTable, effectiveColumn);

        const table = formatStatTable(effectiveTable, tableCheck);
        const column = quoteSingleIdentifier(resolvedCol);

        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
            tableCheck.table,
            input,
          );

        let countSql = `SELECT
          COUNT(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as count,
          COUNT(CASE WHEN typeof(${column}) IN ('text', 'blob') THEN 1 END) as nonnum_count
        FROM ${table}`;
        if (whereSql !== "") {
          countSql += ` WHERE ${whereSql}`;
        }

        const countResult = await adapter.executeReadQuery(
          countSql,
          queryParams,
        );
        const count = rowNumber(countResult.rows?.[0], "count", 0);
        const nonnumCount = rowNumber(countResult.rows?.[0], "nonnum_count", 0);

        if (count === 0) {
          await assertDynamicNumericColumn(
            adapter,
            effectiveTable,
            tableCheck,
            resolvedCol,
            effectiveColumn,
            table,
            column,
            whereSql,
            nonnumCount,
          );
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

        const percentiles: { percentile: number; value: number | null }[] = [];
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
            if (p === undefined) continue;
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
          count,
          percentiles,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
