import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  formatHandlerError,
  ConflictError,
  ResourceNotFoundError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import type { WhereCondition } from "../../../../utils/where-clause.js";
import { getDatabaseSchemas } from "../schema/system-filters.js";
import { validateConvenienceTableExists } from "./convenience-schemas.js";
import { formatQualifiedTableCandidate } from "./convenience.js";

function isConditionLikeString(str: string): boolean {
  return (
    str !== "" &&
    ((str.startsWith("{") && str.endsWith("}")) ||
      (str.startsWith("[") && str.endsWith("]")) ||
      /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(str))
  );
}

export interface VersioningTargetInputBase {
  table: string;
  idColumn?: string | undefined;
  rowId?: unknown;
  conditions?: WhereCondition[] | undefined;
  whereClause?: string | undefined;
}

function applyCombinedTableToInput<T extends VersioningTargetInputBase>(
  input: T,
  combinedTable: string,
  parseWithConditions: (combinedTable: string, rowIdStr: string) => T,
): T {
  const restInput: T = { ...input, table: combinedTable };
  Reflect.deleteProperty(restInput, "idColumn");
  const rowIdStr = typeof input.rowId === "string" ? input.rowId.trim() : "";
  if (isConditionLikeString(rowIdStr)) {
    try {
      return parseWithConditions(combinedTable, rowIdStr);
    } catch {
      return restInput;
    }
  }
  return restInput;
}

async function trySwapTableWithMissingIdCol<T extends VersioningTargetInputBase>(
  adapter: SqliteAdapter,
  input: T,
  idColumn: string,
  parseWithConditions: (combinedTable: string, rowIdStr: string) => T,
): Promise<{
  input: T;
  validationError: ReturnType<typeof formatHandlerError> | null;
} | null> {
  const rawFirst = unquoteIdentifier(input.table.trim()).trim();
  const rawSecond = unquoteIdentifier(idColumn.trim()).trim();
  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const matchedSchema = schemas.find(
    (s) => s.toLowerCase() === rawFirst.toLowerCase(),
  );
  const swappedSchema =
    matchedSchema === undefined
      ? schemas.find((s) => s.toLowerCase() === rawSecond.toLowerCase())
      : undefined;
  const resolvedSchema = matchedSchema ?? swappedSchema;
  if (resolvedSchema === undefined) return null;

  const unquotedTbl = matchedSchema !== undefined ? rawSecond : rawFirst;
  const combinedTable = formatQualifiedTableCandidate(resolvedSchema, unquotedTbl);
  if ((await validateConvenienceTableExists(adapter, combinedTable, true)) !== null) {
    return null;
  }
  return {
    input: applyCombinedTableToInput(input, combinedTable, parseWithConditions),
    validationError: null,
  };
}

async function tryDisambiguateSchemaInIdCol<T extends VersioningTargetInputBase>(
  adapter: SqliteAdapter,
  input: T,
  idColumn: string,
  parseWithConditions: (combinedTable: string, rowIdStr: string) => T,
): Promise<T | null> {
  const rawSchemaCandidate = unquoteIdentifier(idColumn.trim()).trim();
  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const matchedSchema = schemas.find(
    (s) => s.toLowerCase() === rawSchemaCandidate.toLowerCase(),
  );
  if (matchedSchema === undefined) return null;

  const unquotedTbl = unquoteIdentifier(input.table.trim()).trim();
  const combinedTable = formatQualifiedTableCandidate(matchedSchema, unquotedTbl);
  if ((await validateConvenienceTableExists(adapter, combinedTable, true)) !== null) {
    return null;
  }
  const colCheck = await adapter
    .executeReadQuery(
      `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE hidden != 1 AND LOWER(name) = LOWER(?) LIMIT 1`,
      [unquotedTbl, matchedSchema, rawSchemaCandidate],
    )
    .catch(() => ({ rows: [] }));
  if ((colCheck.rows?.length ?? 0) > 0) return null;

  return applyCombinedTableToInput(input, combinedTable, parseWithConditions);
}

async function tryRecoverImplicitOrNestedDotTarget<
  T extends VersioningTargetInputBase,
>(
  adapter: SqliteAdapter,
  parsedSchema: string,
  parsedTable: string,
  matchedSchema: string | undefined,
  hasExplicitSchema: boolean,
  buildGuessed: (resolvedTable: string, resolvedIdCol: string) => T,
): Promise<{
  input: T;
  validationError: ReturnType<typeof formatHandlerError> | null;
} | null> {
  if (matchedSchema === undefined && !hasExplicitSchema) {
    if ((await validateConvenienceTableExists(adapter, parsedSchema)) === null) {
      return {
        input: buildGuessed(parsedSchema, parsedTable),
        validationError: null,
      };
    }
    const innerRef = parseTableReference(parsedTable.trim());
    if (
      innerRef.schema !== undefined &&
      innerRef.schema.trim() !== "" &&
      innerRef.table.trim() !== ""
    ) {
      const dottedTableCandidate = quoteSingleIdentifier(
        `${parsedSchema.trim()}.${innerRef.schema.trim()}`,
      );
      if (
        (await validateConvenienceTableExists(adapter, dottedTableCandidate)) ===
        null
      ) {
        return {
          input: buildGuessed(dottedTableCandidate, innerRef.table),
          validationError: null,
        };
      }
    }
    return null;
  }

  if (matchedSchema !== undefined) {
    const innerRef = parseTableReference(parsedTable.trim());
    if (
      innerRef.schema !== undefined &&
      innerRef.schema.trim() !== "" &&
      innerRef.table.trim() !== ""
    ) {
      const candidateTable = formatQualifiedTableCandidate(
        matchedSchema,
        innerRef.schema.trim(),
      );
      if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
        return {
          input: buildGuessed(candidateTable, innerRef.table),
          validationError: null,
        };
      }
    }
  }
  return null;
}

async function tryRecoverTableAndIdColFromDot<T extends VersioningTargetInputBase>(
  adapter: SqliteAdapter,
  rawParams: unknown,
  input: T,
): Promise<{
  input: T;
  validationError: ReturnType<typeof formatHandlerError> | null;
} | null> {
  const hasExplicitSchema =
    typeof rawParams === "object" &&
    rawParams !== null &&
    ("schema" in rawParams ||
      "database" in rawParams ||
      "db" in rawParams ||
      "alias" in rawParams);

  let parsedRef = parseTableReference(input.table.trim());
  if (parsedRef.schema === undefined || parsedRef.schema.trim() === "") {
    const unquotedRaw = unquoteIdentifier(input.table.trim()).trim();
    if (unquotedRaw !== input.table.trim()) {
      parsedRef = parseTableReference(unquotedRaw);
    }
  }
  if (
    parsedRef.schema === undefined ||
    parsedRef.schema.trim() === "" ||
    parsedRef.table.trim() === ""
  ) {
    return null;
  }

  const buildGuessed = (resolvedTable: string, resolvedIdCol: string): T => {
    if (input.rowId !== undefined) {
      return { ...input, table: resolvedTable, idColumn: resolvedIdCol };
    }
    const restInput: T = {
      ...input,
      table: resolvedTable,
      idColumn: resolvedIdCol,
      rowId: input.whereClause,
    };
    Reflect.deleteProperty(restInput, "whereClause");
    return restInput;
  };

  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const matchedSchema = schemas.find(
    (s) => s.toLowerCase() === parsedRef.schema?.trim().toLowerCase(),
  );

  return tryRecoverImplicitOrNestedDotTarget(
    adapter,
    parsedRef.schema,
    parsedRef.table,
    matchedSchema,
    hasExplicitSchema,
    buildGuessed,
  );
}

// [INVARIANT] Positional/argument-swapping heuristics between table, schema, idColumn,
// and rowId are gated behind `isCodeMode === true` so direct MCP calls validate literal inputs deterministically.
export async function resolveVersioningTableTargetInput<
  T extends VersioningTargetInputBase,
>(
  adapter: SqliteAdapter,
  rawParams: unknown,
  initialInput: T,
  parseWithConditions: (combinedTable: string, rowIdStr: string) => T,
  isCodeMode = false,
): Promise<{
  input: T;
  validationError: ReturnType<typeof formatHandlerError> | null;
}> {
  const validationError = await validateConvenienceTableExists(
    adapter,
    initialInput.table,
    isCodeMode,
  );
  if (!isCodeMode) return { input: initialInput, validationError };

  if (
    validationError?.code === "TABLE_NOT_FOUND" &&
    initialInput.idColumn !== undefined &&
    parseTableReference(initialInput.table.trim()).schema === undefined
  ) {
    const swapped = await trySwapTableWithMissingIdCol(
      adapter,
      initialInput,
      initialInput.idColumn,
      parseWithConditions,
    );
    if (swapped !== null) return swapped;
  } else if (
    validationError === null &&
    initialInput.idColumn !== undefined &&
    parseTableReference(initialInput.table.trim()).schema === undefined
  ) {
    const disambiguated = await tryDisambiguateSchemaInIdCol(
      adapter,
      initialInput,
      initialInput.idColumn,
      parseWithConditions,
    );
    if (disambiguated !== null) {
      return { input: disambiguated, validationError };
    }
  } else if (
    validationError?.code === "TABLE_NOT_FOUND" &&
    initialInput.idColumn === undefined &&
    (initialInput.rowId !== undefined || initialInput.whereClause !== undefined)
  ) {
    const recovered = await tryRecoverTableAndIdColFromDot(
      adapter,
      rawParams,
      initialInput,
    );
    if (recovered !== null) return recovered;
  }

  return { input: initialInput, validationError };
}

export interface ConditionalUpdateZeroRowInput {
  table: string;
  expectedVersion: number;
  rowId?: unknown;
  conditions?: { column: string; operator: string; value?: unknown }[] | undefined;
  whereClause?: string | undefined;
}

function checkUpdateRowsVersionCorruption(
  rows: Record<string, unknown>[],
  inputTable: string,
): ReturnType<typeof formatHandlerError> | null {
  for (const r of rows) {
    const vk = Object.keys(r).find((k) => k.toLowerCase() === "_version");
    const rawVer = vk !== undefined ? r[vk] : undefined;
    if (rawVer === undefined) {
      return formatHandlerError(
        new ConfigurationError(
          `Table '${inputTable}' does not appear to have versioning enabled (missing _version column).`,
        ),
      );
    }
    if (rawVer === null) {
      return formatHandlerError(
        new ConfigurationError(
          `Table '${inputTable}' has a corrupted _version column (value is NULL).`,
        ),
      );
    }
    if (typeof rawVer !== "number" || !Number.isSafeInteger(rawVer)) {
      return formatHandlerError(
        new ConfigurationError(
          `Table '${inputTable}' has a corrupted _version column (expected integer number).`,
        ),
      );
    }
  }
  return null;
}

function formatRowIdForDiagnostic(rowId: unknown): string {
  if (
    typeof rowId === "string" ||
    typeof rowId === "number" ||
    typeof rowId === "bigint" ||
    typeof rowId === "boolean" ||
    rowId === null ||
    rowId === undefined
  ) {
    return String(rowId);
  }
  return JSON.stringify(rowId);
}

export async function diagnoseConditionalUpdateZeroRows(
  adapter: SqliteAdapter,
  input: ConditionalUpdateZeroRowInput,
  safeTable: string,
  safeVersionCol: string,
  whereSql: string,
  normalizedWhereParams: unknown[],
): Promise<ReturnType<typeof formatHandlerError>> {
  const checkSql = `SELECT ${safeVersionCol} FROM ${safeTable} WHERE ${whereSql}`;
  const checkResult = await adapter.executeReadQuery(
    checkSql,
    normalizedWhereParams,
  );
  const rows = checkResult.rows ?? [];

  const missingResourceName =
    input.rowId !== undefined
      ? formatRowIdForDiagnostic(input.rowId)
      : input.conditions && input.conditions.length > 0
        ? input.conditions
            .map((c) => `${c.column}${c.operator}${String(c.value)}`)
            .join(" AND ")
        : (input.whereClause ?? "unknown");

  if (rows.length === 0) {
    return formatHandlerError(
      new ResourceNotFoundError(
        `Row not found in table '${input.table}' matching the provided conditions`,
        "ROW_NOT_FOUND",
        {
          resourceType: "row",
          resourceName: missingResourceName,
        },
      ),
    );
  }

  const corruptErr = checkUpdateRowsVersionCorruption(rows, input.table);
  if (corruptErr !== null) return corruptErr;

  let checkRow = rows[0];
  if (rows.length > 1) {
    const conflictingRow = rows.find((r: Record<string, unknown>) => {
      const vk = Object.keys(r).find((k) => k.toLowerCase() === "_version");
      return vk !== undefined && Number(r[vk]) !== input.expectedVersion;
    });
    if (conflictingRow) checkRow = conflictingRow;
  }

  const checkVersionKey = checkRow
    ? Object.keys(checkRow).find((k) => k.toLowerCase() === "_version")
    : undefined;
  const currentVersion = Number(
    checkVersionKey !== undefined && checkRow
      ? checkRow[checkVersionKey]
      : undefined,
  );
  return formatHandlerError(
    new ConflictError(
      `Version conflict: expected version ${input.expectedVersion} but row has version ${currentVersion}. Re-read the row and retry.`,
      "CONFLICT_ERROR",
      {
        conflictType: "version_mismatch",
        suggestion:
          "Re-read the row to get the current version, then retry the update.",
        details: {
          table: input.table,
          expectedVersion: input.expectedVersion,
          currentVersion,
        },
      },
    ),
  );
}
