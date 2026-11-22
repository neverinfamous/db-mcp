/**
 * Target resolution and Code Mode attached-schema / dotted-reference recovery
 * for value-column numeric window tools (`running_total`, `moving_avg`).
 */

import {
  validateTableExists,
  validateColumnExists,
  validateNumericColumn,
  splitDottedTableColumn,
} from "../helpers.js";
import { sanitizeOrderByExpr, sanitizePartitionBy } from "./helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import {
  hasOrderModifier,
  resolveFirstExistingTable,
  resolveSplitTableOrSwapped,
  tryResolveDottedSwappedOrSchemaCol,
  tryValidateTable,
  type ValueColumnWindowInput,
} from "./resolution.js";

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Shared table/column/orderBy/partitionBy positional shift & attached-schema
 * recovery for value-column numeric window functions (running_total, moving_avg).
 */
export async function resolveValueColumnWindowTarget(
  adapter: SqliteAdapter,
  input: ValueColumnWindowInput,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  rawSelectColumnsWasSingleString: boolean,
  isCodeMode = true,
): Promise<{
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  const applyValueColumnSchemaShift = async (
    resolvedTableRef: string,
  ): Promise<void> => {
    const orderHasModifier = hasOrderModifier(input.orderBy);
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
        await sanitizePartitionBy(candidatePart, undefined, adapter, input.table);
        input.partitionBy = candidatePart;
        input.selectColumns = undefined;
      } catch {
        // keep selectColumns as-is
      }
    }
  };

  let tableCheck: { schema: string; table: string } | undefined;
  try {
    tableCheck = await validateTableExists(adapter, input.table, isCodeMode);
  } catch (err: unknown) {
    if (!isCodeMode) {
      throw err;
    }
    if (
      unsplitTableCandidate !== undefined &&
      (await tryValidateTable(adapter, unsplitTableCandidate)) !== undefined
    ) {
      throw new ValidationError(
        `${unsplitMissingField}: Invalid input: expected string, received undefined`,
        "VALIDATION_ERROR",
      );
    }
    const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
    if (input.table.includes(".")) {
      let recovered = false;
      const swappedRes = await tryResolveDottedSwappedOrSchemaCol(
        adapter,
        input.table,
        input.column,
      );
      if (swappedRes) {
        tableCheck = swappedRes.tableCheck;
        input.table = swappedRes.resolvedTable;
        if (swappedRes.swappedCol !== undefined) {
          input.column = swappedRes.swappedCol;
        }
        recovered = true;
      } else {
        const pf = parseTableReference(input.table);
        const tblCheck = pf.schema
          ? await tryValidateTable(adapter, pf.table)
          : undefined;
        if (tblCheck) {
          try {
            await validateColumnExists(adapter, pf.table, pf.schema ?? "");
            await sanitizeOrderByExpr(
              input.column,
              tblCheck.table,
              adapter,
              pf.table,
            );
            tableCheck = tblCheck;
            input.partitionBy ??= input.orderBy;
            input.orderBy = input.column;
            input.column = pf.schema ?? "";
            input.table = pf.table;
            recovered = true;
          } catch {
            /* ignore */
          }
        }
      }
      const splitTblCol =
        splitDottedTableColumn(input.table) ??
        splitDottedTableColumn(unquoteIdentifier(input.table));
      if (!recovered && splitTblCol !== null) {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        if (input.partitionBy === undefined && IDENT_RE.test(cleanColSchema)) {
          const schemaTableCandidate = `${cleanColSchema}.${splitTblCol.table}`;
          const candCheck = await tryValidateTable(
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
          const cleanSplitTbl = unquoteIdentifier(splitTblCol.table);
          const found = await resolveFirstExistingTable(adapter, [
            ...(IDENT_RE.test(cleanSplitTbl)
              ? [
                  `${cleanSplitTbl}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTblCol.column)}.${unquoteIdentifier(input.column.trim())}`)}`,
                ]
              : []),
            quoteSingleIdentifier(
              `${unquoteIdentifier(input.table.trim())}.${unquoteIdentifier(input.column.trim())}`,
            ),
          ]);
          if (found) {
            tableCheck = found.tableCheck;
            await applyValueColumnSchemaShift(found.resolvedTable);
            recovered = true;
          }
        }
      }
      if (
        !recovered &&
        splitTblCol !== null &&
        (input.partitionBy === undefined || input.selectColumns === undefined)
      ) {
        const splitRes = await resolveSplitTableOrSwapped(
          adapter,
          splitTblCol.table,
        );
        if (splitRes !== undefined) {
          try {
            await validateColumnExists(
              adapter,
              splitRes.resolvedTable,
              splitTblCol.column,
            );
            tableCheck = splitRes.tableCheck;
            if (
              input.partitionBy !== undefined &&
              input.selectColumns === undefined
            ) {
              const extraSelect = input.partitionBy
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s.length > 0);
              if (extraSelect.length > 0) input.selectColumns = extraSelect;
            }
            const colHasModifier = hasOrderModifier(input.column);
            const ordHasModifier = hasOrderModifier(input.orderBy);
            input.table = splitRes.resolvedTable;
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
            /* ignore */
          }
        }
      }
      if (!recovered) throw err;
    } else if (
      IDENT_RE.test(cleanSchemaCandidate) &&
      input.column.includes(".")
    ) {
      const splitCol =
        splitDottedTableColumn(input.column) ??
        splitDottedTableColumn(unquoteIdentifier(input.column));
      if (splitCol === null) throw err;
      const candidateTable = `${cleanSchemaCandidate}.${splitCol.table.trim()}`;
      tableCheck = await validateTableExists(adapter, candidateTable);
      input.table = candidateTable;
      input.column = splitCol.column;
    } else if (
      IDENT_RE.test(cleanSchemaCandidate) &&
      input.partitionBy !== undefined &&
      input.partitionBy.trim() !== ""
    ) {
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      const found = await resolveFirstExistingTable(adapter, [
        `${cleanSchemaCandidate}.${input.column.trim()}`,
        ...(IDENT_RE.test(cleanColSchema)
          ? [`${cleanColSchema}.${input.table.trim()}`]
          : []),
      ]);
      if (!found) throw err;
      tableCheck = found.tableCheck;
      await applyValueColumnSchemaShift(found.resolvedTable);
    } else {
      throw err;
    }
  }

  tableCheck ??= await validateTableExists(adapter, input.table, isCodeMode);
  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnExists(
      adapter,
      input.table,
      input.column,
      isCodeMode,
    );
  } catch (colErr: unknown) {
    if (!isCodeMode) {
      throw colErr;
    }
    if (
      parseTableReference(input.table).schema === undefined &&
      input.partitionBy !== undefined &&
      input.partitionBy.trim() !== ""
    ) {
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      const cleanTableSchema = unquoteIdentifier(input.table.trim());
      const found = await resolveFirstExistingTable(adapter, [
        ...(IDENT_RE.test(cleanColSchema)
          ? [`${cleanColSchema}.${input.table.trim()}`]
          : []),
        ...(IDENT_RE.test(cleanTableSchema)
          ? [`${cleanTableSchema}.${input.column.trim()}`]
          : []),
      ]);
      if (!found) throw colErr;
      tableCheck = found.tableCheck;
      await applyValueColumnSchemaShift(found.resolvedTable);
      resolvedCol = await validateColumnExists(
        adapter,
        input.table,
        input.column,
      );
    } else {
      throw colErr;
    }
  }
  await validateNumericColumn(adapter, input.table, resolvedCol, isCodeMode);

  return { tableCheck, resolvedCol };
}
