import {
  hasExtraContainerProperties,
  isRecord,
} from "../../../../utils/type-guards.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliases } from "../../types.js";
import {
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
} from "../../schemas/core/convenience-preprocess.js";
import { getDatabaseSchemas } from "../schema/system-filters.js";
import {
  preprocessTableParams,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import { quoteTableColumn } from "./convenience-columns.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

const COL1_KEYS = [
  "column",
  "col",
  "columnName",
  "column_name",
  "field",
  "column1",
  "column_1",
  "col1",
  "col_1",
  "columnName1",
  "column_name_1",
  "endColumn",
] as const;

const COL2_KEYS = [
  "column2",
  "column_2",
  "col2",
  "col_2",
  "columnName2",
  "column_name_2",
  "startColumn",
] as const;

const DIFF_OPERAND_KEYS = new Set([
  "column1",
  "column_1",
  "col1",
  "col_1",
  "columnName1",
  "column_name_1",
  "endColumn",
]);

function isSetIterable(val: unknown): val is Iterable<unknown> {
  return (
    typeof val === "object" &&
    val !== null &&
    (val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]") &&
    Symbol.iterator in val &&
    typeof Reflect.get(val, Symbol.iterator) === "function"
  );
}

const extractCleanList = (val: unknown): unknown[] | undefined => {
  if (Array.isArray(val)) {
    return hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
      ? undefined
      : val;
  }
  if (isSetIterable(val)) {
    return hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
      ? undefined
      : Array.from(val);
  }
  return undefined;
};

function unpackTupleAndSingleContainers(rec: Record<string, unknown>): void {
  const unpackedTbl = extractCleanList(rec["table"]);
  if (
    rec["schema"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    rec["schema"] = unpackedTbl[0];
    rec["table"] = unpackedTbl[1];
  }
  for (const k of ["schema", "table"] as const) {
    const val = extractCleanList(rec[k]);
    if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
      rec[k] = val[0];
    }
  }
}

async function tryExtractSchemaFromCondition(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<unknown> {
  const cleanConditions = extractCleanList(rec["conditions"]);
  if (rec["schema"] !== undefined || cleanConditions?.length !== 1) return null;

  const cond0: unknown = cleanConditions[0];
  if (
    !isRecord(cond0) ||
    isDisallowedValueObject(cond0) ||
    cond0["column"] !== "schema" ||
    (cond0["operator"] !== "=" && cond0["operator"] !== undefined) ||
    typeof cond0["value"] !== "string"
  ) {
    return null;
  }

  const candSchema = unquoteIdentifier(cond0["value"].trim()).trim();
  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const matchedSchema = schemas.find(
    (s) => s.toLowerCase() === candSchema.toLowerCase(),
  );
  if (matchedSchema === undefined || typeof rec["table"] !== "string") {
    return null;
  }

  const rawTbl = unquoteIdentifier(rec["table"].trim()).trim();
  const colCheck = await adapter
    .executeReadQuery(
      `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = 'schema' LIMIT 1`,
      [rawTbl, matchedSchema],
    )
    .catch(() => ({ rows: [] }));
  if ((colCheck.rows?.length ?? 0) > 0) return null;

  const nextRec: Record<string, unknown> = { ...rec, schema: matchedSchema };
  Reflect.deleteProperty(nextRec, "conditions");
  return preprocessTableParams(nextRec);
}

async function trySwapExplicitSchemaAndTable(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<unknown> {
  if (typeof rec["table"] !== "string" || typeof rec["schema"] !== "string") {
    return null;
  }
  const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
  const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
  if (
    rawSchema === "" ||
    rawTable === "" ||
    parseTableReference(rec["table"].trim()).schema !== undefined
  ) {
    return null;
  }

  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const isSchemaValid = schemas.some(
    (s) => s.toLowerCase() === rawSchema.toLowerCase(),
  );
  const tableAsSchema = !isSchemaValid
    ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
    : undefined;
  if (tableAsSchema === undefined) return null;

  return preprocessTableParams({
    ...rec,
    table: rec["schema"],
    schema: tableAsSchema,
  });
}

function parseRawTupleColumns(rawColumns: unknown): string[] {
  const cleanTupleCols = extractCleanList(rawColumns);
  if (cleanTupleCols !== undefined) {
    return cleanTupleCols.filter(
      (item): item is string => typeof item === "string",
    );
  }
  if (typeof rawColumns !== "string") return [];

  const trimmedCols = rawColumns.trim();
  if (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) {
    try {
      const parsedCols: unknown = JSON.parse(trimmedCols);
      if (Array.isArray(parsedCols)) {
        return parsedCols.filter(
          (item): item is string => typeof item === "string",
        );
      }
    } catch {
      // fall through
    }
  }
  if (trimmedCols.includes(",")) {
    return trimmedCols
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return trimmedCols !== "" ? [trimmedCols] : [];
}

async function tryRecoverSchemaFromColCandidate(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
  tableStr: string,
  col1Key: string,
  col2Key: string | undefined,
  rawColCandidate: string,
  schemas: string[],
): Promise<unknown> {
  const rawColUnquoted = unquoteIdentifier(rawColCandidate.trim()).trim();
  const colMatchesSchema =
    parseTableReference(rawColCandidate.trim()).schema === undefined
      ? schemas.find((s) => s.toLowerCase() === rawColUnquoted.toLowerCase())
      : undefined;
  if (
    colMatchesSchema === undefined ||
    !tableStr.includes(".") ||
    isDateLiteral(tableStr)
  ) {
    return null;
  }

  const directCheck = await validateConvenienceTableExists(adapter, tableStr);
  if (directCheck === null) return null;

  const isDiffOperand =
    DIFF_OPERAND_KEYS.has(col1Key) || col2Key !== undefined;
  const targetColKey = isDiffOperand ? "column1" : "column";
  const nextRec: Record<string, unknown> = {
    ...rec,
    schema: colMatchesSchema,
    [targetColKey]: tableStr,
  };
  if (col1Key !== targetColKey) {
    Reflect.deleteProperty(nextRec, col1Key);
  }
  Reflect.deleteProperty(nextRec, "table");
  return nextRec;
}

async function tryRecoverSchemaFromTableOrOperand(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<unknown> {
  if (rec["schema"] !== undefined || typeof rec["table"] !== "string") {
    return null;
  }
  const tableStr = rec["table"];
  const rawTable = unquoteIdentifier(tableStr.trim()).trim();
  const col1Key = COL1_KEYS.find((k) => typeof rec[k] === "string");
  const col2Key = COL2_KEYS.find((k) => typeof rec[k] === "string");
  const rawColCandidate =
    col1Key !== undefined && typeof rec[col1Key] === "string"
      ? rec[col1Key]
      : undefined;
  const rawCol2Candidate =
    col2Key !== undefined && typeof rec[col2Key] === "string"
      ? rec[col2Key]
      : undefined;
  const rawTupleCols = parseRawTupleColumns(rec["columns"]);

  const allOperandCandidates = [
    ...(rawColCandidate !== undefined ? [rawColCandidate] : []),
    ...(rawCol2Candidate !== undefined ? [rawCol2Candidate] : []),
    ...(col1Key === undefined &&
    (rawTupleCols.length === 1 || rawTupleCols.length === 2)
      ? rawTupleCols
      : []),
  ].filter((c) => c.trim() !== "");

  if (rawTable === "" || allOperandCandidates.length === 0) return null;

  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const tableMatchesSchema =
    parseTableReference(tableStr.trim()).schema === undefined
      ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
      : undefined;

  if (
    tableMatchesSchema !== undefined &&
    allOperandCandidates.some((cand) => cand.includes(".") && !isDateLiteral(cand))
  ) {
    const tblExists = await adapter
      .executeReadQuery(
        `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) LIMIT 1`,
        [rawTable],
      )
      .catch(() => ({ rows: [] }));
    if ((tblExists.rows?.length ?? 0) === 0) {
      const nextRec: Record<string, unknown> = {
        ...rec,
        schema: tableMatchesSchema,
      };
      Reflect.deleteProperty(nextRec, "table");
      return nextRec;
    }
  }

  if (
    rawColCandidate === undefined ||
    rawColCandidate.trim() === "" ||
    col1Key === undefined
  ) {
    return null;
  }
  return tryRecoverSchemaFromColCandidate(
    adapter,
    rec,
    tableStr,
    col1Key,
    col2Key,
    rawColCandidate,
    schemas,
  );
}

export async function preprocessDateMathParams(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  const safeParams = extractTopLevelPlainRecord(params);
  if (typeof safeParams === "symbol") return params;

  const aliased = resolveAliases(safeParams, {
    tableName: "table",
    table_name: "table",
    name: "table",
    tbl: "table",
    database: "schema",
    db: "schema",
    alias: "schema",
  });
  if (!isRecord(aliased)) return params;

  const rec: Record<string, unknown> = { ...aliased };
  unpackTupleAndSingleContainers(rec);

  const fromCond = await tryExtractSchemaFromCondition(adapter, rec);
  if (fromCond !== null) return fromCond;

  const swapped = await trySwapExplicitSchemaAndTable(adapter, rec);
  if (swapped !== null) return swapped;

  const recovered = await tryRecoverSchemaFromTableOrOperand(adapter, rec);
  if (recovered !== null) return recovered;

  return params;
}

export const ISO_DATE_LITERAL_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function isDateLiteral(val: string): boolean {
  if (!val || val.trim() === "") return false;
  const trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (inner.includes("\x00")) return false;
    if (!inner.replace(/''/g, "").includes("'")) return true;
  }
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return true;
  if (ISO_DATE_LITERAL_REGEX.test(trimmed)) return true;
  const upper = trimmed.toUpperCase();
  return (
    upper === "CURRENT_TIMESTAMP" ||
    upper === "CURRENT_DATE" ||
    upper === "CURRENT_TIME"
  );
}

export function formatDateOperand(
  val: string,
  resolvedTableName: string,
  resolvedColMap?: ReadonlyMap<string, string>,
  resolvedSchema?: string | null,
): string {
  const trimmed = val.trim();
  if (isDateLiteral(val)) {
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed;
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return trimmed;
    if (ISO_DATE_LITERAL_REGEX.test(trimmed)) return `'${trimmed}'`;
    const upper = trimmed.toUpperCase();
    if (
      upper === "CURRENT_TIMESTAMP" ||
      upper === "CURRENT_DATE" ||
      upper === "CURRENT_TIME"
    ) {
      return upper;
    }
  }
  const resolved = resolvedColMap?.get(val);
  if (resolved !== undefined) {
    return quoteSingleIdentifier(resolved);
  }
  return quoteTableColumn(val, resolvedTableName, resolvedSchema);
}
