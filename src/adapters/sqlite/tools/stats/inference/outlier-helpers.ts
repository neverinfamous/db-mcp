import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-preprocess.js";
import {
  OutlierPostPreprocessSchema,
  OutlierValidationSchema,
  preprocessOutlierPreSplit,
  type OutlierInput,
} from "../../../schemas/stats.js";

export type { OutlierInput };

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
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  hasExplicitLimit: boolean;
  hasExplicitMaxOutliers: boolean;
}> {
  const pre = preprocessOutlierPreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    OutlierValidationSchema.parse(params);
    throw new ValidationError("Invalid outlier parameters", "VALIDATION_ERROR");
  }

  const isUnsetStr = (v: unknown): boolean =>
    v === undefined ||
    v === null ||
    (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

  let rec: Record<string, unknown> = { ...pre };
  const hasExplicitLimit =
    rec["limit"] !== undefined &&
    rec["limit"] !== null &&
    !(typeof rec["limit"] === "string" && rec["limit"].trim() === "");
  const hasExplicitMaxOutliers =
    rec["maxOutliers"] !== undefined &&
    rec["maxOutliers"] !== null &&
    !(
      typeof rec["maxOutliers"] === "string" &&
      rec["maxOutliers"].trim() === ""
    );

  let unsplitTableCandidate: string | undefined;
  if (typeof rec["table"] === "string" && isUnsetStr(rec["column"])) {
    const split =
      (await resolveDottedWithOptionalSchema(
        adapter,
        rec["table"],
        rec["schema"],
      )) ??
      splitDottedTableColumn(rec["table"]) ??
      splitDottedTableColumn(unquoteIdentifier(rec["table"]));
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (typeof rec["column"] === "string" && isUnsetStr(rec["table"])) {
    const split =
      (await resolveDottedWithOptionalSchema(
        adapter,
        rec["column"],
        rec["schema"],
      )) ??
      splitDottedTableColumn(rec["column"]) ??
      splitDottedTableColumn(unquoteIdentifier(rec["column"]));
    if (split !== null) {
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  }

  if (
    rec["schema"] === undefined &&
    typeof rec["table"] === "string" &&
    typeof rec["column"] === "string" &&
    typeof rec["method"] === "string" &&
    ![
      "iqr",
      "zscore",
      "z-score",
      "z_score",
      "interquartile",
      "interquartile_range",
      "",
    ].includes(
      rec["method"]
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase(),
    )
  ) {
    const rawTbl = rec["table"];
    const rawCol = rec["column"];
    const rawMethod = rec["method"];
    const fmtRef = (s: string): string => {
      const u = unquoteIdentifier(s.trim());
      return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u) ? u : quoteSingleIdentifier(u);
    };
    const combinedTbl = `${fmtRef(rawTbl)}.${fmtRef(rawCol)}`;
    const swappedTbl = `${fmtRef(rawCol)}.${fmtRef(rawTbl)}`;
    let validAsIs = false;
    try {
      await validateTableExists(adapter, rawTbl);
      await validateColumnExists(adapter, rawTbl, rawCol);
      validAsIs = true;
    } catch {
      /* ignore */
    }
    if (!validAsIs) {
      for (const candTbl of [combinedTbl, swappedTbl]) {
        try {
          await validateTableExists(adapter, candTbl);
          await validateColumnExists(adapter, candTbl, rawMethod);
          const nextRec: Record<string, unknown> = {
            ...rec,
            table: candTbl,
            column: rawMethod,
          };
          Reflect.deleteProperty(nextRec, "method");
          rec = nextRec;
          break;
        } catch {
          // try next candidate
        }
      }
    }
  }

  const input = OutlierPostPreprocessSchema.parse(rec);
  let effectiveTable = input.table;
  let effectiveColumn = input.column;
  let tableCheck: { schema: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        effectiveTable,
        effectiveColumn,
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        effectiveColumn = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (
        unsplitTableCandidate !== undefined &&
        schemaErr instanceof ResourceNotFoundError &&
        schemaErr.code === "TABLE_NOT_FOUND"
      ) {
        let unsplitExists = false;
        try {
          await resolveExplicitStatsSchemaTarget(
            adapter,
            input.schema,
            unsplitTableCandidate,
            "*",
          );
          unsplitExists = true;
        } catch {
          // ignore
        }
        if (unsplitExists) {
          throw new ValidationError(
            "column: Invalid input: expected string, received undefined",
            "VALIDATION_ERROR",
          );
        }
      }
      throw schemaErr;
    }
  } else {
    try {
      tableCheck = await validateTableExists(adapter, effectiveTable);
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
          throw new ValidationError(
            "column: Invalid input: expected string, received undefined",
            "VALIDATION_ERROR",
          );
        }
      }
      let recovered: { schema: string; table: string } | undefined;
      if (!effectiveTable.includes(".") && effectiveColumn.includes(".")) {
        const splitCol =
          (await resolveDottedTableAndColumn(
            adapter,
            `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(effectiveColumn)}`,
          )) ??
          (await resolveDottedTableAndColumn(adapter, effectiveColumn)) ??
          splitDottedTableColumn(effectiveColumn) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
        if (splitCol !== null) {
          for (const cand of [
            splitCol.table,
            `${effectiveTable}.${splitCol.table}`,
            `${splitCol.table}.${effectiveTable}`,
          ]) {
            try {
              recovered = await validateTableExists(adapter, cand);
              effectiveTable = cand;
              effectiveColumn = splitCol.column;
              break;
            } catch {
              // ignore
            }
          }
        }
      }
      const fmtRef = (s: string): string => {
        const u = unquoteIdentifier(s.trim());
        return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u)
          ? u
          : quoteSingleIdentifier(u);
      };
      if (!recovered && effectiveTable.includes(".")) {
        const splitSwapped =
          splitDottedTableColumn(effectiveTable) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveTable));
        const dotIdx = effectiveTable.indexOf(".");
        const partA =
          splitSwapped !== null
            ? splitSwapped.table
            : effectiveTable.slice(0, dotIdx);
        const partB =
          splitSwapped !== null
            ? splitSwapped.column
            : effectiveTable.slice(dotIdx + 1);
        const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
        try {
          recovered = await validateTableExists(adapter, swappedTbl);
          effectiveTable = swappedTbl;
        } catch {
          if (!effectiveColumn.includes(".")) {
            const colPrefixedTbl = `${fmtRef(effectiveColumn)}.${fmtRef(partA)}`;
            try {
              recovered = await validateTableExists(adapter, colPrefixedTbl);
              effectiveTable = colPrefixedTbl;
              effectiveColumn = partB;
            } catch {
              // ignore
            }
          }
          if (!recovered) {
            const parsedTbl = parseTableReference(effectiveTable);
            const combinedCandidates = [
              ...(!effectiveColumn.includes(".")
                ? [
                    `${unquoteIdentifier(effectiveColumn)}.${unquoteIdentifier(effectiveTable)}`,
                  ]
                : []),
              `${effectiveTable}.${effectiveColumn}`,
              ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
                ? [
                    `${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(effectiveColumn)}`,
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
                  effectiveTable = resolvedCombined.table;
                  effectiveColumn = resolvedCombined.column;
                  break;
                } catch {
                  // ignore
                }
              }
            }
          }
        }
        if (!recovered && rec["method"] === undefined) {
          let partAExists = false;
          try {
            await validateTableExists(adapter, partA);
            partAExists = true;
          } catch {
            // ignore
          }
          if (partAExists) {
            OutlierPostPreprocessSchema.parse({
              ...rec,
              table: partA,
              column: partB,
              method: effectiveColumn,
            });
          }
        }
      }
      if (!recovered) throw tableErr;
      tableCheck = recovered;
    }
  }

  input.table = effectiveTable;
  input.column = effectiveColumn;

  const resolvedCol = await validateColumnExists(
    adapter,
    effectiveTable,
    effectiveColumn,
  );
  await validateNumericColumn(adapter, effectiveTable, effectiveColumn);

  return {
    input,
    effectiveTable,
    tableCheck,
    resolvedCol,
    hasExplicitLimit,
    hasExplicitMaxOutliers,
  };
}
