import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  extractBareColumnName,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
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
  let rawParams = params;
  if (
    typeof rawParams === "object" &&
    rawParams !== null &&
    !Array.isArray(rawParams)
  ) {
    const rec = rawParams as Record<string, unknown>;
    // Check columns/cols tuple
    if (
      (rec["columns"] !== undefined && rec["columns"] !== null) ||
      (rec["cols"] !== undefined && rec["cols"] !== null)
    ) {
      const parsedCols = parseCorrelationColumns(rec["columns"] ?? rec["cols"]);
      const col1Candidate =
        rec["column1"] ??
        rec["col1"] ??
        rec["columnName1"] ??
        rec["field1"] ??
        rec["xColumnName"] ??
        rec["xColumn"] ??
        rec["columnX"] ??
        rec["colX"] ??
        rec["column1Name"] ??
        rec["targetColumn1"] ??
        rec["x"];
      const col2Candidate =
        rec["column2"] ??
        rec["col2"] ??
        rec["columnName2"] ??
        rec["field2"] ??
        rec["yColumnName"] ??
        rec["yColumn"] ??
        rec["columnY"] ??
        rec["colY"] ??
        rec["column2Name"] ??
        rec["targetColumn2"] ??
        rec["y"];
      const hasCol1 =
        typeof col1Candidate === "string" && col1Candidate.trim() !== "";
      const hasCol2 =
        typeof col2Candidate === "string" && col2Candidate.trim() !== "";
      if (parsedCols !== null && parsedCols.length === 2) {
        rawParams = {
          ...rec,
          column1: hasCol1 ? col1Candidate : parsedCols[0],
          column2: hasCol2 ? col2Candidate : parsedCols[1],
        };
      } else if (!hasCol1 || !hasCol2) {
        throw new ValidationError(
          "'columns' must contain exactly 2 column names for correlation",
          "VALIDATION_ERROR",
        );
      }
    }
  }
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
  let unsplitTableCandidate: string | undefined;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    if (
      typeof rec["table"] === "string" &&
      rec["column1"] === undefined &&
      rec["column2"] === undefined
    ) {
      const parsedFromTable = parseCorrelationColumns(rec["table"]);
      if (parsedFromTable !== null && parsedFromTable.length === 2) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = undefined;
        rec["column1"] = parsedFromTable[0];
        rec["column2"] = parsedFromTable[1];
      }
    }
    const hasTable =
      typeof rec["table"] === "string" && rec["table"].trim() !== "";
    if (!hasTable) {
      if (typeof rec["column1"] === "string" && rec["column1"].includes(".")) {
        const split =
          (await resolveDottedTableAndColumn(adapter, rec["column1"])) ??
          splitDottedTableColumn(rec["column1"]) ??
          splitDottedTableColumn(unquoteIdentifier(rec["column1"]));
        if (split !== null) {
          rec["table"] = split.table;
          rec["column1"] = split.column;
        }
      } else if (
        typeof rec["column2"] === "string" &&
        rec["column2"].includes(".")
      ) {
        const split =
          (await resolveDottedTableAndColumn(adapter, rec["column2"])) ??
          splitDottedTableColumn(rec["column2"]) ??
          splitDottedTableColumn(unquoteIdentifier(rec["column2"]));
        if (split !== null) {
          rec["table"] = split.table;
          rec["column2"] = split.column;
        }
      }
    } else if (
      typeof rec["table"] === "string" &&
      rec["column1"] === undefined &&
      typeof rec["column2"] === "string"
    ) {
      const split =
        (await resolveDottedTableAndColumn(adapter, rec["table"])) ??
        splitDottedTableColumn(rec["table"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["table"]));
      if (split !== null) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["column1"] = split.column;
      }
    } else if (
      typeof rec["table"] === "string" &&
      typeof rec["column1"] === "string" &&
      rec["column2"] === undefined
    ) {
      const resolvedTblSplit = await resolveDottedTableAndColumn(
        adapter,
        rec["table"],
      );
      const resolvedCol1Split =
        resolvedTblSplit === null && rec["column1"].includes(".")
          ? await resolveDottedTableAndColumn(adapter, rec["column1"])
          : null;
      if (
        resolvedCol1Split !== null &&
        !["main", "temp"].includes(
          rec["table"]
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        )
      ) {
        let isSchemaPrefix = false;
        try {
          await validateTableExists(
            adapter,
            `${rec["table"]}.${resolvedCol1Split.table}`,
          );
          isSchemaPrefix = true;
        } catch {
          // ignore
        }
        if (!isSchemaPrefix) {
          rec["column2"] = resolvedCol1Split.column;
          rec["column1"] = rec["table"];
          rec["table"] = resolvedCol1Split.table;
        }
      } else {
        const split =
          resolvedTblSplit ??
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
          rec["column2"] = rec["column1"];
          rec["column1"] = split.column;
        } else if (
          split === null &&
          rec["column1"].includes(".") &&
          !["main", "temp"].includes(
            rec["table"]
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          )
        ) {
          const splitCol1 =
            splitDottedTableColumn(rec["column1"]) ??
            splitDottedTableColumn(unquoteIdentifier(rec["column1"]));
          if (splitCol1 !== null) {
            let isSchemaPrefix = false;
            try {
              await validateTableExists(
                adapter,
                `${rec["table"]}.${splitCol1.table}`,
              );
              isSchemaPrefix = true;
            } catch {
              // ignore
            }
            if (!isSchemaPrefix) {
              rec["column2"] = splitCol1.column;
              rec["column1"] = rec["table"];
              rec["table"] = splitCol1.table;
            }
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
    if (unsplitTableCandidate !== undefined) {
      let unsplitExists = false;
      try {
        await validateTableExists(adapter, unsplitTableCandidate);
        unsplitExists = true;
      } catch {
        // ignore
      }
      if (unsplitExists) {
        CorrelationSchema.parse({
          ...(typeof aliasedParams === "object" && aliasedParams !== null
            ? aliasedParams
            : {}),
          table: unsplitTableCandidate,
          column2: undefined,
        });
      }
    }
    let recovered: { schema: string; table: string } | undefined;
    if (!input.table.includes(".") && input.column1.includes(".")) {
      const splitCol =
        (await resolveDottedTableAndColumn(adapter, input.column1)) ??
        splitDottedTableColumn(input.column1) ??
        splitDottedTableColumn(unquoteIdentifier(input.column1));
      if (splitCol !== null) {
        for (const candidate of [
          `${input.table}.${splitCol.table}`,
          `${splitCol.table}.${input.table}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, candidate);
            input.table = candidate;
            input.column1 = splitCol.column;
            break;
          } catch {
            // ignore
          }
        }
      }
    }
    if (!recovered && !input.table.includes(".") && input.column2.includes(".")) {
      const splitCol =
        (await resolveDottedTableAndColumn(adapter, input.column2)) ??
        splitDottedTableColumn(input.column2) ??
        splitDottedTableColumn(unquoteIdentifier(input.column2));
      if (splitCol !== null) {
        for (const candidate of [
          `${input.table}.${splitCol.table}`,
          `${splitCol.table}.${input.table}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, candidate);
            input.table = candidate;
            input.column2 = splitCol.column;
            break;
          } catch {
            // ignore
          }
        }
        if (!recovered) {
          const combinedCol1 = `${input.table}.${input.column1}`;
          try {
            await validateColumnsExist(adapter, splitCol.table, [
              combinedCol1,
            ]);
            recovered = await validateTableExists(adapter, splitCol.table);
            input.table = splitCol.table;
            input.column1 = combinedCol1;
            input.column2 = splitCol.column;
          } catch {
            // ignore
          }
        }
      }
    }
    if (!recovered && input.table.includes(".")) {
      const splitTbl =
        splitDottedTableColumn(input.table) ??
        splitDottedTableColumn(unquoteIdentifier(input.table));
      const dotIdx = input.table.indexOf(".");
      const partA = splitTbl?.table ?? input.table.slice(0, dotIdx);
      const partB = splitTbl?.column ?? input.table.slice(dotIdx + 1);
      try {
        recovered = await validateTableExists(adapter, `${partB}.${partA}`);
        input.table = `${partB}.${partA}`;
      } catch {
        if (!input.column1.includes(".")) {
          try {
            recovered = await validateTableExists(
              adapter,
              `${input.column1}.${partA}`,
            );
            input.table = `${input.column1}.${partA}`;
            input.column1 = partB;
          } catch {
            // ignore
          }
        }
        if (!recovered && !input.column2.includes(".")) {
          try {
            recovered = await validateTableExists(
              adapter,
              `${input.column2}.${partA}`,
            );
            input.table = `${input.column2}.${partA}`;
            input.column2 = input.column1;
            input.column1 = partB;
          } catch {
            // ignore
          }
        }
        if (!recovered) {
          const resolvedCombined = await resolveDottedTableAndColumn(
            adapter,
            `${input.table}.${input.column1}`,
          );
          if (resolvedCombined !== null) {
            try {
              recovered = await validateTableExists(
                adapter,
                resolvedCombined.table,
              );
              input.table = resolvedCombined.table;
              input.column1 = resolvedCombined.column;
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
