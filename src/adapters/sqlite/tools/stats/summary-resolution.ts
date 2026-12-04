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

async function parseSummaryInput(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<SummaryStatsInput> {
  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    if (hasDeepDirtyStatsValue(params, true)) {
      SummaryStatsCodeModeValidationSchema.parse(INVALID_STATS_INPUT);
    }
    const unwrappedRaw = unwrapStatsTupleOrMapParams(params, "statsSummary");
    const candidateParams =
      isRecord(unwrappedRaw) && unwrappedRaw !== params ? unwrappedRaw : params;
    return SummaryStatsCodeModeValidationSchema.parse(candidateParams);
  }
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
  return SummaryStatsValidationSchema.parse(candidateParams);
}

async function resolveSummaryTableAndSchema(
  adapter: SqliteAdapter,
  input: SummaryStatsInput,
  isCodeMode: boolean,
): Promise<{
  tableName: string;
  explicitOutputTableName: string | undefined;
  tableCheck: { schema: string; table: string };
  effectiveColumns: string[] | undefined;
}> {
  if (input.schema !== undefined) {
    const explicitRes = await resolveSummaryExplicitSchemaTarget(
      adapter,
      input.schema,
      input.table,
      input.columns,
      isCodeMode,
    );
    return {
      tableName: explicitRes.tableName,
      explicitOutputTableName: explicitRes.outputTableName,
      tableCheck: explicitRes.tableCheck,
      effectiveColumns: explicitRes.effectiveColumns,
    };
  }
  try {
    const tableCheck = await validateTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    return {
      tableName: input.table,
      explicitOutputTableName: undefined,
      tableCheck,
      effectiveColumns: input.columns,
    };
  } catch (tableErr: unknown) {
    if (!isCodeMode) throw tableErr;
    const recovered = await recoverSummaryCodeModeTableTarget(
      adapter,
      input.table,
      input.columns,
      tableErr,
    );
    return {
      tableName: recovered.tableName,
      explicitOutputTableName: undefined,
      tableCheck: recovered.tableCheck,
      effectiveColumns: recovered.effectiveColumns,
    };
  }
}

async function tryRecoverSummaryFirstColAsSchema(
  adapter: SqliteAdapter,
  inputSchema: string | undefined,
  initialTableName: string,
  initialTableCheck: { schema: string; table: string },
  initialColumns: string[] | undefined,
  initialTableColumns: { name: string; type: string; hidden: number }[],
  initialColumnTypeMap: Map<
    string,
    { canonicalName: string; type: string; hidden: number }
  >,
  isCodeMode: boolean,
): Promise<{
  tableName: string;
  tableCheck: { schema: string; table: string };
  effectiveColumns: string[] | undefined;
  tableColumns: { name: string; type: string; hidden: number }[];
  columnTypeMap: Map<
    string,
    { canonicalName: string; type: string; hidden: number }
  >;
}> {
  const parsedInputTbl = parseTableReference(initialTableName);
  const hasExplicitSchemaPrefix =
    inputSchema !== undefined ||
    (parsedInputTbl.schema !== undefined &&
      parsedInputTbl.schema !== "" &&
      parsedInputTbl.schema.toLowerCase() ===
        initialTableCheck.schema.toLowerCase());
  const firstCol = initialColumns?.[0];
  const shouldTry =
    isCodeMode &&
    !hasExplicitSchemaPrefix &&
    initialColumns !== undefined &&
    initialColumns.length >= 1 &&
    firstCol !== undefined &&
    !firstCol.includes(".") &&
    !initialColumnTypeMap.has(firstCol.toLowerCase()) &&
    !["rowid", "oid", "_rowid_", "*"].includes(firstCol.toLowerCase());
  if (!shouldTry) {
    return {
      tableName: initialTableName,
      tableCheck: initialTableCheck,
      effectiveColumns: initialColumns,
      tableColumns: initialTableColumns,
      columnTypeMap: initialColumnTypeMap,
    };
  }
  const restCols =
    initialColumns.length > 1 ? initialColumns.slice(1) : undefined;
  if (initialTableCheck.schema.toLowerCase() === firstCol.toLowerCase()) {
    return {
      tableName: `${fmtIdentifierPart(initialTableCheck.schema)}.${fmtIdentifierPart(initialTableCheck.table)}`,
      tableCheck: initialTableCheck,
      effectiveColumns: restCols,
      tableColumns: initialTableColumns,
      columnTypeMap: initialColumnTypeMap,
    };
  }
  try {
    const cand = `${fmtIdentifierPart(firstCol)}.${fmtIdentifierPart(initialTableName)}`;
    const altCheck = await validateTableExists(adapter, cand);
    const tableColumns = await fetchSummaryTableColumns(adapter, altCheck, cand);
    return {
      tableName: cand,
      tableCheck: altCheck,
      effectiveColumns: restCols,
      tableColumns,
      columnTypeMap: buildColumnTypeMap(tableColumns),
    };
  } catch {
    return {
      tableName: initialTableName,
      tableCheck: initialTableCheck,
      effectiveColumns: initialColumns,
      tableColumns: initialTableColumns,
      columnTypeMap: initialColumnTypeMap,
    };
  }
}

function appendWildcardSummaryColumns(
  tableColumns: { name: string; type: string; hidden: number }[],
  seenWildcardCols: Set<string>,
  resolvedCols: ResolvedSummaryColumn[],
): void {
  for (const c of tableColumns) {
    if (c.hidden === 1 || !isNumericType(c.type)) continue;
    const lower = c.name.toLowerCase();
    if (seenWildcardCols.has(lower)) continue;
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

async function resolveExplicitSummaryColumns(
  adapter: SqliteAdapter,
  tableName: string,
  tableCheck: { schema: string; table: string },
  effectiveColumns: string[],
  tableColumns: { name: string; type: string; hidden: number }[],
  columnTypeMap: Map<
    string,
    { canonicalName: string; type: string; hidden: number }
  >,
  isCodeMode: boolean,
): Promise<ResolvedSummaryColumn[]> {
  const isWildcardColumn = (col: string): boolean =>
    !columnTypeMap.has("*") &&
    (col === "*" ||
      (!/["'`\]]\s*$/.test(col) &&
        extractBareColumnName(col, tableCheck.table, tableCheck.schema) ===
          "*"));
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
  const resolvedCols: ResolvedSummaryColumn[] = [];
  for (const rawInputCol of effectiveColumns) {
    if (isWildcardColumn(rawInputCol)) {
      appendWildcardSummaryColumns(tableColumns, seenWildcardCols, resolvedCols);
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
  return resolvedCols;
}

export async function resolveSummaryTargetAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedSummaryTarget> {
  const input = await parseSummaryInput(adapter, params, isCodeMode);
  const initialTarget = await resolveSummaryTableAndSchema(
    adapter,
    input,
    isCodeMode,
  );
  const initialTableColumns = await fetchSummaryTableColumns(
    adapter,
    initialTarget.tableCheck,
    initialTarget.tableName,
  );
  const {
    tableName,
    tableCheck,
    effectiveColumns,
    tableColumns,
    columnTypeMap,
  } = await tryRecoverSummaryFirstColAsSchema(
    adapter,
    input.schema,
    initialTarget.tableName,
    initialTarget.tableCheck,
    initialTarget.effectiveColumns,
    initialTableColumns,
    buildColumnTypeMap(initialTableColumns),
    isCodeMode,
  );

  const table = formatStatTable(tableName, tableCheck);
  const isFtsTable = tableColumns.some(
    (c) =>
      c.hidden === 1 &&
      c.name.toLowerCase() === tableCheck.table.toLowerCase(),
  );

  const resolvedCols =
    effectiveColumns !== undefined
      ? await resolveExplicitSummaryColumns(
          adapter,
          tableName,
          tableCheck,
          effectiveColumns,
          tableColumns,
          columnTypeMap,
          isCodeMode,
        )
      : tableColumns
          .filter((c) => c.hidden !== 1 && isNumericType(c.type))
          .map((c) => ({
            outputName: c.name,
            sqlCol: c.name,
            type: c.type.toLowerCase(),
            hidden: c.hidden,
            isExplicit: false,
          }));

  return {
    input,
    tableName,
    outputTableName: initialTarget.explicitOutputTableName ?? tableName,
    table,
    tableCheck,
    isFtsTable,
    resolvedCols,
  };
}
