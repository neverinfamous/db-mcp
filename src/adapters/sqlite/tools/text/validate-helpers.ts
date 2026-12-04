/**
 * Text Normalize & Validate Tool Helpers
 *
 * Cell decoding, target column fetching, mode/pattern alias normalization,
 * and regex pattern resolution for `sqlite_text_normalize` and `sqlite_text_validate`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import type { WhereCondition } from "../../../../utils/where-clause.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  VALID_NORMALIZE_MODES,
  VALID_VALIDATE_PATTERNS,
  isOneOf,
  resolveTextValidateTableExists,
  resolveTextSchemaTarget,
  validateColumnExists,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  buildRegexSelectSql,
  buildRegexWhereClause,
  formatTextColumnValueExpr,
  truncateSurrogateSafe,
} from "./helpers.js";
import { stripAccents, VALIDATION_PATTERNS } from "./formatting.js";
import { executeRegexSafely } from "./regex.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";
import { getSchemaTableHint } from "./search-query.js";
import { extractDirectNormalizeValidateDottedContext } from "../../schemas/text.js";

const UNICODE_NORM_FORMS: Record<string, "NFC" | "NFD" | "NFKC" | "NFKD"> = {
  nfc: "NFC",
  nfd: "NFD",
  nfkc: "NFKC",
  nfkd: "NFKD",
};

function pickInternalAlias(
  existingColumns: ReadonlySet<string>,
  preferred: string,
): string {
  let candidate = preferred;
  let suffix = 99;
  while (existingColumns.has(candidate.toLowerCase())) {
    candidate = `${preferred}_${String(suffix++)}`;
  }
  return candidate;
}

export function decodeCellText(
  rawValue: unknown,
  jsonIndent?: number,
): string | null {
  if (rawValue === null || rawValue === undefined) {
    return null;
  }
  if (typeof rawValue === "string") {
    return truncateSurrogateSafe(rawValue, 500000);
  }
  if (rawValue instanceof Uint8Array) {
    const slice =
      rawValue.length > 300000 ? rawValue.subarray(0, 300000) : rawValue;
    return new TextDecoder().decode(slice);
  }
  if (typeof rawValue === "object") {
    try {
      return JSON.stringify(
        rawValue,
        (_: string, v: unknown): unknown =>
          typeof v === "bigint" ? v.toString() : v,
        jsonIndent,
      );
    } catch {
      return "[unserializable]";
    }
  }
  if (typeof rawValue === "number" || typeof rawValue === "boolean") {
    return String(rawValue);
  }
  return typeof rawValue === "bigint" ? rawValue.toString() : "";
}

async function resolveValidateTargetColumn(
  adapter: SqliteAdapter,
  rawParams: unknown,
  isCodeMode: boolean,
  input: Parameters<typeof resolveTextValidateTableExists>[1] & {
    schema?: string | undefined;
  },
): Promise<{
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  if (!isCodeMode) {
    const resolved = await resolveDirectSingleColumnTarget(
      adapter,
      rawParams,
      {
        table: input.table,
        column: input.column,
        schema: input.schema,
      },
      extractDirectNormalizeValidateDottedContext,
      true,
    );
    return {
      effectiveTable: resolved.table,
      tableCheck: resolved.tableCheck,
      resolvedCol: resolved.resolvedCol,
    };
  }
  const tableCheck = await resolveTextSchemaTarget(
    adapter,
    input.schema,
    () => resolveTextValidateTableExists(adapter, input),
    getSchemaTableHint(input.table, input.schema),
  );
  const resolvedCol = await validateColumnExists(
    adapter,
    input.table,
    input.column,
  );
  return {
    effectiveTable: input.table,
    tableCheck,
    resolvedCol,
  };
}

export async function fetchTargetColumnRows(
  adapter: SqliteAdapter,
  rawParams: unknown,
  isCodeMode: boolean,
  input: Parameters<typeof resolveTextValidateTableExists>[1] & {
    schema?: string | undefined;
    conditions?: WhereCondition[] | undefined;
    whereClause?: string | undefined;
    limit: number;
    offset?: number | undefined;
  },
  preferredAlias: string,
  onBeforeQuery?: () => void,
): Promise<{
  colName: string;
  valueAlias: string;
  existingColumns: Set<string>;
  rawRows: Record<string, unknown>[];
}> {
  const { effectiveTable, tableCheck, resolvedCol } =
    await resolveValidateTargetColumn(adapter, rawParams, isCodeMode, input);

  const table = formatRegexTable(effectiveTable, tableCheck);
  const existingColumns = await getTableColumnSet(adapter, tableCheck);
  const colName = resolveBareColumnName(
    resolvedCol,
    tableCheck.table,
    existingColumns,
    tableCheck.schema,
  );
  const column =
    !existingColumns.has(colName.toLowerCase()) &&
    ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
      ? colName.toLowerCase()
      : quoteSingleIdentifier(colName);

  onBeforeQuery?.();

  const valueAlias = pickInternalAlias(existingColumns, preferredAlias);
  const valExpr = formatTextColumnValueExpr(column, valueAlias);
  let sql = await buildRegexSelectSql(adapter, table, tableCheck, valExpr);
  const queryParams: unknown[] = [];
  if (input.conditions || input.whereClause) {
    const { whereSql, whereParams } = await buildRegexWhereClause(
      adapter,
      effectiveTable,
      table,
      tableCheck.table,
      input,
      existingColumns,
    );
    if (whereSql !== "") {
      sql += ` WHERE ${whereSql}`;
      queryParams.push(...whereParams);
    }
  }
  sql += ` LIMIT ${String(input.limit)}`;
  if (input.offset !== undefined && input.offset > 0) {
    sql += ` OFFSET ${String(input.offset)}`;
  }

  const result = await adapter.executeReadQuery(sql, queryParams);
  return {
    colName,
    valueAlias,
    existingColumns,
    rawRows: result.rows ?? [],
  };
}

export function resolveNormalizedUnicodeMode(rawModeInput: string | undefined): string {
  const rawMode = rawModeInput
    ? rawModeInput
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_")
    : "";
  const inputMode =
    rawMode === "stripaccents" ||
    rawMode === "remove_accents" ||
    rawMode === "removeaccents" ||
    rawMode === "no_accents" ||
    rawMode === "noaccents" ||
    rawMode === "deaccent" ||
    rawMode === "unaccent"
      ? "strip_accents"
      : rawMode;
  if (!inputMode || !isOneOf(inputMode, VALID_NORMALIZE_MODES)) {
    throw new ValidationError(
      `Invalid mode '${rawModeInput ?? ""}'. Must be one of: ${VALID_NORMALIZE_MODES.join(", ")}`,
    );
  }
  return inputMode === "accents" ? "strip_accents" : inputMode;
}

export function applyUnicodeNormalization(
  original: string,
  normalizedMode: string,
): string {
  if (normalizedMode === "strip_accents") {
    return stripAccents(original);
  }
  const form = UNICODE_NORM_FORMS[normalizedMode] ?? "NFC";
  return original.normalize(form);
}

export function resolveValidatePatternChoice(
  rawPatternInput: string | undefined,
): (typeof VALID_VALIDATE_PATTERNS)[number] {
  const rawPattern = rawPatternInput
    ? rawPatternInput
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_")
    : "";
  const inputPattern =
    rawPattern === "e_mail" || rawPattern === "mail"
      ? "email"
      : rawPattern === "phone_number" ||
          rawPattern === "phonenumber" ||
          rawPattern === "tel" ||
          rawPattern === "telephone"
        ? "phone"
        : rawPattern === "uri"
          ? "url"
          : rawPattern === "guid"
            ? "uuid"
            : rawPattern === "ip" ||
                rawPattern === "ip_address" ||
                rawPattern === "ipv4_address"
              ? "ipv4"
              : rawPattern === "regex" || rawPattern === "regexp"
                ? "custom"
                : rawPattern;
  if (!inputPattern || !isOneOf(inputPattern, VALID_VALIDATE_PATTERNS)) {
    throw new ValidationError(
      `Invalid pattern '${rawPatternInput ?? ""}'. Must be one of: ${VALID_VALIDATE_PATTERNS.join(", ")}`,
    );
  }
  return inputPattern;
}

export function resolveValidateRegexSpec(
  inputPattern: (typeof VALID_VALIDATE_PATTERNS)[number],
  rawPatternInput: string,
  customPattern: string | undefined,
  customFlags: string | undefined,
): { patternStr: string; flagsStr: string } {
  if (inputPattern === "custom") {
    if (!customPattern) {
      throw new ValidationError(
        "customPattern is required when pattern='custom'",
        "VALIDATION_ERROR",
        { details: { parameter: "customPattern" } },
      );
    }
    const flagsStr = customFlags ?? "";
    executeRegexSafely(customPattern, [], "match", 0, 1, flagsStr);
    return { patternStr: customPattern, flagsStr };
  }
  const foundPattern = VALIDATION_PATTERNS[inputPattern];
  if (!foundPattern) {
    throw new ValidationError(`Unknown pattern: ${rawPatternInput}`);
  }
  return { patternStr: foundPattern.source, flagsStr: foundPattern.flags };
}
