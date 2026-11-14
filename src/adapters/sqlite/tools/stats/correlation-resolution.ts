import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  extractBareColumnName,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../schemas/stats/basic-count-preprocess.js";
import {
  parseCorrelationColumnsList,
  splitCommaCorrelationColumns,
} from "../../schemas/stats/percentile-corr-preprocess.js";
import {
  CorrelationValidationSchema,
  preprocessCorrelationPreSplit,
  type CorrelationInput,
} from "../../schemas/stats.js";

export type { CorrelationInput };

export const splitCommaColumns = splitCommaCorrelationColumns;
export const parseCorrelationColumns = parseCorrelationColumnsList;

export async function resolveCorrelationInputAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: CorrelationInput;
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  bareCol1: string;
  bareCol2: string;
}> {
  const pre = preprocessCorrelationPreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    CorrelationValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid correlation parameters",
      "VALIDATION_ERROR",
    );
  }
  const isUnsetStr = (v: unknown): boolean =>
    v === undefined ||
    v === null ||
    (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

  const rec: Record<string, unknown> = { ...pre };
  if (rec["columns"] !== undefined && rec["columns"] !== null) {
    const parsedCols = parseCorrelationColumns(rec["columns"]);
    const hasCol1 =
      typeof rec["column1"] === "string" && !isUnsetStr(rec["column1"]);
    const hasCol2 =
      typeof rec["column2"] === "string" && !isUnsetStr(rec["column2"]);
    if (parsedCols !== null && parsedCols.length === 2) {
      if (!hasCol1) rec["column1"] = parsedCols[0];
      if (!hasCol2) rec["column2"] = parsedCols[1];
      Reflect.deleteProperty(rec, "columns");
    } else if (!hasCol1 || !hasCol2) {
      throw new ValidationError(
        "'columns' must contain exactly 2 column names for correlation",
        "VALIDATION_ERROR",
      );
    } else {
      Reflect.deleteProperty(rec, "columns");
    }
  }

  let unsplitTableCandidate: string | undefined;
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

  const resolveWithHint = async (
    rawRef: string,
  ): Promise<{ table: string; column: string } | null> =>
    (await resolveDottedWithOptionalSchema(adapter, rawRef, rec["schema"])) ??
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
    const resolvedTblSplit = await resolveDottedWithOptionalSchema(
      adapter,
      rec["table"],
      rec["schema"],
    );
    const resolvedCol1Split =
      resolvedTblSplit === null && rec["column1"].includes(".")
        ? await resolveDottedWithOptionalSchema(
            adapter,
            rec["column1"],
            rec["schema"],
          )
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

  const input = CorrelationValidationSchema.parse(rec);
  let effectiveTable = input.table;
  let effectiveCol1 = input.column1;
  let effectiveCol2 = input.column2;
  let tableCheck: { schema: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        effectiveTable,
        effectiveCol1,
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        effectiveCol1 = explicitTarget.effectiveColumn;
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
            "column2: Invalid input: expected string, received undefined",
          );
        }
      }
      throw schemaErr;
    }
  } else {
    try {
      tableCheck = await validateTableExists(adapter, effectiveTable);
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
        throw new ValidationError(
          "column2: Invalid input: expected string, received undefined",
        );
      }
      const fmtRef = (s: string): string =>
        s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
          ? quoteSingleIdentifier(unquoteIdentifier(s))
          : s;
      let recovered: { schema: string; table: string } | undefined;
      const recoverDottedCol = async (
        colKey: "column1" | "column2",
      ): Promise<{ table: string; column: string } | null> => {
        const colVal = colKey === "column1" ? effectiveCol1 : effectiveCol2;
        const resSchemaCol = await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(colVal)}`,
        );
        if (resSchemaCol !== null) {
          recovered = await tryValidate(resSchemaCol.table);
          if (recovered !== undefined) {
            effectiveTable = resSchemaCol.table;
            if (colKey === "column1") effectiveCol1 = resSchemaCol.column;
            else effectiveCol2 = resSchemaCol.column;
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
            `${effectiveTable}.${colTblRef}`,
            `${colTblRef}.${effectiveTable}`,
          ]) {
            recovered = await tryValidate(candidate);
            if (recovered !== undefined) {
              effectiveTable = candidate;
              if (colKey === "column1") effectiveCol1 = splitCol.column;
              else effectiveCol2 = splitCol.column;
              return null;
            }
          }
        }
        return splitCol;
      };
      if (!effectiveTable.includes(".") && effectiveCol1.includes(".")) {
        await recoverDottedCol("column1");
      }
      if (
        !recovered &&
        !effectiveTable.includes(".") &&
        effectiveCol2.includes(".")
      ) {
        const splitCol = await recoverDottedCol("column2");
        if (splitCol !== null) {
          const combinedCol1 = `${effectiveTable}.${effectiveCol1}`;
          try {
            await validateColumnsExist(adapter, splitCol.table, [combinedCol1]);
            recovered = await tryValidate(splitCol.table);
            if (recovered !== undefined) {
              effectiveTable = splitCol.table;
              effectiveCol1 = combinedCol1;
              effectiveCol2 = splitCol.column;
            }
          } catch {
            // ignore
          }
        }
      }
      if (!recovered && effectiveTable.includes(".")) {
        if (!effectiveCol1.includes(".")) {
          const res1 = await resolveDottedTableAndColumn(
            adapter,
            `${unquoteIdentifier(effectiveCol1)}.${unquoteIdentifier(effectiveTable)}`,
          );
          if (res1 !== null) {
            recovered = await tryValidate(res1.table);
            if (recovered !== undefined) {
              effectiveTable = res1.table;
              effectiveCol1 = res1.column;
            }
          }
        }
        if (!recovered && !effectiveCol2.includes(".")) {
          const res2 = await resolveDottedTableAndColumn(
            adapter,
            `${unquoteIdentifier(effectiveCol2)}.${unquoteIdentifier(effectiveTable)}`,
          );
          if (res2 !== null) {
            recovered = await tryValidate(res2.table);
            if (recovered !== undefined) {
              effectiveTable = res2.table;
              effectiveCol2 = effectiveCol1;
              effectiveCol1 = res2.column;
            }
          }
        }
        const splitTbl =
          splitDottedTableColumn(effectiveTable) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveTable));
        const dotIdx = effectiveTable.indexOf(".");
        const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
        const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
        if (!recovered) {
          const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
          recovered = await tryValidate(swappedTbl);
          if (recovered !== undefined) {
            effectiveTable = swappedTbl;
          }
        }
        if (!recovered && !effectiveCol1.includes(".")) {
          const cand = `${effectiveCol1}.${fmtRef(partA)}`;
          recovered = await tryValidate(cand);
          if (recovered !== undefined) {
            effectiveTable = cand;
            effectiveCol1 = partB;
          }
        }
        if (!recovered && !effectiveCol2.includes(".")) {
          const cand = `${effectiveCol2}.${fmtRef(partA)}`;
          recovered = await tryValidate(cand);
          if (recovered !== undefined) {
            effectiveTable = cand;
            effectiveCol2 = effectiveCol1;
            effectiveCol1 = partB;
          }
        }
        if (!recovered) {
          const resolvedCombined = await resolveDottedTableAndColumn(
            adapter,
            `${effectiveTable}.${effectiveCol1}`,
          );
          if (resolvedCombined !== null) {
            recovered = await tryValidate(resolvedCombined.table);
            if (recovered !== undefined) {
              effectiveTable = resolvedCombined.table;
              effectiveCol1 = resolvedCombined.column;
            }
          }
        }
      }
      if (!recovered) throw tableErr;
      tableCheck = recovered;
    }
  }

  const [resolvedCol1, resolvedCol2] = await validateColumnsExist(
    adapter,
    effectiveTable,
    [effectiveCol1, effectiveCol2],
  );
  const bareCol1 =
    resolvedCol1 ??
    extractBareColumnName(effectiveCol1, tableCheck.table, tableCheck.schema);
  await validateNumericColumn(adapter, effectiveTable, effectiveCol1);
  const bareCol2 =
    resolvedCol2 ??
    extractBareColumnName(effectiveCol2, tableCheck.table, tableCheck.schema);
  await validateNumericColumn(adapter, effectiveTable, effectiveCol2);

  input.column1 = effectiveCol1;
  input.column2 = effectiveCol2;
  return { input, effectiveTable, tableCheck, bareCol1, bareCol2 };
}
