/**
 * Input & Target Resolution for sqlite_window_lag_lead
 *
 * Validates inputs via `LagLeadValidationSchema`, enforces explicit `schema`
 * validation (`DATABASE_NOT_FOUND` / `INVALID_IDENTIFIER` / cross-schema
 * `TABLE_NOT_FOUND`), handles DB-aware dotted `table.column` splitting and
 * attached-DB / swapped positional recovery, and validates target/ORDER BY/PARTITION BY.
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
import { isUnsetIdent } from "../../../sqlite/schemas/stats/percentile-corr-coercion.js";
import {
  preprocessWindowLagLeadPreSplit,
  wasLagLeadSelectColumnsSingleString,
  type WindowLagLeadInput,
} from "../../../sqlite/schemas/stats/window-lag-lead.js";
import { splitRowNumberDottedRef } from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import { LagLeadValidationSchema } from "./schemas.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
} from "./helpers.js";

export interface ResolvedNativeLagLeadTarget {
  input: WindowLagLeadInput;
  normalizedDirection: string;
  tableCheck: { schema?: string; table: string };
  resolvedCol: string;
  orderByExpr: string;
  sanitizedPartition: string;
}

export async function resolveNativeLagLeadTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<ResolvedNativeLagLeadTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  const rawSelectColumnsWasSingleString =
    wasLagLeadSelectColumnsSingleString(params);
  const pre = preprocessWindowLagLeadPreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    LagLeadValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid windowLagLead parameters",
      "VALIDATION_ERROR",
    );
  }

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";

  const splitRefWithDb = async (
    rawVal: string,
  ): Promise<{ table: string; column: string } | null> => {
    const dbSplit = await resolveDottedWithOptionalSchema(
      sqliteAdapter,
      rawVal.trim(),
      rec["schema"],
    );
    return dbSplit ?? splitRowNumberDottedRef(rawVal);
  };

  const splitOrderRefWithDb = async (
    rawVal: string,
  ): Promise<{ table: string; column: string } | null> => {
    const trimmed = rawVal.trim();
    const modMatch =
      /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
        trimmed,
      );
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

  const isTableUnset = isUnsetIdent(rec["table"]);
  const isColumnUnset = isUnsetIdent(rec["column"]);
  const isOrderUnset = isUnsetIdent(rec["orderBy"]);

  if (typeof rec["table"] === "string" && isColumnUnset) {
    const split = await splitRefWithDb(rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      unsplitMissingField = "column";
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (typeof rec["column"] === "string" && isTableUnset) {
    const split = await splitRefWithDb(rec["column"]);
    if (split !== null) {
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (
    typeof rec["table"] === "string" &&
    !isColumnUnset &&
    isOrderUnset
  ) {
    const split = await splitRefWithDb(rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      unsplitMissingField = "orderBy";
      rec["table"] = split.table;
      rec["orderBy"] = rec["column"];
      rec["column"] = split.column;
    }
  }

  if (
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

  const input = LagLeadValidationSchema.parse(rec);
  const normalizedDirection = input.direction.toLowerCase();

  const applyLagLeadSchemaShift = async (
    resolvedTableRef: string,
  ): Promise<void> => {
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
    if (typeof input.defaultValue === "string") {
      try {
        await validateColumnInTable(adapter, input.table, input.defaultValue);
        input.partitionBy = input.defaultValue;
        input.defaultValue = undefined;
      } catch {
        // defaultValue is a literal string fallback, not a partition column
      }
    }
    if (
      input.partitionBy === undefined &&
      rawSelectColumnsWasSingleString &&
      input.selectColumns?.length === 1 &&
      input.selectColumns[0] !== undefined
    ) {
      const candidatePart = input.selectColumns[0];
      try {
        await validateColumnInTable(adapter, input.table, candidatePart);
        input.partitionBy = candidatePart;
        input.selectColumns = undefined;
      } catch {
        // keep selectColumns as-is
      }
    }
  };

  let tableCheck: { schema?: string; table: string } | undefined;

  if (input.schema !== undefined) {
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
      if (
        unsplitTableCandidate !== undefined &&
        (await tryValidateWindowTable(adapter, unsplitTableCandidate)) !==
          undefined
      ) {
        throw new ValidationError(
          `${unsplitMissingField}: Invalid input: expected string, received undefined`,
          "VALIDATION_ERROR",
        );
      }
      const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
      if (input.table.includes(".")) {
        let resolvedDotted = false;
        const swappedRes =
          await tryResolveNativeWindowDottedSwappedOrSchemaCol(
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
          resolvedDotted = true;
        }
        if (!resolvedDotted) {
          const splitTbl =
            splitDottedTableColumn(input.table) ??
            splitDottedTableColumn(unquoteIdentifier(input.table));
          const cleanColSchema = unquoteIdentifier(input.column.trim());
          if (
            splitTbl !== null &&
            input.partitionBy === undefined &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
          ) {
            const schemaTableCandidate = `${cleanColSchema}.${splitTbl.table}`;
            const candCheck = await tryValidateWindowTable(
              adapter,
              schemaTableCandidate,
            );
            if (candCheck) {
              tableCheck = candCheck;
              input.table = schemaTableCandidate;
              input.column = splitTbl.column;
              resolvedDotted = true;
            }
          }
          if (
            !resolvedDotted &&
            splitTbl !== null &&
            input.partitionBy !== undefined &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquoteIdentifier(splitTbl.table))
          ) {
            const recombinedTable = `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.column.trim())}`)}`;
            const recombinedCheck = await tryValidateWindowTable(
              adapter,
              recombinedTable,
            );
            if (recombinedCheck) {
              tableCheck = recombinedCheck;
              await applyLagLeadSchemaShift(recombinedTable);
              resolvedDotted = true;
            }
          }
          if (!resolvedDotted && splitTbl !== null) {
            const splitRes = await resolveNativeWindowSplitTableOrSwapped(
              adapter,
              splitTbl.table,
            );
            if (splitRes !== undefined) {
              tableCheck = splitRes.tableCheck;
              const maskedOrder = input.orderBy
                .trim()
                .replace(
                  /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                  "col",
                );
              if (/\S+\s+(?:asc|desc|nulls)\b/i.test(maskedOrder)) {
                input.partitionBy ??= input.column;
              } else {
                input.partitionBy ??= input.orderBy;
                input.orderBy = input.column;
              }
              input.column = splitTbl.column;
              input.table = splitRes.resolvedTable;
            }
          }
        }
      }
      if (
        tableCheck === undefined &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
        input.column.includes(".")
      ) {
        const splitCol =
          splitDottedTableColumn(input.column) ??
          splitDottedTableColumn(unquoteIdentifier(input.column));
        if (splitCol !== null) {
          for (const cand of [
            `${cleanSchemaCandidate}.${splitCol.table.trim()}`,
            `${unquoteIdentifier(splitCol.table)}.${input.table.trim()}`,
          ]) {
            const check = await tryValidateWindowTable(adapter, cand);
            if (check) {
              tableCheck = check;
              input.table = cand;
              input.column = splitCol.column;
              break;
            }
          }
        }
      }
      if (
        tableCheck === undefined &&
        input.partitionBy !== undefined &&
        input.partitionBy.trim() !== ""
      ) {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        const candidates = [
          ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate)
            ? [`${cleanSchemaCandidate}.${input.column.trim()}`]
            : []),
          ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
            ? [`${cleanColSchema}.${input.table.trim()}`]
            : []),
        ];
        for (const cand of candidates) {
          const check = await tryValidateWindowTable(adapter, cand);
          if (check) {
            tableCheck = check;
            await applyLagLeadSchemaShift(cand);
            break;
          }
        }
      }
      if (tableCheck === undefined) {
        throw err;
      }
    }
  }

  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnInTable(
      adapter,
      input.table,
      input.column,
    );
  } catch (colErr: unknown) {
    if (
      parseTableReference(input.table).schema === undefined &&
      input.partitionBy !== undefined &&
      input.partitionBy.trim() !== ""
    ) {
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      const cleanTableSchema = unquoteIdentifier(input.table.trim());
      const candidates = [
        ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
          ? [`${cleanColSchema}.${input.table.trim()}`]
          : []),
        ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
          ? [`${cleanTableSchema}.${input.column.trim()}`]
          : []),
      ];
      let resolvedCandidate: string | undefined;
      for (const cand of candidates) {
        const check = await tryValidateWindowTable(adapter, cand);
        if (check) {
          tableCheck = check;
          resolvedCandidate = cand;
          break;
        }
      }
      if (resolvedCandidate !== undefined) {
        await applyLagLeadSchemaShift(resolvedCandidate);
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

  const orderByExpr = await validateOrderByColumns(
    adapter,
    input.table,
    input.orderBy,
  );
  const sanitizedPartition =
    input.partitionBy !== undefined && input.partitionBy !== ""
      ? await validatePartitionByColumns(
          adapter,
          input.table,
          input.partitionBy,
        )
      : "";

  return {
    input,
    normalizedDirection,
    tableCheck,
    resolvedCol,
    orderByExpr,
    sanitizedPartition,
  };
}
