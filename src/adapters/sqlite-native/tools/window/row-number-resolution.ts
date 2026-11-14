/**
 * Input & Target Resolution for sqlite_window_row_number
 *
 * Validates inputs via `RowNumberValidationSchema`, enforces explicit `schema`
 * validation (`DATABASE_NOT_FOUND` / `INVALID_IDENTIFIER` / cross-schema
 * `TABLE_NOT_FOUND`), handles DB-aware dotted `table.column` splitting and
 * attached-DB / swapped positional recovery, and validates ORDER BY / PARTITION BY.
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
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-preprocess.js";
import {
  preprocessWindowRowNumberPreSplit,
  splitRowNumberDottedRef,
  type WindowRowNumberInput,
} from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import { RowNumberValidationSchema } from "./schemas.js";
import {
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
} from "./helpers.js";

export interface ResolvedNativeRowNumberTarget {
  input: WindowRowNumberInput;
  effectiveTable: string;
  tableCheck: { schema?: string; table: string };
  orderByExpr: string;
  sanitizedPartition: string;
}

export async function resolveNativeRowNumberTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<ResolvedNativeRowNumberTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  const pre = preprocessWindowRowNumberPreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    RowNumberValidationSchema.parse(params);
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

  const input = RowNumberValidationSchema.parse(rec);
  let effectiveTable = input.table;
  let effectiveOrderBy = input.orderBy;
  let effectivePartitionBy = input.partitionBy;
  let tableCheck: { schema?: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        input.schema,
        effectiveTable,
        effectiveOrderBy,
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        effectiveOrderBy = explicitTarget.effectiveColumn;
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
            "orderBy: Invalid input: expected string, received undefined",
            "VALIDATION_ERROR",
          );
        }
      }
      throw schemaErr;
    }
  } else {
    try {
      tableCheck = await validateWindowTableExists(adapter, effectiveTable);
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
            "orderBy: Invalid input: expected string, received undefined",
            "VALIDATION_ERROR",
          );
        }
      }
      const cleanSchemaCandidate = unquoteIdentifier(effectiveTable.trim());
      if (effectiveTable.includes(".")) {
        let recoveredCheck: { schema?: string; table: string } | undefined;
        const splitTbl =
          splitDottedTableColumn(effectiveTable) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveTable));
        const cleanOrderSchema = unquoteIdentifier(effectiveOrderBy.trim());
        if (
          splitTbl !== null &&
          effectivePartitionBy === undefined &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
        ) {
          const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
          try {
            recoveredCheck = await validateWindowTableExists(
              adapter,
              schemaTableCandidate,
            );
            effectiveTable = schemaTableCandidate;
            effectiveOrderBy = splitTbl.column;
          } catch {
            // fall through
          }
        }
        if (recoveredCheck !== undefined) {
          tableCheck = recoveredCheck;
        } else {
          const parsedFailed = parseTableReference(effectiveTable);
          if (
            parsedFailed.schema !== undefined &&
            parsedFailed.schema !== "" &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
          ) {
            const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
              parsedFailed.schema,
            )
              ? parsedFailed.schema
              : quoteSingleIdentifier(parsedFailed.schema);
            const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
            try {
              tableCheck = await validateWindowTableExists(
                adapter,
                swappedSchemaTable,
              );
              effectiveTable = swappedSchemaTable;
            } catch {
              throw err;
            }
          } else {
            throw err;
          }
        }
      } else if (
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
        effectivePartitionBy !== undefined &&
        effectivePartitionBy.trim() !== ""
      ) {
        const rawPartition = effectivePartitionBy;
        const candidateFromPartition = `${cleanSchemaCandidate}.${rawPartition.trim()}`;
        try {
          tableCheck = await validateWindowTableExists(
            adapter,
            candidateFromPartition,
          );
          effectiveTable = candidateFromPartition;
          effectivePartitionBy = undefined;
        } catch {
          const candidateFromOrder = `${cleanSchemaCandidate}.${effectiveOrderBy.trim()}`;
          try {
            tableCheck = await validateWindowTableExists(
              adapter,
              candidateFromOrder,
            );
            effectiveTable = candidateFromOrder;
            effectiveOrderBy = rawPartition;
            effectivePartitionBy = undefined;
          } catch {
            const swappedFromPartition = `${unquoteIdentifier(rawPartition.trim())}.${effectiveTable.trim()}`;
            try {
              tableCheck = await validateWindowTableExists(
                adapter,
                swappedFromPartition,
              );
              effectiveTable = swappedFromPartition;
              effectivePartitionBy = undefined;
            } catch {
              throw err;
            }
          }
        }
      } else if (
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
        effectiveOrderBy.includes(".")
      ) {
        const splitOrder =
          splitDottedTableColumn(effectiveOrderBy) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveOrderBy));
        if (splitOrder !== null) {
          const candidateFromOrderSplit = `${cleanSchemaCandidate}.${splitOrder.table}`;
          try {
            tableCheck = await validateWindowTableExists(
              adapter,
              candidateFromOrderSplit,
            );
            effectiveTable = candidateFromOrderSplit;
            effectiveOrderBy = splitOrder.column;
          } catch {
            const swappedFromOrderSplit = `${unquoteIdentifier(splitOrder.table)}.${effectiveTable.trim()}`;
            try {
              tableCheck = await validateWindowTableExists(
                adapter,
                swappedFromOrderSplit,
              );
              effectiveTable = swappedFromOrderSplit;
              effectiveOrderBy = splitOrder.column;
            } catch {
              throw err;
            }
          }
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
  }

  let orderByExpr: string;
  try {
    orderByExpr = await validateOrderByColumns(
      adapter,
      effectiveTable,
      effectiveOrderBy,
    );
  } catch (orderErr: unknown) {
    if (
      !effectiveTable.includes(".") &&
      effectivePartitionBy !== undefined &&
      effectivePartitionBy.trim() !== ""
    ) {
      const rawPart = effectivePartitionBy;
      const cleanOrderSchema = unquoteIdentifier(effectiveOrderBy.trim());
      const cleanTableSchema = unquoteIdentifier(effectiveTable.trim());
      const swappedFromOrder = `${cleanOrderSchema}.${effectiveTable.trim()}`;
      const candidateFromOrder = `${cleanTableSchema}.${effectiveOrderBy.trim()}`;
      let resolvedCandidate: string | undefined;
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)) {
        try {
          tableCheck = await validateWindowTableExists(
            adapter,
            swappedFromOrder,
          );
          resolvedCandidate = swappedFromOrder;
        } catch {
          // ignore
        }
      }
      if (
        resolvedCandidate === undefined &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
      ) {
        try {
          tableCheck = await validateWindowTableExists(
            adapter,
            candidateFromOrder,
          );
          resolvedCandidate = candidateFromOrder;
        } catch {
          // ignore
        }
      }
      if (resolvedCandidate !== undefined) {
        effectiveTable = resolvedCandidate;
        effectiveOrderBy = rawPart;
        effectivePartitionBy = undefined;
        orderByExpr = await validateOrderByColumns(
          adapter,
          effectiveTable,
          effectiveOrderBy,
        );
      } else {
        throw orderErr;
      }
    } else {
      throw orderErr;
    }
  }

  let sanitizedPartition = "";
  if (effectivePartitionBy !== undefined && effectivePartitionBy !== "") {
    try {
      sanitizedPartition = await validatePartitionByColumns(
        adapter,
        effectiveTable,
        effectivePartitionBy,
      );
    } catch (partErr: unknown) {
      const cleanPartSchema = unquoteIdentifier(effectivePartitionBy.trim());
      if (
        !effectiveTable.includes(".") &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
      ) {
        const swappedFromPartition = `${cleanPartSchema}.${effectiveTable.trim()}`;
        try {
          tableCheck = await validateWindowTableExists(
            adapter,
            swappedFromPartition,
          );
          effectiveTable = swappedFromPartition;
          effectivePartitionBy = undefined;
          orderByExpr = await validateOrderByColumns(
            adapter,
            effectiveTable,
            effectiveOrderBy,
          );
          sanitizedPartition = "";
        } catch {
          throw partErr;
        }
      } else {
        throw partErr;
      }
    }
  }

  return {
    input,
    effectiveTable,
    tableCheck,
    orderByExpr,
    sanitizedPartition,
  };
}
