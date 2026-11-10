import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  unwrapStatsTupleOrMapParams,
} from "../helpers.js";
import { runOneSampleTTest } from "./hypothesis-ttest-one.js";
import { runTwoSampleTTest } from "./hypothesis-ttest-two.js";
import { runChiSquareTest } from "./hypothesis-chi-square.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import {
  HypothesisSchema,
  StatsHypothesisOutputSchema,
} from "../../../schemas/stats.js";
import { resolveAliasesMoved } from "../../../types.js";

/**
 * Hypothesis testing (t-test, chi-square)
 */
export function createHypothesisTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_hypothesis",
    description:
      "Perform statistical hypothesis tests: one-sample t-test, two-sample t-test, or chi-square test.",
    group: "stats",
    inputSchema: HypothesisSchema,
    outputSchema: StatsHypothesisOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Hypothesis Testing"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const rawInputParams = unwrapStatsTupleOrMapParams(
          params,
          "statsHypothesis",
        );
        let aliasedParams = resolveAliasesMoved(rawInputParams, {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          column1: "column",
          col1: "column",
          field1: "column",
          columnName1: "column",
          col2: "column2",
          field2: "column2",
          columnName2: "column2",
          group: "groupColumn",
          groupBy: "groupColumn",
          groupByColumn: "groupColumn",
          groupField: "groupColumn",
          mean: "expectedMean",
          mu: "expectedMean",
          populationMean: "expectedMean",
          targetMean: "expectedMean",
          test: "testType",
          type: "testType",
        });
        const rawExpectedMeanInput =
          typeof aliasedParams === "object" && aliasedParams !== null
            ? (aliasedParams as Record<string, unknown>)["expectedMean"]
            : undefined;
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          const splitWithOuterUnwrap = async (
            val: string,
          ): Promise<{ table: string; column: string } | null> => {
            const dbResolved = await resolveDottedTableAndColumn(adapter, val);
            if (dbResolved !== null) return dbResolved;
            const direct =
              splitDottedTableColumn(val) ??
              splitDottedTableColumn(unquoteIdentifier(val));
            if (
              direct !== null &&
              /^["'`[].*["'`\]]$/.test(direct.column.trim()) &&
              ["main", "temp"].includes(
                unquoteIdentifier(direct.table.trim()).toLowerCase(),
              )
            ) {
              const inner = splitDottedTableColumn(
                unquoteIdentifier(direct.column),
              );
              if (inner !== null) {
                return {
                  table: `${direct.table}.${inner.table}`,
                  column: inner.column,
                };
              }
            }
            return direct;
          };
          if (
            typeof rec["table"] === "string" &&
            rec["column"] === undefined &&
            rec["columns"] === undefined &&
            rec["cols"] === undefined
          ) {
            const split = await splitWithOuterUnwrap(rec["table"]);
            if (split !== null) {
              const rawSchema =
                rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
              unsplitTableCandidate =
                typeof rawSchema === "string" && rawSchema.trim() !== ""
                  ? `${unquoteIdentifier(rawSchema.trim())}.${quoteSingleIdentifier(unquoteIdentifier(rec["table"]))}`
                  : rec["table"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = await splitWithOuterUnwrap(rec["column"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = HypothesisSchema.parse(aliasedParams);

        let tableCheck: Awaited<ReturnType<typeof validateTableExists>>;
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
                "column: Invalid input: expected string, received undefined",
                "VALIDATION_ERROR",
              );
            }
          }
          if (input.table.includes(".")) {
            const splitSwapped =
              (await resolveDottedTableAndColumn(adapter, input.table)) ??
              splitDottedTableColumn(input.table) ??
              splitDottedTableColumn(unquoteIdentifier(input.table));
            const canRecombine =
              input.testType === "ttest_one" ||
              Boolean(input.column2) ||
              Boolean(input.groupColumn);
            const recombinedSplit = canRecombine
              ? await resolveDottedTableAndColumn(
                  adapter,
                  `${input.table}.${input.column}`,
                )
              : null;
            let recombinedCheck:
              | Awaited<ReturnType<typeof validateTableExists>>
              | undefined;
            if (recombinedSplit !== null) {
              try {
                const candidateCheck = await validateTableExists(
                  adapter,
                  recombinedSplit.table,
                );
                await validateColumnsExist(adapter, recombinedSplit.table, [
                  recombinedSplit.column,
                ]);
                recombinedCheck = candidateCheck;
                input.table = recombinedSplit.table;
                input.column = recombinedSplit.column;
              } catch {
                // fall through
              }
            }
            if (recombinedCheck !== undefined) {
              tableCheck = recombinedCheck;
            } else if (splitSwapped) {
              let recoveredCheck:
                | Awaited<ReturnType<typeof validateTableExists>>
                | undefined;
              if (
                (input.testType === "ttest_two" && !input.column2) ||
                (input.testType === "chi_square" && !input.groupColumn)
              ) {
                try {
                  recoveredCheck = await validateTableExists(
                    adapter,
                    splitSwapped.table,
                  );
                  if (input.testType === "ttest_two") {
                    input.column2 = input.column;
                  } else {
                    input.groupColumn = input.column;
                  }
                  input.column = splitSwapped.column;
                  input.table = splitSwapped.table;
                } catch {
                  // fall through
                }
              } else if (
                input.testType === "ttest_one" &&
                input.column2 === undefined &&
                input.groupColumn === undefined
              ) {
                const schemaTableCandidate = `${input.column.trim()}.${splitSwapped.table}`;
                try {
                  recoveredCheck = await validateTableExists(
                    adapter,
                    schemaTableCandidate,
                  );
                  input.table = schemaTableCandidate;
                  input.column = splitSwapped.column;
                } catch {
                  // fall through
                }
              }
              if (recoveredCheck !== undefined) {
                tableCheck = recoveredCheck;
              } else {
                const swappedTable = `${splitSwapped.column}.${splitSwapped.table}`;
                try {
                  tableCheck = await validateTableExists(adapter, swappedTable);
                  input.table = swappedTable;
                } catch {
                  throw err;
                }
              }
            } else {
              throw err;
            }
          } else if (input.column.includes(".")) {
            const splitCol =
              splitDottedTableColumn(input.column) ??
              splitDottedTableColumn(unquoteIdentifier(input.column));
            if (splitCol) {
              const combinedCandidate = `${input.table.trim()}.${splitCol.table}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  combinedCandidate,
                );
                input.table = combinedCandidate;
                input.column = splitCol.column;
              } catch {
                const swappedCandidate = `${splitCol.table}.${input.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedCandidate,
                  );
                  input.table = swappedCandidate;
                  input.column = splitCol.column;
                } catch {
                  throw err;
                }
              }
            } else {
              throw err;
            }
          } else if (
            input.testType === "ttest_one" &&
            (input.column2 !== undefined || input.groupColumn !== undefined)
          ) {
            const secondCol = input.column2 ?? input.groupColumn ?? "";
            const combinedCandidate = `${input.table.trim()}.${input.column.trim()}`;
            try {
              tableCheck = await validateTableExists(
                adapter,
                combinedCandidate,
              );
              input.table = combinedCandidate;
              input.column = secondCol;
              input.column2 = undefined;
              input.groupColumn = undefined;
            } catch {
              const swappedCandidate = `${input.column.trim()}.${input.table.trim()}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedCandidate,
                );
                input.table = swappedCandidate;
                input.column = secondCol;
                input.column2 = undefined;
                input.groupColumn = undefined;
              } catch {
                throw err;
              }
            }
          } else {
            throw err;
          }
        }
        const colsToValidate = [input.column];
        if (input.testType === "ttest_two" && input.column2) {
          colsToValidate.push(input.column2);
        } else if (input.testType === "chi_square" && input.groupColumn) {
          colsToValidate.push(input.groupColumn);
        }
        const resolvedCols = await validateColumnsExist(
          adapter,
          input.table,
          colsToValidate,
        );

        const safeTable = formatStatTable(input.table, tableCheck);
        const resolvedColumn = resolvedCols[0] ?? input.column;
        const safeColumn = quoteSingleIdentifier(resolvedColumn);

        const resolvedCol2 =
          input.testType === "ttest_two" && input.column2
            ? (resolvedCols[1] ?? input.column2)
            : undefined;
        const safeColumn2 = resolvedCol2
          ? quoteSingleIdentifier(resolvedCol2)
          : "";

        const resolvedGroup =
          input.testType === "chi_square" && input.groupColumn
            ? (resolvedCols[1] ?? input.groupColumn)
            : undefined;
        const safeGroupColumn = resolvedGroup
          ? quoteSingleIdentifier(resolvedGroup)
          : "";

        // Only validate numeric column for t-tests — chi-square operates on categorical data
        if (input.testType !== "chi_square") {
          await validateNumericColumn(adapter, input.table, resolvedColumn);
          if (input.testType === "ttest_two" && resolvedCol2) {
            await validateNumericColumn(adapter, input.table, resolvedCol2);
          }
        }

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );

        const conditions = whereSql !== "" ? ` AND (${whereSql})` : "";

        if (input.testType === "ttest_one") {
          return await runOneSampleTTest(
            adapter,
            safeTable,
            safeColumn,
            input.column,
            input.expectedMean ?? 0,
            rawExpectedMeanInput,
            conditions,
            whereParams,
          );
        }
        if (input.testType === "ttest_two") {
          return await runTwoSampleTTest(
            adapter,
            safeTable,
            safeColumn,
            safeColumn2,
            input.column2,
            conditions,
            whereParams,
          );
        }
        return await runChiSquareTest(
          adapter,
          safeTable,
          safeColumn,
          safeGroupColumn,
          input.column,
          input.groupColumn,
          conditions,
          whereParams,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
