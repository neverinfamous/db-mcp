/**
 * JSON Aggregation Helpers
 *
 * Shared expression, column, and schema resolution helpers for JSON group aggregation tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateSafeExpression,
} from "../../../../utils/index.js";
import {
  preprocessTableParams,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { validateColumnExists } from "../column-validation.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  resolveConditionsPolymorphism,
  isRowidAlias,
  resolveAndValidateGroupColumn,
} from "./helpers.js";

export function normalizeExpressionTableReferences(
  expr: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): string {
  if (
    resolvedSchema === undefined ||
    resolvedSchema === null ||
    resolvedSchema === ""
  ) {
    return expr;
  }
  const parts = expr.split(/('(?:[^']|'')*')/g);
  const threePartRegex =
    /((?:[a-zA-Z_]\w*|"(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]))\.((?:[a-zA-Z_]\w*|"(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]))\.((?:[a-zA-Z_]\w*|"(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]))/g;
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(
        threePartRegex,
        (full, schemaTok: string, tableTok: string, colTok: string) => {
          if (
            unquoteIdentifier(schemaTok).toLowerCase() ===
              resolvedSchema.toLowerCase() &&
            unquoteIdentifier(tableTok).toLowerCase() ===
              resolvedTableName.toLowerCase()
          ) {
            return `${quoteSingleIdentifier(resolvedTableName)}.${colTok}`;
          }
          return full;
        },
      );
    })
    .join("");
}

export async function resolveColumnOrExpression(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTableName: string,
  colInput: string,
  safeTable: string,
  allowExpressions: boolean,
  paramName: string,
  resolvedSchema?: string | null,
): Promise<string> {
  if (!allowExpressions) {
    return resolveAndValidateGroupColumn(
      adapter,
      rawTable,
      resolvedTableName,
      colInput,
      safeTable,
      resolvedSchema,
    );
  }
  try {
    return await resolveAndValidateGroupColumn(
      adapter,
      rawTable,
      resolvedTableName,
      colInput,
      safeTable,
      resolvedSchema,
    );
  } catch (err: unknown) {
    if (isRowidAlias(colInput, resolvedTableName, resolvedSchema)) {
      throw err;
    }
    validateSafeExpression(colInput, paramName);
    return normalizeExpressionTableReferences(
      colInput,
      resolvedTableName,
      resolvedSchema,
    );
  }
}

export function collectRowidCols(
  allowExpressions: boolean,
  cols: (string | undefined)[],
): string[] {
  const rowidCols = new Set<string>();
  for (const col of cols) {
    if (col === undefined) continue;
    if (allowExpressions) {
      const stripped = col.replace(/'(?:[^']|'')*'/g, "");
      if (/\browid\b/i.test(stripped)) rowidCols.add("rowid");
      if (/\b_rowid_\b/i.test(stripped)) rowidCols.add("_rowid_");
      if (/\boid\b/i.test(stripped)) rowidCols.add("oid");
    } else {
      const unquoted = unquoteIdentifier(col).toLowerCase();
      if (
        unquoted === "rowid" ||
        unquoted === "_rowid_" ||
        unquoted === "oid"
      ) {
        rowidCols.add(unquoted);
      }
    }
  }
  return [...rowidCols];
}

export function splitLastUnquotedDotInRef(
  ref: string,
): { prefix: string; suffix: string } | null {
  let inQuote: string | null = null;
  let lastDot = -1;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i];
    if (inQuote !== null) {
      if (ch === inQuote) {
        if (i + 1 < ref.length && ref[i + 1] === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      } else if (inQuote === "[" && ch === "]") {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === ".") {
      lastDot = i;
    }
  }
  if (lastDot <= 0 || lastDot >= ref.length - 1) return null;
  return {
    prefix: ref.slice(0, lastDot).trim(),
    suffix: ref.slice(lastDot + 1).trim(),
  };
}

export function formatSchemaTableCombo(
  schemaInput: string,
  tableInput: string,
): string {
  const cleanSchema = unquoteIdentifier(schemaInput.trim()).trim();
  const cleanTbl = unquoteIdentifier(tableInput.trim()).trim();
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTbl);
  return isSimple
    ? `${cleanSchema}.${cleanTbl}`
    : `"${cleanSchema.replace(/"/g, '""')}"."${cleanTbl.replace(/"/g, '""')}"`;
}

export function isWhereLikeSqlString(val: string): boolean {
  const trimmed = val.trim();
  if (/^\s*case\b[\s\S]*\bend\s*$/i.test(trimmed)) return false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return true;
  const unquoted = trimmed
    .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g, " ")
    .replace(/->>?/g, " ");
  return /[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|^\s*not\s+/i.test(
    unquoted,
  );
}

export async function isKnownSchemaName(
  adapter: SqliteAdapter,
  candidate: string,
): Promise<boolean> {
  const clean = unquoteIdentifier(candidate.trim()).trim().toLowerCase();
  if (clean === "") return false;
  if (clean === "main" || clean === "temp") return true;
  try {
    const dbRes = await adapter.executeReadQuery(
      "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?) LIMIT 1",
      [clean],
    );
    return (dbRes.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function isActualTableColumn(
  adapter: SqliteAdapter,
  tableRef: string,
  colCandidate: string,
): Promise<boolean> {
  try {
    await validateColumnExists(adapter, tableRef, colCandidate);
    return true;
  } catch {
    return false;
  }
}

export async function resolveGroupArrayTableAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  if (typeof rawTable !== "string" || rawTable.trim() === "") {
    for (const colField of ["valueColumn", "groupByColumn"] as const) {
      const rawCol = params[colField];
      if (typeof rawCol === "string" && rawCol.trim() !== "") {
        const trimmedCol = rawCol.trim();
        const unquotedCol = unquoteIdentifier(trimmedCol);
        const colSplit =
          splitLastUnquotedDotInRef(trimmedCol) ??
          (unquotedCol !== trimmedCol
            ? splitLastUnquotedDotInRef(unquotedCol)
            : null);
        if (colSplit !== null) {
          const candidateParams = preprocessTableParams({
            ...params,
            table: colSplit.prefix,
            [colField]: colSplit.suffix,
          });
          const candidateTable =
            isRecord(candidateParams) &&
            typeof candidateParams["table"] === "string"
              ? candidateParams["table"]
              : colSplit.prefix;
          if (
            (await validateConvenienceTableExists(adapter, candidateTable)) ===
            null
          ) {
            return candidateParams;
          }
        }
      }
    }
    return params;
  }

  const trimmedRawTable = rawTable.trim();
  const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
  const directExists = await validateConvenienceTableExists(adapter, rawTable);
  if (directExists === null) {
    const rawValCol = params["valueColumn"];
    if (
      typeof rawValCol === "string" &&
      rawValCol.trim() !== "" &&
      params["groupByColumn"] !== undefined &&
      splitLastUnquotedDotInRef(trimmedRawTable) === null &&
      (await isKnownSchemaName(adapter, rawValCol))
    ) {
      const swappedTable = formatSchemaTableCombo(rawValCol, rawTable);
      if (
        (await validateConvenienceTableExists(adapter, swappedTable)) ===
          null &&
        !(await isActualTableColumn(adapter, rawTable, rawValCol))
      ) {
        const next: Record<string, unknown> = {
          ...params,
          table: swappedTable,
          valueColumn: params["groupByColumn"],
        };
        if (
          typeof params["whereClause"] === "string" &&
          params["conditions"] === undefined &&
          !isWhereLikeSqlString(params["whereClause"])
        ) {
          next["groupByColumn"] = params["whereClause"];
          delete next["whereClause"];
        } else {
          delete next["groupByColumn"];
        }
        return next;
      }
    }
    return params;
  }

  const split =
    splitLastUnquotedDotInRef(trimmedRawTable) ??
    (unquotedRawTable !== trimmedRawTable
      ? splitLastUnquotedDotInRef(unquotedRawTable)
      : null);
  if (split !== null) {
    let resolvedPrefix = split.prefix;
    let resolvedSuffix = split.suffix;
    let prefixExists = await validateConvenienceTableExists(
      adapter,
      resolvedPrefix,
    );
    if (prefixExists !== null) {
      const unquotedSuffix = unquoteIdentifier(split.suffix.trim());
      if (unquotedSuffix !== split.suffix.trim()) {
        const innerSplit = splitLastUnquotedDotInRef(unquotedSuffix);
        if (innerSplit !== null) {
          const candidatePrefix = `${split.prefix}.${innerSplit.prefix}`;
          if (
            (await validateConvenienceTableExists(adapter, candidatePrefix)) ===
            null
          ) {
            resolvedPrefix = candidatePrefix;
            resolvedSuffix = innerSplit.suffix;
            prefixExists = null;
          }
        }
      }
    }
    const rawValCol = params["valueColumn"];
    if (
      typeof rawValCol === "string" &&
      rawValCol.trim() !== "" &&
      splitLastUnquotedDotInRef(resolvedPrefix) === null &&
      (await isKnownSchemaName(adapter, rawValCol))
    ) {
      const schemaQualifiedPrefix = formatSchemaTableCombo(
        rawValCol,
        resolvedPrefix,
      );
      if (
        (await validateConvenienceTableExists(
          adapter,
          schemaQualifiedPrefix,
        )) === null &&
        (prefixExists !== null ||
          params["groupByColumn"] !== undefined ||
          !(await isActualTableColumn(adapter, resolvedPrefix, rawValCol)))
      ) {
        return {
          ...params,
          table: schemaQualifiedPrefix,
          valueColumn: resolvedSuffix,
        };
      }
    }
    if (prefixExists === null) {
      if (rawValCol === undefined) {
        return {
          ...params,
          table: resolvedPrefix,
          valueColumn: resolvedSuffix,
        };
      }
      if (params["groupByColumn"] === undefined) {
        const next: Record<string, unknown> = {
          ...params,
          table: resolvedPrefix,
          valueColumn: resolvedSuffix,
        };
        if (typeof rawValCol === "boolean") {
          next["allowExpressions"] ??= rawValCol;
        } else if (
          typeof rawValCol === "number" ||
          typeof rawValCol === "bigint"
        ) {
          if (params["limit"] === undefined) {
            next["limit"] = rawValCol;
          } else if (params["offset"] === undefined) {
            next["offset"] = params["limit"];
            next["limit"] = rawValCol;
          }
        } else if (isRecord(rawValCol) || Array.isArray(rawValCol)) {
          next["conditions"] ??= rawValCol;
          return resolveConditionsPolymorphism(next);
        } else if (
          typeof rawValCol === "string" &&
          isWhereLikeSqlString(rawValCol)
        ) {
          next["whereClause"] ??= rawValCol;
          return resolveConditionsPolymorphism(next);
        } else {
          next["groupByColumn"] = rawValCol;
        }
        return next;
      }
    }
    return params;
  }

  const rawValCol = params["valueColumn"];
  if (typeof rawValCol === "string" && rawValCol.trim() !== "") {
    const combinedTable = formatSchemaTableCombo(rawTable, rawValCol);
    const combinedExists = await validateConvenienceTableExists(
      adapter,
      combinedTable,
    );
    if (combinedExists === null && params["groupByColumn"] !== undefined) {
      const next: Record<string, unknown> = {
        ...params,
        table: combinedTable,
        valueColumn: params["groupByColumn"],
      };
      if (
        typeof params["whereClause"] === "string" &&
        params["conditions"] === undefined &&
        !isWhereLikeSqlString(params["whereClause"])
      ) {
        next["groupByColumn"] = params["whereClause"];
        delete next["whereClause"];
      } else {
        delete next["groupByColumn"];
      }
      return next;
    }
    const trimmedValCol = rawValCol.trim();
    const unquotedValCol = unquoteIdentifier(trimmedValCol);
    const valSplit =
      splitLastUnquotedDotInRef(trimmedValCol) ??
      (unquotedValCol !== trimmedValCol
        ? splitLastUnquotedDotInRef(unquotedValCol)
        : null);
    if (valSplit !== null) {
      const dottedCombined = formatSchemaTableCombo(rawTable, valSplit.prefix);
      const dottedExists = await validateConvenienceTableExists(
        adapter,
        dottedCombined,
      );
      if (dottedExists === null) {
        return {
          ...params,
          table: dottedCombined,
          valueColumn: valSplit.suffix,
        };
      }
      const innerValSplit = splitLastUnquotedDotInRef(valSplit.prefix);
      if (innerValSplit !== null) {
        const candidateTbl = formatSchemaTableCombo(
          rawTable,
          innerValSplit.prefix,
        );
        const candidateCol = `${unquoteIdentifier(innerValSplit.suffix)}.${unquoteIdentifier(valSplit.suffix)}`;
        if (
          (await validateConvenienceTableExists(adapter, candidateTbl)) === null
        ) {
          try {
            const matched = await validateColumnExists(
              adapter,
              candidateTbl,
              quoteSingleIdentifier(candidateCol),
            );
            return {
              ...params,
              table: candidateTbl,
              valueColumn: quoteSingleIdentifier(matched),
            };
          } catch {
            // Ignore if dotted column does not exist on candidateTbl
          }
        }
      }
    }
  }
  return params;
}
