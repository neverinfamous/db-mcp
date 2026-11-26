import { findFirstSequential } from "./async-helpers.js";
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

interface GroupByRecoveryState {
  input: GroupByStatsInput;
  validStatType: (typeof VALID_STAT_TYPES)[number];
  unsplitTableOrColumnInput: string | undefined;
  effectiveTable: string;
  effectiveRawValueCol: string | undefined;
  effectiveGroupByCol: string | undefined;
  effectiveOrderBy: GroupByStatsInput["orderBy"];
  effectiveOrderDirection: GroupByStatsInput["orderDirection"];
}

interface GroupByRecoveredTableResult {
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveRawValueCol: string | undefined;
  effectiveGroupByCol: string | undefined;
  effectiveOrderBy: GroupByStatsInput["orderBy"];
  effectiveOrderDirection: GroupByStatsInput["orderDirection"];
}

async function tryValidateGroupByTable(
  adapter: SqliteAdapter,
  table: string,
): Promise<{ schema: string; table: string } | undefined> {
  try {
    return await validateTableExists(adapter, table);
  } catch {
    return undefined;
  }
}

async function recoverGroupByUnqualifiedWithDottedCol(
  adapter: SqliteAdapter,
  effectiveTable: string,
  colVal: string,
): Promise<
  | {
      tableCheck: { schema: string; table: string };
      effectiveTable: string;
      column: string;
    }
  | undefined
> {
  const resolvedSchemaDotted = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(effectiveTable)}.${colVal}`,
  );
  if (resolvedSchemaDotted !== null) {
    const check = await tryValidateGroupByTable(
      adapter,
      resolvedSchemaDotted.table,
    );
    if (check !== undefined) {
      return {
        tableCheck: check,
        effectiveTable: resolvedSchemaDotted.table,
        column: resolvedSchemaDotted.column,
      };
    }
  }
  const splitCol =
    splitDottedTableColumn(colVal) ??
    splitDottedTableColumn(unquoteIdentifier(colVal));
  if (splitCol === null) return undefined;
  return findFirstSequential(
    [
      `${effectiveTable}.${splitCol.table}`,
      `${splitCol.table}.${effectiveTable}`,
    ],
    async (candidate) => {
      const check = await tryValidateGroupByTable(adapter, candidate);
      return check !== undefined
        ? { tableCheck: check, effectiveTable: candidate, column: splitCol.column }
        : undefined;
    },
  );
}

async function resolveMissingValueWithGroupCol(
  adapter: SqliteAdapter,
  splitTable: string,
  splitColumn: string,
  initialTableCheck: { schema: string; table: string },
  state: GroupByRecoveryState,
  groupByCol: string,
): Promise<GroupByRecoveredTableResult> {
  let effectiveRawValueCol = state.effectiveRawValueCol;
  let effectiveGroupByCol: string | undefined = groupByCol;
  let effectiveOrderBy = state.effectiveOrderBy;
  let effectiveOrderDirection = state.effectiveOrderDirection;
  let effectiveTable = splitTable;
  let tableCheck = initialTableCheck;

  let isGrpColOnSplitTable = false;
  try {
    await validateColumnExists(adapter, splitTable, groupByCol);
    isGrpColOnSplitTable = true;
  } catch {
    // not a column on splitTable; check if it's a schema or option
  }
  if (isGrpColOnSplitTable) {
    effectiveRawValueCol = splitColumn;
  } else {
    const schemaPrefixed = await tryValidateGroupByTable(
      adapter,
      `${groupByCol}.${splitTable}`,
    );
    if (schemaPrefixed !== undefined) {
      tableCheck = schemaPrefixed;
      effectiveTable = `${groupByCol}.${splitTable}`;
      effectiveGroupByCol = splitColumn;
    } else {
      const cleanGrpOpt = unquoteIdentifier(groupByCol.trim()).toLowerCase();
      if (/^(?:asc|desc|ascending|descending)$/.test(cleanGrpOpt)) {
        effectiveOrderDirection = cleanGrpOpt.startsWith("asc") ? "asc" : "desc";
        effectiveGroupByCol = splitColumn;
      } else if (cleanGrpOpt === "value" || cleanGrpOpt === "group") {
        effectiveOrderBy = cleanGrpOpt;
        effectiveGroupByCol = splitColumn;
      } else if (cleanGrpOpt === "count" || cleanGrpOpt === "cnt") {
        effectiveGroupByCol = splitColumn;
      } else {
        effectiveRawValueCol = splitColumn;
      }
    }
  }
  return {
    tableCheck,
    effectiveTable,
    effectiveRawValueCol,
    effectiveGroupByCol,
    effectiveOrderBy,
    effectiveOrderDirection,
  };
}

async function resolveGroupBySplitOptions(
  adapter: SqliteAdapter,
  splitTable: string,
  splitColumn: string,
  initialTableCheck: { schema: string; table: string },
  state: GroupByRecoveryState,
): Promise<GroupByRecoveredTableResult> {
  const { validStatType, effectiveRawValueCol, effectiveGroupByCol } = state;
  if (
    (effectiveGroupByCol === undefined || effectiveGroupByCol === null) &&
    (effectiveRawValueCol === undefined || effectiveRawValueCol === null) &&
    validStatType === "count"
  ) {
    return {
      tableCheck: initialTableCheck,
      effectiveTable: splitTable,
      effectiveRawValueCol,
      effectiveGroupByCol: splitColumn,
      effectiveOrderBy: state.effectiveOrderBy,
      effectiveOrderDirection: state.effectiveOrderDirection,
    };
  }

  if (
    (effectiveRawValueCol === undefined || effectiveRawValueCol === null) &&
    effectiveGroupByCol !== undefined &&
    effectiveGroupByCol !== null &&
    !effectiveGroupByCol.includes(".") &&
    validStatType === "count"
  ) {
    return resolveMissingValueWithGroupCol(
      adapter,
      splitTable,
      splitColumn,
      initialTableCheck,
      state,
      effectiveGroupByCol,
    );
  }

  const nextValueCol =
    effectiveRawValueCol === undefined ||
    effectiveRawValueCol === null ||
    (validStatType !== "count" &&
      (effectiveRawValueCol === "1" || effectiveRawValueCol === "*"))
      ? splitColumn
      : effectiveRawValueCol;
  return {
    tableCheck: initialTableCheck,
    effectiveTable: splitTable,
    effectiveRawValueCol: nextValueCol,
    effectiveGroupByCol,
    effectiveOrderBy: state.effectiveOrderBy,
    effectiveOrderDirection: state.effectiveOrderDirection,
  };
}

async function recoverGroupByDottedTable(
  adapter: SqliteAdapter,
  state: GroupByRecoveryState,
): Promise<GroupByRecoveredTableResult | undefined> {
  const { effectiveTable, effectiveRawValueCol } = state;
  const splitTbl =
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  const dotIdx = effectiveTable.indexOf(".");
  const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
  const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
  const swapped = partA.includes(".")
    ? `"${unquoteIdentifier(partB).replace(/"/g, '""')}"."${unquoteIdentifier(partA).replace(/"/g, '""')}"`
    : `${partB}.${partA}`;

  const swappedCheck = await tryValidateGroupByTable(adapter, swapped);
  if (swappedCheck !== undefined) {
    return {
      ...state,
      tableCheck: swappedCheck,
      effectiveTable: swapped,
    };
  }

  if (effectiveRawValueCol !== undefined && !effectiveRawValueCol.includes(".")) {
    const resolvedSwappedDotted = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveRawValueCol)}.${effectiveTable}`,
    );
    if (resolvedSwappedDotted !== null) {
      const check = await tryValidateGroupByTable(
        adapter,
        resolvedSwappedDotted.table,
      );
      if (check !== undefined) {
        return {
          ...state,
          tableCheck: check,
          effectiveTable: resolvedSwappedDotted.table,
          effectiveRawValueCol: resolvedSwappedDotted.column,
        };
      }
    }
  }

  let split =
    (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  if (split === null) return undefined;

  let splitCheck = await tryValidateGroupByTable(adapter, split.table);
  if (splitCheck === undefined) {
    const innerSplit = splitDottedTableColumn(unquoteIdentifier(split.column));
    if (innerSplit !== null) {
      const combinedTable = `${split.table}.${innerSplit.table}`;
      splitCheck = await tryValidateGroupByTable(adapter, combinedTable);
      if (splitCheck !== undefined) {
        split = { table: combinedTable, column: innerSplit.column };
      }
    }
  }
  if (splitCheck === undefined) return undefined;
  return resolveGroupBySplitOptions(
    adapter,
    split.table,
    split.column,
    splitCheck,
    state,
  );
}

async function recoverGroupByUnqualifiedState(
  adapter: SqliteAdapter,
  state: GroupByRecoveryState,
): Promise<GroupByRecoveredTableResult | undefined> {
  if (state.effectiveRawValueCol?.includes(".") === true) {
    const match = await recoverGroupByUnqualifiedWithDottedCol(
      adapter,
      state.effectiveTable,
      state.effectiveRawValueCol,
    );
    if (match !== undefined) {
      return {
        ...state,
        tableCheck: match.tableCheck,
        effectiveTable: match.effectiveTable,
        effectiveRawValueCol: match.column,
      };
    }
  }
  if (state.effectiveGroupByCol?.includes(".") === true) {
    const match = await recoverGroupByUnqualifiedWithDottedCol(
      adapter,
      state.effectiveTable,
      state.effectiveGroupByCol,
    );
    if (match !== undefined) {
      return {
        ...state,
        tableCheck: match.tableCheck,
        effectiveTable: match.effectiveTable,
        effectiveGroupByCol: match.column,
      };
    }
  }
  return undefined;
}

export async function recoverGroupByTableTarget(
  adapter: SqliteAdapter,
  state: GroupByRecoveryState,
  tableErr: unknown,
): Promise<GroupByRecoveredTableResult> {
  if (state.unsplitTableOrColumnInput !== undefined) {
    const unsplitCheck = await tryValidateGroupByTable(
      adapter,
      state.unsplitTableOrColumnInput,
    );
    if (unsplitCheck !== undefined) {
      throw new ValidationError("table (or tableName) is required");
    }
  }

  let result: GroupByRecoveredTableResult | undefined;
  if (!state.effectiveTable.includes(".")) {
    result = await recoverGroupByUnqualifiedState(adapter, state);
  }
  if (result === undefined && state.effectiveTable.includes(".")) {
    result = await recoverGroupByDottedTable(adapter, state);
  } else if (
    result === undefined &&
    state.effectiveRawValueCol !== undefined &&
    state.effectiveRawValueCol !== "*" &&
    state.effectiveRawValueCol !== "1" &&
    !state.effectiveRawValueCol.includes(".")
  ) {
    const rawValCol = state.effectiveRawValueCol;
    result = await findFirstSequential(
      [
        `${state.effectiveTable}.${rawValCol}`,
        `${rawValCol}.${state.effectiveTable}`,
      ],
      async (candidate) => {
        const check = await tryValidateGroupByTable(adapter, candidate);
        if (check === undefined) return undefined;
        return {
          ...state,
          tableCheck: check,
          effectiveTable: candidate,
          effectiveRawValueCol:
            state.input.column !== undefined && state.input.column !== rawValCol
              ? state.input.column
              : undefined,
        };
      },
    );
  }
  if (result === undefined) throw tableErr;
  return result;
}

interface GroupByRecoveredColsResult {
  resolvedCols: string[];
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  effectiveGroupByCol: string;
  valueCol: string;
}

async function tryRecoverGroupByColsCandidate(
  adapter: SqliteAdapter,
  candidate: string,
  nextGroupByCol: string,
  nextValueCol: string,
): Promise<GroupByRecoveredColsResult | undefined> {
  try {
    const tableCheck = await validateTableExists(adapter, candidate);
    const nextCols = [nextGroupByCol];
    if (nextValueCol !== "*" && nextValueCol !== "1") {
      nextCols.push(nextValueCol);
    }
    const resolvedCols = await validateColumnsExist(adapter, candidate, nextCols);
    return {
      resolvedCols,
      effectiveTable: candidate,
      tableCheck,
      effectiveGroupByCol: nextGroupByCol,
      valueCol: nextValueCol,
    };
  } catch {
    return undefined;
  }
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
): Promise<GroupByRecoveredColsResult> {
  const {
    input,
    validStatType,
    effectiveRawValueCol,
    effectiveTable,
    effectiveGroupByCol,
    valueCol,
  } = state;
  const canRecover =
    !effectiveTable.includes(".") &&
    valueCol !== "*" &&
    valueCol !== "1" &&
    !valueCol.includes(".") &&
    validStatType === "count";
  if (!canRecover) throw colErr;

  const nextValueCol =
    input.column !== undefined && input.column !== effectiveRawValueCol
      ? input.column
      : "*";
  const byValueCol = await findFirstSequential(
    [`${valueCol}.${effectiveTable}`, `${effectiveTable}.${valueCol}`],
    (candidate) =>
      tryRecoverGroupByColsCandidate(
        adapter,
        candidate,
        effectiveGroupByCol,
        nextValueCol,
      ),
  );
  if (byValueCol !== undefined) return byValueCol;

  if (!effectiveGroupByCol.includes(".")) {
    const byGroupCol = await findFirstSequential(
      [
        `${effectiveGroupByCol}.${effectiveTable}`,
        `${effectiveTable}.${effectiveGroupByCol}`,
      ],
      (candidate) =>
        tryRecoverGroupByColsCandidate(adapter, candidate, valueCol, "*"),
    );
    if (byGroupCol !== undefined) return byGroupCol;
  }

  throw colErr;
}
