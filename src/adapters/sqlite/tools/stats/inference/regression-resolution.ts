import {
  validateColumnExists,
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  resolveStatWhereAliases,
  extractBareColumnName,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  unwrapStatsTupleOrMapParams,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../../types.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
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
  if (rawCols instanceof Set || Object.prototype.toString.call(rawCols) === "[object Set]") {
    const arr = Array.from(rawCols as Iterable<unknown>);
    return arr.every((c): c is string => typeof c === "string") ? arr : null;
  }
  if (Array.isArray(rawCols)) {
    return rawCols.every((c): c is string => typeof c === "string") ? rawCols : null;
  }
  if (typeof rawCols === "string") {
    const trimmed = rawCols.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed) && parsed.every((c): c is string => typeof c === "string")) {
          return parsed;
        }
      } catch {
        /* fall through */
      }
    }
    if (trimmed.includes(",") && (trimmed.length > 0 || !/^["'`]/.test(trimmed))) {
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
  const rawParams = unwrapStatsTupleOrMapParams(params, "statsRegression");
  const isUnsetStr = (v: unknown): boolean =>
    v === undefined ||
    v === null ||
    (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");
  let aliasedParams = resolveAliasesMoved(rawParams, {
    tableName: "table", name: "table", tbl: "table",
    xColumnName: "xColumn", x: "xColumn", column1: "xColumn", col1: "xColumn",
    columnName1: "xColumn", field1: "xColumn", columnX: "xColumn", colX: "xColumn",
    column1Name: "xColumn", targetColumn1: "xColumn",
    yColumnName: "yColumn", y: "yColumn", column2: "yColumn", col2: "yColumn",
    columnName2: "yColumn", field2: "yColumn", columnY: "yColumn", colY: "yColumn",
    column2Name: "yColumn", targetColumn2: "yColumn",
    order: "degree", polynomialDegree: "degree", polyDegree: "degree", type: "degree",
  });
  if (typeof aliasedParams === "object" && aliasedParams !== null && !Array.isArray(aliasedParams)) {
    const rec = aliasedParams as Record<string, unknown>;
    if ((rec["columns"] !== undefined && rec["columns"] !== null) || (rec["cols"] !== undefined && rec["cols"] !== null)) {
      const parsedCols = parseRegressionColumns(rec["columns"] ?? rec["cols"]);
      const hasTbl = typeof rec["table"] === "string" && !isUnsetStr(rec["table"]);
      const hasXCol = typeof rec["xColumn"] === "string" && !isUnsetStr(rec["xColumn"]);
      const hasYCol = typeof rec["yColumn"] === "string" && !isUnsetStr(rec["yColumn"]);
      if (parsedCols !== null && parsedCols.length === 2) {
        if (!hasXCol) rec["xColumn"] = parsedCols[0];
        if (!hasYCol) rec["yColumn"] = parsedCols[1];
      } else if (!hasTbl && !hasXCol && !hasYCol && parsedCols !== null && parsedCols.length === 3) {
        rec["table"] = parsedCols[0];
        rec["xColumn"] = parsedCols[1];
        rec["yColumn"] = parsedCols[2];
      } else if (!hasXCol || !hasYCol) {
        throw new ValidationError("'columns' must contain exactly 2 column names for regression", "VALIDATION_ERROR");
      }
    }
  }
  aliasedParams = resolveStatWhereAliases(aliasedParams);
  let unsplitTableCandidate: string | undefined;
  if (typeof aliasedParams === "object" && aliasedParams !== null && !Array.isArray(aliasedParams)) {
    const rec = aliasedParams as Record<string, unknown>;
    if (typeof rec["table"] === "string" && isUnsetStr(rec["xColumn"]) && isUnsetStr(rec["yColumn"])) {
      const parsedFromTable = parseRegressionColumns(rec["table"]);
      if (parsedFromTable !== null && parsedFromTable.length === 2) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = undefined;
        rec["xColumn"] = parsedFromTable[0];
        rec["yColumn"] = parsedFromTable[1];
      }
    }
    const schemaHint = rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
    const cleanSchemaHint =
      typeof schemaHint === "string" && schemaHint.trim() !== ""
        ? unquoteIdentifier(schemaHint.trim()).trim()
        : "";
    const resolveWithHint = async (rawRef: string): Promise<{ table: string; column: string } | null> =>
      (cleanSchemaHint !== ""
        ? await resolveDottedTableAndColumn(adapter, `${cleanSchemaHint}.${unquoteIdentifier(rawRef)}`)
        : null) ??
      (await resolveDottedTableAndColumn(adapter, rawRef)) ??
      splitDottedTableColumn(rawRef) ??
      splitDottedTableColumn(unquoteIdentifier(rawRef));
    const hasTable = typeof rec["table"] === "string" && !isUnsetStr(rec["table"]);
    if (!hasTable) {
      if (typeof rec["xColumn"] === "string" && rec["xColumn"].includes(".")) {
        const split = await resolveWithHint(rec["xColumn"]);
        if (split !== null) {
          rec["table"] = split.table;
          rec["xColumn"] = split.column;
        }
      } else if (typeof rec["yColumn"] === "string" && rec["yColumn"].includes(".")) {
        const split = await resolveWithHint(rec["yColumn"]);
        if (split !== null) {
          rec["table"] = split.table;
          rec["yColumn"] = split.column;
        }
      }
    } else if (typeof rec["table"] === "string" && isUnsetStr(rec["xColumn"]) && typeof rec["yColumn"] === "string" && !isUnsetStr(rec["yColumn"])) {
      const split = await resolveWithHint(rec["table"]);
      if (split !== null) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["xColumn"] = split.column;
      }
    } else if (typeof rec["table"] === "string" && typeof rec["xColumn"] === "string" && !isUnsetStr(rec["xColumn"]) && isUnsetStr(rec["yColumn"])) {
      const resolvedTblSplit = await resolveDottedTableAndColumn(adapter, rec["table"]);
      const resolvedXSplit =
        resolvedTblSplit === null && rec["xColumn"].includes(".")
          ? await resolveDottedTableAndColumn(adapter, rec["xColumn"])
          : null;
      const isMainOrTemp = (s: string): boolean =>
        ["main", "temp"].includes(s.replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase());
      const isSchemaPrefixFor = async (prefix: string, tbl: string): Promise<boolean> => {
        try {
          await validateTableExists(adapter, `${prefix}.${tbl}`);
          return true;
        } catch {
          return false;
        }
      };
      if (resolvedXSplit !== null && !isMainOrTemp(rec["table"]) && !(await isSchemaPrefixFor(rec["table"], resolvedXSplit.table))) {
        rec["yColumn"] = resolvedXSplit.column;
        rec["xColumn"] = rec["table"];
        rec["table"] = resolvedXSplit.table;
      } else {
        const split = resolvedTblSplit ?? splitDottedTableColumn(rec["table"]) ?? splitDottedTableColumn(unquoteIdentifier(rec["table"]));
        if (split !== null && !isMainOrTemp(split.table)) {
          unsplitTableCandidate = rec["table"];
          rec["table"] = split.table;
          rec["yColumn"] = rec["xColumn"];
          rec["xColumn"] = split.column;
        } else if (split === null && rec["xColumn"].includes(".") && !isMainOrTemp(rec["table"])) {
          const splitX = splitDottedTableColumn(rec["xColumn"]) ?? splitDottedTableColumn(unquoteIdentifier(rec["xColumn"]));
          if (splitX !== null && !(await isSchemaPrefixFor(rec["table"], splitX.table))) {
            rec["yColumn"] = splitX.column;
            rec["xColumn"] = rec["table"];
            rec["table"] = splitX.table;
          }
        }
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
    const tryValidate = async (
      cand: string,
    ): Promise<{ schema: string; table: string } | undefined> => {
      try {
        return await validateTableExists(adapter, cand);
      } catch {
        return undefined;
      }
    };
    const fmtRef = (s: string): string =>
      s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
        ? quoteSingleIdentifier(unquoteIdentifier(s))
        : s;
    let recovered: Awaited<ReturnType<typeof validateTableExists>> | undefined;
    const recoverDottedCol = async (
      colKey: "xColumn" | "yColumn",
    ): Promise<{ table: string; column: string } | null> => {
      const colVal = input[colKey];
      const resSchemaCol = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(input.table)}.${unquoteIdentifier(colVal)}`,
      );
      if (resSchemaCol !== null) {
        recovered = await tryValidate(resSchemaCol.table);
        if (recovered !== undefined) {
          input.table = resSchemaCol.table;
          input[colKey] = resSchemaCol.column;
          return null;
        }
      }
      const splitCol =
        (await resolveDottedTableAndColumn(adapter, colVal)) ??
        splitDottedTableColumn(colVal) ??
        splitDottedTableColumn(unquoteIdentifier(colVal));
      if (splitCol !== null) {
        const colTblRef = fmtRef(splitCol.table);
        for (const candidate of [
          `${input.table}.${colTblRef}`,
          `${colTblRef}.${input.table}`,
        ]) {
          recovered = await tryValidate(candidate);
          if (recovered !== undefined) {
            input.table = candidate;
            input[colKey] = splitCol.column;
            return null;
          }
        }
      }
      return splitCol;
    };
    if (!input.table.includes(".") && input.xColumn.includes(".")) {
      await recoverDottedCol("xColumn");
    }
    if (!recovered && !input.table.includes(".") && input.yColumn.includes(".")) {
      const splitCol = await recoverDottedCol("yColumn");
      if (splitCol !== null) {
        const combinedXCol = `${input.table}.${input.xColumn}`;
        try {
          await validateColumnsExist(adapter, splitCol.table, [combinedXCol]);
          recovered = await tryValidate(splitCol.table);
          if (recovered !== undefined) {
            input.table = splitCol.table;
            input.xColumn = combinedXCol;
            input.yColumn = splitCol.column;
          }
        } catch {
          // ignore
        }
      }
    }
    if (!recovered && input.table.includes(".")) {
      if (!input.xColumn.includes(".")) {
        const res1 = await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(input.xColumn)}.${unquoteIdentifier(input.table)}`,
        );
        if (res1 !== null) {
          recovered = await tryValidate(res1.table);
          if (recovered !== undefined) {
            input.table = res1.table;
            input.xColumn = res1.column;
          }
        }
      }
      if (!recovered && !input.yColumn.includes(".")) {
        const res2 = await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(input.yColumn)}.${unquoteIdentifier(input.table)}`,
        );
        if (res2 !== null) {
          recovered = await tryValidate(res2.table);
          if (recovered !== undefined) {
            input.table = res2.table;
            input.yColumn = input.xColumn;
            input.xColumn = res2.column;
          }
        }
      }
      const splitSwapped =
        splitDottedTableColumn(input.table) ??
        splitDottedTableColumn(unquoteIdentifier(input.table));
      const dotIdx = input.table.indexOf(".");
      const partA = splitSwapped?.table ?? input.table.slice(0, dotIdx);
      const partB = splitSwapped?.column ?? input.table.slice(dotIdx + 1);
      if (!recovered) {
        const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
        recovered = await tryValidate(swappedTbl);
        if (recovered !== undefined) input.table = swappedTbl;
      }
      if (!recovered && !input.xColumn.includes(".")) {
        const cand = `${input.xColumn}.${fmtRef(partA)}`;
        recovered = await tryValidate(cand);
        if (recovered !== undefined) {
          input.table = cand;
          input.xColumn = partB;
        }
      }
      if (!recovered && !input.yColumn.includes(".")) {
        const cand = `${input.yColumn}.${fmtRef(partA)}`;
        recovered = await tryValidate(cand);
        if (recovered !== undefined) {
          input.table = cand;
          input.yColumn = input.xColumn;
          input.xColumn = partB;
        }
      }
      if (!recovered) {
        const parsedTbl = parseTableReference(input.table);
        const combinedCandidates = [
          `${input.table}.${input.xColumn}`,
          ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
            ? [`${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(input.xColumn)}`]
            : []),
        ];
        for (const cand of combinedCandidates) {
          const resolvedCombined = await resolveDottedTableAndColumn(adapter, cand);
          if (resolvedCombined !== null) {
            try {
              const candCheck = await validateTableExists(adapter, resolvedCombined.table);
              await validateColumnExists(adapter, resolvedCombined.table, resolvedCombined.column);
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
