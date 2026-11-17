/**
 * Code Mode input preparation and table/clause recovery helpers for
 * `sqlite_window_rank`.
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
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-direct-preprocess.js";
import { isUnsetIdent } from "../../../sqlite/schemas/stats/percentile-corr-coercion.js";
import {
  preprocessWindowRankInput,
  preprocessWindowRankPreSplit,
  type WindowRankInput,
} from "../../../sqlite/schemas/stats/window-rank.js";
import { splitRowNumberDottedRef } from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  RankCodeModePostPreprocessSchema,
  RankCodeModeValidationSchema,
} from "./schemas.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
  validateOrderByColumns,
} from "./helpers.js";

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

/**
 * Prepare and validate Code Mode inputs for `sqlite_window_rank`.
 */
export async function prepareCodeModeRankCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowRankInput;
  unsplitTableCandidate: string | undefined;
}> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  const pre = preprocessWindowRankPreSplit(params);
  if (pre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowRank parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  if (!isRecord(pre)) {
    RankCodeModeValidationSchema.parse(params);
    throw new ValidationError("Invalid windowRank parameters", "VALIDATION_ERROR");
  }

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;

  const splitOrderRefWithDb = async (
    rawVal: string,
  ): Promise<{ table: string; column: string } | null> => {
    const trimmed = rawVal.trim();
    const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
    const modSuffix = modMatch?.[1];
    const baseRef = modMatch
      ? trimmed.slice(0, modMatch.index).trim()
      : trimmed;
    const dbSplit = await resolveDottedWithOptionalSchema(
      sqliteAdapter,
      baseRef,
      rec["schema"],
    );
    if (dbSplit !== null) {
      return {
        table: dbSplit.table,
        column: modSuffix ? `${dbSplit.column} ${modSuffix}` : dbSplit.column,
      };
    }
    return splitRowNumberDottedRef(rawVal);
  };

  if (typeof rec["table"] === "string" && isUnsetIdent(rec["orderBy"])) {
    const split = await splitOrderRefWithDb(rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  } else if (
    typeof rec["orderBy"] === "string" &&
    !rec["orderBy"].includes(",") &&
    isUnsetIdent(rec["table"])
  ) {
    const split = await splitOrderRefWithDb(rec["orderBy"]);
    if (split !== null) {
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  }

  const expanded = preprocessWindowRankInput(rec);
  if (expanded === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowRank parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  const input = RankCodeModePostPreprocessSchema.parse(expanded);
  return { input, unsplitTableCandidate };
}

/**
 * Recover explicit-schema lookup errors in Code Mode when `table.column` was split.
 */
export async function recoverNativeRankExplicitSchemaErr(
  adapter: NativeSqliteAdapter,
  schemaInput: string,
  unsplitTableCandidate: string | undefined,
  schemaErr: unknown,
): Promise<never> {
  if (
    unsplitTableCandidate !== undefined &&
    schemaErr instanceof ResourceNotFoundError &&
    schemaErr.code === "TABLE_NOT_FOUND"
  ) {
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        asSqliteAdapter(adapter),
        schemaInput,
        unsplitTableCandidate,
        "*",
      );
      unsplitExists = true;
    } catch {
      // ignore
    }
    if (unsplitExists) {
      throw new ValidationError(
        "orderBy: Invalid input: expected string, received undefined",
        "VALIDATION_ERROR",
      );
    }
  }
  throw schemaErr;
}

/**
 * Recover Code Mode table lookup failures caused by dotted or swapped args.
 */
export async function recoverNativeRankTableLookup(
  adapter: NativeSqliteAdapter,
  input: WindowRankInput,
  unsplitTableCandidate: string | undefined,
  err: unknown,
): Promise<{ schema?: string; table: string }> {
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateWindowTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      "orderBy: Invalid input: expected string, received undefined",
      "VALIDATION_ERROR",
    );
  }
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
  if (input.table.includes(".")) {
    const swappedRes = await tryResolveNativeWindowDottedSwappedOrSchemaCol(
      adapter,
      input.table,
      input.orderBy,
    );
    if (swappedRes) {
      input.table = swappedRes.resolvedTable;
      if (swappedRes.swappedCol !== undefined) {
        input.orderBy = swappedRes.swappedCol;
      }
      return swappedRes.tableCheck;
    }
    const splitTbl =
      splitDottedTableColumn(input.table) ??
      splitDottedTableColumn(unquoteIdentifier(input.table));
    const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
    if (
      splitTbl !== null &&
      input.partitionBy === undefined &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
    ) {
      const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
      const candCheck = await tryValidateWindowTable(
        adapter,
        schemaTableCandidate,
      );
      if (candCheck) {
        input.table = schemaTableCandidate;
        input.orderBy = splitTbl.column;
        return candCheck;
      }
    }
    if (
      splitTbl !== null &&
      input.partitionBy !== undefined &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquoteIdentifier(splitTbl.table))
    ) {
      const recombinedTable = `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`)}`;
      const recombinedCheck = await tryValidateWindowTable(
        adapter,
        recombinedTable,
      );
      if (recombinedCheck) {
        input.table = recombinedTable;
        input.orderBy = input.partitionBy;
        input.partitionBy = undefined;
        return recombinedCheck;
      }
    }
    if (splitTbl !== null) {
      const splitRes = await resolveNativeWindowSplitTableOrSwapped(
        adapter,
        splitTbl.table,
      );
      if (splitRes !== undefined) {
        input.partitionBy ??= input.orderBy;
        input.orderBy = splitTbl.column;
        input.table = splitRes.resolvedTable;
        return splitRes.tableCheck;
      }
    }
  }
  if (input.partitionBy !== undefined && input.partitionBy.trim() !== "") {
    const rawPartition = input.partitionBy;
    const cleanPartSchema = unquoteIdentifier(rawPartition.trim());
    const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
    const candidates: { table: string; orderBy?: string }[] = [
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate)
        ? [
            { table: `${cleanSchemaCandidate}.${rawPartition.trim()}` },
            {
              table: `${cleanSchemaCandidate}.${input.orderBy.trim()}`,
              orderBy: rawPartition,
            },
          ]
        : []),
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
        ? [{ table: `${cleanPartSchema}.${input.table.trim()}` }]
        : []),
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
        ? [
            {
              table: `${cleanOrderSchema}.${input.table.trim()}`,
              orderBy: rawPartition,
            },
          ]
        : []),
    ];
    for (const cand of candidates) {
      const check = await tryValidateWindowTable(adapter, cand.table);
      if (check) {
        input.table = cand.table;
        if (cand.orderBy !== undefined) input.orderBy = cand.orderBy;
        input.partitionBy = undefined;
        return check;
      }
    }
  }
  if (
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
    input.orderBy.includes(".")
  ) {
    const splitOrder =
      splitDottedTableColumn(input.orderBy) ??
      splitDottedTableColumn(unquoteIdentifier(input.orderBy));
    if (splitOrder !== null) {
      for (const cand of [
        `${cleanSchemaCandidate}.${splitOrder.table}`,
        `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}`,
      ]) {
        const check = await tryValidateWindowTable(adapter, cand);
        if (check) {
          input.table = cand;
          input.orderBy = splitOrder.column;
          return check;
        }
      }
    }
  }
  throw err;
}

/**
 * Recover Code Mode ORDER BY failure caused by swapped positional arguments.
 */
export async function recoverNativeRankOrderByErr(
  adapter: NativeSqliteAdapter,
  input: WindowRankInput,
  orderErr: unknown,
): Promise<{
  tableCheck?: { schema?: string; table: string };
  orderByExpr: string;
}> {
  if (
    parseTableReference(input.table).schema === undefined &&
    input.partitionBy !== undefined &&
    input.partitionBy.trim() !== ""
  ) {
    const rawPart = input.partitionBy;
    const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
    const cleanTableSchema = unquoteIdentifier(input.table.trim());
    const candidates = [
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
        ? [`${cleanOrderSchema}.${input.table.trim()}`]
        : []),
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
        ? [`${cleanTableSchema}.${input.orderBy.trim()}`]
        : []),
    ];
    for (const cand of candidates) {
      const check = await tryValidateWindowTable(adapter, cand);
      if (check) {
        input.table = cand;
        input.orderBy = rawPart;
        input.partitionBy = undefined;
        const orderByExpr = await validateOrderByColumns(
          adapter,
          input.table,
          input.orderBy,
        );
        return { tableCheck: check, orderByExpr };
      }
    }
  }
  throw orderErr;
}

/**
 * Recover Code Mode PARTITION BY failure caused by swapped positional arguments.
 */
export async function recoverNativeRankPartitionErr(
  adapter: NativeSqliteAdapter,
  input: WindowRankInput,
  partErr: unknown,
): Promise<{
  tableCheck: { schema?: string; table: string };
  orderByExpr: string;
}> {
  const cleanPartSchema = unquoteIdentifier((input.partitionBy ?? "").trim());
  if (
    parseTableReference(input.table).schema === undefined &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
  ) {
    const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
    const check = await tryValidateWindowTable(adapter, swappedFromPartition);
    if (!check) throw partErr;
    input.table = swappedFromPartition;
    input.partitionBy = undefined;
    const orderByExpr = await validateOrderByColumns(
      adapter,
      input.table,
      input.orderBy,
    );
    return { tableCheck: check, orderByExpr };
  }
  throw partErr;
}
