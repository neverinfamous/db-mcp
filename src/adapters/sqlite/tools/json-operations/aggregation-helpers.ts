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
import { maskSqlQuotedSegments } from "../../../../utils/sql-comments.js";
import {
  preprocessTableParams,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { validateColumnExists } from "../column-validation.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isRowidAlias,
  resolveAndValidateGroupColumn,
} from "./helpers.js";

export { resolveGroupArrayTableAndColumns } from "./group-array-resolution.js";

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
  allowSwappedSchema = false,
): Promise<string> {
  if (!allowExpressions) {
    return resolveAndValidateGroupColumn(
      adapter,
      rawTable,
      resolvedTableName,
      colInput,
      safeTable,
      resolvedSchema,
      allowSwappedSchema,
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
      allowSwappedSchema,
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

export {
  collectRowidCols,
  resolveUnshadowedImplicitRowidCols,
} from "./aggregation-rowid-helpers.js";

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
  const unquoted = maskSqlQuotedSegments(trimmed, " ")
    .replace(/->>?/g, " ");
  return /[=<>!;]|--|\/\*|\s(?:is|in|like|glob|between|and|or|not)\s|^\s*not\s/i.test(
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

export async function resolveDottedColumnOnTable(
  adapter: SqliteAdapter,
  candidateTbl: string,
  colPrefix: string,
  colSuffix: string,
): Promise<string | null> {
  if ((await validateConvenienceTableExists(adapter, candidateTbl)) !== null) {
    return null;
  }
  const candidateCol = `${unquoteIdentifier(colPrefix)}.${unquoteIdentifier(colSuffix)}`;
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

const NO_OMITTED_TABLE_MATCH = Symbol("NO_OMITTED_TABLE_MATCH");

async function tryResolveOmittedTableForField(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  colField: string,
): Promise<unknown> {
  const rawCol = params[colField];
  if (typeof rawCol !== "string" || rawCol.trim() === "") {
    return NO_OMITTED_TABLE_MATCH;
  }
  const trimmedCol = rawCol.trim();
  const unquotedCol = unquoteIdentifier(trimmedCol);
  const colSplit =
    splitLastUnquotedDotInRef(trimmedCol) ??
    (unquotedCol !== trimmedCol
      ? splitLastUnquotedDotInRef(unquotedCol)
      : null);
  if (colSplit === null) return NO_OMITTED_TABLE_MATCH;

  const candidateParams = preprocessTableParams({
    ...params,
    table: colSplit.prefix,
    [colField]: colSplit.suffix,
  });
  const candidateTable =
    isRecord(candidateParams) && typeof candidateParams["table"] === "string"
      ? candidateParams["table"]
      : colSplit.prefix;
  if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
    return candidateParams;
  }

  const innerColSplit = splitLastUnquotedDotInRef(colSplit.prefix);
  if (innerColSplit === null) return NO_OMITTED_TABLE_MATCH;

  const innerParams = preprocessTableParams({
    ...params,
    table: innerColSplit.prefix,
  });
  const innerTbl =
    isRecord(innerParams) && typeof innerParams["table"] === "string"
      ? innerParams["table"]
      : innerColSplit.prefix;
  const matchedCol = await resolveDottedColumnOnTable(
    adapter,
    innerTbl,
    innerColSplit.suffix,
    colSplit.suffix,
  );
  if (matchedCol !== null && isRecord(innerParams)) {
    return { ...innerParams, [colField]: matchedCol };
  }
  return NO_OMITTED_TABLE_MATCH;
}

async function stepOmittedTableField(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  colFields: readonly string[],
  index: number,
): Promise<unknown> {
  const colField = colFields[index];
  if (colField === undefined) return params;
  const matched = await tryResolveOmittedTableForField(adapter, params, colField);
  if (matched !== NO_OMITTED_TABLE_MATCH) return matched;
  return stepOmittedTableField(adapter, params, colFields, index + 1);
}

export async function resolveOmittedTableFromDottedCol(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  colFields: readonly string[],
): Promise<unknown> {
  return stepOmittedTableField(adapter, params, colFields, 0);
}

export interface DottedPrefixResolution {
  resolvedPrefix: string;
  resolvedSuffix: string;
  prefixExists: unknown;
}

export async function resolveDottedTablePrefixSplit(
  adapter: SqliteAdapter,
  split: { prefix: string; suffix: string },
): Promise<DottedPrefixResolution> {
  let resolvedPrefix = split.prefix;
  let resolvedSuffix = split.suffix;
  let prefixExists = await validateConvenienceTableExists(
    adapter,
    resolvedPrefix,
  );
  if (prefixExists === null) {
    return { resolvedPrefix, resolvedSuffix, prefixExists };
  }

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
  if (prefixExists !== null) {
    const innerPrefixSplit = splitLastUnquotedDotInRef(split.prefix);
    if (innerPrefixSplit !== null) {
      const matchedCol = await resolveDottedColumnOnTable(
        adapter,
        innerPrefixSplit.prefix,
        innerPrefixSplit.suffix,
        split.suffix,
      );
      if (matchedCol !== null) {
        resolvedPrefix = innerPrefixSplit.prefix;
        resolvedSuffix = matchedCol;
        prefixExists = null;
      }
    }
  }
  return { resolvedPrefix, resolvedSuffix, prefixExists };
}

export async function tryResolveDottedColumnShift(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
  rawCol: string,
  targetField: string,
): Promise<Record<string, unknown> | null> {
  const trimmedCol = rawCol.trim();
  const unquotedCol = unquoteIdentifier(trimmedCol);
  const colSplit =
    splitLastUnquotedDotInRef(trimmedCol) ??
    (unquotedCol !== trimmedCol ? splitLastUnquotedDotInRef(unquotedCol) : null);
  if (colSplit === null) return null;

  const dottedCombined = formatSchemaTableCombo(rawTable, colSplit.prefix);
  if ((await validateConvenienceTableExists(adapter, dottedCombined)) === null) {
    return {
      ...params,
      table: dottedCombined,
      [targetField]: colSplit.suffix,
    };
  }
  const innerSplit = splitLastUnquotedDotInRef(colSplit.prefix);
  if (innerSplit === null) return null;

  const candidateTbl = formatSchemaTableCombo(rawTable, innerSplit.prefix);
  const matchedCol = await resolveDottedColumnOnTable(
    adapter,
    candidateTbl,
    innerSplit.suffix,
    colSplit.suffix,
  );
  if (matchedCol !== null) {
    return {
      ...params,
      table: candidateTbl,
      [targetField]: matchedCol,
    };
  }
  return null;
}
