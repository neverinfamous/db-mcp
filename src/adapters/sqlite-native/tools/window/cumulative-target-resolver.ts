import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import type {
  WindowMovingAvgInput,
  WindowRunningTotalInput,
} from "../../../sqlite/schemas/stats/advanced.js";
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  prepareCumulativePreSplitRecord,
  type PreparedCumulativePreSplit,
} from "../../../sqlite/tools/stats/window/cumulative-resolution.js";
import {
  MovingAverageValidationSchema,
  RunningTotalValidationSchema,
} from "./schemas.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateNumericColumn,
  validateWindowTableExists,
} from "./helpers.js";

export interface CumulativeWindowTargetInput {
  schema?: string | undefined;
  table: string;
  column: string;
  orderBy: string;
  partitionBy?: string | undefined;
  selectColumns?: string[] | undefined;
}

export interface ResolvedCumulativeWindowTarget {
  tableCheck: { schema?: string; table: string };
  resolvedCol: string;
  orderByExpr: string;
  sanitizedPartition: string;
}

export async function resolveNativeRunningTotalTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<
  ResolvedCumulativeWindowTarget & { input: WindowRunningTotalInput }
> {
  const prepared = await prepareCumulativePreSplitRecord(
    asSqliteAdapter(adapter),
    params,
    "windowRunningTotal",
  );
  const input = RunningTotalValidationSchema.parse(prepared.rec);
  const resolved = await resolveCumulativeWindowTarget(adapter, input, prepared);
  return { input, ...resolved };
}

export async function resolveNativeMovingAvgTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<ResolvedCumulativeWindowTarget & { input: WindowMovingAvgInput }> {
  const prepared = await prepareCumulativePreSplitRecord(
    asSqliteAdapter(adapter),
    params,
    "windowMovingAvg",
  );
  const input = MovingAverageValidationSchema.parse(prepared.rec);
  const resolved = await resolveCumulativeWindowTarget(adapter, input, prepared);
  return { input, ...resolved };
}

export async function resolveCumulativeWindowTarget(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  preprocessed: Omit<PreparedCumulativePreSplit, "rec">,
): Promise<ResolvedCumulativeWindowTarget> {
  const {
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  } = preprocessed;

  const applySchemaShift = async (resolvedTableRef: string): Promise<void> => {
    const maskedOrder = input.orderBy
      .trim()
      .replace(
        /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
        "col",
      );
    const orderHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(maskedOrder);
    input.table = resolvedTableRef;
    if (orderHasModifier && input.partitionBy !== undefined) {
      input.column = input.partitionBy;
      input.partitionBy = undefined;
    } else if (input.partitionBy !== undefined) {
      input.column = input.orderBy;
      input.orderBy = input.partitionBy;
      input.partitionBy = undefined;
    }
    if (
      input.partitionBy === undefined &&
      rawSelectColumnsWasSingleString &&
      input.selectColumns !== undefined &&
      input.selectColumns.length >= 1
    ) {
      const candidatePart = input.selectColumns.join(", ");
      try {
        await validatePartitionByColumns(adapter, input.table, candidatePart);
        input.partitionBy = candidatePart;
        input.selectColumns = undefined;
      } catch {
        // keep selectColumns as-is
      }
    }
  };

  let tableCheck: { schema?: string; table: string } | undefined;
  if (input.schema !== undefined) {
    const sqliteAdapter = asSqliteAdapter(adapter);
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        input.schema,
        input.table,
        input.column,
      );
      input.table = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        input.column = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (
        unsplitTableCandidate !== undefined &&
        schemaErr instanceof ResourceNotFoundError &&
        schemaErr.code === "TABLE_NOT_FOUND"
      ) {
        let unsplitExists = false;
        try {
          await resolveExplicitStatsSchemaTarget(
            sqliteAdapter,
            input.schema,
            unsplitTableCandidate,
            "*",
          );
          unsplitExists = true;
        } catch {
          // ignore
        }
        if (unsplitExists) {
          throw new ValidationError(
            `${unsplitMissingField}: Invalid input: expected string, received undefined`,
            "VALIDATION_ERROR",
          );
        }
      }
      throw schemaErr;
    }
  } else {
    try {
      tableCheck = await validateWindowTableExists(adapter, input.table);
    } catch (err: unknown) {
    if (unsplitTableCandidate !== undefined) {
      let unsplitExists = false;
      try {
        await validateWindowTableExists(adapter, unsplitTableCandidate);
        unsplitExists = true;
      } catch {
        // ignore
      }
      if (unsplitExists) {
        throw new ValidationError(
          `${unsplitMissingField}: Invalid input: expected string, received undefined`,
          "VALIDATION_ERROR",
        );
      }
    }
    const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
    if (input.table.includes(".")) {
      const parsedFailed = parseTableReference(input.table);
      let recovered = false;
      const swappedRes = await tryResolveNativeWindowDottedSwappedOrSchemaCol(
        adapter,
        input.table,
        input.column,
      );
      if (swappedRes !== undefined) {
        tableCheck = swappedRes.tableCheck;
        input.table = swappedRes.resolvedTable;
        if (swappedRes.swappedCol !== undefined) {
          input.column = swappedRes.swappedCol;
        }
        recovered = true;
      } else if (
        parsedFailed.schema !== undefined &&
        parsedFailed.schema !== "" &&
        parsedFailed.table !== ""
      ) {
        try {
          const candCheck = await validateWindowTableExists(
            adapter,
            parsedFailed.table,
          );
          await validateColumnInTable(
            adapter,
            parsedFailed.table,
            parsedFailed.schema,
          );
          await validateOrderByColumns(
            adapter,
            parsedFailed.table,
            input.column,
          );
          tableCheck = candCheck;
          input.partitionBy ??= input.orderBy;
          input.orderBy = input.column;
          input.column = parsedFailed.schema;
          input.table = parsedFailed.table;
          recovered = true;
        } catch {
          // fall through to dotted table.column check
        }
      }
      const splitTblCol =
        splitDottedTableColumn(input.table) ??
        splitDottedTableColumn(unquoteIdentifier(input.table));
      if (!recovered && splitTblCol !== null) {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        if (
          input.partitionBy === undefined &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
        ) {
          const schemaTableCandidate = `${cleanColSchema}.${splitTblCol.table}`;
          const candCheck = await tryValidateWindowTable(
            adapter,
            schemaTableCandidate,
          );
          if (candCheck) {
            tableCheck = candCheck;
            input.table = schemaTableCandidate;
            input.column = splitTblCol.column;
            recovered = true;
          }
        }
        if (!recovered && input.partitionBy !== undefined) {
          const cleanSplitTable = unquoteIdentifier(splitTblCol.table);
          const recombinedCandidates = [
            ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSplitTable)
              ? [
                  `${cleanSplitTable}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTblCol.column)}.${unquoteIdentifier(input.column.trim())}`)}`,
                ]
              : []),
            quoteSingleIdentifier(
              `${unquoteIdentifier(input.table.trim())}.${unquoteIdentifier(input.column.trim())}`,
            ),
          ];
          for (const recombinedTable of recombinedCandidates) {
            const recombinedCheck = await tryValidateWindowTable(
              adapter,
              recombinedTable,
            );
            if (recombinedCheck) {
              tableCheck = recombinedCheck;
              await applySchemaShift(recombinedTable);
              recovered = true;
              break;
            }
          }
        }
      }
      if (
        !recovered &&
        splitTblCol !== null &&
        (input.partitionBy === undefined || input.selectColumns === undefined)
      ) {
        const splitRes = await resolveNativeWindowSplitTableOrSwapped(
          adapter,
          splitTblCol.table,
        );
        const resolvedSplitTable = splitRes?.resolvedTable;
        if (splitRes !== undefined) {
          tableCheck = splitRes.tableCheck;
        }
        if (resolvedSplitTable !== undefined && tableCheck !== undefined) {
          try {
            await validateColumnInTable(
              adapter,
              resolvedSplitTable,
              splitTblCol.column,
            );
            if (
              input.partitionBy !== undefined &&
              input.selectColumns === undefined
            ) {
              const extraSelect = input.partitionBy
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s.length > 0);
              if (extraSelect.length > 0) {
                input.selectColumns = extraSelect;
              }
            }
            const maskedCol = input.column
              .trim()
              .replace(
                /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                "col",
              );
            const colHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
              maskedCol,
            );
            const maskedOrd = input.orderBy
              .trim()
              .replace(
                /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                "col",
              );
            const ordHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
              maskedOrd,
            );
            input.table = resolvedSplitTable;
            if (!colHasModifier && ordHasModifier) {
              input.partitionBy = input.column;
              input.column = splitTblCol.column;
            } else {
              input.partitionBy = input.orderBy;
              input.orderBy = input.column;
              input.column = splitTblCol.column;
            }
            recovered = true;
          } catch {
            // ignore
          }
        }
      }
      if (!recovered) {
        throw err;
      }
    } else if (
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
      input.column.includes(".")
    ) {
      const splitCol =
        splitDottedTableColumn(input.column) ??
        splitDottedTableColumn(unquoteIdentifier(input.column));
      if (splitCol !== null) {
        const candidateTable = `${cleanSchemaCandidate}.${splitCol.table.trim()}`;
        try {
          tableCheck = await validateWindowTableExists(adapter, candidateTable);
          input.table = candidateTable;
          input.column = splitCol.column;
        } catch {
          throw err;
        }
      } else {
        throw err;
      }
    } else if (
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
      input.partitionBy !== undefined &&
      input.partitionBy.trim() !== ""
    ) {
      const candidateTable = `${cleanSchemaCandidate}.${input.column.trim()}`;
      try {
        tableCheck = await validateWindowTableExists(adapter, candidateTable);
        await applySchemaShift(candidateTable);
      } catch {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
          try {
            tableCheck = await validateWindowTableExists(
              adapter,
              swappedCandidate,
            );
            await applySchemaShift(swappedCandidate);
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
  }
  tableCheck ??= await validateWindowTableExists(adapter, input.table);
  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnInTable(
      adapter,
      input.table,
      input.column,
    );
  } catch (colErr: unknown) {
    if (
      !input.table.includes(".") &&
      input.partitionBy !== undefined &&
      input.partitionBy.trim() !== ""
    ) {
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      const cleanTableSchema = unquoteIdentifier(input.table.trim());
      const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
      const candidateTable = `${cleanTableSchema}.${input.column.trim()}`;
      let resolvedCandidate: string | undefined;
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
        try {
          tableCheck = await validateWindowTableExists(
            adapter,
            swappedCandidate,
          );
          resolvedCandidate = swappedCandidate;
        } catch {
          // ignore
        }
      }
      if (
        resolvedCandidate === undefined &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
      ) {
        try {
          tableCheck = await validateWindowTableExists(adapter, candidateTable);
          resolvedCandidate = candidateTable;
        } catch {
          // ignore
        }
      }
      if (resolvedCandidate !== undefined) {
        await applySchemaShift(resolvedCandidate);
        resolvedCol = await validateColumnInTable(
          adapter,
          input.table,
          input.column,
        );
      } else {
        throw colErr;
      }
    } else {
      throw colErr;
    }
  }
  await validateNumericColumn(adapter, input.table, resolvedCol);
  const orderByExpr = await validateOrderByColumns(
    adapter,
    input.table,
    input.orderBy,
  );
  const sanitizedPartition = input.partitionBy
    ? await validatePartitionByColumns(adapter, input.table, input.partitionBy)
    : "";

  return {
    tableCheck,
    resolvedCol,
    orderByExpr,
    sanitizedPartition,
  };
}
