/**
 * Single-Column Stat Target Resolution Helpers
 *
 * Shared preprocessing and dotted/schema/swapped target resolution for
 * single-column stats tools (topN, distinct, frequency).
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { findFirstSequential } from "./async-helpers.js";
import {
  validateColumnExists,
  validateTableExists,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";

const isSetVal = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

function normalizeSingleColRecordFields(rec: Record<string, unknown>): void {
  for (const k of [
    "table",
    "column",
    "schema",
    "database",
    "db",
    "alias",
  ] as const) {
    const val = isSetVal(rec[k]) ? Array.from(rec[k]) : rec[k];
    if (Array.isArray(val) && val.length === 1) {
      rec[k] = val[0];
    }
    if (
      rec[k] === null ||
      (typeof rec[k] === "string" &&
        unquoteIdentifier(rec[k].trim()).trim() === "")
    ) {
      rec[k] = undefined;
    }
  }
  const unpackedTbl = isSetVal(rec["table"])
    ? Array.from(rec["table"])
    : rec["table"];
  if (
    rec["column"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    rec["table"] =
      ["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)
        ? `${t1}.${t0}`
        : `${t0}.${t1}`;
  }
}

async function resolveUnpairedSingleColDotted(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
  cleanSchemaHint: string,
): Promise<string | undefined> {
  const firstUnpaired = (
    [
      ["table", "column"],
      ["column", "table"],
    ] as const
  ).find(
    ([targetKey, otherKey]) =>
      typeof rec[targetKey] === "string" && rec[otherKey] === undefined,
  );
  if (firstUnpaired === undefined) return undefined;

  const [targetKey] = firstUnpaired;
  const rawVal = rec[targetKey];
  if (typeof rawVal !== "string") return undefined;

  const split =
    (cleanSchemaHint !== ""
      ? await resolveDottedTableAndColumn(
          adapter,
          `${cleanSchemaHint}.${unquoteIdentifier(rawVal)}`,
        )
      : null) ??
    (await resolveDottedTableAndColumn(adapter, rawVal)) ??
    splitDottedTableColumn(rawVal) ??
    splitDottedTableColumn(unquoteIdentifier(rawVal));
  if (split === null) return undefined;

  rec["table"] = split.table;
  rec["column"] = split.column;
  return targetKey === "table" ? rawVal : undefined;
}

export async function preprocessSingleColumnStatParams(
  adapter: SqliteAdapter,
  aliasedParams: unknown,
): Promise<{
  aliasedParams: unknown;
  unsplitTableCandidate: string | undefined;
}> {
  let unsplitTableCandidate: string | undefined;
  let nextParams = aliasedParams;
  if (isRecord(aliasedParams)) {
    const rec: Record<string, unknown> = { ...aliasedParams };
    normalizeSingleColRecordFields(rec);
    const rawSchemaHint =
      rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
    const cleanSchemaHint =
      typeof rawSchemaHint === "string" && rawSchemaHint.trim() !== ""
        ? unquoteIdentifier(rawSchemaHint.trim())
        : "";
    unsplitTableCandidate = await resolveUnpairedSingleColDotted(
      adapter,
      rec,
      cleanSchemaHint,
    );
    nextParams = rec;
  }
  return {
    aliasedParams: resolveStatWhereAliases(nextParams),
    unsplitTableCandidate,
  };
}

interface SingleColTargetOutcome {
  tableName: string;
  columnName: string;
  tableCheck: { schema: string; table: string };
  recoveredOrderDirection?: "asc" | "desc";
}

const fmtSingleColRef = (s: string): string => {
  const u = unquoteIdentifier(s.trim());
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u) ? u : quoteSingleIdentifier(u);
};

async function tryValidateSingleColTable(
  adapter: SqliteAdapter,
  table: string,
  verifyColumn?: string,
): Promise<{ schema: string; table: string } | undefined> {
  try {
    const check = await validateTableExists(adapter, table);
    if (verifyColumn !== undefined) {
      await validateColumnExists(adapter, table, verifyColumn);
    }
    return check;
  } catch {
    return undefined;
  }
}

async function recoverSingleColUnqualified(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
): Promise<SingleColTargetOutcome | undefined> {
  if (tableName.includes(".") || !columnName.includes(".")) return undefined;
  const splitCol =
    (await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(tableName)}.${unquoteIdentifier(columnName)}`,
    )) ??
    (await resolveDottedTableAndColumn(adapter, columnName)) ??
    splitDottedTableColumn(columnName) ??
    splitDottedTableColumn(unquoteIdentifier(columnName));
  if (splitCol === null) return undefined;

  const cleanTbl = unquoteIdentifier(tableName);
  const cleanSplitTbl = unquoteIdentifier(splitCol.table);
  const splitHasSchema =
    cleanSplitTbl.toLowerCase().startsWith(`${cleanTbl.toLowerCase()}.`) &&
    cleanSplitTbl.length > cleanTbl.length + 1;
  const baseSplitTbl = splitHasSchema
    ? cleanSplitTbl.slice(cleanTbl.length + 1)
    : cleanSplitTbl;
  return findFirstSequential(
    [
      `${fmtSingleColRef(cleanTbl)}.${fmtSingleColRef(baseSplitTbl)}`,
      `${fmtSingleColRef(baseSplitTbl)}.${fmtSingleColRef(cleanTbl)}`,
    ],
    async (cand) => {
      const check = await tryValidateSingleColTable(adapter, cand);
      return check !== undefined
        ? { tableName: cand, columnName: splitCol.column, tableCheck: check }
        : undefined;
    },
  );
}

async function recoverSingleColCombinedAndSwapped(
  adapter: SqliteAdapter,
  aliasedParams: unknown,
  tableName: string,
  columnName: string,
  partA: string,
  limitKey: "n" | "limit",
  reparseWithOverrides: (overrides: Record<string, unknown>) => void,
): Promise<SingleColTargetOutcome | undefined> {
  if (!columnName.includes(".")) {
    const colPrefixedTbl = `${fmtSingleColRef(columnName)}.${fmtSingleColRef(partA)}`;
    const check = await tryValidateSingleColTable(adapter, colPrefixedTbl);
    if (check !== undefined) {
      return {
        tableName: colPrefixedTbl,
        columnName: tableName.slice(tableName.indexOf(".") + 1),
        tableCheck: check,
      };
    }
  }
  const parsedTbl = parseTableReference(tableName);
  const combinedCandidates = [
    ...(!columnName.includes(".")
      ? [`${unquoteIdentifier(columnName)}.${unquoteIdentifier(tableName)}`]
      : []),
    `${tableName}.${columnName}`,
    ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
      ? [
          `${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(columnName)}`,
        ]
      : []),
  ];
  const combinedMatch = await findFirstSequential(
    combinedCandidates,
    async (cand) => {
      const resolvedCombined = await resolveDottedTableAndColumn(adapter, cand);
      if (resolvedCombined === null) return undefined;
      const check = await tryValidateSingleColTable(
        adapter,
        resolvedCombined.table,
        resolvedCombined.column,
      );
      return check !== undefined
        ? {
            tableName: resolvedCombined.table,
            columnName: resolvedCombined.column,
            tableCheck: check,
          }
        : undefined;
    },
  );
  if (combinedMatch !== undefined) return combinedMatch;

  const resolvedTblCol = await resolveDottedTableAndColumn(adapter, tableName);
  if (resolvedTblCol === null) return undefined;
  const tblColCheck = await tryValidateSingleColTable(
    adapter,
    resolvedTblCol.table,
    resolvedTblCol.column,
  );
  if (tblColCheck === undefined) return undefined;

  const cleanColArg = unquoteIdentifier(columnName).trim().toLowerCase();
  if (
    limitKey === "n" &&
    ["asc", "desc", "ascending", "descending"].includes(cleanColArg)
  ) {
    return {
      tableName: resolvedTblCol.table,
      columnName: resolvedTblCol.column,
      tableCheck: tblColCheck,
      recoveredOrderDirection: cleanColArg.startsWith("asc") ? "asc" : "desc",
    };
  }
  reparseWithOverrides({
    ...(isRecord(aliasedParams) ? aliasedParams : {}),
    table: resolvedTblCol.table,
    column: resolvedTblCol.column,
    [limitKey]: columnName,
  });
  return undefined;
}

async function recoverSingleColDottedTable(
  adapter: SqliteAdapter,
  params: unknown,
  aliasedParams: unknown,
  tableName: string,
  columnName: string,
  limitKey: "n" | "limit",
  reparseWithOverrides: (overrides: Record<string, unknown>) => void,
): Promise<SingleColTargetOutcome | undefined> {
  if (!tableName.includes(".")) return undefined;
  const splitTbl =
    splitDottedTableColumn(tableName) ??
    splitDottedTableColumn(unquoteIdentifier(tableName));
  const dotIdx = tableName.indexOf(".");
  const partA = splitTbl?.table ?? tableName.slice(0, dotIdx);
  const partB = splitTbl?.column ?? tableName.slice(dotIdx + 1);
  const swappedTbl = `${fmtSingleColRef(partB)}.${fmtSingleColRef(partA)}`;
  const swappedCheck = await tryValidateSingleColTable(adapter, swappedTbl);
  if (swappedCheck !== undefined) {
    return { tableName: swappedTbl, columnName, tableCheck: swappedCheck };
  }

  const combinedMatch = await recoverSingleColCombinedAndSwapped(
    adapter,
    aliasedParams,
    tableName,
    columnName,
    partA,
    limitKey,
    reparseWithOverrides,
  );
  if (combinedMatch !== undefined) {
    if (combinedMatch.tableName === `${fmtSingleColRef(columnName)}.${fmtSingleColRef(partA)}`) {
      return { ...combinedMatch, columnName: partB };
    }
    return combinedMatch;
  }

  if (
    typeof params === "object" &&
    params !== null &&
    Reflect.get(params, "_speculativeSchemaCombine") === true
  ) {
    const partACheck = await tryValidateSingleColTable(adapter, partA);
    if (partACheck !== undefined) {
      const splitColOrig: unknown = Reflect.get(
        params,
        "_speculativeSplitCol",
      );
      if (typeof splitColOrig === "string") {
        return {
          tableName: partA,
          columnName: splitColOrig,
          tableCheck: partACheck,
        };
      }
      reparseWithOverrides({
        ...(isRecord(aliasedParams) ? aliasedParams : {}),
        table: partA,
        column: partB,
        [limitKey]: columnName,
      });
    }
  }
  return undefined;
}

export async function resolveSingleColumnStatTarget(
  adapter: SqliteAdapter,
  params: unknown,
  aliasedParams: unknown,
  initialTable: string,
  initialColumn: string,
  unsplitTableCandidate: string | undefined,
  limitKey: "n" | "limit",
  reparseWithOverrides: (overrides: Record<string, unknown>) => void,
): Promise<SingleColTargetOutcome> {
  try {
    const tableCheck = await validateTableExists(adapter, initialTable);
    return { tableName: initialTable, columnName: initialColumn, tableCheck };
  } catch (tableErr: unknown) {
    if (
      unsplitTableCandidate !== undefined &&
      (await tryValidateSingleColTable(adapter, unsplitTableCandidate)) !==
        undefined
    ) {
      reparseWithOverrides({
        ...(isRecord(aliasedParams) ? aliasedParams : {}),
        table: unsplitTableCandidate,
        column: undefined,
      });
    }
    const specDot: unknown =
      typeof params === "object" && params !== null
        ? Reflect.get(params, "_speculativeDotSplit")
        : undefined;
    if (typeof specDot === "object" && specDot !== null) {
      const origTbl: unknown = Reflect.get(specDot, "table");
      const origCol: unknown = Reflect.get(specDot, "column");
      const origDir: unknown = Reflect.get(specDot, "orderDirection");
      if (typeof origTbl === "string" && typeof origCol === "string") {
        const check = await tryValidateSingleColTable(adapter, origTbl);
        if (check !== undefined) {
          return {
            tableName: origTbl,
            columnName: origCol,
            tableCheck: check,
            recoveredOrderDirection: origDir === "asc" ? "asc" : "desc",
          };
        }
      }
    }

    const recovered =
      (await recoverSingleColUnqualified(
        adapter,
        initialTable,
        initialColumn,
      )) ??
      (await recoverSingleColDottedTable(
        adapter,
        params,
        aliasedParams,
        initialTable,
        initialColumn,
        limitKey,
        reparseWithOverrides,
      ));
    if (recovered === undefined) throw tableErr;
    return recovered;
  }
}
