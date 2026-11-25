/**
 * Code Mode input preparation and table/clause recovery helpers for
 * `sqlite_window_row_number`.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-direct-preprocess.js";
import {
  preprocessWindowRowNumberInput,
  preprocessWindowRowNumberPreSplit,
  splitRowNumberDottedRef,
  type WindowRowNumberInput,
} from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import {
  RowNumberCodeModePostPreprocessSchema,
  RowNumberCodeModeValidationSchema,
} from "./schemas.js";
import {
  validateOrderByColumns,
  validateWindowTableExists,
} from "./helpers.js";
import {
  recoverDottedRowNumberTable,
  recoverRowNumberPartitionSwap,
  ROW_NUM_IDENT_RE,
  type RowNumberTableCheck,
  tryRecoverRowNumberOrderSplit,
} from "./row-number-recovery-helpers.js";

/**
 * Prepare and validate Code Mode inputs for `sqlite_window_row_number`.
 */
export async function prepareCodeModeRowNumberCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowRowNumberInput;
  unsplitTableCandidate: string | undefined;
}> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  const pre = preprocessWindowRowNumberPreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    RowNumberCodeModeValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid windowRowNumber parameters",
      "VALIDATION_ERROR",
    );
  }

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;
  const isOrderUnset =
    rec["orderBy"] === undefined ||
    rec["orderBy"] === null ||
    (typeof rec["orderBy"] === "string" && rec["orderBy"].trim() === "");

  if (typeof rec["table"] === "string" && isOrderUnset) {
    const trimmedTbl = rec["table"].trim();
    const modMatch =
      /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
        trimmedTbl,
      );
    const modSuffix = modMatch?.[1];
    const baseRef = modMatch
      ? trimmedTbl.slice(0, modMatch.index).trim()
      : trimmedTbl;
    const dbSplit = await resolveDottedWithOptionalSchema(
      sqliteAdapter,
      baseRef,
      rec["schema"],
    );
    const split =
      dbSplit !== null
        ? {
            table: dbSplit.table,
            column: modSuffix
              ? `${dbSplit.column} ${modSuffix}`
              : dbSplit.column,
          }
        : splitRowNumberDottedRef(rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  }

  const expanded = preprocessWindowRowNumberInput(rec);
  const input = RowNumberCodeModePostPreprocessSchema.parse(expanded);
  return { input, unsplitTableCandidate };
}

/**
 * Recover explicit-schema lookup errors in Code Mode when `table.column` was split.
 */
export async function recoverNativeRowNumberExplicitSchemaErr(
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
        true,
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
export async function recoverNativeRowNumberTableLookup(
  adapter: NativeSqliteAdapter,
  initial: {
    effectiveTable: string;
    effectiveOrderBy: string;
    effectivePartitionBy: string | undefined;
  },
  unsplitTableCandidate: string | undefined,
  err: unknown,
): Promise<{
  effectiveTable: string;
  effectiveOrderBy: string;
  effectivePartitionBy: string | undefined;
  tableCheck: RowNumberTableCheck;
}> {
  const { effectiveTable, effectiveOrderBy, effectivePartitionBy } = initial;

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
        "orderBy: Invalid input: expected string, received undefined",
        "VALIDATION_ERROR",
      );
    }
  }

  if (effectiveTable.includes(".")) {
    return recoverDottedRowNumberTable(
      adapter,
      effectiveTable,
      effectiveOrderBy,
      effectivePartitionBy,
      err,
    );
  }

  const cleanSchemaCandidate = unquoteIdentifier(effectiveTable.trim());
  if (
    ROW_NUM_IDENT_RE.test(cleanSchemaCandidate) &&
    effectivePartitionBy !== undefined &&
    effectivePartitionBy.trim() !== ""
  ) {
    return recoverRowNumberPartitionSwap(
      adapter,
      cleanSchemaCandidate,
      effectiveTable,
      effectiveOrderBy,
      effectivePartitionBy,
      err,
    );
  }

  if (
    ROW_NUM_IDENT_RE.test(cleanSchemaCandidate) &&
    effectiveOrderBy.includes(".")
  ) {
    const recovered = await tryRecoverRowNumberOrderSplit(
      adapter,
      cleanSchemaCandidate,
      effectiveTable,
      effectiveOrderBy,
      effectivePartitionBy,
    );
    if (recovered !== undefined) {
      return recovered;
    }
  }

  throw err;
}

/**
 * Recover Code Mode ORDER BY failure caused by swapped positional arguments.
 */
export async function recoverNativeRowNumberOrderByErr(
  adapter: NativeSqliteAdapter,
  effectiveTable: string,
  effectiveOrderBy: string,
  effectivePartitionBy: string | undefined,
  orderErr: unknown,
): Promise<{
  effectiveTable: string;
  effectiveOrderBy: string;
  effectivePartitionBy: string | undefined;
  tableCheck: RowNumberTableCheck;
  orderByExpr: string;
}> {
  if (
    !effectiveTable.includes(".") &&
    effectivePartitionBy !== undefined &&
    effectivePartitionBy.trim() !== ""
  ) {
    const rawPart = effectivePartitionBy;
    const cleanOrderSchema = unquoteIdentifier(effectiveOrderBy.trim());
    const cleanTableSchema = unquoteIdentifier(effectiveTable.trim());
    const candidates = [
      ...(ROW_NUM_IDENT_RE.test(cleanOrderSchema)
        ? [`${cleanOrderSchema}.${effectiveTable.trim()}`]
        : []),
      ...(ROW_NUM_IDENT_RE.test(cleanTableSchema)
        ? [`${cleanTableSchema}.${effectiveOrderBy.trim()}`]
        : []),
    ];
    const resolved = await candidates.reduce<
      Promise<
        | {
            effectiveTable: string;
            effectiveOrderBy: string;
            effectivePartitionBy: string | undefined;
            tableCheck: RowNumberTableCheck;
            orderByExpr: string;
          }
        | undefined
      >
    >(async (accPromise, candidate) => {
      const prev = await accPromise;
      if (prev !== undefined) {
        return prev;
      }
      try {
        const tableCheck = await validateWindowTableExists(adapter, candidate);
        const orderByExpr = await validateOrderByColumns(
          adapter,
          candidate,
          rawPart,
        );
        return {
          effectiveTable: candidate,
          effectiveOrderBy: rawPart,
          effectivePartitionBy: undefined,
          tableCheck,
          orderByExpr,
        };
      } catch {
        return undefined;
      }
    }, Promise.resolve(undefined));
    if (resolved !== undefined) {
      return resolved;
    }
  }
  throw orderErr;
}

/**
 * Recover Code Mode PARTITION BY failure caused by swapped positional arguments.
 */
export async function recoverNativeRowNumberPartitionErr(
  adapter: NativeSqliteAdapter,
  effectiveTable: string,
  effectiveOrderBy: string,
  effectivePartitionBy: string,
  partErr: unknown,
): Promise<{
  effectiveTable: string;
  tableCheck: { schema?: string; table: string };
  orderByExpr: string;
  sanitizedPartition: string;
}> {
  const cleanPartSchema = unquoteIdentifier(effectivePartitionBy.trim());
  if (
    !effectiveTable.includes(".") &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
  ) {
    const swappedFromPartition = `${cleanPartSchema}.${effectiveTable.trim()}`;
    try {
      const tableCheck = await validateWindowTableExists(
        adapter,
        swappedFromPartition,
      );
      const orderByExpr = await validateOrderByColumns(
        adapter,
        swappedFromPartition,
        effectiveOrderBy,
      );
      return {
        effectiveTable: swappedFromPartition,
        tableCheck,
        orderByExpr,
        sanitizedPartition: "",
      };
    } catch {
      // ignore
    }
  }
  throw partErr;
}
