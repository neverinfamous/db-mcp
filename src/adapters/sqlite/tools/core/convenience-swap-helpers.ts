import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { z } from "zod";
import type {
  CountDirectPostPreprocessSchema,
  ExistsDirectPostPreprocessSchema,
} from "../../schemas/core.js";
import {
  getDatabaseSchemas,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  formatQualifiedTableCandidate,
  quoteTableColumn,
  resolveConvenienceColumn,
} from "./convenience-columns.js";

export type CountInput = z.infer<typeof CountDirectPostPreprocessSchema>;
export type ExistsInput = z.infer<typeof ExistsDirectPostPreprocessSchema>;
export type ConvenienceValidationErr = Awaited<
  ReturnType<typeof validateConvenienceTableExists>
>;

export async function resolveCodeModeCountSchemaSwap(
  adapter: SqliteAdapter,
  initialInput: CountInput,
  initialValidationError: ConvenienceValidationErr,
): Promise<{ input: CountInput; validationError: ConvenienceValidationErr }> {
  if (
    initialInput.column === undefined ||
    initialInput.column === "*" ||
    initialInput.column === "1" ||
    parseTableReference(initialInput.table.trim()).schema !== undefined
  ) {
    return { input: initialInput, validationError: initialValidationError };
  }

  const rawFirst = unquoteIdentifier(initialInput.table.trim()).trim();
  const rawSecond = unquoteIdentifier(initialInput.column.trim()).trim();
  if (
    rawFirst === "" ||
    rawSecond === "" ||
    parseTableReference(initialInput.column.trim()).schema !== undefined
  ) {
    return { input: initialInput, validationError: initialValidationError };
  }

  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const firstAsSchema =
    initialValidationError?.code === "TABLE_NOT_FOUND"
      ? schemas.find((s) => s.toLowerCase() === rawFirst.toLowerCase())
      : undefined;
  const secondAsSchema =
    firstAsSchema === undefined
      ? schemas.find((s) => s.toLowerCase() === rawSecond.toLowerCase())
      : undefined;
  const matchedSchema = firstAsSchema ?? secondAsSchema;
  if (matchedSchema === undefined) {
    return { input: initialInput, validationError: initialValidationError };
  }

  const matchedTable = firstAsSchema !== undefined ? rawSecond : rawFirst;
  let shouldSwap = initialValidationError?.code === "TABLE_NOT_FOUND";
  if (!shouldSwap && secondAsSchema !== undefined) {
    try {
      const tempTarget = await resolveConvenienceTableTarget(
        adapter,
        initialInput.table,
        true,
      );
      await resolveConvenienceColumn(
        adapter,
        initialInput.table,
        tempTarget,
        initialInput.column,
        true,
      );
    } catch {
      shouldSwap = true;
    }
  }
  if (!shouldSwap) {
    return { input: initialInput, validationError: initialValidationError };
  }

  const combinedTable = formatQualifiedTableCandidate(matchedSchema, matchedTable);
  if ((await validateConvenienceTableExists(adapter, combinedTable, true)) === null) {
    const restInput: CountInput = { ...initialInput, table: combinedTable };
    Reflect.deleteProperty(restInput, "column");
    return { input: restInput, validationError: null };
  }
  return { input: initialInput, validationError: initialValidationError };
}

export async function resolveCountColumnExpr(
  adapter: SqliteAdapter,
  input: CountInput,
  target: { safeTable: string; schema: string; table: string },
  isCodeMode = false,
): Promise<string> {
  const trimmedColumn = input.column?.trim();
  if (trimmedColumn === undefined || trimmedColumn === "" || trimmedColumn === "*") {
    return "*";
  }
  if (trimmedColumn === "1" && !/^["'`[]/.test(trimmedColumn)) {
    return "1";
  }
  if (input.column === undefined || input.column === "") {
    return "*";
  }
  try {
    const resolved = await resolveConvenienceColumn(
      adapter,
      input.table,
      target,
      input.column,
      isCodeMode,
    );
    return resolved.sqlExpr;
  } catch (colErr: unknown) {
    if (
      !/["'`\]]\s*$/.test(trimmedColumn) &&
      unquoteIdentifier(
        quoteTableColumn(trimmedColumn, target.table, target.schema),
      ) === "*"
    ) {
      return "*";
    }
    throw colErr;
  }
}

export async function resolveCodeModeExistsSchemaSwap(
  adapter: SqliteAdapter,
  initialInput: ExistsInput,
  initialValidationError: ConvenienceValidationErr,
): Promise<{ input: ExistsInput; validationError: ConvenienceValidationErr }> {
  if (
    initialInput.whereClause === undefined ||
    initialInput.conditions !== undefined ||
    parseTableReference(initialInput.table.trim()).schema !== undefined ||
    /[=<>!;]|--|\/\*|\b(?:is|not|in|like|glob|between|and|or|null)\b/i.test(
      initialInput.whereClause,
    )
  ) {
    return { input: initialInput, validationError: initialValidationError };
  }

  const rawFirst = unquoteIdentifier(initialInput.table.trim()).trim();
  const rawSecond = unquoteIdentifier(initialInput.whereClause.trim()).trim();
  if (
    rawFirst === "" ||
    rawSecond === "" ||
    parseTableReference(initialInput.whereClause.trim()).schema !== undefined
  ) {
    return { input: initialInput, validationError: initialValidationError };
  }

  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const firstAsSchema =
    initialValidationError?.code === "TABLE_NOT_FOUND"
      ? schemas.find((s) => s.toLowerCase() === rawFirst.toLowerCase())
      : undefined;
  const secondAsSchema =
    firstAsSchema === undefined
      ? schemas.find((s) => s.toLowerCase() === rawSecond.toLowerCase())
      : undefined;
  const matchedSchema = firstAsSchema ?? secondAsSchema;
  if (matchedSchema === undefined) {
    return { input: initialInput, validationError: initialValidationError };
  }

  const matchedTable = firstAsSchema !== undefined ? rawSecond : rawFirst;
  const combinedTable = formatQualifiedTableCandidate(matchedSchema, matchedTable);
  if ((await validateConvenienceTableExists(adapter, combinedTable, true)) === null) {
    const restInput: ExistsInput = { ...initialInput, table: combinedTable };
    Reflect.deleteProperty(restInput, "whereClause");
    return { input: restInput, validationError: null };
  }
  return { input: initialInput, validationError: initialValidationError };
}

export function isProtectedSystemTableRef(tableInput: string): boolean {
  try {
    const parsedRef = parseTableReference(tableInput);
    const candidateTable =
      parsedRef.schema === ""
        ? unquoteIdentifier(tableInput)
        : unquoteIdentifier(parsedRef.table);
    const innerCandidate = unquoteIdentifier(
      parseTableReference(candidateTable).table,
    );
    return [candidateTable, innerCandidate].some(
      (c) => isSpatialiteSystemTable(c) || c.toLowerCase().startsWith("sqlite_"),
    );
  } catch {
    return false;
  }
}
