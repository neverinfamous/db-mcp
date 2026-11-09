import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  extractBareColumnName,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { CorrelationSchema } from "../../schemas/stats.js";
import type { z } from "zod";

export type CorrelationInput = z.infer<typeof CorrelationSchema>;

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

export function parseCorrelationColumns(rawCols: unknown): string[] | null {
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
    if (trimmed.includes(",")) {
      return splitCommaColumns(trimmed);
    }
  }
  return null;
}

export async function resolveCorrelationInputAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: CorrelationInput;
  tableCheck: { schema: string; table: string };
  bareCol1: string;
  bareCol2: string;
}> {
  const rawParams = unwrapStatsTupleOrMapParams(params, "statsCorrelation");
  const isUnsetStr = (v: unknown): boolean =>
    v === undefined ||
    v === null ||
    (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");
  let aliasedParams = resolveAliasesMoved(rawParams, {
    tableName: "table",
    name: "table",
    tbl: "table",
    col1: "column1",
    columnName1: "column1",
    field1: "column1",
    xColumnName: "column1",
    column1Name: "column1",
    targetColumn1: "column1",
    columnX: "column1",
    colX: "column1",
    xColumn: "column1",
    x: "column1",
    col2: "column2",
    columnName2: "column2",
    field2: "column2",
    yColumnName: "column2",
    column2Name: "column2",
    targetColumn2: "column2",
    columnY: "column2",
    colY: "column2",
    yColumn: "column2",
    y: "column2",
  });
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    for (const k of [
      "table",
      "column1",
      "column2",
      "schema",
      "database",
      "db",
      "alias",
    ] as const) {
      const v =
        rec[k] instanceof Set ||
        Object.prototype.toString.call(rec[k]) === "[object Set]"
          ? Array.from(rec[k] as Iterable<unknown>)
          : rec[k];
      if (Array.isArray(v) && v.length === 1) rec[k] = v[0];
    }
    if (
      (rec["columns"] !== undefined && rec["columns"] !== null) ||
      (rec["cols"] !== undefined && rec["cols"] !== null)
    ) {
      const parsedCols = parseCorrelationColumns(rec["columns"] ?? rec["cols"]);
      const hasCol1 =
        typeof rec["column1"] === "string" && !isUnsetStr(rec["column1"]);
      const hasCol2 =
        typeof rec["column2"] === "string" && !isUnsetStr(rec["column2"]);
      if (parsedCols !== null && parsedCols.length === 2) {
        if (!hasCol1) rec["column1"] = parsedCols[0];
        if (!hasCol2) rec["column2"] = parsedCols[1];
      } else if (!hasCol1 || !hasCol2) {
        throw new ValidationError(
          "'columns' must contain exactly 2 column names for correlation",
          "VALIDATION_ERROR",
        );
      }
    }
  }
  let unsplitTableCandidate: string | undefined;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    if (
      typeof rec["table"] === "string" &&
      isUnsetStr(rec["column1"]) &&
      isUnsetStr(rec["column2"])
    ) {
      const parsedFromTable = parseCorrelationColumns(rec["table"]);
      if (parsedFromTable !== null && parsedFromTable.length === 2) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = undefined;
        rec["column1"] = parsedFromTable[0];
        rec["column2"] = parsedFromTable[1];
      }
    }
    const schemaHint =
      rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
    const cleanSchemaHint =
      typeof schemaHint === "string" && schemaHint.trim() !== ""
        ? unquoteIdentifier(schemaHint.trim()).trim()
        : "";
    const resolveWithHint = async (
      rawRef: string,
    ): Promise<{ table: string; column: string } | null> =>
      (cleanSchemaHint !== ""
        ? await resolveDottedTableAndColumn(
            adapter,
            `${cleanSchemaHint}.${unquoteIdentifier(rawRef)}`,
          )
        : null) ??
      (await resolveDottedTableAndColumn(adapter, rawRef)) ??
      splitDottedTableColumn(rawRef) ??
      splitDottedTableColumn(unquoteIdentifier(rawRef));
    const hasTable =
      typeof rec["table"] === "string" && !isUnsetStr(rec["table"]);
    if (!hasTable) {
      if (typeof rec["column1"] === "string" && rec["column1"].includes(".")) {
        const split = await resolveWithHint(rec["column1"]);
        if (split !== null) {
          rec["table"] = split.table;
          rec["column1"] = split.column;
        }
      } else if (
        typeof rec["column2"] === "string" &&
        rec["column2"].includes(".")
      ) {
        const split = await resolveWithHint(rec["column2"]);
        if (split !== null) {
          rec["table"] = split.table;
          rec["column2"] = split.column;
        }
      }
    } else if (
      typeof rec["table"] === "string" &&
      isUnsetStr(rec["column1"]) &&
      typeof rec["column2"] === "string" &&
      !isUnsetStr(rec["column2"])
    ) {
      const split = await resolveWithHint(rec["table"]);
      if (split !== null) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["column1"] = split.column;
      }
    } else if (
      typeof rec["table"] === "string" &&
      typeof rec["column1"] === "string" &&
      !isUnsetStr(rec["column1"]) &&
      isUnsetStr(rec["column2"])
    ) {
      const resolvedTblSplit = await resolveDottedTableAndColumn(
        adapter,
        rec["table"],
      );
      const resolvedCol1Split =
        resolvedTblSplit === null && rec["column1"].includes(".")
          ? await resolveDottedTableAndColumn(adapter, rec["column1"])
          : null;
      const isMainOrTemp = (s: string): boolean =>
        ["main", "temp"].includes(
          s.replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
        );
      const isSchemaPrefixFor = async (
        prefix: string,
        tbl: string,
      ): Promise<boolean> => {
        try {
          await validateTableExists(adapter, `${prefix}.${tbl}`);
          return true;
        } catch {
          return false;
        }
      };
      if (
        resolvedCol1Split !== null &&
        !isMainOrTemp(rec["table"]) &&
        !(await isSchemaPrefixFor(rec["table"], resolvedCol1Split.table))
      ) {
        rec["column2"] = resolvedCol1Split.column;
        rec["column1"] = rec["table"];
        rec["table"] = resolvedCol1Split.table;
      } else {
        const split =
          resolvedTblSplit ??
          splitDottedTableColumn(rec["table"]) ??
          splitDottedTableColumn(unquoteIdentifier(rec["table"]));
        if (split !== null && !isMainOrTemp(split.table)) {
          unsplitTableCandidate = rec["table"];
          rec["table"] = split.table;
          rec["column2"] = rec["column1"];
          rec["column1"] = split.column;
        } else if (
          split === null &&
          rec["column1"].includes(".") &&
          !isMainOrTemp(rec["table"])
        ) {
          const splitCol1 =
            splitDottedTableColumn(rec["column1"]) ??
            splitDottedTableColumn(unquoteIdentifier(rec["column1"]));
          if (
            splitCol1 !== null &&
            !(await isSchemaPrefixFor(rec["table"], splitCol1.table))
          ) {
            rec["column2"] = splitCol1.column;
            rec["column1"] = rec["table"];
            rec["table"] = splitCol1.table;
          }
        }
      }
    }
  }
  aliasedParams = resolveStatWhereAliases(aliasedParams);
  const input = CorrelationSchema.parse(aliasedParams);

  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, input.table);
  } catch (tableErr: unknown) {
    const tryValidate = async (
      cand: string,
    ): Promise<{ schema: string; table: string } | undefined> => {
      try {
        return await validateTableExists(adapter, cand);
      } catch {
        return undefined;
      }
    };
    if (
      unsplitTableCandidate !== undefined &&
      (await tryValidate(unsplitTableCandidate)) !== undefined
    ) {
      CorrelationSchema.parse({
        ...(typeof aliasedParams === "object" && aliasedParams !== null
          ? aliasedParams
          : {}),
        table: unsplitTableCandidate,
        column2: undefined,
      });
    }
    const fmtRef = (s: string): string =>
      s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
        ? quoteSingleIdentifier(unquoteIdentifier(s))
        : s;
    let recovered: { schema: string; table: string } | undefined;
    const recoverDottedCol = async (
      colKey: "column1" | "column2",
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
    if (!input.table.includes(".") && input.column1.includes(".")) {
      await recoverDottedCol("column1");
    }
    if (!recovered && !input.table.includes(".") && input.column2.includes(".")) {
      const splitCol = await recoverDottedCol("column2");
      if (splitCol !== null) {
        const combinedCol1 = `${input.table}.${input.column1}`;
        try {
          await validateColumnsExist(adapter, splitCol.table, [combinedCol1]);
          recovered = await tryValidate(splitCol.table);
          if (recovered !== undefined) {
            input.table = splitCol.table;
            input.column1 = combinedCol1;
            input.column2 = splitCol.column;
          }
        } catch {
          // ignore
        }
      }
    }
    if (!recovered && input.table.includes(".")) {
      if (!input.column1.includes(".")) {
        const res1 = await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(input.column1)}.${unquoteIdentifier(input.table)}`,
        );
        if (res1 !== null) {
          recovered = await tryValidate(res1.table);
          if (recovered !== undefined) {
            input.table = res1.table;
            input.column1 = res1.column;
          }
        }
      }
      if (!recovered && !input.column2.includes(".")) {
        const res2 = await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(input.column2)}.${unquoteIdentifier(input.table)}`,
        );
        if (res2 !== null) {
          recovered = await tryValidate(res2.table);
          if (recovered !== undefined) {
            input.table = res2.table;
            input.column2 = input.column1;
            input.column1 = res2.column;
          }
        }
      }
      const splitTbl =
        splitDottedTableColumn(input.table) ??
        splitDottedTableColumn(unquoteIdentifier(input.table));
      const dotIdx = input.table.indexOf(".");
      const partA = splitTbl?.table ?? input.table.slice(0, dotIdx);
      const partB = splitTbl?.column ?? input.table.slice(dotIdx + 1);
      if (!recovered) {
        const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
        recovered = await tryValidate(swappedTbl);
        if (recovered !== undefined) {
          input.table = swappedTbl;
        }
      }
      if (!recovered && !input.column1.includes(".")) {
        const cand = `${input.column1}.${fmtRef(partA)}`;
        recovered = await tryValidate(cand);
        if (recovered !== undefined) {
          input.table = cand;
          input.column1 = partB;
        }
      }
      if (!recovered && !input.column2.includes(".")) {
        const cand = `${input.column2}.${fmtRef(partA)}`;
        recovered = await tryValidate(cand);
        if (recovered !== undefined) {
          input.table = cand;
          input.column2 = input.column1;
          input.column1 = partB;
        }
      }
      if (!recovered) {
        const resolvedCombined = await resolveDottedTableAndColumn(
          adapter,
          `${input.table}.${input.column1}`,
        );
        if (resolvedCombined !== null) {
          recovered = await tryValidate(resolvedCombined.table);
          if (recovered !== undefined) {
            input.table = resolvedCombined.table;
            input.column1 = resolvedCombined.column;
          }
        }
      }
    }
    if (!recovered) throw tableErr;
    tableCheck = recovered;
  }
  const [resolvedCol1, resolvedCol2] = await validateColumnsExist(
    adapter,
    input.table,
    [input.column1, input.column2],
  );
  const bareCol1 =
    resolvedCol1 ?? extractBareColumnName(input.column1, tableCheck.table);
  await validateNumericColumn(adapter, input.table, input.column1);
  const bareCol2 =
    resolvedCol2 ?? extractBareColumnName(input.column2, tableCheck.table);
  await validateNumericColumn(adapter, input.table, input.column2);

  return { input, tableCheck, bareCol1, bareCol2 };
}
