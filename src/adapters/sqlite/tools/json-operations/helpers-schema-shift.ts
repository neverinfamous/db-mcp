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

export type PathsTargetKey =
  | "path"
  | "paths"
  | "selectPaths"
  | "sets"
  | "value"
  | "mergeData"
  | "sampleSize"
  | "expectedVersion"
  | "outputFormat";

function formatCombinedSchemaTable(schema: string, table: string): string {
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table);
  return isSimple
    ? `${schema}.${table}`
    : `"${schema.replace(/"/g, '""')}"."${table.replace(/"/g, '""')}"`;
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
    (rawTable.includes(".") && rawCol.includes("."))
  ) {
    return params;
  }
  if (
    thirdKey === "outputFormat" &&
    ["preserve", "text", "jsonb"].includes(
      cleanThird.replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
    )
  ) {
    return params;
  }
  if (thirdKey === "sampleSize" && !isNaN(Number(cleanThird))) {
    return params;
  }
  if (thirdKey === "path" && cleanThird.startsWith("$")) {
    return params;
  }
  if (
    thirdKey === "whereClause" &&
    (/[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(cleanThird) ||
      cleanThird.startsWith("{") ||
      cleanThird.startsWith("["))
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
    if (isFirstSchema || isSecondSchema) {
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
      if (shiftedFromValue) {
        const next: Record<string, unknown> = { ...params };
        next["table"] = combinedTable;
        next["column"] = rawThird;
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
  } catch {
    // Ignore pragma errors and let normal validation proceed
  }
  return params;
}

export interface RawColPayloadClassification {
  isRawColSetsPayload: boolean;
  isRawColCondArray: boolean;
  isRawColPathsLike: boolean;
  isRawColWhereCondition: boolean;
  isRawColFilterOrCondObj: boolean;
  isRawColWhereClauseStr: boolean;
  isRawColOutputFormatStr: boolean;
}

function isSetEntryRecord(e: unknown): boolean {
  return (
    isRecord(e) &&
    (typeof e["path"] === "string" || typeof e["jsonPath"] === "string") &&
    ("value" in e || "newValue" in e || "data" in e)
  );
}

export function classifyRawColPayload(
  rawCol: unknown,
  pathsTargetKey: PathsTargetKey,
): RawColPayloadClassification {
  const isRawColSetsPayload = (() => {
    if (
      Array.isArray(rawCol) ||
      rawCol instanceof Set ||
      Object.prototype.toString.call(rawCol) === "[object Set]"
    ) {
      const arr = Array.isArray(rawCol)
        ? rawCol
        : Array.from(rawCol as Iterable<unknown>);
      return arr.length > 0 && arr.every(isSetEntryRecord);
    }
    if (
      rawCol instanceof Map ||
      Object.prototype.toString.call(rawCol) === "[object Map]"
    ) {
      const entries = Array.from(rawCol as Iterable<[unknown, unknown]>);
      return (
        pathsTargetKey === "sets" &&
        entries.length > 0 &&
        entries.every(([k]) => typeof k === "string" && k.trim().startsWith("$"))
      );
    }
    if (isRecord(rawCol)) {
      if (isSetEntryRecord(rawCol)) return true;
      const keys = Object.keys(rawCol);
      return (
        pathsTargetKey === "sets" &&
        keys.length > 0 &&
        keys.every((k) => k.trim().startsWith("$"))
      );
    }
    if (typeof rawCol === "string") {
      const trimmed = rawCol.trim();
      if (
        (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            return parsed.length > 0 && parsed.every(isSetEntryRecord);
          }
          if (isRecord(parsed)) {
            if (isSetEntryRecord(parsed)) return true;
            const keys = Object.keys(parsed);
            return (
              pathsTargetKey === "sets" &&
              keys.length > 0 &&
              keys.every((k) => k.trim().startsWith("$"))
            );
          }
        } catch {
          return false;
        }
      }
    }
    return false;
  })();

  const isRawColCondArray = (() => {
    if (isRawColSetsPayload) return false;
    if (
      Array.isArray(rawCol) ||
      rawCol instanceof Set ||
      Object.prototype.toString.call(rawCol) === "[object Set]"
    ) {
      const arr = Array.isArray(rawCol)
        ? rawCol
        : Array.from(rawCol as Iterable<unknown>);
      return arr.length > 0 && arr.every((e) => isRecord(e));
    }
    if (typeof rawCol === "string" && rawCol.trim().startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(rawCol.trim());
        return (
          Array.isArray(parsed) && parsed.length > 0 && parsed.every((e) => isRecord(e))
        );
      } catch {
        return false;
      }
    }
    return false;
  })();

  const isRawColPathsLike =
    !isRawColSetsPayload &&
    !isRawColCondArray &&
    (Array.isArray(rawCol) ||
      rawCol instanceof Set ||
      Object.prototype.toString.call(rawCol) === "[object Set]" ||
      (typeof rawCol === "string" &&
        (rawCol.trim().startsWith("[") || rawCol.includes(","))));

  const isRawColWhereCondition =
    !isRawColSetsPayload &&
    isRecord(rawCol) &&
    ("column" in rawCol || "field" in rawCol || "col" in rawCol) &&
    ("operator" in rawCol || "op" in rawCol || "value" in rawCol || "val" in rawCol) &&
    !Object.keys(rawCol).some((k) => k.trim().startsWith("$"));

  const isRawColFilterOrCondObj =
    !isRawColSetsPayload &&
    (isRecord(rawCol) ||
      rawCol instanceof Map ||
      Object.prototype.toString.call(rawCol) === "[object Map]" ||
      (typeof rawCol === "string" &&
        rawCol.trim().startsWith("{") &&
        rawCol.trim().endsWith("}")));

  const isRawColWhereClauseStr =
    typeof rawCol === "string" &&
    !rawCol.trim().startsWith("$") &&
    !rawCol.trim().startsWith("[") &&
    !rawCol.trim().startsWith("{") &&
    /[=<>!]|--|\/\*|;|^\s*not\s+|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(rawCol);

  const isRawColOutputFormatStr =
    pathsTargetKey === "outputFormat" &&
    typeof rawCol === "string" &&
    /^(?:preserve|text|jsonb)$/i.test(
      rawCol.trim().replace(/^["'`]|["'`]$/g, "").trim(),
    );

  return {
    isRawColSetsPayload,
    isRawColCondArray,
    isRawColPathsLike,
    isRawColWhereCondition,
    isRawColFilterOrCondObj,
    isRawColWhereClauseStr,
    isRawColOutputFormatStr,
  };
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
    const trimmedRawCol = rawCol.trim();
    const unquotedRawCol = unquoteIdentifier(trimmedRawCol);
    const colSplit =
      splitLastUnquotedDot(trimmedRawCol) ??
      (unquotedRawCol !== trimmedRawCol
        ? splitLastUnquotedDot(unquotedRawCol)
        : null);
    if (colSplit !== null) {
      const directExists = await validateConvenienceTableExists(adapter, rawTable);
      if (directExists !== null) {
        const cleanSchema = unquoteIdentifier(rawTable.trim()).trim();
        const cleanTbl = unquoteIdentifier(colSplit.prefix).trim();
        const combinedTable = formatCombinedSchemaTable(cleanSchema, cleanTbl);
        if ((await validateConvenienceTableExists(adapter, combinedTable)) === null) {
          return { ...params, table: combinedTable, column: colSplit.suffix };
        }
        const innerColSplit = splitLastUnquotedDot(colSplit.prefix);
        if (innerColSplit !== null) {
          const candidateTbl = formatCombinedSchemaTable(
            cleanSchema,
            unquoteIdentifier(innerColSplit.prefix).trim(),
          );
          const candidateCol = `${unquoteIdentifier(innerColSplit.suffix)}.${unquoteIdentifier(colSplit.suffix)}`;
          if ((await validateConvenienceTableExists(adapter, candidateTbl)) === null) {
            try {
              const matched = await validateColumnExists(
                adapter,
                candidateTbl,
                quoteSingleIdentifier(candidateCol),
              );
              return {
                ...params,
                table: candidateTbl,
                column: quoteSingleIdentifier(matched),
              };
            } catch {
              // Ignore if dotted column does not exist on candidateTbl
            }
          }
        }
      }
    }
  }
  if (
    typeof rawTable === "string" &&
    typeof rawCol === "string" &&
    splitLastUnquotedDot(rawCol.trim()) === null
  ) {
    const trimmedRawTable = rawTable.trim();
    const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
    const tblSplit =
      splitLastUnquotedDot(trimmedRawTable) ??
      (unquotedRawTable !== trimmedRawTable
        ? splitLastUnquotedDot(unquotedRawTable)
        : null);
    if (tblSplit !== null) {
      const directExists = await validateConvenienceTableExists(adapter, rawTable);
      if (directExists !== null) {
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
          const candidateCol = `${unquoteIdentifier(innerTblSplit.suffix)}.${unquoteIdentifier(tblSplit.suffix)}`;
          if ((await validateConvenienceTableExists(adapter, candidateTbl)) === null) {
            try {
              const matched = await validateColumnExists(
                adapter,
                candidateTbl,
                quoteSingleIdentifier(candidateCol),
              );
              return {
                ...params,
                table: candidateTbl,
                column: quoteSingleIdentifier(matched),
              };
            } catch {
              // Ignore if dotted column does not exist on candidateTbl
            }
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
      }
    }
  }
  if (
    (rawTable === undefined || rawTable === null) &&
    typeof rawCol === "string"
  ) {
    const trimmedRawCol = rawCol.trim();
    const unquotedRawCol = unquoteIdentifier(trimmedRawCol);
    const split =
      splitLastUnquotedDot(trimmedRawCol) ??
      (unquotedRawCol !== trimmedRawCol
        ? splitLastUnquotedDot(unquotedRawCol)
        : null);
    if (split !== null) {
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
    }
  }
  return params;
}
