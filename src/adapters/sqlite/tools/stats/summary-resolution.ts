/**
 * Summary Statistics Target & Column Resolution Helpers
 */

import {
  validateColumnsExist,
  validateTableExists,
  isNumericType,
  formatStatTable,
  extractBareColumnName,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  SummaryStatsSchema,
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
  table: string;
  tableCheck: { schema: string; table: string };
  isFtsTable: boolean;
  resolvedCols: ResolvedSummaryColumn[];
}

function fmtIdentifierPart(raw: string): string {
  const clean = unquoteIdentifier(raw.trim());
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean)
    ? clean
    : quoteSingleIdentifier(clean);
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

export async function resolveSummaryTargetAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<ResolvedSummaryTarget> {
  const unwrappedParams = unwrapStatsTupleOrMapParams(params, "statsSummary");
  let aliasedParams = resolveAliasesMoved(unwrappedParams, {
    tableName: "table",
    name: "table",
    tbl: "table",
    column: "columns",
    columnName: "columns",
    col: "columns",
    cols: "columns",
    columnNames: "columns",
    fields: "columns",
    field: "columns",
    selectColumns: "columns",
    selectColumn: "columns",
    returnColumns: "columns",
    select: "columns",
  });
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    const rawTable = rec["table"];
    if (
      (typeof rawTable !== "string" || rawTable.trim() === "") &&
      rec["columns"] !== undefined &&
      rec["columns"] !== null
    ) {
      const parsedCols = SummaryStatsSchema.shape.columns.safeParse(
        rec["columns"],
      );
      if (parsedCols.success && parsedCols.data !== undefined && parsedCols.data.length > 0) {
        const cols = [...parsedCols.data];
        const lastCol = cols[cols.length - 1]?.trim() ?? "";
        if (
          cols.length >= 2 &&
          rec["whereClause"] === undefined &&
          rec["where"] === undefined &&
          rec["conditions"] === undefined &&
          rec["condition"] === undefined &&
          rec["filter"] === undefined &&
          !/^["'`[].*["'`\]]$/.test(lastCol) &&
          /[=<>!;]|--|\/\*|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(lastCol)
        ) {
          rec["whereClause"] = cols.pop();
        }
        rec["table"] = cols[0];
        rec["columns"] = cols.length > 1 ? cols.slice(1) : undefined;
      }
    }
  }
  aliasedParams = resolveStatWhereAliases(aliasedParams);
  const input = SummaryStatsSchema.parse(aliasedParams);

  let tableName = input.table ?? input.tableName;
  if (tableName === undefined || tableName === null) {
    throw new ValidationError("table is required");
  }

  let effectiveColumns = input.columns;
  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, tableName);
  } catch (tableErr: unknown) {
    let recovered: { schema: string; table: string } | undefined;
    if (
      effectiveColumns === undefined &&
      (tableName.includes(",") ||
        (tableName.trim().startsWith("[") && tableName.trim().endsWith("]")))
    ) {
      const parsedCols = SummaryStatsSchema.shape.columns.safeParse(tableName);
      for (const item of parsedCols.data ?? []) {
        const splitItem =
          (await resolveDottedTableAndColumn(adapter, item)) ??
          splitDottedTableColumn(item) ??
          splitDottedTableColumn(unquoteIdentifier(item));
        if (splitItem !== null) {
          try {
            recovered = await validateTableExists(adapter, splitItem.table);
            tableName = splitItem.table;
            effectiveColumns = parsedCols.data;
          } catch {
            // ignore
          }
          break;
        }
      }
    }
    if (!recovered && tableName.includes(".")) {
      const splitTbl =
        splitDottedTableColumn(tableName) ??
        splitDottedTableColumn(unquoteIdentifier(tableName));
      const dotIdx = tableName.indexOf(".");
      const partA = splitTbl?.table ?? tableName.slice(0, dotIdx);
      const partB = splitTbl?.column ?? tableName.slice(dotIdx + 1);
      for (const swapped of [
        `${partB}.${partA}`,
        `${fmtIdentifierPart(partB)}.${fmtIdentifierPart(partA)}`,
      ]) {
        try {
          recovered = await validateTableExists(adapter, swapped);
          tableName = swapped;
          break;
        } catch {
          // ignore
        }
      }
      const cleanPartA = unquoteIdentifier(partA);
      const cleanPartB = unquoteIdentifier(partB);
      let split = !recovered ? await resolveDottedTableAndColumn(adapter, tableName) : null;
      if (!recovered && split === null && (cleanPartA.includes(".") || cleanPartB.includes("."))) {
        const orderedCombined =
          cleanPartA.includes(".") && !cleanPartB.includes(".")
            ? [`${cleanPartB}.${cleanPartA}`, `${cleanPartA}.${cleanPartB}`]
            : [`${cleanPartA}.${cleanPartB}`, `${cleanPartB}.${cleanPartA}`];
        for (const comb of orderedCombined) {
          const candSplit = await resolveDottedTableAndColumn(adapter, comb);
          if (candSplit !== null) {
            try {
              await validateTableExists(adapter, candSplit.table);
              if (candSplit.column !== "*") {
                await validateColumnsExist(adapter, candSplit.table, [candSplit.column]);
              }
              split = candSplit;
              break;
            } catch {
              // ignore
            }
          }
        }
      }
      split ??= !recovered
        ? (splitDottedTableColumn(tableName) ?? splitDottedTableColumn(unquoteIdentifier(tableName)))
        : null;
      if (split !== null) {
        if (effectiveColumns === undefined) {
          try {
            recovered = await validateTableExists(adapter, split.table);
            tableName = split.table;
            effectiveColumns = [split.column];
          } catch {
            // ignore
          }
        } else {
          try {
            const splitTableCheck = await validateTableExists(adapter, split.table);
            await validateColumnsExist(adapter, split.table, [
              ...(split.column === "*" ? [] : [split.column]),
              ...effectiveColumns.filter((c) => c !== "*"),
            ]);
            recovered = splitTableCheck;
            tableName = split.table;
            effectiveColumns = [split.column, ...effectiveColumns];
          } catch {
            const schemaCandidates: [string | undefined, string[]][] = [
              [effectiveColumns[0], effectiveColumns.slice(1)],
              ...(effectiveColumns.length > 1
                ? [[effectiveColumns[effectiveColumns.length - 1], effectiveColumns.slice(0, -1)] as [string | undefined, string[]]]
                : []),
            ];
            for (const [schemaCand, restCols] of schemaCandidates) {
              if (schemaCand !== undefined && !schemaCand.includes(".")) {
                try {
                  const schemaTable = `${fmtIdentifierPart(schemaCand)}.${fmtIdentifierPart(split.table)}`;
                  const schemaTableCheck = await validateTableExists(adapter, schemaTable);
                  await validateColumnsExist(adapter, schemaTable, [
                    ...(split.column === "*" ? [] : [split.column]),
                    ...restCols.filter((c) => c !== "*"),
                  ]);
                  recovered = schemaTableCheck;
                  tableName = schemaTable;
                  effectiveColumns = [split.column, ...restCols];
                  break;
                } catch {
                  // ignore
                }
              }
            }
          }
        }
      }
    }
    if (!recovered && effectiveColumns !== undefined && effectiveColumns.length >= 1) {
      const firstCol = effectiveColumns[0];
      const restCols = effectiveColumns.length > 1 ? effectiveColumns.slice(1) : undefined;
      if (firstCol !== undefined) {
        for (const candidate of [
          `${fmtIdentifierPart(tableName)}.${fmtIdentifierPart(firstCol)}`,
          `${fmtIdentifierPart(firstCol)}.${fmtIdentifierPart(tableName)}`,
        ]) {
          try {
            const candCheck = await validateTableExists(adapter, candidate);
            if (restCols !== undefined) {
              const nonWildcardRest = restCols.filter((c) => c !== "*");
              if (nonWildcardRest.length > 0) {
                await validateColumnsExist(adapter, candidate, nonWildcardRest);
              }
            }
            recovered = candCheck;
            tableName = candidate;
            effectiveColumns = restCols;
            break;
          } catch {
            // ignore
          }
        }
      }
      if (!recovered && firstCol?.includes(".") === true) {
        const splitCol =
          (await resolveDottedTableAndColumn(adapter, `${unquoteIdentifier(tableName)}.${unquoteIdentifier(firstCol)}`)) ??
          (await resolveDottedTableAndColumn(adapter, firstCol)) ??
          splitDottedTableColumn(firstCol) ??
          splitDottedTableColumn(unquoteIdentifier(firstCol));
        if (splitCol !== null) {
          const cleanTbl = unquoteIdentifier(tableName);
          const cleanSplitTbl = unquoteIdentifier(splitCol.table);
          const splitHasSchema =
            cleanSplitTbl.toLowerCase().startsWith(`${cleanTbl.toLowerCase()}.`) &&
            cleanSplitTbl.length > cleanTbl.length + 1;
          const baseSplitTbl = splitHasSchema ? cleanSplitTbl.slice(cleanTbl.length + 1) : cleanSplitTbl;
          for (const candidate of [
            `${fmtIdentifierPart(cleanTbl)}.${fmtIdentifierPart(baseSplitTbl)}`,
            `${fmtIdentifierPart(baseSplitTbl)}.${fmtIdentifierPart(cleanTbl)}`,
          ]) {
            try {
              recovered = await validateTableExists(adapter, candidate);
              tableName = candidate;
              effectiveColumns = [splitCol.column, ...(restCols ?? [])];
              break;
            } catch {
              // ignore
            }
          }
          if (!recovered) {
            try {
              const splitTableCheck = await validateTableExists(adapter, splitCol.table);
              const candidateCols = [tableName, splitCol.column, ...(restCols ?? [])];
              const nonWildcardCols = candidateCols.filter((c) => c !== "*");
              if (nonWildcardCols.length > 0) {
                await validateColumnsExist(adapter, splitCol.table, nonWildcardCols);
              }
              recovered = splitTableCheck;
              tableName = splitCol.table;
              effectiveColumns = candidateCols;
            } catch {
              // ignore
            }
          }
        }
      }
    }
    if (!recovered) throw tableErr;
    tableCheck = recovered;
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
    parsedInputTbl.schema !== undefined &&
    parsedInputTbl.schema !== "" &&
    parsedInputTbl.schema.toLowerCase() === tableCheck.schema.toLowerCase();
  if (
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
        ? await validateColumnsExist(adapter, tableName, explicitColsToValidate)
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
    table,
    tableCheck,
    isFtsTable,
    resolvedCols,
  };
}
