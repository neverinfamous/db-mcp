import {
  validateColumnExists,
  validateColumnsExist,
  validateTableExists,
  type VALID_STAT_TYPES,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import type { GroupByStatsInput } from "./group-by-resolution.js";

export async function recoverGroupByTableTarget(
  adapter: SqliteAdapter,
  state: {
    input: GroupByStatsInput;
    validStatType: (typeof VALID_STAT_TYPES)[number];
    unsplitTableOrColumnInput: string | undefined;
    effectiveTable: string;
    effectiveRawValueCol: string | undefined;
    effectiveGroupByCol: string | undefined;
    effectiveOrderBy: GroupByStatsInput["orderBy"];
    effectiveOrderDirection: GroupByStatsInput["orderDirection"];
  },
  tableErr: unknown,
): Promise<{
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveRawValueCol: string | undefined;
  effectiveGroupByCol: string | undefined;
  effectiveOrderBy: GroupByStatsInput["orderBy"];
  effectiveOrderDirection: GroupByStatsInput["orderDirection"];
}> {
  const { input, validStatType, unsplitTableOrColumnInput } = state;
  let {
    effectiveTable,
    effectiveRawValueCol,
    effectiveGroupByCol,
    effectiveOrderBy,
    effectiveOrderDirection,
  } = state;

  if (unsplitTableOrColumnInput !== undefined) {
    let unsplitTableExists = false;
    try {
      await validateTableExists(adapter, unsplitTableOrColumnInput);
      unsplitTableExists = true;
    } catch {
      // ignore
    }
    if (unsplitTableExists) {
      throw new ValidationError("table (or tableName) is required");
    }
  }

  let recovered: { schema: string; table: string } | undefined;
  if (!effectiveTable.includes(".")) {
    if (effectiveRawValueCol?.includes(".") === true) {
      const resolvedSchemaDotted = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveTable)}.${effectiveRawValueCol}`,
      );
      if (resolvedSchemaDotted !== null) {
        try {
          recovered = await validateTableExists(
            adapter,
            resolvedSchemaDotted.table,
          );
          effectiveTable = resolvedSchemaDotted.table;
          effectiveRawValueCol = resolvedSchemaDotted.column;
        } catch {
          // ignore
        }
      }
      const splitVal =
        !recovered
          ? (splitDottedTableColumn(effectiveRawValueCol) ??
            splitDottedTableColumn(unquoteIdentifier(effectiveRawValueCol)))
          : null;
      if (splitVal !== null) {
        for (const candidate of [
          `${effectiveTable}.${splitVal.table}`,
          `${splitVal.table}.${effectiveTable}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, candidate);
            effectiveTable = candidate;
            effectiveRawValueCol = splitVal.column;
            break;
          } catch {
            // try next candidate
          }
        }
      }
    }
    if (!recovered && effectiveGroupByCol?.includes(".") === true) {
      const resolvedSchemaDotted = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveTable)}.${effectiveGroupByCol}`,
      );
      if (resolvedSchemaDotted !== null) {
        try {
          recovered = await validateTableExists(
            adapter,
            resolvedSchemaDotted.table,
          );
          effectiveTable = resolvedSchemaDotted.table;
          effectiveGroupByCol = resolvedSchemaDotted.column;
        } catch {
          // ignore
        }
      }
      const splitGrp =
        !recovered
          ? (splitDottedTableColumn(effectiveGroupByCol) ??
            splitDottedTableColumn(unquoteIdentifier(effectiveGroupByCol)))
          : null;
      if (splitGrp !== null) {
        for (const candidate of [
          `${effectiveTable}.${splitGrp.table}`,
          `${splitGrp.table}.${effectiveTable}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, candidate);
            effectiveTable = candidate;
            effectiveGroupByCol = splitGrp.column;
            break;
          } catch {
            // try next candidate
          }
        }
      }
    }
  }
  if (!recovered && effectiveTable.includes(".")) {
    const splitTbl =
      splitDottedTableColumn(effectiveTable) ??
      splitDottedTableColumn(unquoteIdentifier(effectiveTable));
    const dotIdx = effectiveTable.indexOf(".");
    const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
    const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
    const swapped = partA.includes(".")
      ? `"${unquoteIdentifier(partB)}"."${unquoteIdentifier(partA).replace(/"/g, '""')}"`
      : `${partB}.${partA}`;
    try {
      recovered = await validateTableExists(adapter, swapped);
      effectiveTable = swapped;
    } catch {
      if (
        effectiveRawValueCol !== undefined &&
        !effectiveRawValueCol.includes(".")
      ) {
        const resolvedSwappedDotted = await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(effectiveRawValueCol)}.${effectiveTable}`,
        );
        if (resolvedSwappedDotted !== null) {
          try {
            recovered = await validateTableExists(
              adapter,
              resolvedSwappedDotted.table,
            );
            effectiveTable = resolvedSwappedDotted.table;
            effectiveRawValueCol = resolvedSwappedDotted.column;
          } catch {
            // ignore
          }
        }
      }
      let split = !recovered
        ? ((await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
          splitDottedTableColumn(effectiveTable) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveTable)))
        : null;
      if (split !== null) {
        try {
          recovered = await validateTableExists(adapter, split.table);
        } catch {
          const innerSplit = splitDottedTableColumn(
            unquoteIdentifier(split.column),
          );
          if (innerSplit !== null) {
            const combinedTable = `${split.table}.${innerSplit.table}`;
            try {
              recovered = await validateTableExists(adapter, combinedTable);
              split = {
                table: combinedTable,
                column: innerSplit.column,
              };
            } catch {
              // ignore
            }
          }
        }
        if (recovered) {
          effectiveTable = split.table;
          if (
            (effectiveGroupByCol === undefined ||
              effectiveGroupByCol === null) &&
            (effectiveRawValueCol === undefined ||
              effectiveRawValueCol === null) &&
            validStatType === "count"
          ) {
            effectiveGroupByCol = split.column;
          } else if (
            (effectiveRawValueCol === undefined ||
              effectiveRawValueCol === null) &&
            effectiveGroupByCol !== undefined &&
            effectiveGroupByCol !== null &&
            !effectiveGroupByCol.includes(".") &&
            validStatType === "count"
          ) {
            let isGrpColOnSplitTable = false;
            try {
              await validateColumnExists(
                adapter,
                split.table,
                effectiveGroupByCol,
              );
              isGrpColOnSplitTable = true;
            } catch {
              // not a column on split.table; check if it's a schema
            }
            if (isGrpColOnSplitTable) {
              effectiveRawValueCol = split.column;
            } else {
              try {
                recovered = await validateTableExists(
                  adapter,
                  `${effectiveGroupByCol}.${split.table}`,
                );
                effectiveTable = `${effectiveGroupByCol}.${split.table}`;
                effectiveGroupByCol = split.column;
              } catch {
                const cleanGrpOpt = unquoteIdentifier(
                  effectiveGroupByCol.trim(),
                ).toLowerCase();
                if (/^(?:asc|desc|ascending|descending)$/.test(cleanGrpOpt)) {
                  effectiveOrderDirection = cleanGrpOpt.startsWith("asc")
                    ? "asc"
                    : "desc";
                  effectiveGroupByCol = split.column;
                } else if (cleanGrpOpt === "value" || cleanGrpOpt === "group") {
                  effectiveOrderBy = cleanGrpOpt;
                  effectiveGroupByCol = split.column;
                } else if (cleanGrpOpt === "count" || cleanGrpOpt === "cnt") {
                  effectiveGroupByCol = split.column;
                } else {
                  effectiveRawValueCol = split.column;
                }
              }
            }
          } else if (
            effectiveRawValueCol === undefined ||
            effectiveRawValueCol === null ||
            (validStatType !== "count" &&
              (effectiveRawValueCol === "1" || effectiveRawValueCol === "*"))
          ) {
            effectiveRawValueCol = split.column;
          }
        }
      }
    }
  } else if (
    !recovered &&
    effectiveRawValueCol !== undefined &&
    effectiveRawValueCol !== "*" &&
    effectiveRawValueCol !== "1" &&
    !effectiveRawValueCol.includes(".")
  ) {
    for (const candidate of [
      `${effectiveTable}.${effectiveRawValueCol}`,
      `${effectiveRawValueCol}.${effectiveTable}`,
    ]) {
      try {
        recovered = await validateTableExists(adapter, candidate);
        effectiveTable = candidate;
        effectiveRawValueCol =
          input.column !== undefined && input.column !== effectiveRawValueCol
            ? input.column
            : undefined;
        break;
      } catch {
        // try next candidate
      }
    }
  }
  if (!recovered) throw tableErr;

  return {
    tableCheck: recovered,
    effectiveTable,
    effectiveRawValueCol,
    effectiveGroupByCol,
    effectiveOrderBy,
    effectiveOrderDirection,
  };
}

export async function recoverGroupByColumns(
  adapter: SqliteAdapter,
  state: {
    input: GroupByStatsInput;
    validStatType: (typeof VALID_STAT_TYPES)[number];
    effectiveTable: string;
    tableCheck: { schema: string; table: string };
    effectiveRawValueCol: string | undefined;
    effectiveGroupByCol: string;
    valueCol: string;
  },
  colErr: unknown,
): Promise<{
  resolvedCols: string[];
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  effectiveGroupByCol: string;
  valueCol: string;
}> {
  const { input, validStatType, effectiveRawValueCol } = state;
  let { effectiveTable, tableCheck, effectiveGroupByCol, valueCol } = state;
  let recoveredCols: string[] | undefined;

  if (
    !effectiveTable.includes(".") &&
    valueCol !== "*" &&
    valueCol !== "1" &&
    !valueCol.includes(".") &&
    validStatType === "count"
  ) {
    for (const candidate of [
      `${valueCol}.${effectiveTable}`,
      `${effectiveTable}.${valueCol}`,
    ]) {
      try {
        const recoveredTable = await validateTableExists(adapter, candidate);
        const nextValueCol =
          input.column !== undefined && input.column !== effectiveRawValueCol
            ? input.column
            : "*";
        const nextCols = [effectiveGroupByCol];
        if (nextValueCol !== "*" && nextValueCol !== "1") {
          nextCols.push(nextValueCol);
        }
        recoveredCols = await validateColumnsExist(
          adapter,
          candidate,
          nextCols,
        );
        effectiveTable = candidate;
        tableCheck = recoveredTable;
        valueCol = nextValueCol;
        break;
      } catch {
        // try next candidate
      }
    }
    if (!recoveredCols && !effectiveGroupByCol.includes(".")) {
      for (const candidate of [
        `${effectiveGroupByCol}.${effectiveTable}`,
        `${effectiveTable}.${effectiveGroupByCol}`,
      ]) {
        try {
          const recoveredTable = await validateTableExists(adapter, candidate);
          const nextGroupByCol = valueCol;
          const nextCols = [nextGroupByCol];
          recoveredCols = await validateColumnsExist(
            adapter,
            candidate,
            nextCols,
          );
          effectiveTable = candidate;
          tableCheck = recoveredTable;
          effectiveGroupByCol = nextGroupByCol;
          valueCol = "*";
          break;
        } catch {
          // try next candidate
        }
      }
    }
  }
  if (!recoveredCols) throw colErr;
  return {
    resolvedCols: recoveredCols,
    effectiveTable,
    tableCheck,
    effectiveGroupByCol,
    valueCol,
  };
}
