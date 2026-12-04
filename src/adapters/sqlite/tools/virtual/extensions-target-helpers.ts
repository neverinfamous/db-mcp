/**
 * Extension Table Target Resolution Helpers
 *
 * Extracted parsing and schema disambiguation helpers for R*Tree and series table creation.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  InvalidIdentifierError,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";

export const RTREE_ID_COL_KEYS = [
  "idColumn", "id_column", "idCol", "id_col", "id", "pk", "primaryKey", "primary_key",
  "column", "columnName", "column_name", "col", "colName", "col_name", "field",
] as const;

export const SERIES_COL_KEYS = [
  "columnName", "column_name", "column", "col", "colName", "col_name", "field",
  "idColumn", "id_column", "idCol", "id_col", "id", "pk", "primaryKey", "primary_key",
] as const;

export interface ParsedExtensionTableRef {
  parsed: { schema: string | undefined; table: string };
  rawUnquotedTable: string;
  parsedUnquoted: { schema: string; table: string } | undefined;
}

export interface RequestedSchemaInfo {
  requestedSchema: string | undefined;
  isQuotedSchema: boolean;
}

export interface ExtensionColumnOrderInfo {
  hasExplicitIdColParam: boolean;
  hasExplicitSeriesColParam: boolean;
  idColBeforeSchema: boolean;
}

export interface TargetResolutionInput {
  tableName: string;
  schema?: string | undefined;
  idColumn?: string | undefined;
  columnName?: string | undefined;
}

export interface TargetResolutionOptions {
  rawParams?: unknown;
  isRtree?: boolean;
  isCodeMode?: boolean;
}

export interface TargetSchemaResolution {
  targetSchema: string | undefined;
  actualTableName: string;
  displayTable: string;
  shiftedIdColumn?: string | undefined;
  shiftedColumnName?: string | undefined;
}

function isOuterQuoted(str: string): boolean {
  return (
    (str.startsWith('"') && str.endsWith('"')) ||
    (str.startsWith("'") && str.endsWith("'")) ||
    (str.startsWith("`") && str.endsWith("`")) ||
    (str.startsWith("[") && str.endsWith("]"))
  );
}

export async function fetchAttachedDbNames(
  adapter: SqliteAdapter,
): Promise<string[]> {
  const extractNames = (
    res: { rows?: Record<string, unknown>[] } | undefined,
  ): string[] =>
    res?.rows
      ? res.rows
          .map((row: Record<string, unknown>) =>
            typeof row["name"] === "string" ? row["name"] : "",
          )
          .filter(Boolean)
      : [];
  const readDbs = await adapter.executeReadQuery("PRAGMA database_list");
  const rawReadDbNames = extractNames(readDbs);
  let writeDbNames: string[] = [];
  try {
    const writeDbs = await adapter.executeWriteQuery("PRAGMA database_list");
    writeDbNames = extractNames(writeDbs);
  } catch {
    // Fallback if executeWriteQuery is not mocked for PRAGMA database_list
  }
  return Array.from(
    new Set(["main", "temp", ...rawReadDbNames, ...writeDbNames]),
  );
}

export function resolveShiftedTableTarget(
  rawCandidate: string,
  targetDb: string,
  dbNames: readonly string[],
  rawErrorInput: string,
): string {
  const trimmed = rawCandidate.trim();
  const unquoted = unquoteIdentifier(trimmed);
  if (unquoted.trim() === "") {
    throw new InvalidIdentifierError(
      rawErrorInput,
      "Table name must be a non-empty string",
    );
  }
  const directParsed = parseTableReference(trimmed);
  const effectiveParsed =
    directParsed.schema !== undefined
      ? directParsed
      : isOuterQuoted(trimmed) && unquoted.includes(".")
        ? parseTableReference(unquoted)
        : directParsed;
  const parsedSchema =
    effectiveParsed.schema !== undefined
      ? unquoteIdentifier(effectiveParsed.schema.trim())
      : undefined;
  let resolved = unquoted;
  if (
    parsedSchema !== undefined &&
    parsedSchema !== "" &&
    parsedSchema.toLowerCase() !== targetDb.toLowerCase() &&
    dbNames.some((n) => n.toLowerCase() === parsedSchema.toLowerCase())
  ) {
    throw new ValidationError(
      `Conflicting schema definitions: '${targetDb}' vs '${parsedSchema}'`,
      "VALIDATION_ERROR",
    );
  }
  if (parsedSchema?.toLowerCase() === targetDb.toLowerCase()) {
    const unquotedTbl = unquoteIdentifier(effectiveParsed.table.trim());
    if (unquotedTbl.trim() === "") {
      throw new InvalidIdentifierError(
        rawErrorInput,
        "Table name must be a non-empty string",
      );
    }
    resolved = unquotedTbl;
  }
  quoteSingleIdentifier(resolved);
  return resolved;
}

export function parseExtensionTableRef(
  tableName: string,
  isCodeMode: boolean,
): ParsedExtensionTableRef {
  const rawName = tableName.trim();
  if (rawName === "" || rawName === "." || rawName.endsWith(".")) {
    throw new InvalidIdentifierError(
      tableName,
      "Identifier must be a non-empty string",
    );
  }

  const parsedRaw = parseTableReference(rawName);
  const parsed = {
    schema:
      parsedRaw.schema !== undefined
        ? unquoteIdentifier(parsedRaw.schema.trim())
        : undefined,
    table: unquoteIdentifier(parsedRaw.table.trim()),
  };
  if (parsed.schema !== undefined) {
    if (
      /^(""|''|``|\[\])\s*\./.test(rawName) ||
      (parsedRaw.schema !== "" && parsed.schema.trim() === "")
    ) {
      throw new InvalidIdentifierError(
        tableName,
        "Schema name must be a non-empty string",
      );
    }
    if (/\.\s*(""|''|``|\[\])$/.test(rawName) || parsed.table.trim() === "") {
      throw new InvalidIdentifierError(
        tableName,
        "Table name must be a non-empty string",
      );
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema !== "") quoteSingleIdentifier(parsed.schema);
  }

  const rawUnquotedTable = unquoteIdentifier(rawName);
  if (rawUnquotedTable.trim() === "") {
    throw new InvalidIdentifierError(
      tableName,
      "Identifier must be a non-empty string",
    );
  }
  quoteSingleIdentifier(rawUnquotedTable);
  quoteIdentifier(rawName);

  const hasQuotedQualifiedFallback =
    isCodeMode &&
    isOuterQuoted(rawName) &&
    parsedRaw.schema === undefined &&
    rawUnquotedTable.includes(".");
  const parsedUnquotedRaw = hasQuotedQualifiedFallback
    ? parseTableReference(rawUnquotedTable)
    : undefined;
  const parsedUnquoted =
    parsedUnquotedRaw?.schema !== undefined
      ? {
          schema: unquoteIdentifier(parsedUnquotedRaw.schema.trim()),
          table: unquoteIdentifier(parsedUnquotedRaw.table.trim()),
        }
      : undefined;

  return { parsed, rawUnquotedTable, parsedUnquoted };
}

export function parseRequestedSchema(
  schema: string | undefined,
  isCodeMode: boolean,
): RequestedSchemaInfo {
  if (schema === undefined) {
    return { requestedSchema: undefined, isQuotedSchema: false };
  }
  const rawSchema = schema.trim();
  const isQuotedSchema = isOuterQuoted(rawSchema);
  if (
    !isQuotedSchema &&
    (rawSchema.startsWith(".") || rawSchema.endsWith("."))
  ) {
    throw new InvalidIdentifierError(
      schema,
      "Schema name cannot start or end with a dot",
    );
  }
  if (!isCodeMode && !isQuotedSchema && rawSchema.includes(".")) {
    throw new InvalidIdentifierError(
      schema,
      "Schema name cannot contain unquoted dots",
    );
  }
  const requestedSchema = unquoteIdentifier(rawSchema).trim();
  if (requestedSchema === "") {
    throw new InvalidIdentifierError(
      schema,
      "Schema name must be a non-empty string",
    );
  }
  quoteSingleIdentifier(requestedSchema);
  return { requestedSchema, isQuotedSchema };
}

export function inspectExtensionColumnOrder(
  input: TargetResolutionInput,
  options: TargetResolutionOptions | undefined,
): ExtensionColumnOrderInfo {
  const rawParamsObj = isRecord(options?.rawParams)
    ? options.rawParams
    : undefined;
  const rawParamKeys =
    rawParamsObj !== undefined ? Object.keys(rawParamsObj) : [];
  const hasExplicitIdColParam =
    options?.isRtree === true &&
    (rawParamsObj !== undefined
      ? RTREE_ID_COL_KEYS.some(
          (k) =>
            k in rawParamsObj &&
            rawParamsObj[k] !== undefined &&
            rawParamsObj[k] !== null,
        )
      : input.idColumn !== undefined && input.idColumn !== "id");
  const hasExplicitSeriesColParam =
    options?.isRtree !== true &&
    (rawParamsObj !== undefined
      ? SERIES_COL_KEYS.some(
          (k) =>
            k in rawParamsObj &&
            rawParamsObj[k] !== undefined &&
            rawParamsObj[k] !== null,
        )
      : input.columnName !== undefined && input.columnName !== "value");
  const firstIdColKeyIdx = rawParamKeys.findIndex(
    (k) =>
      (RTREE_ID_COL_KEYS as readonly string[]).includes(k) &&
      rawParamsObj?.[k] !== undefined &&
      rawParamsObj[k] !== null,
  );
  const firstSchemaKeyIdx = rawParamKeys.findIndex(
    (k) =>
      ["schema", "database", "db", "alias"].includes(k) &&
      rawParamsObj?.[k] !== undefined &&
      rawParamsObj[k] !== null,
  );
  const idColBeforeSchema =
    firstIdColKeyIdx !== -1 &&
    firstSchemaKeyIdx !== -1 &&
    firstIdColKeyIdx < firstSchemaKeyIdx;
  return { hasExplicitIdColParam, hasExplicitSeriesColParam, idColBeforeSchema };
}
