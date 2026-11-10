import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  unwrapStatsTupleOrMapParams,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { resolveAliasesMoved } from "../../../types.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { OutlierSchema } from "../../../schemas/stats.js";
import type { z } from "zod";

export type OutlierInput = z.infer<typeof OutlierSchema>;

export function computePowerOf2Scale(maxAbs: number): number {
  if (
    !Number.isFinite(maxAbs) ||
    maxAbs === 0 ||
    (maxAbs >= 1e-100 && maxAbs <= 1e100)
  ) {
    return 1;
  }
  const exp = Math.max(-1022, Math.min(1023, Math.floor(Math.log2(maxAbs))));
  return Math.pow(2, exp);
}

export async function resolveUnshadowedRowidExpr(
  adapter: SqliteAdapter,
  tableCheck: { schema: string; table: string },
): Promise<string | null> {
  const pragmaQuery = tableCheck.schema
    ? "SELECT name, type, pk FROM pragma_table_xinfo(?, ?)"
    : "SELECT name, type, pk FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = tableCheck.schema
    ? [tableCheck.table, tableCheck.schema]
    : [tableCheck.table];
  const nonRowidCols = new Set<string>();
  let intPkCol: string | null = null;
  try {
    const res = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    const rows = res.rows ?? [];
    const pkCount = rows.filter((r) => Number(r["pk"] ?? 0) > 0).length;
    for (const r of rows) {
      if (typeof r["name"] === "string") {
        const isIntPk =
          pkCount === 1 &&
          Number(r["pk"] ?? 0) === 1 &&
          typeof r["type"] === "string" &&
          r["type"].trim().toLowerCase() === "integer";
        if (isIntPk) {
          intPkCol = r["name"];
        } else {
          nonRowidCols.add(r["name"].toLowerCase());
        }
      }
    }
  } catch {
    // Fallback to default candidates
  }
  for (const candidate of ["rowid", "_rowid_", "oid"]) {
    if (!nonRowidCols.has(candidate)) {
      return quoteSingleIdentifier(candidate);
    }
  }
  return intPkCol !== null ? quoteSingleIdentifier(intPkCol) : null;
}

export async function fetchOutliersWithRowid(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  valExpr: string,
  conditions: string,
  whereParams: unknown[],
  lowerBound: number,
  upperBound: number,
  queryLimit: number,
  tableCheck: { schema: string; table: string },
): Promise<{ value: number; rowid?: number | string }[]> {
  let outlierRows: Record<string, unknown>[];
  const rowidExpr = await resolveUnshadowedRowidExpr(adapter, tableCheck);
  if (rowidExpr !== null) {
    try {
      const outlierResult = await adapter.executeReadQuery(
        `SELECT CASE WHEN typeof(${rowidExpr}) = 'integer' AND (${rowidExpr} > 9007199254740991 OR ${rowidExpr} < -9007199254740991) THEN CAST(${rowidExpr} AS TEXT) ELSE ${rowidExpr} END AS __mcp_rowid__, ${safeColumn} AS value FROM ${safeTable}
         WHERE ${safeColumn} IS NOT NULL${conditions}
           AND (${valExpr} < ? OR ${valExpr} > ?)
         LIMIT ${queryLimit}`,
        [...whereParams, lowerBound, upperBound],
      );
      outlierRows = outlierResult.rows ?? [];
    } catch {
      const outlierResult = await adapter.executeReadQuery(
        `SELECT ${safeColumn} AS value FROM ${safeTable}
         WHERE ${safeColumn} IS NOT NULL${conditions}
           AND (${valExpr} < ? OR ${valExpr} > ?)
         LIMIT ${queryLimit}`,
        [...whereParams, lowerBound, upperBound],
      );
      outlierRows = outlierResult.rows ?? [];
    }
  } else {
    const outlierResult = await adapter.executeReadQuery(
      `SELECT ${safeColumn} AS value FROM ${safeTable}
       WHERE ${safeColumn} IS NOT NULL${conditions}
         AND (${valExpr} < ? OR ${valExpr} > ?)
       LIMIT ${queryLimit}`,
      [...whereParams, lowerBound, upperBound],
    );
    outlierRows = outlierResult.rows ?? [];
  }

  return outlierRows.map((row) => {
    const rowid = row["__mcp_rowid__"];
    return {
      value: Number(row["value"]) === 0 ? 0 : Number(row["value"]),
      ...((typeof rowid === "number" && Number.isFinite(rowid)) ||
      (typeof rowid === "string" && /^-?\d+$/.test(rowid))
        ? { rowid }
        : {}),
    };
  });
}

export async function resolveOutlierInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: OutlierInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  hasExplicitLimit: boolean;
  hasExplicitMaxOutliers: boolean;
}> {
  const rawInputParams = unwrapStatsTupleOrMapParams(params, "statsOutliers");
  let aliasedParams = resolveAliasesMoved(rawInputParams, {
    tableName: "table",
    name: "table",
    tbl: "table",
    columnName: "column",
    col: "column",
    field: "column",
    valueColumn: "column",
    targetColumn: "column",
    max: "maxOutliers",
    maxResults: "maxOutliers",
    maxRows: "maxOutliers",
    n: "maxOutliers",
    top: "maxOutliers",
    count: "maxOutliers",
  });
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const preRec = aliasedParams as Record<string, unknown>;
    const isSetVal = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    const unpackedTbl = isSetVal(preRec["table"])
      ? Array.from(preRec["table"])
      : preRec["table"];
    if (
      preRec["column"] === undefined &&
      Array.isArray(unpackedTbl) &&
      unpackedTbl.length === 2 &&
      typeof unpackedTbl[0] === "string" &&
      typeof unpackedTbl[1] === "string"
    ) {
      const t0 = unpackedTbl[0].trim();
      const t1 = unpackedTbl[1].trim();
      const u0 = unquoteIdentifier(t0).trim().toLowerCase();
      const u1 = unquoteIdentifier(t1).trim().toLowerCase();
      preRec["table"] =
        ["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)
          ? `${t1}.${t0}`
          : `${t0}.${t1}`;
    }
  }
  aliasedParams = resolveStatWhereAliases(aliasedParams);
  let unsplitTableCandidate: string | undefined;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    const rawSchemaHint =
      rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
    const cleanSchemaHint =
      typeof rawSchemaHint === "string" && rawSchemaHint.trim() !== ""
        ? unquoteIdentifier(rawSchemaHint.trim())
        : "";
    if (typeof rec["table"] === "string" && rec["column"] === undefined) {
      const split =
        (cleanSchemaHint !== ""
          ? await resolveDottedTableAndColumn(
              adapter,
              `${cleanSchemaHint}.${unquoteIdentifier(rec["table"])}`,
            )
          : null) ??
        (await resolveDottedTableAndColumn(adapter, rec["table"])) ??
        splitDottedTableColumn(rec["table"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["table"]));
      if (split !== null) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["column"] = split.column;
      }
    } else if (
      typeof rec["column"] === "string" &&
      rec["table"] === undefined
    ) {
      const split =
        (cleanSchemaHint !== ""
          ? await resolveDottedTableAndColumn(
              adapter,
              `${cleanSchemaHint}.${unquoteIdentifier(rec["column"])}`,
            )
          : null) ??
        (await resolveDottedTableAndColumn(adapter, rec["column"])) ??
        splitDottedTableColumn(rec["column"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["column"]));
      if (split !== null) {
        rec["table"] = split.table;
        rec["column"] = split.column;
      }
    }
  }

  const rawObj =
    typeof aliasedParams === "object" && aliasedParams !== null
      ? (aliasedParams as Record<string, unknown>)
      : {};
  const hasExplicitLimit =
    rawObj["limit"] !== undefined &&
    rawObj["limit"] !== null &&
    !(typeof rawObj["limit"] === "string" && rawObj["limit"].trim() === "");
  const hasExplicitMaxOutliers =
    rawObj["maxOutliers"] !== undefined &&
    rawObj["maxOutliers"] !== null &&
    !(
      typeof rawObj["maxOutliers"] === "string" &&
      rawObj["maxOutliers"].trim() === ""
    );

  if (
    typeof rawObj["table"] === "string" &&
    typeof rawObj["column"] === "string" &&
    typeof rawObj["method"] === "string" &&
    ![
      "iqr",
      "zscore",
      "z-score",
      "z_score",
      "interquartile",
      "interquartile_range",
      "",
    ].includes(rawObj["method"].trim().toLowerCase())
  ) {
    const fmtRef = (s: string): string => {
      const u = unquoteIdentifier(s.trim());
      return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u) ? u : quoteSingleIdentifier(u);
    };
    const combinedTbl = `${fmtRef(rawObj["table"])}.${fmtRef(rawObj["column"])}`;
    const swappedTbl = `${fmtRef(rawObj["column"])}.${fmtRef(rawObj["table"])}`;
    let validAsIs = false;
    try {
      await validateTableExists(adapter, rawObj["table"]);
      await validateColumnExists(adapter, rawObj["table"], rawObj["column"]);
      validAsIs = true;
    } catch {
      /* ignore */
    }
    if (!validAsIs) {
      for (const candTbl of [combinedTbl, swappedTbl]) {
        try {
          await validateTableExists(adapter, candTbl);
          await validateColumnExists(adapter, candTbl, rawObj["method"]);
          aliasedParams = {
            ...rawObj,
            table: candTbl,
            column: rawObj["method"],
            method: undefined,
          };
          break;
        } catch {
          // try next candidate
        }
      }
    }
  }
  const input = OutlierSchema.parse(aliasedParams);

  // Validate maxOutliers bounds (was previously .min(1).max(500) in schema, moved here to avoid refinement leak)
  if (
    input.maxOutliers !== undefined &&
    (input.maxOutliers < 1 || input.maxOutliers > 500)
  ) {
    throw new ValidationError(
      `'maxOutliers' must be between 1 and 500 (got ${input.maxOutliers})`,
      "VALIDATION_ERROR",
    );
  }

  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, input.table);
  } catch (tableErr: unknown) {
    if (unsplitTableCandidate !== undefined) {
      let unsplitExists = false;
      try {
        await validateTableExists(adapter, unsplitTableCandidate);
        unsplitExists = true;
      } catch {
        // ignore
      }
      if (unsplitExists) {
        OutlierSchema.parse({
          ...(typeof aliasedParams === "object" && aliasedParams !== null
            ? aliasedParams
            : {}),
          table: unsplitTableCandidate,
          column: undefined,
        });
      }
    }
    let recovered: { schema: string; table: string } | undefined;
    if (!input.table.includes(".") && input.column.includes(".")) {
      const splitCol =
        (await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(input.table)}.${unquoteIdentifier(input.column)}`,
        )) ??
        (await resolveDottedTableAndColumn(adapter, input.column)) ??
        splitDottedTableColumn(input.column) ??
        splitDottedTableColumn(unquoteIdentifier(input.column));
      if (splitCol !== null) {
        for (const cand of [
          splitCol.table,
          `${input.table}.${splitCol.table}`,
          `${splitCol.table}.${input.table}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, cand);
            input.table = cand;
            input.column = splitCol.column;
            break;
          } catch {
            // ignore
          }
        }
      }
    }
    const fmtRef = (s: string): string => {
      const u = unquoteIdentifier(s.trim());
      return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u) ? u : quoteSingleIdentifier(u);
    };
    if (!recovered && input.table.includes(".")) {
      const splitSwapped =
        splitDottedTableColumn(input.table) ??
        splitDottedTableColumn(unquoteIdentifier(input.table));
      const dotIdx = input.table.indexOf(".");
      const partA =
        splitSwapped !== null
          ? splitSwapped.table
          : input.table.slice(0, dotIdx);
      const partB =
        splitSwapped !== null
          ? splitSwapped.column
          : input.table.slice(dotIdx + 1);
      const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
      try {
        recovered = await validateTableExists(adapter, swappedTbl);
        input.table = swappedTbl;
      } catch {
        if (!input.column.includes(".")) {
          const colPrefixedTbl = `${fmtRef(input.column)}.${fmtRef(partA)}`;
          try {
            recovered = await validateTableExists(adapter, colPrefixedTbl);
            input.table = colPrefixedTbl;
            input.column = partB;
          } catch {
            // ignore
          }
        }
        if (!recovered) {
          const parsedTbl = parseTableReference(input.table);
          const combinedCandidates = [
            ...(!input.column.includes(".")
              ? [
                  `${unquoteIdentifier(input.column)}.${unquoteIdentifier(input.table)}`,
                ]
              : []),
            `${input.table}.${input.column}`,
            ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
              ? [
                  `${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(input.column)}`,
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
                input.table = resolvedCombined.table;
                input.column = resolvedCombined.column;
                break;
              } catch {
                // ignore
              }
            }
          }
        }
      }
      if (!recovered && rawObj["method"] === undefined) {
        let partAExists = false;
        try {
          await validateTableExists(adapter, partA);
          partAExists = true;
        } catch {
          // ignore
        }
        if (partAExists) {
          OutlierSchema.parse({
            ...rawObj,
            table: partA,
            column: partB,
            method: input.column,
          });
        }
      }
    }
    if (!recovered) throw tableErr;
    tableCheck = recovered;
  }
  const resolvedCol = await validateColumnExists(
    adapter,
    input.table,
    input.column,
  );
  await validateNumericColumn(adapter, input.table, input.column);

  return {
    input,
    tableCheck,
    resolvedCol,
    hasExplicitLimit,
    hasExplicitMaxOutliers,
  };
}
