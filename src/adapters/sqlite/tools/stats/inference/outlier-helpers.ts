import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  resolveStatWhereAliases,
  splitDottedTableColumn,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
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
  let aliasedParams = resolveAliasesMoved(params, {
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
  aliasedParams = resolveStatWhereAliases(aliasedParams);
  let unsplitTableCandidate: string | undefined;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    if (typeof rec["table"] === "string" && rec["column"] === undefined) {
      const split =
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
    const cleanSchema = rawObj["table"]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const rawTbl = rawObj["column"].trim();
    const combinedTbl =
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
      /^["'`[].*["'`\]]$/.test(rawTbl)
        ? `${cleanSchema}.${rawTbl}`
        : `"${cleanSchema}"."${rawTbl.replace(/"/g, '""')}"`;
    try {
      await validateTableExists(adapter, rawObj["table"]);
    } catch {
      try {
        await validateTableExists(adapter, combinedTbl);
        aliasedParams = {
          ...rawObj,
          table: combinedTbl,
          column: rawObj["method"],
          method: undefined,
        };
      } catch {
        const cleanCol = rawObj["column"]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const rawTable = rawObj["table"].trim();
        const swappedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable) ||
          /^["'`[].*["'`\]]$/.test(rawTable)
            ? `${cleanCol}.${rawTable}`
            : `"${cleanCol}"."${rawTable.replace(/"/g, '""')}"`;
        try {
          await validateTableExists(adapter, swappedTbl);
          aliasedParams = {
            ...rawObj,
            table: swappedTbl,
            column: rawObj["method"],
            method: undefined,
          };
        } catch {
          // Keep original params if combined table does not exist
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
        splitDottedTableColumn(input.column) ??
        splitDottedTableColumn(unquoteIdentifier(input.column));
      if (splitCol !== null) {
        try {
          recovered = await validateTableExists(
            adapter,
            `${input.table}.${splitCol.table}`,
          );
          input.table = `${input.table}.${splitCol.table}`;
          input.column = splitCol.column;
        } catch {
          try {
            recovered = await validateTableExists(
              adapter,
              `${splitCol.table}.${input.table}`,
            );
            input.table = `${splitCol.table}.${input.table}`;
            input.column = splitCol.column;
          } catch {
            // ignore
          }
        }
      }
    }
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
      try {
        recovered = await validateTableExists(adapter, `${partB}.${partA}`);
        input.table = `${partB}.${partA}`;
      } catch {
        if (!input.column.includes(".")) {
          try {
            recovered = await validateTableExists(
              adapter,
              `${input.column}.${partA}`,
            );
            input.table = `${input.column}.${partA}`;
            input.column = partB;
          } catch {
            // ignore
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
