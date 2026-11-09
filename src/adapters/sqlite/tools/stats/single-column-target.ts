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
import {
  validateColumnExists,
  validateTableExists,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";

export async function preprocessSingleColumnStatParams(
  adapter: SqliteAdapter,
  aliasedParams: unknown,
): Promise<{
  aliasedParams: unknown;
  unsplitTableCandidate: string | undefined;
}> {
  let unsplitTableCandidate: string | undefined;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    const isSetVal = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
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
    const rawSchemaHint =
      rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
    const cleanSchemaHint =
      typeof rawSchemaHint === "string" && rawSchemaHint.trim() !== ""
        ? unquoteIdentifier(rawSchemaHint.trim())
        : "";
    for (const [targetKey, otherKey] of [
      ["table", "column"],
      ["column", "table"],
    ] as const) {
      const rawVal = rec[targetKey];
      if (typeof rawVal === "string" && rec[otherKey] === undefined) {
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
        if (split !== null) {
          if (targetKey === "table") {
            unsplitTableCandidate = rawVal;
          }
          rec["table"] = split.table;
          rec["column"] = split.column;
        }
        break;
      }
    }
  }
  return {
    aliasedParams: resolveStatWhereAliases(aliasedParams),
    unsplitTableCandidate,
  };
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
): Promise<{
  tableName: string;
  columnName: string;
  tableCheck: { schema: string; table: string };
  recoveredOrderDirection?: "asc" | "desc";
}> {
  let tableName = initialTable;
  let columnName = initialColumn;
  let recoveredOrderDirection: "asc" | "desc" | undefined;
  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, tableName);
  } catch (tableErr: unknown) {
    if (unsplitTableCandidate !== undefined) {
      let unsplitExists = false;
      try {
        await validateTableExists(adapter, unsplitTableCandidate);
        unsplitExists = true;
      } catch {
        /* ignore */
      }
      if (unsplitExists) {
        reparseWithOverrides({
          ...(typeof aliasedParams === "object" && aliasedParams !== null
            ? aliasedParams
            : {}),
          table: unsplitTableCandidate,
          column: undefined,
        });
      }
    }
    let recovered: { schema: string; table: string } | undefined;
    const specDot: unknown =
      typeof params === "object" && params !== null
        ? Reflect.get(params, "_speculativeDotSplit")
        : undefined;
    if (typeof specDot === "object" && specDot !== null) {
      const origTbl: unknown = Reflect.get(specDot, "table");
      const origCol: unknown = Reflect.get(specDot, "column");
      const origDir: unknown = Reflect.get(specDot, "orderDirection");
      if (typeof origTbl === "string" && typeof origCol === "string") {
        try {
          recovered = await validateTableExists(adapter, origTbl);
          tableName = origTbl;
          columnName = origCol;
          recoveredOrderDirection = origDir === "asc" ? "asc" : "desc";
        } catch {
          /* ignore */
        }
      }
    }
    const fmtRef = (s: string): string => {
      const u = unquoteIdentifier(s.trim());
      return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u)
        ? u
        : quoteSingleIdentifier(u);
    };
    if (!recovered && !tableName.includes(".") && columnName.includes(".")) {
      const splitCol =
        (await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(tableName)}.${unquoteIdentifier(columnName)}`,
        )) ??
        (await resolveDottedTableAndColumn(adapter, columnName)) ??
        splitDottedTableColumn(columnName) ??
        splitDottedTableColumn(unquoteIdentifier(columnName));
      if (splitCol !== null) {
        const cleanTbl = unquoteIdentifier(tableName);
        const cleanSplitTbl = unquoteIdentifier(splitCol.table);
        const splitHasSchema =
          cleanSplitTbl
            .toLowerCase()
            .startsWith(`${cleanTbl.toLowerCase()}.`) &&
          cleanSplitTbl.length > cleanTbl.length + 1;
        const baseSplitTbl = splitHasSchema
          ? cleanSplitTbl.slice(cleanTbl.length + 1)
          : cleanSplitTbl;
        for (const cand of [
          `${fmtRef(cleanTbl)}.${fmtRef(baseSplitTbl)}`,
          `${fmtRef(baseSplitTbl)}.${fmtRef(cleanTbl)}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, cand);
            tableName = cand;
            columnName = splitCol.column;
            break;
          } catch {
            /* ignore */
          }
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
      const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
      try {
        recovered = await validateTableExists(adapter, swappedTbl);
        tableName = swappedTbl;
      } catch {
        if (!columnName.includes(".")) {
          const colPrefixedTbl = `${fmtRef(columnName)}.${fmtRef(partA)}`;
          try {
            recovered = await validateTableExists(adapter, colPrefixedTbl);
            tableName = colPrefixedTbl;
            columnName = partB;
          } catch {
            /* ignore */
          }
        }
        if (!recovered) {
          const parsedTbl = parseTableReference(tableName);
          const combinedCandidates = [
            ...(!columnName.includes(".")
              ? [
                  `${unquoteIdentifier(columnName)}.${unquoteIdentifier(tableName)}`,
                ]
              : []),
            `${tableName}.${columnName}`,
            ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
              ? [
                  `${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(columnName)}`,
                ]
              : []),
          ];
          for (const cand of combinedCandidates) {
            const resolvedCombined = await resolveDottedTableAndColumn(
              adapter,
              cand,
            );
            if (resolvedCombined !== null) {
              try {
                const candCheck = await validateTableExists(
                  adapter,
                  resolvedCombined.table,
                );
                await validateColumnExists(
                  adapter,
                  resolvedCombined.table,
                  resolvedCombined.column,
                );
                recovered = candCheck;
                tableName = resolvedCombined.table;
                columnName = resolvedCombined.column;
                break;
              } catch {
                /* ignore */
              }
            }
          }
        }
        if (!recovered) {
          const resolvedTblCol = await resolveDottedTableAndColumn(
            adapter,
            tableName,
          );
          if (resolvedTblCol !== null) {
            let tblColCheck: { schema: string; table: string } | undefined;
            try {
              tblColCheck = await validateTableExists(
                adapter,
                resolvedTblCol.table,
              );
              await validateColumnExists(
                adapter,
                resolvedTblCol.table,
                resolvedTblCol.column,
              );
            } catch {
              tblColCheck = undefined;
            }
            if (tblColCheck !== undefined) {
              const cleanColArg = unquoteIdentifier(columnName)
                .trim()
                .toLowerCase();
              if (
                limitKey === "n" &&
                ["asc", "desc", "ascending", "descending"].includes(cleanColArg)
              ) {
                recovered = tblColCheck;
                tableName = resolvedTblCol.table;
                columnName = resolvedTblCol.column;
                recoveredOrderDirection = cleanColArg.startsWith("asc")
                  ? "asc"
                  : "desc";
              } else {
                reparseWithOverrides({
                  ...(typeof aliasedParams === "object" &&
                  aliasedParams !== null
                    ? aliasedParams
                    : {}),
                  table: resolvedTblCol.table,
                  column: resolvedTblCol.column,
                  [limitKey]: columnName,
                });
              }
            }
          }
        }
      }
      if (
        !recovered &&
        typeof params === "object" &&
        params !== null &&
        Reflect.get(params, "_speculativeSchemaCombine") === true
      ) {
        let partACheck: { schema: string; table: string } | undefined;
        try {
          partACheck = await validateTableExists(adapter, partA);
        } catch {
          /* ignore */
        }
        if (partACheck) {
          const splitColOrig: unknown = Reflect.get(
            params,
            "_speculativeSplitCol",
          );
          if (typeof splitColOrig === "string") {
            recovered = partACheck;
            tableName = partA;
            columnName = splitColOrig;
          } else {
            reparseWithOverrides({
              ...(typeof aliasedParams === "object" && aliasedParams !== null
                ? aliasedParams
                : {}),
              table: partA,
              column: partB,
              [limitKey]: columnName,
            });
          }
        }
      }
    }
    if (!recovered) throw tableErr;
    tableCheck = recovered;
  }
  const result: {
    tableName: string;
    columnName: string;
    tableCheck: { schema: string; table: string };
    recoveredOrderDirection?: "asc" | "desc";
  } = { tableName, columnName, tableCheck };
  if (recoveredOrderDirection !== undefined) {
    result.recoveredOrderDirection = recoveredOrderDirection;
  }
  return result;
}
