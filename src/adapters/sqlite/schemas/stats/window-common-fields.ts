/**
 * Shared Window Schema Field Groups & Order-By Table Promotion Helper
 *
 * Reusable optional field descriptors and dotted `orderBy` table-promotion
 * helper shared across dual-schema window tools (`window-rank.ts`,
 * `window-lag-lead.ts`, and future window migrations).
 */

import { z } from "zod";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { statsNullToUndefined } from "./basic-count-preprocess.js";
import { coerceStatsNumber, isUnsetIdent } from "./percentile-corr-coercion.js";
import {
  LimitIntOptionalSchema,
  coerceSelectColumns,
} from "./topn-and-distinct.js";
import {
  coerceWindowClauseField,
  splitRowNumberDottedRef,
} from "./window-row-number.js";

export const WINDOW_COLUMN_CANDIDATE_KEYS = [
  "column",
  "col",
  "columnName",
  "targetColumn",
  "valueColumn",
  "field",
] as const;

export const WINDOW_CUMULATIVE_COLUMN_CANDIDATE_KEYS = [
  ...WINDOW_COLUMN_CANDIDATE_KEYS,
  "sumColumn",
  "totalColumn",
  "avgColumn",
  "averageColumn",
] as const;

export const WINDOW_ORDER_CANDIDATE_KEYS = [
  "orderBy",
  "order",
  "sort",
  "sortBy",
  "orderColumn",
  "sortColumn",
] as const;

export const WINDOW_PARTITION_CANDIDATE_KEYS = [
  "partitionBy",
  "partition",
  "partitionColumn",
  "groupBy",
  "groupByColumn",
  "groupColumn",
] as const;

export const WINDOW_SELECT_COL_KEYS = [
  "selectColumns",
  "columns",
  "includeColumns",
  "select",
  "returnColumns",
  "cols",
  "fields",
  "columnNames",
  "selectColumn",
] as const;

export function qualifyBuiltinSchemaPrefix(
  rawSchemaTbl: string,
  splitTable: string,
): string {
  const cleanSchema = unquoteIdentifier(rawSchemaTbl.trim()).trim();
  const rawTbl = splitTable.trim();
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
    /^["'`[].*["'`\]]$/.test(rawTbl)
    ? `${cleanSchema}.${rawTbl}`
    : `${cleanSchema}.${quoteSingleIdentifier(unquoteIdentifier(rawTbl))}`;
}

export function deriveWindowTableFromOrderBy(
  obj: Record<string, unknown>,
): void {
  const isMissingTable = isUnsetIdent(obj["table"]);
  const rawTableStr = typeof obj["table"] === "string" ? obj["table"] : "";
  const isSchemaOnlyTable =
    rawTableStr !== "" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(rawTableStr.trim()).trim());
  if (
    (!isMissingTable && !isSchemaOnlyTable) ||
    typeof obj["orderBy"] !== "string"
  ) {
    return;
  }
  const rawOrder = obj["orderBy"].trim();
  const maskedOrder = rawOrder.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    (m) => "x".repeat(m.length),
  );
  const commaIdx = maskedOrder.indexOf(",");
  if (commaIdx === -1) {
    const splitOrder = splitRowNumberDottedRef(rawOrder);
    if (
      splitOrder !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitOrder.table.trim()).trim(),
        ))
    ) {
      obj["table"] =
        isSchemaOnlyTable && isUnsetIdent(obj["schema"])
          ? qualifyBuiltinSchemaPrefix(rawTableStr, splitOrder.table)
          : splitOrder.table;
      obj["orderBy"] = splitOrder.column;
    }
    return;
  }

  const firstClause = rawOrder.slice(0, commaIdx).trim();
  const firstColOnly = firstClause.replace(
    /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
    "",
  );
  const unquotedFirstClause = unquoteIdentifier(firstClause);
  const unquotedFirstColOnly = unquotedFirstClause.replace(
    /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
    "",
  );
  const splitFirst =
    splitRowNumberDottedRef(firstColOnly) ??
    splitRowNumberDottedRef(unquotedFirstColOnly);
  if (
    splitFirst !== null &&
    (!isSchemaOnlyTable ||
      !/^(?:main|temp)$/i.test(
        unquoteIdentifier(splitFirst.table.trim()).trim(),
      ))
  ) {
    obj["table"] =
      isSchemaOnlyTable && isUnsetIdent(obj["schema"])
        ? qualifyBuiltinSchemaPrefix(rawTableStr, splitFirst.table)
        : splitFirst.table;
    if (splitRowNumberDottedRef(firstColOnly) === null) {
      const modMatch =
        /(\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
          unquotedFirstClause,
        );
      const rebuiltFirst = `${splitFirst.column}${modMatch?.[1] ?? ""}`;
      obj["orderBy"] = `${rebuiltFirst},${rawOrder.slice(commaIdx + 1)}`;
    }
  }
}

export const WindowClauseOptionalSchema = z.preprocess(
  coerceWindowClauseField,
  z.string().optional(),
);

export const WindowSelectColsOptionalSchema = z.preprocess(
  coerceSelectColumns,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

export const WindowNonNegativeIntOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().int().min(0).optional(),
);

export const WindowPositiveIntOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().int().min(1).optional(),
);

export const WindowStringOptionalSchema = z.preprocess(
  statsNullToUndefined,
  z.string().optional(),
);

export const windowValueColumnAliasFields = {
  column: WindowStringOptionalSchema.describe(
    "Column to retrieve LAG (previous) or LEAD (next) value from",
  ),
  col: WindowStringOptionalSchema.describe("Alias for column"),
  columnName: WindowStringOptionalSchema.describe("Alias for column"),
  targetColumn: WindowStringOptionalSchema.describe("Alias for column"),
  valueColumn: WindowStringOptionalSchema.describe("Alias for column"),
  field: WindowStringOptionalSchema.describe("Alias for column"),
};

export interface WindowCumulativeColumnAliasFields {
  column: typeof WindowStringOptionalSchema;
  col: typeof WindowStringOptionalSchema;
  columnName: typeof WindowStringOptionalSchema;
  targetColumn: typeof WindowStringOptionalSchema;
  valueColumn: typeof WindowStringOptionalSchema;
  field: typeof WindowStringOptionalSchema;
  sumColumn: typeof WindowStringOptionalSchema;
  totalColumn: typeof WindowStringOptionalSchema;
  avgColumn: typeof WindowStringOptionalSchema;
  averageColumn: typeof WindowStringOptionalSchema;
}

export function createWindowCumulativeColumnAliasFields(
  columnDescription: string,
): WindowCumulativeColumnAliasFields {
  return {
    column: WindowStringOptionalSchema.describe(columnDescription),
    col: WindowStringOptionalSchema.describe("Alias for column"),
    columnName: WindowStringOptionalSchema.describe("Alias for column"),
    targetColumn: WindowStringOptionalSchema.describe("Alias for column"),
    valueColumn: WindowStringOptionalSchema.describe("Alias for column"),
    field: WindowStringOptionalSchema.describe("Alias for column"),
    sumColumn: WindowStringOptionalSchema.describe("Alias for column"),
    totalColumn: WindowStringOptionalSchema.describe("Alias for column"),
    avgColumn: WindowStringOptionalSchema.describe("Alias for column"),
    averageColumn: WindowStringOptionalSchema.describe("Alias for column"),
  };
}

export const windowDirectionModifierAliasFields = {
  direction: WindowStringOptionalSchema.describe(
    "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
  ),
  orderDirection: WindowStringOptionalSchema.describe("Alias for direction"),
  sortOrder: WindowStringOptionalSchema.describe("Alias for direction"),
  dir: WindowStringOptionalSchema.describe("Alias for direction"),
};

export const windowOrderByAliasFields = {
  orderBy: WindowClauseOptionalSchema.describe("Column(s) to order by"),
  order: WindowClauseOptionalSchema.describe("Alias for orderBy"),
  sort: WindowClauseOptionalSchema.describe("Alias for orderBy"),
  sortBy: WindowClauseOptionalSchema.describe("Alias for orderBy"),
  orderColumn: WindowClauseOptionalSchema.describe("Alias for orderBy"),
  sortColumn: WindowClauseOptionalSchema.describe("Alias for orderBy"),
};

export const windowPartitionAliasFields = {
  partitionBy: WindowClauseOptionalSchema.describe(
    "Optional column(s) to partition by",
  ),
  partition: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
  partitionColumn: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
  groupBy: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
  groupByColumn: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
  groupColumn: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
};

export const windowSelectColumnsAliasFields = {
  selectColumns: WindowSelectColsOptionalSchema.describe(
    "Columns to include in result (default: up to 10 non-long-content columns)",
  ),
  columns: WindowSelectColsOptionalSchema.describe("Alias for selectColumns"),
  includeColumns: WindowSelectColsOptionalSchema.describe(
    "Alias for selectColumns",
  ),
  select: WindowSelectColsOptionalSchema.describe("Alias for selectColumns"),
  returnColumns: WindowSelectColsOptionalSchema.describe(
    "Alias for selectColumns",
  ),
  cols: WindowSelectColsOptionalSchema.describe("Alias for selectColumns"),
  fields: WindowSelectColsOptionalSchema.describe("Alias for selectColumns"),
  columnNames: WindowSelectColsOptionalSchema.describe(
    "Alias for selectColumns",
  ),
  selectColumn: WindowSelectColsOptionalSchema.describe(
    "Alias for selectColumns",
  ),
};

export const windowLimitAliasFields = {
  limit: LimitIntOptionalSchema.describe(
    "Maximum rows to return (1-1000, default: 20)",
  ),
  n: LimitIntOptionalSchema.describe("Alias for limit"),
  top: LimitIntOptionalSchema.describe("Alias for limit"),
  max: LimitIntOptionalSchema.describe("Alias for limit"),
  count: LimitIntOptionalSchema.describe("Alias for limit"),
  maxResults: LimitIntOptionalSchema.describe("Alias for limit"),
  maxRows: LimitIntOptionalSchema.describe("Alias for limit"),
};

export const windowOffsetAliasFields = {
  offset: WindowNonNegativeIntOptionalSchema.describe("Number of rows to skip"),
  pageOffset: WindowNonNegativeIntOptionalSchema.describe("Alias for offset"),
  skip: WindowNonNegativeIntOptionalSchema.describe("Alias for offset"),
};

export const windowPageOffsetAliasFields = {
  pageOffset: WindowNonNegativeIntOptionalSchema.describe(
    "Number of rows to skip for pagination",
  ),
  skip: WindowNonNegativeIntOptionalSchema.describe("Alias for pageOffset"),
};
