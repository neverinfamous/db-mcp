import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  UpsertCodeModeValidationSchema,
  UpsertValidationSchema,
} from "../../schemas/core.js";
import {
  UPSERT_ALIAS_MAP,
  resolveSwappedTableSchemaPair,
} from "../../schemas/core/upsert-and-batch-preprocess.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  getDatabaseSchemas,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";
import { assertNotShadowTableTarget } from "../table-validation.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  getTableColumnMap,
  quoteWriteColumn,
} from "./bind-values.js";
import { isRecord } from "../../../../utils/type-guards.js";

export interface UpsertNormalizedInput {
  table: string;
  schema?: string | undefined;
  data: Record<string, unknown>;
  conflictColumns: string[];
  updateColumns?: string | string[] | undefined;
  expectedVersion?: number | undefined;
  returning?: boolean | string[] | undefined;
}

export interface UpsertResolvedContext {
  input: UpsertNormalizedInput;
  safeTable: string;
  schema: string;
  table: string;
  existingCols: Map<string, string>;
  safeColumns: string[];
  columnsLowerMap: Map<string, string>;
  safeColumnByLower: Map<string, string>;
  explicitUpdateCols: string[] | undefined;
  conflictColsSafe: string[];
  conflictColsLower: Set<string>;
  colsToUpdateLower: string[];
  isDoNothing: boolean;
}

function upsertError(error: unknown): {
  ok: false;
  errorResponse: Record<string, unknown>;
} {
  return {
    ok: false,
    errorResponse: { ...formatHandlerError(error), rowsAffected: 0 },
  };
}

function isMapEntryIterable(
  val: unknown,
): val is Iterable<[unknown, unknown]> {
  return (
    typeof val === "object" &&
    val !== null &&
    (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") &&
    Symbol.iterator in val &&
    typeof Reflect.get(val, Symbol.iterator) === "function"
  );
}

function isProtectedTableName(name: string): boolean {
  return isSpatialiteSystemTable(name) || name.toLowerCase().startsWith("sqlite_");
}

function buildDefinedRecord(entries: [string, unknown][]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    if (v !== undefined) {
      Object.defineProperty(result, k, {
        value: v,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return result;
}

async function parseUpsertInput(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{ input: UpsertNormalizedInput; rawDataKeys: string[] }> {
  const aliasedParams = isCodeMode
    ? await resolveSwappedTableSchemaPair(params, UPSERT_ALIAS_MAP, () =>
        getDatabaseSchemas(adapter),
      )
    : params;
  const parsed = isCodeMode
    ? UpsertCodeModeValidationSchema.parse(aliasedParams)
    : UpsertValidationSchema.parse(aliasedParams);
  const rawData = parsed.data ?? parsed.values ?? {};
  const rawDataKeys = Object.keys(rawData);
  const definedData = buildDefinedRecord(Object.entries(rawData));
  if (Object.keys(definedData).length === 0) {
    throw new ValidationError("data (or values alias) is required");
  }
  return {
    input: {
      ...parsed,
      data: definedData,
      conflictColumns:
        parsed.conflictColumns !== undefined
          ? Array.isArray(parsed.conflictColumns)
            ? parsed.conflictColumns
            : [parsed.conflictColumns]
          : [],
    },
    rawDataKeys,
  };
}

function isEarlyProtectedTableRef(tableInput: string): boolean {
  try {
    const parsedRef = parseTableReference(tableInput);
    const candidateTable =
      parsedRef.schema === ""
        ? unquoteIdentifier(tableInput)
        : unquoteIdentifier(parsedRef.table);
    const innerCandidate = unquoteIdentifier(
      parseTableReference(candidateTable).table,
    );
    return [candidateTable, innerCandidate].some(isProtectedTableName);
  } catch {
    return false;
  }
}

async function resolveAndValidateUpsertTarget(
  adapter: SqliteAdapter,
  tableInput: string,
  isCodeMode: boolean,
): Promise<
  | { ok: true; safeTable: string; schema: string; table: string }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  const validationError = await validateConvenienceTableExists(
    adapter,
    tableInput,
    isCodeMode,
  );
  if (validationError && validationError.code !== "TABLE_NOT_FOUND") {
    return { ok: false, errorResponse: { ...validationError, rowsAffected: 0 } };
  }

  if (isEarlyProtectedTableRef(tableInput)) {
    return upsertError(
      new ValidationError(
        `Cannot modify system table '${tableInput}'`,
        "SYSTEM_TABLE_PROTECTED",
      ),
    );
  }

  if (validationError) {
    return { ok: false, errorResponse: { ...validationError, rowsAffected: 0 } };
  }

  let target: { safeTable: string; schema: string; table: string };
  try {
    target = await resolveConvenienceTableTarget(adapter, tableInput, isCodeMode);
  } catch (error: unknown) {
    return upsertError(error);
  }

  if (isProtectedTableName(target.table)) {
    return upsertError(
      new ValidationError(
        `Cannot modify system table '${tableInput}'`,
        "SYSTEM_TABLE_PROTECTED",
      ),
    );
  }

  try {
    await assertNotShadowTableTarget(adapter, target.schema, target.table, tableInput);
  } catch (error: unknown) {
    return upsertError(error);
  }

  return { ok: true, ...target };
}

function unwrapCodeModeNestedUpsertData(
  input: UpsertNormalizedInput,
  rawDataKeys: string[],
  existingCols: Map<string, string>,
): { input: UpsertNormalizedInput; rawDataKeys: string[] } {
  if (
    !isRecord({ ok: true }) ||
    rawDataKeys.length !== 1 ||
    existingCols.size === 0
  ) {
    return { input, rawDataKeys };
  }
  const soleKey = rawDataKeys[0] ?? "";
  if (
    !/^(?:data|values|row|record|item)$/i.test(soleKey) ||
    existingCols.has(soleKey.toLowerCase())
  ) {
    return { input, rawDataKeys };
  }

  const innerVal = input.data[soleKey];
  const unpackedInner: unknown = isMapEntryIterable(innerVal)
    ? Object.fromEntries(innerVal)
    : innerVal;
  if (!isRecord(unpackedInner)) {
    return { input, rawDataKeys };
  }

  const innerEntries = Object.entries(unpackedInner);
  if (innerEntries.length === 0) {
    return { input, rawDataKeys };
  }

  const unwrappedData = buildDefinedRecord(innerEntries);
  if (Object.keys(unwrappedData).length === 0) {
    throw new ValidationError("data (or values alias) is required");
  }
  return {
    input: { ...input, data: unwrappedData },
    rawDataKeys: innerEntries.map(([k]) => k),
  };
}

function collectUpsertDataColumns(
  rawDataKeys: string[],
  rawColumns: string[],
  table: string,
  schema: string,
  existingCols: Map<string, string>,
): {
  safeColumns: string[];
  columnsLowerMap: Map<string, string>;
  safeColumnByLower: Map<string, string>;
} {
  for (const k of rawDataKeys) {
    const safeCol = quoteWriteColumn(k, table, schema, existingCols);
    if (unquoteIdentifier(safeCol).toLowerCase() === "_version") {
      throw new ValidationError(
        "Cannot manually update _version column. It is managed automatically by OCC triggers.",
      );
    }
  }

  const safeColumns: string[] = [];
  const columnsLowerMap = new Map<string, string>();
  const safeColumnByLower = new Map<string, string>();
  for (const k of rawColumns) {
    const safeCol = quoteWriteColumn(k, table, schema, existingCols);
    const unquotedLower = unquoteIdentifier(safeCol).toLowerCase();
    if (columnsLowerMap.has(unquotedLower)) {
      throw new ValidationError(
        `Duplicate column '${k}' in data (conflicts with '${columnsLowerMap.get(unquotedLower) ?? k}')`,
      );
    }
    columnsLowerMap.set(unquotedLower, k);
    safeColumnByLower.set(unquotedLower, safeCol);
    safeColumns.push(safeCol);
  }

  return { safeColumns, columnsLowerMap, safeColumnByLower };
}

function collectUpsertConflictAndUpdatePlan(
  conflictColumns: string[],
  explicitUpdateCols: string[] | undefined,
  columnsLowerMap: Map<string, string>,
  table: string,
  schema: string,
  existingCols: Map<string, string>,
): {
  conflictColsSafe: string[];
  conflictColsLower: Set<string>;
  colsToUpdateLower: string[];
} {
  const conflictColsSafe: string[] = [];
  const conflictColsLower = new Set<string>();
  for (const c of conflictColumns) {
    const safeConflictCol = quoteWriteColumn(c, table, schema, existingCols);
    const lower = unquoteIdentifier(safeConflictCol).toLowerCase();
    if (!conflictColsLower.has(lower)) {
      conflictColsLower.add(lower);
      conflictColsSafe.push(safeConflictCol);
    }
  }

  if (explicitUpdateCols === undefined) {
    return {
      conflictColsSafe,
      conflictColsLower,
      colsToUpdateLower: Array.from(columnsLowerMap.keys()).filter(
        (lower) => !conflictColsLower.has(lower),
      ),
    };
  }

  const colsToUpdateLower: string[] = [];
  for (const c of explicitUpdateCols) {
    const safeUpdCol = quoteWriteColumn(c, table, schema, existingCols);
    const lower = unquoteIdentifier(safeUpdCol).toLowerCase();
    if (lower === "_version") {
      throw new ValidationError(
        "Cannot manually update _version column. It is managed automatically by OCC triggers.",
      );
    }
    if (!colsToUpdateLower.includes(lower)) {
      colsToUpdateLower.push(lower);
    }
  }
  return { conflictColsSafe, conflictColsLower, colsToUpdateLower };
}

export async function parseAndResolveUpsertContext(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<
  | { ok: true; ctx: UpsertResolvedContext }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  let parsedState: { input: UpsertNormalizedInput; rawDataKeys: string[] };
  try {
    parsedState = await parseUpsertInput(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return upsertError(error);
  }

  const targetRes = await resolveAndValidateUpsertTarget(
    adapter,
    parsedState.input.table,
    isCodeMode,
  );
  if (!targetRes.ok) return targetRes;

  const { safeTable, schema, table } = targetRes;
  const existingCols = await getTableColumnMap(adapter, table, schema);

  let unwrapped: { input: UpsertNormalizedInput; rawDataKeys: string[] };
  try {
    unwrapped = isCodeMode
      ? unwrapCodeModeNestedUpsertData(
          parsedState.input,
          parsedState.rawDataKeys,
          existingCols,
        )
      : parsedState;
  } catch (error: unknown) {
    return upsertError(error);
  }

  const { input, rawDataKeys } = unwrapped;
  const explicitUpdateCols =
    input.updateColumns !== undefined
      ? Array.isArray(input.updateColumns)
        ? input.updateColumns
        : [input.updateColumns]
      : undefined;

  try {
    const dataCols = collectUpsertDataColumns(
      rawDataKeys,
      Object.keys(input.data),
      table,
      schema,
      existingCols,
    );
    const conflictPlan = collectUpsertConflictAndUpdatePlan(
      input.conflictColumns,
      explicitUpdateCols,
      dataCols.columnsLowerMap,
      table,
      schema,
      existingCols,
    );
    const isDoNothing =
      input.conflictColumns.length > 0 &&
      conflictPlan.colsToUpdateLower.length === 0;

    return {
      ok: true,
      ctx: {
        input,
        safeTable,
        schema,
        table,
        existingCols,
        ...dataCols,
        explicitUpdateCols,
        ...conflictPlan,
        isDoNothing,
      },
    };
  } catch (error: unknown) {
    return upsertError(error);
  }
}
