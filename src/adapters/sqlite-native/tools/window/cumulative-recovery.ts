/**
 * Code Mode recovery helpers for Native SQLite cumulative window tools
 * (`sqlite_window_running_total` and `sqlite_window_moving_avg`).
 */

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
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import type { PreparedCumulativeCodeMode } from "../../../sqlite/tools/stats/window/cumulative-recovery.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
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

const QUOTED_SEGMENT_RE =
  /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g;
const ORDER_MODIFIER_TOKEN_RE = /\S+\s+(?:asc|desc|nulls)\b/i;
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Shift `table`/`column`/`orderBy`/`partitionBy`/`selectColumns` when positional
 * Code Mode inputs omitted an explicit schema and shifted arguments right.
 */
export async function applyNativeCumulativeSchemaShift(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  resolvedTableRef: string,
  rawSelectColumnsWasSingleString: boolean,
): Promise<void> {
  const maskedOrder = input.orderBy.trim().replace(QUOTED_SEGMENT_RE, "col");
  const orderHasModifier = ORDER_MODIFIER_TOKEN_RE.test(maskedOrder);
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
}

/**
 * Check whether an unsplit `table.column` actually matched an existing table
 * in `schema` and report the missing field as a Code Mode ValidationError.
 */
export async function recoverNativeCumulativeExplicitSchemaErr(
  adapter: NativeSqliteAdapter,
  schema: string,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  schemaErr: unknown,
): Promise<never> {
  if (
    unsplitTableCandidate !== undefined &&
    schemaErr instanceof ResourceNotFoundError &&
    schemaErr.code === "TABLE_NOT_FOUND"
  ) {
    const sqliteAdapter = asSqliteAdapter(adapter);
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        schema,
        unsplitTableCandidate,
        "*",
        true,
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

/**
 * Recover table resolution in Code Mode across unsplit dotted names, swapped
 * `(table, schema)`, and positional schema-prefixed arguments.
 */
export async function recoverNativeCumulativeTableLookup(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  preprocessed: Pick<
    PreparedCumulativeCodeMode<CumulativeWindowTargetInput>,
    | "unsplitTableCandidate"
    | "unsplitMissingField"
    | "rawSelectColumnsWasSingleString"
  >,
  err: unknown,
): Promise<{ schema?: string; table: string }> {
  const {
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  } = preprocessed;

  if (unsplitTableCandidate !== undefined) {
    let unsplitExists = false;
    try {
      await validateWindowTableExists(adapter, unsplitTableCandidate, true);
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

  let tableCheck: { schema?: string; table: string } | undefined;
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
          true,
        );
        await validateColumnInTable(
          adapter,
          parsedFailed.table,
          parsedFailed.schema,
        );
        await validateOrderByColumns(adapter, parsedFailed.table, input.column);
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
        IDENT_RE.test(cleanColSchema)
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
          ...(IDENT_RE.test(cleanSplitTable)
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
            await applyNativeCumulativeSchemaShift(
              adapter,
              input,
              recombinedTable,
              rawSelectColumnsWasSingleString,
            );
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
            .replace(QUOTED_SEGMENT_RE, "col");
          const colHasModifier = ORDER_MODIFIER_TOKEN_RE.test(maskedCol);
          const maskedOrd = input.orderBy
            .trim()
            .replace(QUOTED_SEGMENT_RE, "col");
          const ordHasModifier = ORDER_MODIFIER_TOKEN_RE.test(maskedOrd);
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
    if (!recovered || tableCheck === undefined) {
      throw err;
    }
    return tableCheck;
  }

  if (IDENT_RE.test(cleanSchemaCandidate) && input.column.includes(".")) {
    const splitCol =
      splitDottedTableColumn(input.column) ??
      splitDottedTableColumn(unquoteIdentifier(input.column));
    if (splitCol !== null) {
      const candidateTable = `${cleanSchemaCandidate}.${splitCol.table.trim()}`;
      try {
        tableCheck = await validateWindowTableExists(
          adapter,
          candidateTable,
          true,
        );
        input.table = candidateTable;
        input.column = splitCol.column;
        return tableCheck;
      } catch {
        throw err;
      }
    }
    throw err;
  }

  if (
    IDENT_RE.test(cleanSchemaCandidate) &&
    input.partitionBy !== undefined &&
    input.partitionBy.trim() !== ""
  ) {
    const candidateTable = `${cleanSchemaCandidate}.${input.column.trim()}`;
    try {
      tableCheck = await validateWindowTableExists(adapter, candidateTable, true);
      await applyNativeCumulativeSchemaShift(
        adapter,
        input,
        candidateTable,
        rawSelectColumnsWasSingleString,
      );
      return tableCheck;
    } catch {
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
      if (IDENT_RE.test(cleanColSchema)) {
        try {
          tableCheck = await validateWindowTableExists(
            adapter,
            swappedCandidate,
            true,
          );
          await applyNativeCumulativeSchemaShift(
            adapter,
            input,
            swappedCandidate,
            rawSelectColumnsWasSingleString,
          );
          return tableCheck;
        } catch {
          throw err;
        }
      }
      throw err;
    }
  }

  throw err;
}

/**
 * Recover column validation in Code Mode when `table` and `schema` were swapped
 * or schema-prefixed.
 */
export async function recoverNativeCumulativeColumnErr(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  rawSelectColumnsWasSingleString: boolean,
  currentTableCheck: { schema?: string; table: string } | undefined,
  colErr: unknown,
): Promise<{
  tableCheck: { schema?: string; table: string } | undefined;
  resolvedCol: string;
}> {
  if (
    !input.table.includes(".") &&
    input.partitionBy !== undefined &&
    input.partitionBy.trim() !== ""
  ) {
    let tableCheck = currentTableCheck;
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    const cleanTableSchema = unquoteIdentifier(input.table.trim());
    const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
    const candidateTable = `${cleanTableSchema}.${input.column.trim()}`;
    let resolvedCandidate: string | undefined;
    if (IDENT_RE.test(cleanColSchema)) {
      try {
        tableCheck = await validateWindowTableExists(
          adapter,
          swappedCandidate,
          true,
        );
        resolvedCandidate = swappedCandidate;
      } catch {
        // ignore
      }
    }
    if (resolvedCandidate === undefined && IDENT_RE.test(cleanTableSchema)) {
      try {
        tableCheck = await validateWindowTableExists(
          adapter,
          candidateTable,
          true,
        );
        resolvedCandidate = candidateTable;
      } catch {
        // ignore
      }
    }
    if (resolvedCandidate !== undefined) {
      await applyNativeCumulativeSchemaShift(
        adapter,
        input,
        resolvedCandidate,
        rawSelectColumnsWasSingleString,
      );
      const resolvedCol = await validateColumnInTable(
        adapter,
        input.table,
        input.column,
      );
      return { tableCheck, resolvedCol };
    }
  }
  throw colErr;
}
