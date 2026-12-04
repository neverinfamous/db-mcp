/**
 * JSON Operations Schema Shift & Payload Classification Helpers
 *
 * Positional shift resolution for attached schemas and payload classification
 * for dotted table/column parameter resolution.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import {
  preprocessTableParams,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { splitLastUnquotedDot } from "./helpers-validator-columns.js";

export {
  classifyRawColPayload,
  type PathsTargetKey,
  type RawColPayloadClassification,
} from "./helpers-payload-classify.js";

function formatCombinedSchemaTable(schema: string, table: string): string {
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table);
  return isSimple
    ? `${schema}.${table}`
    : `"${schema.replace(/"/g, '""')}"."${table.replace(/"/g, '""')}"`;
}

function isLiteralThirdArg(
  thirdKey: "outputFormat" | "sampleSize" | "whereClause" | "path",
  cleanThird: string,
): boolean {
  if (
    thirdKey === "outputFormat" &&
    ["preserve", "text", "jsonb"].includes(
      cleanThird.replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
    )
  ) {
    return true;
  }
  if (thirdKey === "sampleSize" && !isNaN(Number(cleanThird))) return true;
  if (thirdKey === "path" && cleanThird.startsWith("$")) return true;
  if (
    thirdKey === "whereClause" &&
    (/[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(cleanThird) ||
      cleanThird.startsWith("{") ||
      cleanThird.startsWith("["))
  ) {
    return true;
  }
  return false;
}

function buildAttachedSchemaShiftResult(
  params: Record<string, unknown>,
  combinedTable: string,
  rawThird: string,
  thirdKey: "outputFormat" | "sampleSize" | "whereClause" | "path",
  shiftedFromValue: boolean,
): Record<string, unknown> {
  if (shiftedFromValue) {
    const next: Record<string, unknown> = {
      ...params,
      table: combinedTable,
      column: rawThird,
    };
    if (params["conditions"] !== undefined) {
      const rawCondMap: unknown =
        typeof params["conditions"] === "object" && params["conditions"] !== null
          ? Reflect.get(params["conditions"], "_rawConditionMap")
          : undefined;
      next["value"] = rawCondMap !== undefined ? rawCondMap : params["conditions"];
      delete next["conditions"];
    } else if (params["whereClause"] !== undefined) {
      next["value"] = params["whereClause"];
      delete next["whereClause"];
    }
    return next;
  }

  const next: Record<string, unknown> = Object.fromEntries(
    Object.entries(params).filter(([k]) => k !== thirdKey),
  );
  next["table"] = combinedTable;
  next["column"] = rawThird;
  if (
    (thirdKey === "path" ||
      thirdKey === "outputFormat" ||
      thirdKey === "sampleSize") &&
    typeof params["whereClause"] === "string"
  ) {
    const rawFourth = params["whereClause"].trim();
    const isFourthWhere =
      /[=<>!()]|--|\/\*|;|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(
        rawFourth,
      ) ||
      rawFourth.startsWith("{") ||
      rawFourth.startsWith("[");
    if (!isFourthWhere) {
      next[thirdKey] = params["whereClause"];
      delete next["whereClause"];
    }
  }
  return next;
}

export async function resolveAttachedSchemaPositionalShift(
  adapter: SqliteAdapter,
  params: unknown,
  thirdKey: "outputFormat" | "sampleSize" | "whereClause" | "path",
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  const rawCol = params["column"];
  const shiftedFromValue =
    thirdKey === "path" &&
    params["path"] === undefined &&
    typeof params["value"] === "string" &&
    (params["conditions"] !== undefined || params["whereClause"] !== undefined);
  const rawThird = shiftedFromValue ? params["value"] : params[thirdKey];
  if (
    typeof rawTable !== "string" ||
    typeof rawCol !== "string" ||
    typeof rawThird !== "string"
  ) {
    return params;
  }
  const cleanSchema = unquoteIdentifier(rawTable.trim()).trim();
  const cleanTbl = unquoteIdentifier(rawCol.trim()).trim();
  const cleanThird = rawThird.trim();
  if (
    cleanSchema === "" ||
    cleanTbl === "" ||
    cleanThird === "" ||
    (rawTable.includes(".") && rawCol.includes(".")) ||
    isLiteralThirdArg(thirdKey, cleanThird)
  ) {
    return params;
  }

  try {
    const dbRes = await adapter.executeReadQuery(
      `SELECT name FROM pragma_database_list WHERE (LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)) AND LOWER(name) NOT IN ('main', 'temp')`,
      [cleanSchema, cleanTbl],
    );
    const attachedNames = new Set(
      (dbRes.rows ?? [])
        .map((r) => (typeof r["name"] === "string" ? r["name"].toLowerCase() : ""))
        .filter((n) => n !== ""),
    );
    const isFirstSchema = attachedNames.has(cleanSchema.toLowerCase());
    const isSecondSchema =
      !isFirstSchema &&
      (attachedNames.has(cleanTbl.toLowerCase()) ||
        ["main", "temp"].includes(cleanTbl.toLowerCase()));
    if (!isFirstSchema && !isSecondSchema) return params;

    const resolvedSchema = isFirstSchema ? cleanSchema : cleanTbl;
    const resolvedTbl = isFirstSchema ? cleanTbl : cleanSchema;
    const combinedTable = formatCombinedSchemaTable(resolvedSchema, resolvedTbl);
    if (
      (isSecondSchema ||
        shiftedFromValue ||
        rawTable.includes(".") ||
        rawCol.includes(".")) &&
      (await validateConvenienceTableExists(adapter, combinedTable)) !== null
    ) {
      return params;
    }
    return buildAttachedSchemaShiftResult(
      params,
      combinedTable,
      rawThird,
      thirdKey,
      shiftedFromValue,
    );
  } catch {
    return params;
  }
}

function splitTrimmedDotted(ref: string): { prefix: string; suffix: string } | null {
  const trimmed = ref.trim();
  const unquoted = unquoteIdentifier(trimmed);
  return (
    splitLastUnquotedDot(trimmed) ??
    (unquoted !== trimmed ? splitLastUnquotedDot(unquoted) : null)
  );
}

async function tryValidateDottedColOnTable(
  adapter: SqliteAdapter,
  candidateTbl: string,
  colPrefix: string,
  colSuffix: string,
): Promise<string | null> {
  const candidateCol = `${unquoteIdentifier(colPrefix)}.${unquoteIdentifier(colSuffix)}`;
  if ((await validateConvenienceTableExists(adapter, candidateTbl)) !== null) {
    return null;
  }
  try {
    const matched = await validateColumnExists(
      adapter,
      candidateTbl,
      quoteSingleIdentifier(candidateCol),
    );
    return quoteSingleIdentifier(matched);
  } catch {
    return null;
  }
}

async function trySwapDottedColSecondArg(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
  rawCol: string,
): Promise<Record<string, unknown> | null> {
  const colSplit = splitTrimmedDotted(rawCol);
  if (colSplit === null) return null;
  if ((await validateConvenienceTableExists(adapter, rawTable)) === null) {
    return null;
  }
  const cleanSchema = unquoteIdentifier(rawTable.trim()).trim();
  const cleanTbl = unquoteIdentifier(colSplit.prefix).trim();
  const combinedTable = formatCombinedSchemaTable(cleanSchema, cleanTbl);
  if ((await validateConvenienceTableExists(adapter, combinedTable)) === null) {
    return { ...params, table: combinedTable, column: colSplit.suffix };
  }
  const innerColSplit = splitLastUnquotedDot(colSplit.prefix);
  if (innerColSplit === null) return null;
  const candidateTbl = formatCombinedSchemaTable(
    cleanSchema,
    unquoteIdentifier(innerColSplit.prefix).trim(),
  );
  const matched = await tryValidateDottedColOnTable(
    adapter,
    candidateTbl,
    innerColSplit.suffix,
    colSplit.suffix,
  );
  return matched !== null ? { ...params, table: candidateTbl, column: matched } : null;
}

async function trySwapDottedTableFirstArg(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
  rawCol: string,
): Promise<Record<string, unknown> | null> {
  const tblSplit = splitTrimmedDotted(rawTable);
  if (tblSplit === null) return null;
  if ((await validateConvenienceTableExists(adapter, rawTable)) === null) {
    return null;
  }
  const cleanSchema = unquoteIdentifier(rawCol.trim()).trim();
  const cleanTbl = unquoteIdentifier(tblSplit.prefix).trim();
  const combinedTable = formatCombinedSchemaTable(cleanSchema, cleanTbl);
  if ((await validateConvenienceTableExists(adapter, combinedTable)) === null) {
    return { ...params, table: combinedTable, column: tblSplit.suffix };
  }
  const innerTblSplit = splitLastUnquotedDot(tblSplit.prefix);
  if (innerTblSplit !== null) {
    const candidateTbl = formatCombinedSchemaTable(
      cleanSchema,
      unquoteIdentifier(innerTblSplit.prefix).trim(),
    );
    const matched = await tryValidateDottedColOnTable(
      adapter,
      candidateTbl,
      innerTblSplit.suffix,
      tblSplit.suffix,
    );
    if (matched !== null) {
      return { ...params, table: candidateTbl, column: matched };
    }
  }
  if (!rawCol.trim().startsWith("$")) {
    const revSchema = unquoteIdentifier(tblSplit.suffix).trim();
    if (revSchema !== "" && cleanTbl !== "") {
      const reversedTable = formatCombinedSchemaTable(revSchema, cleanTbl);
      if ((await validateConvenienceTableExists(adapter, reversedTable)) === null) {
        return { ...params, table: reversedTable };
      }
    }
  }
  return null;
}

async function tryRecoverNullTableDottedCol(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawCol: string,
): Promise<Record<string, unknown> | null> {
  const split = splitTrimmedDotted(rawCol);
  if (split === null) return null;
  const candidateParams = preprocessTableParams({
    ...params,
    table: split.prefix,
    column: split.suffix,
  });
  const candidateTable =
    isRecord(candidateParams) && typeof candidateParams["table"] === "string"
      ? candidateParams["table"]
      : split.prefix;
  if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
    return isRecord(candidateParams)
      ? candidateParams
      : { ...params, table: candidateTable, column: split.suffix };
  }
  return null;
}

export async function resolveSecondaryDottedSchemaSwaps(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: unknown,
  rawCol: unknown,
): Promise<unknown> {
  if (
    typeof rawTable === "string" &&
    typeof rawCol === "string" &&
    splitLastUnquotedDot(rawTable.trim()) === null
  ) {
    const res = await trySwapDottedColSecondArg(adapter, params, rawTable, rawCol);
    if (res !== null) return res;
  }
  if (
    typeof rawTable === "string" &&
    typeof rawCol === "string" &&
    splitLastUnquotedDot(rawCol.trim()) === null
  ) {
    const res = await trySwapDottedTableFirstArg(adapter, params, rawTable, rawCol);
    if (res !== null) return res;
  }
  if ((rawTable === undefined || rawTable === null) && typeof rawCol === "string") {
    const res = await tryRecoverNullTableDottedCol(adapter, params, rawCol);
    if (res !== null) return res;
  }
  return params;
}
