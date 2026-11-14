/**
 * Input & Target Resolution for sqlite_window_ntile
 *
 * Validates inputs via `NtileValidationSchema`, enforces explicit `schema`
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
import { isUnsetIdent } from "../../../sqlite/schemas/stats/percentile-corr-coercion.js";
import {
  preprocessWindowNtilePreSplit,
  splitNtileDottedRef,
  type WindowNtileInput,
} from "../../../sqlite/schemas/stats/window-ntile.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import { NtileValidationSchema } from "./schemas.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
} from "./helpers.js";

export interface ResolvedNativeNtileTarget {
  input: WindowNtileInput;
  tableCheck: { schema?: string; table: string };
  orderByExpr: string;
  sanitizedPartition: string;
}

export async function resolveNativeNtileTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<ResolvedNativeNtileTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  const pre = preprocessWindowNtilePreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    NtileValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid windowNtile parameters",
      "VALIDATION_ERROR",
    );
  }

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;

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
    return splitNtileDottedRef(rawVal);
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

  const input = NtileValidationSchema.parse(rec);
  let tableCheck: { schema?: string; table: string } | undefined;

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        input.schema,
        input.table,
        input.orderBy,
      );
      input.table = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        input.orderBy = explicitTarget.effectiveColumn;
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
      tableCheck = await validateWindowTableExists(adapter, input.table);
    } catch (err: unknown) {
      if (
        unsplitTableCandidate !== undefined &&
        (await tryValidateWindowTable(adapter, unsplitTableCandidate)) !==
          undefined
      ) {
        throw new ValidationError(
          "orderBy: Invalid input: expected string, received undefined",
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
            input.orderBy,
          );
        if (swappedRes) {
          tableCheck = swappedRes.tableCheck;
          input.table = swappedRes.resolvedTable;
          if (swappedRes.swappedCol !== undefined) {
            input.orderBy = swappedRes.swappedCol;
          }
          resolvedDotted = true;
        }
        if (!resolvedDotted) {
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
              tableCheck = candCheck;
              input.table = schemaTableCandidate;
              input.orderBy = splitTbl.column;
              resolvedDotted = true;
            }
          }
          if (
            !resolvedDotted &&
            splitTbl !== null &&
            input.partitionBy !== undefined &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquoteIdentifier(splitTbl.table))
          ) {
            for (const cand of [
              {
                table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`)}`,
                orderBy: input.partitionBy,
              },
              {
                table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.partitionBy.trim())}`)}`,
                orderBy: input.orderBy,
              },
            ]) {
              const check = await tryValidateWindowTable(adapter, cand.table);
              if (check) {
                tableCheck = check;
                input.table = cand.table;
                input.orderBy = cand.orderBy;
                Reflect.deleteProperty(input, "partitionBy");
                resolvedDotted = true;
                break;
              }
            }
          }
          if (
            !resolvedDotted &&
            input.partitionBy === undefined &&
            splitTbl !== null &&
            !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.table))
          ) {
            const tblFromCol = await tryValidateWindowTable(
              adapter,
              splitTbl.column,
            );
            if (tblFromCol) {
              try {
                await validatePartitionByColumns(
                  adapter,
                  splitTbl.column,
                  splitTbl.table,
                );
                tableCheck = tblFromCol;
                input.partitionBy = splitTbl.table;
                input.table = splitTbl.column;
                resolvedDotted = true;
              } catch {
                // ignore
              }
            }
          }
          if (!resolvedDotted && splitTbl !== null) {
            const splitRes = await resolveNativeWindowSplitTableOrSwapped(
              adapter,
              splitTbl.table,
            );
            if (splitRes !== undefined) {
              tableCheck = splitRes.tableCheck;
              try {
                await validateOrderByColumns(
                  adapter,
                  splitRes.resolvedTable,
                  splitTbl.column,
                );
                input.partitionBy ??= input.orderBy;
                input.orderBy = splitTbl.column;
              } catch {
                const combinedDottedOrder = `${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`;
                try {
                  await validateOrderByColumns(
                    adapter,
                    splitRes.resolvedTable,
                    combinedDottedOrder,
                  );
                  input.orderBy = combinedDottedOrder;
                } catch {
                  input.partitionBy ??= input.orderBy;
                  input.orderBy = splitTbl.column;
                }
              }
              input.table = splitRes.resolvedTable;
            }
          }
        }
      }
      if (
        tableCheck === undefined &&
        input.partitionBy !== undefined &&
        input.partitionBy.trim() !== ""
      ) {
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
            tableCheck = check;
            input.table = cand.table;
            if (cand.orderBy !== undefined) input.orderBy = cand.orderBy;
            Reflect.deleteProperty(input, "partitionBy");
            break;
          }
        }
      }
      if (
        tableCheck === undefined &&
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
              tableCheck = check;
              input.table = cand;
              input.orderBy = splitOrder.column;
              break;
            }
          }
        }
      }
      if (tableCheck === undefined) {
        throw err;
      }
    }
  }

  let orderByExpr: string;
  try {
    orderByExpr = await validateOrderByColumns(
      adapter,
      input.table,
      input.orderBy,
    );
  } catch (orderErr: unknown) {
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
        input.table = resolvedCandidate;
        input.orderBy = rawPart;
        Reflect.deleteProperty(input, "partitionBy");
        orderByExpr = await validateOrderByColumns(
          adapter,
          input.table,
          input.orderBy,
        );
      } else {
        throw orderErr;
      }
    } else {
      throw orderErr;
    }
  }

  let sanitizedPartition = "";
  if (input.partitionBy !== undefined && input.partitionBy !== "") {
    try {
      sanitizedPartition = await validatePartitionByColumns(
        adapter,
        input.table,
        input.partitionBy,
      );
    } catch (partErr: unknown) {
      const cleanPartSchema = unquoteIdentifier(input.partitionBy.trim());
      if (
        parseTableReference(input.table).schema === undefined &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
      ) {
        const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
        const check = await tryValidateWindowTable(
          adapter,
          swappedFromPartition,
        );
        if (!check) throw partErr;
        tableCheck = check;
        input.table = swappedFromPartition;
        Reflect.deleteProperty(input, "partitionBy");
        orderByExpr = await validateOrderByColumns(
          adapter,
          input.table,
          input.orderBy,
        );
        sanitizedPartition = "";
      } else {
        throw partErr;
      }
    }
  }

  return {
    input,
    tableCheck,
    orderByExpr,
    sanitizedPartition,
  };
}
