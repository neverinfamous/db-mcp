import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { quoteTableColumn } from "../../../sqlite/tools/core/convenience.js";
import {
  coerceEnumValues,
  coerceNumber,
  loadWindowTableMetadataForCheck,
  validateColumnInTable,
  validateWindowTableExists,
  type WindowTableMetadata,
} from "./table-column-validation.js";
import {
  hasMatchingOuterDelimiters,
  resolveSelectColumns,
  validateOrderByColumns,
  validatePartitionByColumns,
} from "./clause-validation.js";
import {
  buildNormalizedWindowWhere,
  formatWindowResultRows,
  isNumericType,
  NUMERIC_TYPES,
  preParseLagLeadTargetSplit,
  splitWindowTargetWithOuterUnwrap,
  validateNumericColumn,
} from "./helpers-conditions.js";

export {
  buildNormalizedWindowWhere,
  coerceNumber,
  coerceEnumValues,
  formatWindowResultRows,
  isNumericType,
  loadWindowTableMetadataForCheck,
  NUMERIC_TYPES,
  preParseLagLeadTargetSplit,
  splitWindowTargetWithOuterUnwrap,
  validateNumericColumn,
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
  type WindowTableMetadata,
};

export function finalizeWindowSql(
  innerSql: string,
  projectedColumns: string[] | undefined,
  internalAlias: string,
  outAlias: string,
): string {
  const qInternal = quoteSingleIdentifier(internalAlias);
  const qOut = quoteSingleIdentifier(outAlias);
  const cols = projectedColumns ?? [];
  const outLower = outAlias.toLowerCase();
  if (!cols.some((col) => col.toLowerCase() === outLower)) {
    return innerSql.replace(`as ${qInternal}`, `as ${qOut}`);
  }
  const uniqueProjectedCols = [
    ...new Set(cols.filter((col) => col.toLowerCase() !== outLower)),
  ];
  return `SELECT ${uniqueProjectedCols
    .map((col) => quoteSingleIdentifier(col))
    .concat([`${qInternal} AS ${qOut}`])
    .join(", ")} FROM (${innerSql})`;
}

/**
 * Sanitize a PARTITION BY expression by validating each column reference.
 * Only allows comma-separated column names (no expressions).
 */
export function sanitizePartitionBy(
  partitionBy: string,
  resolvedTableName?: string,
): string {
  const columns = (
    partitionBy.match(
      /(?:[^,`"'[]|"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\])+/g,
    ) ?? []
  )
    .map((c) => c.trim())
    .filter(Boolean);

  const sanitized: string[] = [];
  for (const col of columns) {
    if (resolvedTableName !== undefined) {
      sanitized.push(quoteTableColumn(col, resolvedTableName));
      continue;
    }
    const isQuoted = hasMatchingOuterDelimiters(col);
    if (isQuoted) {
      sanitized.push(quoteSingleIdentifier(unquoteIdentifier(col)));
    } else {
      const colName = col.replace(/^["'`[]|["'`\]]$/g, "");
      if (colName.includes(".")) {
        const segments = colName.split(".");
        for (const segment of segments) {
          quoteIdentifier(segment.replace(/^["'`[]|["'`\]]$/g, ""));
        }
        sanitized.push(segments.map((s) => quoteIdentifier(s.replace(/^["'`[]|["'`\]]$/g, ""))).join("."));
      } else {
        quoteIdentifier(colName);
        sanitized.push(quoteIdentifier(colName));
      }
    }
  }
  return sanitized.join(", ");
}

/**
 * Sanitize an ORDER BY expression by validating each column reference.
 * Preserves ASC/DESC and NULLS FIRST/LAST direction keywords.
 */
export function sanitizeOrderByExpr(
  orderBy: string,
  resolvedTableName?: string,
): string {
  const parts =
    orderBy.match(
      /(?:[^,`"'[]|"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\])+/g,
    ) ?? [];
  const sanitized: string[] = [];
  for (const part of parts) {
    const tokens =
      part
        .trim()
        .match(
          /(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|\S)+/g,
        ) ?? [];
    const colToken = tokens[0];
    if (!colToken) continue;

    let sanitizedColName: string;
    if (resolvedTableName !== undefined) {
      sanitizedColName = quoteTableColumn(colToken, resolvedTableName);
    } else if (hasMatchingOuterDelimiters(colToken)) {
      sanitizedColName = quoteSingleIdentifier(unquoteIdentifier(colToken));
    } else {
      const colName = colToken.replace(/^["'`[]|["'`\]]$/g, "");
      if (colName.includes(".")) {
        const segments = colName.split(".");
        for (const segment of segments) {
          quoteIdentifier(segment.replace(/^["'`[]|["'`\]]$/g, ""));
        }
        sanitizedColName = segments.map((s) => quoteIdentifier(s.replace(/^["'`[]|["'`\]]$/g, ""))).join(".");
      } else {
        quoteIdentifier(colName);
        sanitizedColName = quoteIdentifier(colName);
      }
    }

    const keywords: string[] = [];
    for (let i = 1; i < tokens.length; i++) {
      const token = tokens[i]?.toUpperCase();
      if (token && ["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(token)) {
        keywords.push(token);
      }
    }

    if (keywords.length > 0) {
      sanitized.push(`${sanitizedColName} ${keywords.join(" ")}`);
    } else {
      sanitized.push(sanitizedColName);
    }
  }
  return sanitized.join(", ");
}

/**
 * Validate that a default value is a safe SQL literal (numeric or quoted string).
 * Rejects expressions, function calls, subqueries, and injection payloads.
 */
export function validateDefaultValue(value: string): void {
  // Allow numeric literals (integers and decimals, optionally negative)
  if (/^-?\d+(\.\d+)?$/.test(value)) return;

  // Allow single-quoted string literals (supports '' for escaped quotes)
  if (/^'(?:[^']|'')*'$/.test(value)) return;

  // Allow NULL, TRUE, FALSE keywords
  if (/^(NULL|TRUE|FALSE)$/i.test(value)) return;

  throw new ValidationError(
    `Invalid default value: '${value}'. Only numeric literals, single-quoted strings, or NULL/TRUE/FALSE are permitted.`,
    "NATIVE_WINDOW_INVALID_DEFAULT",
  );
}

export function pickSafeWindowAlias(
  baseAlias: string,
  projectedColumns?: string[],
): string {
  const usedLower = new Set(
    (projectedColumns ?? []).map((c) => c.toLowerCase()),
  );
  let candidate = baseAlias;
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${baseAlias}${String(suffix++)}`;
  }
  return candidate;
}

export async function tryValidateWindowTable(
  adapter: NativeSqliteAdapter,
  candidate: string,
): Promise<{ schema?: string; table: string } | undefined> {
  try {
    return await validateWindowTableExists(adapter, candidate);
  } catch {
    return undefined;
  }
}

export async function resolveNativeWindowSplitTableOrSwapped(
  adapter: NativeSqliteAdapter,
  tableRef: string,
): Promise<
  | { resolvedTable: string; tableCheck: { schema?: string; table: string } }
  | undefined
> {
  const direct = await tryValidateWindowTable(adapter, tableRef);
  if (direct) return { resolvedTable: tableRef, tableCheck: direct };
  if (tableRef.includes(".")) {
    const pSub = parseTableReference(tableRef);
    if (pSub.schema && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pSub.table)) {
      const swPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pSub.schema)
        ? pSub.schema
        : quoteSingleIdentifier(pSub.schema);
      const swappedSub = `${pSub.table}.${swPart}`;
      const swappedCheck = await tryValidateWindowTable(adapter, swappedSub);
      if (swappedCheck)
        return { resolvedTable: swappedSub, tableCheck: swappedCheck };
    }
  }
  return undefined;
}

export async function tryResolveNativeWindowDottedSwappedOrSchemaCol(
  adapter: NativeSqliteAdapter,
  rawTable: string,
  otherCol: string,
): Promise<
  | {
      tableCheck: { schema?: string; table: string };
      resolvedTable: string;
      swappedCol?: string;
    }
  | undefined
> {
  const parsedFailed = parseTableReference(rawTable);
  if (
    parsedFailed.schema === undefined ||
    parsedFailed.schema === "" ||
    !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
  ) {
    return undefined;
  }
  const swappedPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.schema)
    ? parsedFailed.schema
    : quoteSingleIdentifier(parsedFailed.schema);
  const swappedSchemaTable = `${parsedFailed.table}.${swappedPart}`;
  const swappedCheck = await tryValidateWindowTable(
    adapter,
    swappedSchemaTable,
  );
  if (swappedCheck) {
    return { tableCheck: swappedCheck, resolvedTable: swappedSchemaTable };
  }
  const cleanOtherSchema = unquoteIdentifier(otherCol.trim());
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOtherSchema)) {
    const otherSchemaTable = `${cleanOtherSchema}.${swappedPart}`;
    const otherCheck = await tryValidateWindowTable(adapter, otherSchemaTable);
    if (otherCheck) {
      return {
        tableCheck: otherCheck,
        resolvedTable: otherSchemaTable,
        swappedCol: parsedFailed.table,
      };
    }
  }
  return undefined;
}

