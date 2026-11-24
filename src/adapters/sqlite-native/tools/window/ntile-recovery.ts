/**
 * Code Mode input preparation and table/clause recovery helpers for
 * `sqlite_window_ntile`.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-direct-preprocess.js";
import { isUnsetIdent } from "../../../sqlite/schemas/stats/percentile-corr-coercion.js";
import {
  preprocessWindowNtileInput,
  preprocessWindowNtilePreSplit,
  type WindowNtileInput,
} from "../../../sqlite/schemas/stats/window-ntile.js";
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  NtileCodeModePostPreprocessSchema,
  NtileCodeModeValidationSchema,
} from "./schemas.js";
import { tryValidateWindowTable, validateOrderByColumns } from "./helpers.js";
import {
  findFirstValidNtileCandidate,
  NTILE_IDENT_RE,
  type NtileTableCheck,
  splitNtileOrderRefWithDb,
  tryRecoverDottedNtileTable,
} from "./ntile-recovery-helpers.js";

/**
 * Prepare and validate Code Mode inputs for `sqlite_window_ntile`.
 */
export async function prepareCodeModeNtileCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowNtileInput;
  unsplitTableCandidate: string | undefined;
}> {
  const pre = preprocessWindowNtilePreSplit(params);
  if (pre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowNtile parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  if (!isRecord(pre)) {
    NtileCodeModeValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid windowNtile parameters",
      "VALIDATION_ERROR",
    );
  }

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;

  if (typeof rec["table"] === "string" && isUnsetIdent(rec["orderBy"])) {
    const split = await splitNtileOrderRefWithDb(
      adapter,
      rec["schema"],
      rec["table"],
    );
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
    const split = await splitNtileOrderRefWithDb(
      adapter,
      rec["schema"],
      rec["orderBy"],
    );
    if (split !== null) {
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  }

  const expanded = preprocessWindowNtileInput(rec);
  if (expanded === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowNtile parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  const input = NtileCodeModePostPreprocessSchema.parse(expanded);
  return { input, unsplitTableCandidate };
}

/**
 * Recover explicit-schema lookup errors in Code Mode when `table.column` was split.
 */
export async function recoverNativeNtileExplicitSchemaErr(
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
    const sqliteAdapter = asSqliteAdapter(adapter);
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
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

const tryRecoverPartitionSwapNtile = async (
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  cleanSchemaCandidate: string,
): Promise<NtileTableCheck | undefined> => {
  if (input.partitionBy === undefined || input.partitionBy.trim() === "") {
    return undefined;
  }
  const rawPartition = input.partitionBy;
  const cleanPartSchema = unquoteIdentifier(rawPartition.trim());
  const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
  const candidates: { table: string; orderBy?: string }[] = [
    ...(NTILE_IDENT_RE.test(cleanSchemaCandidate)
      ? [
          { table: `${cleanSchemaCandidate}.${rawPartition.trim()}` },
          {
            table: `${cleanSchemaCandidate}.${input.orderBy.trim()}`,
            orderBy: rawPartition,
          },
        ]
      : []),
    ...(NTILE_IDENT_RE.test(cleanPartSchema)
      ? [{ table: `${cleanPartSchema}.${input.table.trim()}` }]
      : []),
    ...(NTILE_IDENT_RE.test(cleanOrderSchema)
      ? [
          {
            table: `${cleanOrderSchema}.${input.table.trim()}`,
            orderBy: rawPartition,
          },
        ]
      : []),
  ];
  const match = await findFirstValidNtileCandidate(adapter, candidates);
  if (match === undefined) {
    return undefined;
  }
  input.table = match.candidate.table;
  if (match.candidate.orderBy !== undefined) {
    input.orderBy = match.candidate.orderBy;
  }
  Reflect.deleteProperty(input, "partitionBy");
  return match.check;
};

const tryRecoverDottedOrderNtile = async (
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  cleanSchemaCandidate: string,
): Promise<NtileTableCheck | undefined> => {
  if (
    !NTILE_IDENT_RE.test(cleanSchemaCandidate) ||
    !input.orderBy.includes(".")
  ) {
    return undefined;
  }
  const splitOrder =
    splitDottedTableColumn(input.orderBy) ??
    splitDottedTableColumn(unquoteIdentifier(input.orderBy));
  if (splitOrder === null) {
    return undefined;
  }
  const match = await findFirstValidNtileCandidate(adapter, [
    { table: `${cleanSchemaCandidate}.${splitOrder.table}` },
    { table: `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}` },
  ]);
  if (match === undefined) {
    return undefined;
  }
  input.table = match.candidate.table;
  input.orderBy = splitOrder.column;
  return match.check;
};

/**
 * Recover table lookup failures in Code Mode for dotted / swapped / attached DB targets.
 */
export async function recoverNativeNtileTableLookup(
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  unsplitTableCandidate: string | undefined,
  err: unknown,
): Promise<NtileTableCheck> {
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateWindowTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      "orderBy: Invalid input: expected string, received undefined",
      "VALIDATION_ERROR",
    );
  }
  if (input.table.includes(".")) {
    const dottedCheck = await tryRecoverDottedNtileTable(adapter, input);
    if (dottedCheck !== undefined) {
      return dottedCheck;
    }
  }
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
  const swappedCheck = await tryRecoverPartitionSwapNtile(
    adapter,
    input,
    cleanSchemaCandidate,
  );
  if (swappedCheck !== undefined) {
    return swappedCheck;
  }
  const dottedOrderCheck = await tryRecoverDottedOrderNtile(
    adapter,
    input,
    cleanSchemaCandidate,
  );
  if (dottedOrderCheck !== undefined) {
    return dottedOrderCheck;
  }
  throw err;
}

/**
 * Recover Code Mode `orderBy` validation failure via swapped schema+table args.
 */
export async function recoverNativeNtileOrderErr(
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  orderErr: unknown,
): Promise<{
  tableCheck?: NtileTableCheck;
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
      ...(NTILE_IDENT_RE.test(cleanOrderSchema)
        ? [{ table: `${cleanOrderSchema}.${input.table.trim()}` }]
        : []),
      ...(NTILE_IDENT_RE.test(cleanTableSchema)
        ? [{ table: `${cleanTableSchema}.${input.orderBy.trim()}` }]
        : []),
    ];
    const match = await findFirstValidNtileCandidate(adapter, candidates);
    if (match !== undefined) {
      input.table = match.candidate.table;
      input.orderBy = rawPart;
      Reflect.deleteProperty(input, "partitionBy");
      const orderByExpr = await validateOrderByColumns(
        adapter,
        input.table,
        input.orderBy,
      );
      return { tableCheck: match.check, orderByExpr };
    }
  }
  throw orderErr;
}

/**
 * Recover Code Mode `partitionBy` validation failure via swapped schema.table.
 */
export async function recoverNativeNtilePartitionErr(
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  partErr: unknown,
): Promise<{
  tableCheck: NtileTableCheck;
  orderByExpr: string;
}> {
  if (
    input.partitionBy !== undefined &&
    parseTableReference(input.table).schema === undefined
  ) {
    const cleanPartSchema = unquoteIdentifier(input.partitionBy.trim());
    if (NTILE_IDENT_RE.test(cleanPartSchema)) {
      const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
      const check = await tryValidateWindowTable(adapter, swappedFromPartition);
      if (check) {
        input.table = swappedFromPartition;
        Reflect.deleteProperty(input, "partitionBy");
        const orderByExpr = await validateOrderByColumns(
          adapter,
          input.table,
          input.orderBy,
        );
        return { tableCheck: check, orderByExpr };
      }
    }
  }
  throw partErr;
}
