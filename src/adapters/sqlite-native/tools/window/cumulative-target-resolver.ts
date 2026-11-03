import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateNumericColumn,
  validateWindowTableExists,
} from "./helpers.js";

export interface PreprocessedCumulativeParams {
  aliasedParams: unknown;
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
}

export interface CumulativeWindowTargetInput {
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

export function preprocessCumulativeWindowParams(
  params: unknown,
): PreprocessedCumulativeParams {
  const aliasedParams = resolveAliases(params, {
    tableName: "table",
    name: "table",
    tbl: "table",
    valueColumn: "column",
    targetColumn: "column",
    col: "column",
    columnName: "column",
    field: "column",
    sumColumn: "column",
    totalColumn: "column",
    avgColumn: "column",
    averageColumn: "column",
    order: "orderBy",
    sort: "orderBy",
    sortBy: "orderBy",
    orderColumn: "orderBy",
    sortColumn: "orderBy",
  });
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";
  let rawSelectColumnsWasSingleString = false;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    rawSelectColumnsWasSingleString =
      typeof rec["selectColumns"] === "string" ||
      typeof rec["columns"] === "string" ||
      typeof rec["select"] === "string" ||
      typeof rec["returnColumns"] === "string" ||
      typeof rec["cols"] === "string" ||
      typeof rec["fields"] === "string" ||
      typeof rec["columnNames"] === "string" ||
      typeof rec["selectColumn"] === "string";
    const hasOrderBy =
      rec["orderBy"] !== undefined ||
      rec["order"] !== undefined ||
      rec["sort"] !== undefined ||
      rec["sortBy"] !== undefined ||
      rec["orderColumn"] !== undefined ||
      rec["sortColumn"] !== undefined;
    if (typeof rec["table"] === "string" && rec["column"] === undefined) {
      const split =
        splitDottedTableColumn(rec["table"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["table"]));
      if (split !== null) {
        unsplitTableCandidate = rec["table"];
        unsplitMissingField = "column";
        rec["table"] = split.table;
        rec["column"] = split.column;
      }
    } else if (
      typeof rec["column"] === "string" &&
      rec["table"] === undefined
    ) {
      const split =
        splitDottedTableColumn(rec["column"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["column"]));
      if (split !== null) {
        rec["table"] = split.table;
        rec["column"] = split.column;
      }
    } else if (
      typeof rec["table"] === "string" &&
      typeof rec["column"] === "string" &&
      !hasOrderBy
    ) {
      const split =
        splitDottedTableColumn(rec["table"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["table"]));
      if (split !== null) {
        unsplitTableCandidate = rec["table"];
        unsplitMissingField = "orderBy";
        rec["table"] = split.table;
        rec["orderBy"] = rec["column"];
        rec["column"] = split.column;
      }
    }
  }
  return {
    aliasedParams,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  };
}

export async function resolveCumulativeWindowTarget(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  preprocessed: Omit<PreprocessedCumulativeParams, "aliasedParams">,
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
          input.table = swappedSchemaTable;
          recovered = true;
        } catch {
          const cleanColSchema = unquoteIdentifier(input.column.trim());
          if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
            const colSchemaTable = `${cleanColSchema}.${swappedTablePart}`;
            try {
              tableCheck = await validateWindowTableExists(
                adapter,
                colSchemaTable,
              );
              input.table = colSchemaTable;
              input.column = parsedFailed.table;
              recovered = true;
            } catch {
              // fall through to dotted table.column check
            }
          }
        }
      }
      if (
        !recovered &&
        (input.partitionBy === undefined || input.selectColumns === undefined)
      ) {
        const splitTblCol =
          splitDottedTableColumn(input.table) ??
          splitDottedTableColumn(unquoteIdentifier(input.table));
        if (splitTblCol !== null) {
          let resolvedSplitTable: string | undefined;
          try {
            tableCheck = await validateWindowTableExists(
              adapter,
              splitTblCol.table,
            );
            resolvedSplitTable = splitTblCol.table;
          } catch {
            if (splitTblCol.table.includes(".")) {
              const pSub = parseTableReference(splitTblCol.table);
              if (
                pSub.schema !== undefined &&
                pSub.schema !== "" &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pSub.table)
              ) {
                const swPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pSub.schema)
                  ? pSub.schema
                  : quoteSingleIdentifier(pSub.schema);
                const swappedSub = `${pSub.table}.${swPart}`;
                try {
                  tableCheck = await validateWindowTableExists(
                    adapter,
                    swappedSub,
                  );
                  resolvedSplitTable = swappedSub;
                } catch {
                  // ignore
                }
              }
            }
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
