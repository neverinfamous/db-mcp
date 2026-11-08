import {
  validateColumnExists,
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  resolveStatWhereAliases,
  extractBareColumnName,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../../types.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { RegressionSchema } from "../../../schemas/stats.js";
import type { z } from "zod";

export type RegressionInput = z.infer<typeof RegressionSchema>;

export function splitCommaColumns(trimmed: string): string[] | null {
  const parts: string[] = [];
  let cur = "";
  let quoteChar: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      cur += ch;
      if (ch === quoteChar) {
        if (i + 1 < trimmed.length && trimmed[i + 1] === quoteChar) {
          cur += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      } else if (quoteChar === "[" && ch === "]") {
        quoteChar = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
      cur += ch;
    } else if (ch === ",") {
      const part = cur.trim();
      if (part !== "") parts.push(part);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const last = cur.trim();
  if (last !== "") parts.push(last);
  return parts.length >= 2 ? parts : null;
}

export function parseRegressionColumns(rawCols: unknown): string[] | null {
  if (
    rawCols instanceof Set ||
    Object.prototype.toString.call(rawCols) === "[object Set]"
  ) {
    const arr = Array.from(rawCols as Iterable<unknown>);
    return arr.every((c): c is string => typeof c === "string") ? arr : null;
  }
  if (Array.isArray(rawCols)) {
    return rawCols.every((c): c is string => typeof c === "string")
      ? rawCols
      : null;
  }
  if (typeof rawCols === "string") {
    const trimmed = rawCols.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.every((c): c is string => typeof c === "string")
        ) {
          return parsed;
        }
      } catch {
        /* fall through */
      }
    }
    if (
      trimmed.includes(",") &&
      (trimmed.length > 0 ||
        (!trimmed.startsWith('"') &&
          !trimmed.startsWith("'") &&
          !trimmed.startsWith("`")))
    ) {
      return splitCommaColumns(trimmed);
    }
  }
  return null;
}

export async function resolveRegressionInputAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: RegressionInput;
  tableCheck: Awaited<ReturnType<typeof validateTableExists>>;
  xColumnName: string;
  yColumnName: string;
}> {
  let rawParams = params;
  if (
    typeof rawParams === "object" &&
    rawParams !== null &&
    !Array.isArray(rawParams)
  ) {
    const rec = rawParams as Record<string, unknown>;
    if (
      (rec["columns"] !== undefined && rec["columns"] !== null) ||
      (rec["cols"] !== undefined && rec["cols"] !== null)
    ) {
      const parsedCols = parseRegressionColumns(rec["columns"] ?? rec["cols"]);
      const hasXCol =
        typeof (
          rec["xColumn"] ??
          rec["x"] ??
          rec["xColumnName"] ??
          rec["column1"] ??
          rec["col1"] ??
          rec["columnName1"] ??
          rec["field1"] ??
          rec["columnX"] ??
          rec["colX"] ??
          rec["column1Name"] ??
          rec["targetColumn1"]
        ) === "string";
      const hasYCol =
        typeof (
          rec["yColumn"] ??
          rec["y"] ??
          rec["yColumnName"] ??
          rec["column2"] ??
          rec["col2"] ??
          rec["columnName2"] ??
          rec["field2"] ??
          rec["columnY"] ??
          rec["colY"] ??
          rec["column2Name"] ??
          rec["targetColumn2"]
        ) === "string";
      if (parsedCols !== null && parsedCols.length === 2) {
        rawParams = {
          ...rec,
          xColumn:
            hasXCol &&
            typeof rec["xColumn"] === "string" &&
            rec["xColumn"].trim() !== ""
              ? rec["xColumn"]
              : parsedCols[0],
          yColumn:
            hasYCol &&
            typeof rec["yColumn"] === "string" &&
            rec["yColumn"].trim() !== ""
              ? rec["yColumn"]
              : parsedCols[1],
        };
      } else if (!hasXCol || !hasYCol) {
        throw new ValidationError(
          "'columns' must contain exactly 2 column names for regression",
          "VALIDATION_ERROR",
        );
      }
    }
  }
  let aliasedParams = resolveAliasesMoved(rawParams, {
    tableName: "table",
    name: "table",
    tbl: "table",
    xColumnName: "xColumn",
    x: "xColumn",
    column1: "xColumn",
    col1: "xColumn",
    columnName1: "xColumn",
    field1: "xColumn",
    columnX: "xColumn",
    colX: "xColumn",
    column1Name: "xColumn",
    targetColumn1: "xColumn",
    yColumnName: "yColumn",
    y: "yColumn",
    column2: "yColumn",
    col2: "yColumn",
    columnName2: "yColumn",
    field2: "yColumn",
    columnY: "yColumn",
    colY: "yColumn",
    column2Name: "yColumn",
    targetColumn2: "yColumn",
    order: "degree",
    polynomialDegree: "degree",
    polyDegree: "degree",
    type: "degree",
  });
  aliasedParams = resolveStatWhereAliases(aliasedParams);
  let unsplitTableCandidate: string | undefined;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    if (
      typeof rec["table"] === "string" &&
      rec["xColumn"] === undefined &&
      rec["yColumn"] === undefined
    ) {
      const parsedFromTable = parseRegressionColumns(rec["table"]);
      if (parsedFromTable !== null && parsedFromTable.length === 2) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = undefined;
        rec["xColumn"] = parsedFromTable[0];
        rec["yColumn"] = parsedFromTable[1];
      }
    }
    const hasTable =
      typeof rec["table"] === "string" && rec["table"].trim() !== "";
    if (!hasTable) {
      if (typeof rec["xColumn"] === "string" && rec["xColumn"].includes(".")) {
        const split =
          (await resolveDottedTableAndColumn(adapter, rec["xColumn"])) ??
          splitDottedTableColumn(rec["xColumn"]) ??
          splitDottedTableColumn(unquoteIdentifier(rec["xColumn"]));
        if (split) {
          rec["table"] = split.table;
          rec["xColumn"] = split.column;
        }
      } else if (
        typeof rec["yColumn"] === "string" &&
        rec["yColumn"].includes(".")
      ) {
        const split =
          (await resolveDottedTableAndColumn(adapter, rec["yColumn"])) ??
          splitDottedTableColumn(rec["yColumn"]) ??
          splitDottedTableColumn(unquoteIdentifier(rec["yColumn"]));
        if (split) {
          rec["table"] = split.table;
          rec["yColumn"] = split.column;
        }
      }
    } else if (
      typeof rec["table"] === "string" &&
      rec["xColumn"] === undefined &&
      typeof rec["yColumn"] === "string"
    ) {
      const split =
        (await resolveDottedTableAndColumn(adapter, rec["table"])) ??
        splitDottedTableColumn(rec["table"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["table"]));
      if (split !== null) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["xColumn"] = split.column;
      }
    } else if (
      typeof rec["table"] === "string" &&
      typeof rec["xColumn"] === "string" &&
      rec["yColumn"] === undefined
    ) {
      const split =
        (await resolveDottedTableAndColumn(adapter, rec["table"])) ??
        splitDottedTableColumn(rec["table"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["table"]));
      if (
        split !== null &&
        !["main", "temp"].includes(
          split.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        )
      ) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["yColumn"] = rec["xColumn"];
        rec["xColumn"] = split.column;
      }
    }
  }
  const input = RegressionSchema.parse(aliasedParams);

  if (input.degree < 1 || input.degree > 3) {
    throw new ValidationError(
      `'degree' must be between 1 and 3 (got ${input.degree})`,
      "VALIDATION_ERROR",
    );
  }

  let tableCheck: Awaited<ReturnType<typeof validateTableExists>>;
  try {
    tableCheck = await validateTableExists(adapter, input.table);
  } catch (err) {
    if (unsplitTableCandidate !== undefined) {
      let unsplitExists = false;
      try {
        await validateTableExists(adapter, unsplitTableCandidate);
        unsplitExists = true;
      } catch {
        // ignore
      }
      if (unsplitExists) {
        RegressionSchema.parse({
          ...(typeof aliasedParams === "object" && aliasedParams !== null
            ? aliasedParams
            : {}),
          table: unsplitTableCandidate,
          yColumn: undefined,
        });
      }
    }
    let recovered:
      | Awaited<ReturnType<typeof validateTableExists>>
      | undefined;
    if (!input.table.includes(".") && input.xColumn.includes(".")) {
      const splitCol =
        (await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(input.table)}.${unquoteIdentifier(input.xColumn)}`,
        )) ??
        (await resolveDottedTableAndColumn(adapter, input.xColumn)) ??
        splitDottedTableColumn(input.xColumn) ??
        splitDottedTableColumn(unquoteIdentifier(input.xColumn));
      if (splitCol !== null) {
        for (const candidate of [
          splitCol.table,
          `${input.table}.${splitCol.table}`,
          `${splitCol.table}.${input.table}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, candidate);
            input.table = candidate;
            input.xColumn = splitCol.column;
            break;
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
        if (!input.xColumn.includes(".")) {
          try {
            recovered = await validateTableExists(
              adapter,
              `${input.xColumn}.${partA}`,
            );
            input.table = `${input.xColumn}.${partA}`;
            input.xColumn = partB;
          } catch {
            if (!input.yColumn.includes(".")) {
              try {
                recovered = await validateTableExists(
                  adapter,
                  `${input.yColumn}.${partA}`,
                );
                input.table = `${input.yColumn}.${partA}`;
                input.yColumn = input.xColumn;
                input.xColumn = partB;
              } catch {
                // ignore
              }
            }
          }
        }
        if (!recovered) {
          const parsedTbl = parseTableReference(input.table);
          const combinedCandidates = [
            ...(!input.xColumn.includes(".")
              ? [
                  `${unquoteIdentifier(input.xColumn)}.${unquoteIdentifier(input.table)}`,
                ]
              : []),
            `${input.table}.${input.xColumn}`,
            ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
              ? [
                  `${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(input.xColumn)}`,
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
                input.xColumn = resolvedCombined.column;
                break;
              } catch {
                // ignore
              }
            }
          }
        }
      }
      const aliasedRec =
        typeof aliasedParams === "object" && aliasedParams !== null
          ? (aliasedParams as Record<string, unknown>)
          : {};
      if (!recovered && aliasedRec["degree"] === undefined) {
        let partAExists = false;
        try {
          await validateTableExists(adapter, partA);
          partAExists = true;
        } catch {
          // ignore
        }
        if (partAExists) {
          RegressionSchema.parse({
            ...aliasedRec,
            table: partA,
            xColumn: partB,
            yColumn: input.xColumn,
            degree: input.yColumn,
          });
        }
      }
    }
    if (!recovered) throw err;
    tableCheck = recovered;
  }
  const [resolvedXCol, resolvedYCol] = await validateColumnsExist(
    adapter,
    input.table,
    [input.xColumn, input.yColumn],
  );
  const xColumnName =
    resolvedXCol ?? extractBareColumnName(input.xColumn, tableCheck.table);
  const yColumnName =
    resolvedYCol ?? extractBareColumnName(input.yColumn, tableCheck.table);

  await validateNumericColumn(adapter, input.table, input.xColumn);
  await validateNumericColumn(adapter, input.table, input.yColumn);

  return { input, tableCheck, xColumnName, yColumnName };
}
