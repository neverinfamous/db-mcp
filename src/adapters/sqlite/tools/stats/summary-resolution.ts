/**
 * Summary Statistics Target & Column Resolution Helpers
 */

import {
  validateColumnsExist,
  validateTableExists,
  isNumericType,
  formatStatTable,
  extractBareColumnName,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";
import { resolveDottedWithOptionalSchema } from "./basic-count-target.js";
import {
  fmtIdentifierPart,
  recoverSummaryCodeModeTableTarget,
  resolveSummaryExplicitSchemaTarget,
} from "./summary-target.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { parseTableReference } from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  hasDeepDirtyStatsValue,
} from "../../schemas/stats/basic-count-direct-preprocess.js";
import { extractDirectSummaryDottedContext } from "../../schemas/stats/summary-direct-preprocess.js";
import {
  preprocessSummaryDirectParams,
  SummaryStatsCodeModeValidationSchema,
  SummaryStatsValidationSchema,
  type SummaryStatsInput,
} from "../../schemas/stats.js";

export interface ResolvedSummaryColumn {
  outputName: string;
  sqlCol: string;
  type: string;
  hidden: number;
  isExplicit: boolean;
}

export interface ResolvedSummaryTarget {
  input: SummaryStatsInput;
  tableName: string;
  outputTableName: string;
  table: string;
  tableCheck: { schema: string; table: string };
  isFtsTable: boolean;
  resolvedCols: ResolvedSummaryColumn[];
}

async function fetchSummaryTableColumns(
  adapter: SqliteAdapter,
  tc: { schema: string; table: string },
  tName: string,
): Promise<{ name: string; type: string; hidden: number }[]> {
  const pragmaQuery = tc.schema
    ? "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)"
    : "SELECT name, type, hidden FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = tc.schema ? [tc.table, tc.schema] : [tc.table];
  let cols: { name: string; type: string; hidden: number }[];
  try {
    const pragmaRes = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    cols = (pragmaRes.rows ?? [])
      .map((r) => ({
        name: typeof r["name"] === "string" ? r["name"] : "",
        type: typeof r["type"] === "string" ? r["type"] : "",
        hidden: Number(r["hidden"] ?? 0),
      }))
      .filter((c) => c.name !== "");
  } catch {
    cols = [];
  }
  if (cols.length === 0) {
    try {
      const tableInfo = await adapter.describeTable(tName);
      cols = (tableInfo.columns ?? []).map((c) => ({
        name: c.name,
        type: c.type ?? "",
        hidden: 0,
      }));
    } catch {
      cols = [];
    }
  }
  return cols;
}

function buildColumnTypeMap(
  cols: { name: string; type: string; hidden: number }[],
): Map<string, { canonicalName: string; type: string; hidden: number }> {
  return new Map(
    cols.map((c) => [
      c.name.toLowerCase(),
      { canonicalName: c.name, type: c.type.toLowerCase(), hidden: c.hidden },
    ]),
  );
}

const isUnknownArray = (val: unknown): val is unknown[] => Array.isArray(val);

export async function resolveSummaryTargetAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedSummaryTarget> {
  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  let input: SummaryStatsInput;
  if (isCodeMode) {
    if (hasDeepDirtyStatsValue(params, true)) {
      SummaryStatsCodeModeValidationSchema.parse(INVALID_STATS_INPUT);
    }
    const unwrappedRaw = unwrapStatsTupleOrMapParams(params, "statsSummary");
    const candidateParams =
      isRecord(unwrappedRaw) && unwrappedRaw !== params ? unwrappedRaw : params;
    input = SummaryStatsCodeModeValidationSchema.parse(candidateParams);
  } else {
    let candidateParams: unknown = params;
    const { hasTable, schemaHint, firstDottedCol } =
      extractDirectSummaryDottedContext(params);
    if (!hasTable && firstDottedCol !== undefined) {
      const directPre = preprocessSummaryDirectParams(params);
      if (isRecord(directPre) && isUnknownArray(directPre["columns"])) {
        const split = await resolveDottedWithOptionalSchema(
          adapter,
          firstDottedCol,
          schemaHint,
          false,
        );
        if (split !== null) {
          candidateParams = {
            ...directPre,
            table: split.table,
            columns: [split.column, ...directPre["columns"].slice(1)],
          };
        }
      }
    }
    input = SummaryStatsValidationSchema.parse(candidateParams);
  }

  let tableName = input.table;
  let effectiveColumns = input.columns;
  let tableCheck: { schema: string; table: string };
  let explicitOutputTableName: string | undefined;

  if (input.schema !== undefined) {
    const explicitRes = await resolveSummaryExplicitSchemaTarget(
      adapter,
      input.schema,
      tableName,
      effectiveColumns,
      isCodeMode,
    );
    tableName = explicitRes.tableName;
    explicitOutputTableName = explicitRes.outputTableName;
    tableCheck = explicitRes.tableCheck;
    effectiveColumns = explicitRes.effectiveColumns;
  } else {
    try {
      tableCheck = await validateTableExists(adapter, tableName, isCodeMode);
    } catch (tableErr: unknown) {
      if (!isCodeMode) {
        throw tableErr;
      }
      const recovered = await recoverSummaryCodeModeTableTarget(
        adapter,
        tableName,
        effectiveColumns,
        tableErr,
      );
      tableName = recovered.tableName;
      effectiveColumns = recovered.effectiveColumns;
      tableCheck = recovered.tableCheck;
    }
  }
  let table = formatStatTable(tableName, tableCheck);

  let tableColumns = await fetchSummaryTableColumns(
    adapter,
    tableCheck,
    tableName,
  );
  let columnTypeMap = buildColumnTypeMap(tableColumns);

  const parsedInputTbl = parseTableReference(tableName);
  const hasExplicitSchemaPrefix =
    input.schema !== undefined ||
    (parsedInputTbl.schema !== undefined &&
      parsedInputTbl.schema !== "" &&
      parsedInputTbl.schema.toLowerCase() === tableCheck.schema.toLowerCase());
  if (
    isCodeMode &&
    !hasExplicitSchemaPrefix &&
    effectiveColumns !== undefined &&
    effectiveColumns.length >= 1
  ) {
    const firstCol = effectiveColumns[0];
    if (
      firstCol !== undefined &&
      !firstCol.includes(".") &&
      !columnTypeMap.has(firstCol.toLowerCase()) &&
      !["rowid", "oid", "_rowid_", "*"].includes(firstCol.toLowerCase())
    ) {
      if (tableCheck.schema.toLowerCase() === firstCol.toLowerCase()) {
        tableName = `${fmtIdentifierPart(tableCheck.schema)}.${fmtIdentifierPart(tableCheck.table)}`;
        table = formatStatTable(tableName, tableCheck);
        effectiveColumns =
          effectiveColumns.length > 1 ? effectiveColumns.slice(1) : undefined;
      } else {
        try {
          const cand = `${fmtIdentifierPart(firstCol)}.${fmtIdentifierPart(tableName)}`;
          const altCheck = await validateTableExists(adapter, cand);
          tableName = cand;
          tableCheck = altCheck;
          table = formatStatTable(tableName, tableCheck);
          effectiveColumns =
            effectiveColumns.length > 1 ? effectiveColumns.slice(1) : undefined;
          tableColumns = await fetchSummaryTableColumns(
            adapter,
            tableCheck,
            tableName,
          );
          columnTypeMap = buildColumnTypeMap(tableColumns);
        } catch {
          // ignore
        }
      }
    }
  }

  const isFtsTable = tableColumns.some(
    (c) =>
      c.hidden === 1 &&
      c.name.toLowerCase() === tableCheck.table.toLowerCase(),
  );
  const isWildcardColumn = (col: string): boolean =>
    !columnTypeMap.has("*") &&
    (col === "*" ||
      (!/["'`\]]\s*$/.test(col) &&
        extractBareColumnName(col, tableCheck.table, tableCheck.schema) ===
          "*"));

  let resolvedCols: ResolvedSummaryColumn[];
  if (effectiveColumns !== undefined) {
    const explicitColsToValidate = effectiveColumns.filter(
      (c) => !isWildcardColumn(c),
    );
    const validatedCols =
      explicitColsToValidate.length > 0
        ? await validateColumnsExist(
            adapter,
            tableName,
            explicitColsToValidate,
            isCodeMode,
          )
        : [];
    const seenWildcardCols = new Set<string>(
      validatedCols.map((c) => c.toLowerCase()),
    );
    let validatedIdx = 0;
    resolvedCols = [];
    for (const rawInputCol of effectiveColumns) {
      if (isWildcardColumn(rawInputCol)) {
        for (const c of tableColumns) {
          if (c.hidden !== 1 && isNumericType(c.type)) {
            const lower = c.name.toLowerCase();
            if (!seenWildcardCols.has(lower)) {
              seenWildcardCols.add(lower);
              resolvedCols.push({
                outputName: c.name,
                sqlCol: c.name,
                type: c.type.toLowerCase(),
                hidden: c.hidden,
                isExplicit: false,
              });
            }
          }
        }
        continue;
      }
      const rawColName = validatedCols[validatedIdx++] ?? rawInputCol;
      const isRowid = ["rowid", "oid", "_rowid_"].includes(
        rawColName.toLowerCase(),
      );
      const matched = columnTypeMap.get(rawColName.toLowerCase());
      const canonicalName = matched?.canonicalName ?? rawColName;
      resolvedCols.push({
        outputName: canonicalName,
        sqlCol: canonicalName,
        type: matched?.type ?? (isRowid ? "integer" : ""),
        hidden: matched?.hidden ?? 0,
        isExplicit: true,
      });
    }
  } else {
    resolvedCols = tableColumns
      .filter((c) => c.hidden !== 1 && isNumericType(c.type))
      .map((c) => ({
        outputName: c.name,
        sqlCol: c.name,
        type: c.type.toLowerCase(),
        hidden: c.hidden,
        isExplicit: false,
      }));
  }

  return {
    input,
    tableName,
    outputTableName: explicitOutputTableName ?? tableName,
    table,
    tableCheck,
    isFtsTable,
    resolvedCols,
  };
}
