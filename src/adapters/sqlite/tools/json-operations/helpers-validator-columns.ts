/**
 * JSON Operations Column & Condition Validators
 *
 * Column validation, condition normalization, and aggregate expression helpers.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  validateIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeParams } from "../../../../codemode/normalization/index.js";
import { isMapValue, isSetValue } from "../json-helpers/helpers.js";

export function unwrapJsonTupleOrMapParams(
  params: unknown,
  methodName: string,
): unknown {
  if (isMapValue(params)) {
    return Object.fromEntries(params.entries());
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetValue(params)) {
    tupleArr = Array.from(params);
  } else if (
    isRecord(params) &&
    Object.keys(params).length === 1 &&
    "table" in params
  ) {
    const tblVal = params["table"];
    if (Array.isArray(tblVal)) {
      tupleArr = tblVal;
    } else if (isSetValue(tblVal)) {
      tupleArr = Array.from(tblVal);
    } else if (isMapValue(tblVal)) {
      return Object.fromEntries(tblVal.entries());
    }
  }
  if (tupleArr === undefined) return params;
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapValue(single)) return Object.fromEntries(single.entries());
    if (Array.isArray(single) || isSetValue(single)) {
      return unwrapJsonTupleOrMapParams(single, methodName);
    }
    if (isRecord(single)) {
      return single;
    }
    return { table: single };
  }
  return normalizeParams(methodName, tupleArr, "json");
}

export function stripTablePrefix(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): string {
  const unquoted = unquoteIdentifier(colRef);
  const tablePrefix = `${resolvedTableName.toLowerCase()}.`;
  const schemaTablePrefix =
    resolvedSchema !== undefined &&
    resolvedSchema !== null &&
    resolvedSchema !== ""
      ? `${resolvedSchema.toLowerCase()}.${tablePrefix}`
      : "";
  if (
    schemaTablePrefix !== "" &&
    unquoted.toLowerCase().startsWith(schemaTablePrefix) &&
    unquoted.length > schemaTablePrefix.length
  ) {
    return unquoteIdentifier(unquoted.slice(schemaTablePrefix.length));
  }
  if (unquoted.toLowerCase().startsWith(tablePrefix)) {
    return unquoteIdentifier(unquoted.slice(tablePrefix.length));
  }
  const parsed = parseTableReference(colRef);
  if (parsed.schema !== undefined && parsed.schema !== "") {
    if (parsed.schema.toLowerCase() === resolvedTableName.toLowerCase()) {
      return parsed.table;
    }
    if (
      resolvedSchema === undefined ||
      resolvedSchema === null ||
      resolvedSchema === "" ||
      parsed.schema.toLowerCase() === resolvedSchema.toLowerCase()
    ) {
      const innerUnquoted = unquoteIdentifier(parsed.table);
      if (
        innerUnquoted.toLowerCase().startsWith(tablePrefix) &&
        innerUnquoted.length > tablePrefix.length
      ) {
        return unquoteIdentifier(innerUnquoted.slice(tablePrefix.length));
      }
      const innerParsed = parseTableReference(parsed.table);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === resolvedTableName.toLowerCase() &&
        innerParsed.table !== ""
      ) {
        return innerParsed.table;
      }
    }
  }
  return colRef;
}

export function isRowidAlias(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): boolean {
  const colName = unquoteIdentifier(
    stripTablePrefix(colRef, resolvedTableName, resolvedSchema),
  );
  return /^(rowid|_rowid_|oid)$/i.test(colName);
}

export function unwrapSinglePathParam(params: unknown): unknown {
  if (!isRecord(params)) return params;
  const rawPath = isSetValue(params["path"])
    ? Array.from(params["path"])
    : params["path"];
  if (
    Array.isArray(rawPath) &&
    rawPath.length === 1 &&
    typeof rawPath[0] === "string"
  ) {
    return {
      ...params,
      path: rawPath[0],
    };
  }
  if (
    typeof rawPath === "string" &&
    rawPath.trim().startsWith("[") &&
    rawPath.trim().endsWith("]")
  ) {
    try {
      const parsed = JSON.parse(rawPath) as unknown;
      if (
        Array.isArray(parsed) &&
        parsed.length === 1 &&
        typeof parsed[0] === "string"
      ) {
        return {
          ...params,
          path: parsed[0],
        };
      }
    } catch {
      // fall through
    }
  }
  return params;
}

export function unwrapSingleStringFields(
  params: unknown,
  keys: readonly string[],
): unknown {
  if (!isRecord(params)) return params;
  let updated: Record<string, unknown> | undefined;
  for (const key of keys) {
    const rawVal = isSetValue(params[key])
      ? Array.from(params[key])
      : params[key];
    if (
      Array.isArray(rawVal) &&
      rawVal.length === 1 &&
      typeof rawVal[0] === "string"
    ) {
      updated ??= { ...params };
      updated[key] = rawVal[0];
    } else if (
      typeof rawVal === "string" &&
      rawVal.trim().startsWith("[") &&
      rawVal.trim().endsWith("]")
    ) {
      try {
        const parsed = JSON.parse(rawVal) as unknown;
        if (
          Array.isArray(parsed) &&
          parsed.length === 1 &&
          typeof parsed[0] === "string"
        ) {
          updated ??= { ...params };
          updated[key] = parsed[0];
        }
      } catch {
        // fall through
      }
    }
  }
  return updated ?? params;
}

export function splitLastUnquotedDot(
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

async function resolveSingleNormalizedCondition(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTarget: { table: string; safeTable: string; schema?: string },
  condColumn: string,
  allowSwappedSchema: boolean,
  resolvedColMap: Map<string, string>,
): Promise<void> {
  const rawCondCol = quoteTableColumn(
    condColumn,
    resolvedTarget.table,
    resolvedTarget.schema,
  );
  try {
    const resolvedCondCol = await validateColumnExists(
      adapter,
      rawTable,
      condColumn,
      allowSwappedSchema,
    );
    if (
      resolvedCondCol.toLowerCase() ===
        unquoteIdentifier(condColumn).toLowerCase() ||
      resolvedCondCol.toLowerCase() ===
        unquoteIdentifier(rawCondCol).toLowerCase()
    ) {
      resolvedColMap.set(condColumn, resolvedCondCol);
    }
  } catch (colErr: unknown) {
    if (!isRowidAlias(condColumn, resolvedTarget.table, resolvedTarget.schema)) {
      throw colErr;
    }
    try {
      const safeRowidCol = quoteTableColumn(
        condColumn,
        resolvedTarget.table,
        resolvedTarget.schema,
      );
      await adapter.executeReadQuery(
        `SELECT ${safeRowidCol} FROM ${resolvedTarget.safeTable} LIMIT 0`,
      );
    } catch {
      throw colErr;
    }
  }
}

export async function resolveNormalizedConditions<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTarget: { table: string; safeTable: string; schema?: string },
  conditions?: T[],
  allowSwappedSchema = false,
): Promise<T[] | undefined> {
  if (!conditions) return undefined;
  const resolvedColMap = new Map<string, string>();
  const nonExprConditions = conditions.filter((c) => !c.isExpression);

  await nonExprConditions.reduce<Promise<void>>(
    (chain, cond) =>
      chain.then(() =>
        resolveSingleNormalizedCondition(
          adapter,
          rawTable,
          resolvedTarget,
          cond.column,
          allowSwappedSchema,
          resolvedColMap,
        ),
      ),
    Promise.resolve(),
  );
  return normalizeConvenienceConditions(
    conditions,
    resolvedTarget.table,
    resolvedColMap,
    resolvedTarget.schema,
  );
}

export async function resolveValidatedColumnAndConditions<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTarget: { table: string; safeTable: string; schema?: string },
  column: string,
  conditions?: T[],
  allowSwappedSchema = false,
): Promise<{
  safeColumn: string;
  normalizedConditions: T[] | undefined;
}> {
  const rawSafeMainCol = quoteTableColumn(
    column,
    resolvedTarget.table,
    resolvedTarget.schema,
  );
  const resolvedMainCol = await validateColumnExists(
    adapter,
    rawTable,
    column,
    allowSwappedSchema,
  );
  const safeColumn =
    resolvedMainCol.toLowerCase() === unquoteIdentifier(column).toLowerCase() ||
    resolvedMainCol.toLowerCase() ===
      unquoteIdentifier(rawSafeMainCol).toLowerCase()
      ? quoteSingleIdentifier(resolvedMainCol)
      : rawSafeMainCol;

  const normalizedConditions = await resolveNormalizedConditions(
    adapter,
    rawTable,
    resolvedTarget,
    conditions,
    allowSwappedSchema,
  );

  return { safeColumn, normalizedConditions };
}

export async function resolveAndValidateGroupColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTableName: string,
  colInput: string,
  safeTable?: string,
  resolvedSchema?: string | null,
  allowSwappedSchema = false,
): Promise<string> {
  const stripped = stripTablePrefix(colInput, resolvedTableName, resolvedSchema);
  const colPart = unquoteIdentifier(stripped);

  if (
    colPart.includes("\0") ||
    /[();'"{}[\]$\\]|--|\/\*/.test(colPart) ||
    colPart.trim() === ""
  ) {
    validateIdentifier(colPart);
  }
  const rawSafeCol = quoteTableColumn(
    colInput,
    resolvedTableName,
    resolvedSchema,
  );
  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnExists(
      adapter,
      rawTable,
      colInput,
      allowSwappedSchema,
    );
  } catch (err: unknown) {
    if (isRowidAlias(colInput, resolvedTableName, resolvedSchema)) {
      const safeRowidCol = quoteTableColumn(
        stripped,
        resolvedTableName,
        resolvedSchema,
      );
      if (safeTable !== undefined) {
        try {
          await adapter.executeReadQuery(
            `SELECT ${safeRowidCol} FROM ${safeTable} LIMIT 0`,
          );
          return safeRowidCol;
        } catch {
          throw err;
        }
      }
      return safeRowidCol;
    }
    if (!colPart.includes(".")) {
      validateIdentifier(colPart);
    }
    throw err;
  }
  return resolvedCol.toLowerCase() ===
    unquoteIdentifier(colInput).toLowerCase() ||
    resolvedCol.toLowerCase() === unquoteIdentifier(rawSafeCol).toLowerCase()
    ? quoteSingleIdentifier(resolvedCol)
    : rawSafeCol;
}

export async function resolveAndValidateAggregateExpression(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTableName: string,
  aggExpr: string,
  safeTable?: string,
  resolvedSchema?: string | null,
  allowSwappedSchema = false,
): Promise<string> {
  const match = /^(\w+)\s*\(\s*(DISTINCT\s+)?(.+?)\s*\)$/i.exec(
    aggExpr.trim(),
  );
  if (!match?.[1] || !match[3]) {
    return aggExpr;
  }
  const funcName = match[1].toUpperCase();
  const distinctPart = match[2] ? "DISTINCT " : "";
  const innerArgs = match[3].trim();
  if (innerArgs === "*") {
    return `${funcName}(*)`;
  }
  const jsonExtractMatch =
    /^json_extract\s*\(\s*((?:[a-zA-Z_]\w*|"(?:[^"]|"")+")(?:\.(?:[a-zA-Z_]\w*|"(?:[^"]|"")+"))*)\s*,\s*'((?:[^']|'')*)'\s*\)(?:\s*,\s*('(?:[^']|'')*'))?$/i.exec(
      innerArgs,
    );
  if (
    jsonExtractMatch?.[1] !== undefined &&
    jsonExtractMatch[2] !== undefined
  ) {
    const resolvedCol = await resolveAndValidateGroupColumn(
      adapter,
      rawTable,
      resolvedTableName,
      jsonExtractMatch[1].trim(),
      safeTable,
      resolvedSchema,
      allowSwappedSchema,
    );
    if (jsonExtractMatch[3] !== undefined) {
      return `${funcName}(${distinctPart}json_extract(${resolvedCol}, '${jsonExtractMatch[2]}'), ${jsonExtractMatch[3]})`;
    }
    return `${funcName}(${distinctPart}json_extract(${resolvedCol}, '${jsonExtractMatch[2]}'))`;
  }
  const colWithSepMatch =
    /^((?:[a-zA-Z_]\w*|"(?:[^"]|"")+")(?:\.(?:[a-zA-Z_]\w*|"(?:[^"]|"")+"))*)(?:\s*,\s*('(?:[^']|'')*'))?$/i.exec(
      innerArgs,
    );
  const colArg =
    colWithSepMatch?.[1]?.trim() ??
    innerArgs.split(/\s*,\s*(?=(?:[^']*'[^']*')*[^']*$)/)[0]?.trim() ??
    "";
  const sepArg = colWithSepMatch?.[2]?.trim();
  const resolvedCol = await resolveAndValidateGroupColumn(
    adapter,
    rawTable,
    resolvedTableName,
    colArg,
    safeTable,
    resolvedSchema,
    allowSwappedSchema,
  );
  if (sepArg !== undefined) {
    return `${funcName}(${distinctPart}${resolvedCol}, ${sepArg})`;
  }
  return `${funcName}(${distinctPart}${resolvedCol})`;
}
