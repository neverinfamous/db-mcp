import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  formatHandlerError,
  ValidationError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  buildWhereClause,
  sanitizeWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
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
import {
  normalizeConvenienceConditions,
  resolveConvenienceColumn,
  formatQualifiedTableCandidate,
} from "./convenience.js";
import { normalizeBindValue as normalizeValue } from "./bind-values.js";

function isConditionLikeString(str: string): boolean {
  return (
    str !== "" &&
    ((str.startsWith("{") && str.endsWith("}")) ||
      (str.startsWith("[") && str.endsWith("]")) ||
      /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(str))
  );
}

export async function preprocessVersioningParams(
  adapter: SqliteAdapter,
  params: unknown,
  skipLegacyTablePreprocess = false,
  isCodeMode = false,
): Promise<unknown> {
  const safeParams = extractTopLevelPlainRecord(params);
  if (typeof safeParams === "symbol") {
    return params;
  }
  let normalized: unknown = safeParams;
  {
    const rec = {
      ...(resolveAliases(safeParams, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
      }) as Record<string, unknown>),
    };
    const isTableAllowed = !isDisallowedValueObject(rec["table"]);
    const unpackedTbl =
      isTableAllowed &&
      (rec["table"] instanceof Set ||
        Object.prototype.toString.call(rec["table"]) === "[object Set]")
        ? Array.from(rec["table"] as Iterable<unknown>)
        : rec["table"];
    if (
      isTableAllowed &&
      rec["schema"] === undefined &&
      Array.isArray(unpackedTbl) &&
      unpackedTbl.length === 2 &&
      typeof unpackedTbl[0] === "string" &&
      typeof unpackedTbl[1] === "string"
    ) {
      rec["schema"] = unpackedTbl[0];
      rec["table"] = unpackedTbl[1];
      if (rec["tableName"] !== undefined && typeof rec["tableName"] !== "string") {
        Reflect.deleteProperty(rec, "tableName");
      }
      normalized = rec;
    }
    if (typeof rec["table"] === "string" && typeof rec["schema"] === "string") {
      const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
      const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
      if (
        rawSchema !== "" &&
        rawTable !== "" &&
        parseTableReference(rec["table"].trim()).schema === undefined
      ) {
        const schemas = await getDatabaseSchemas(adapter).catch(() => ["main", "temp"]);
        const isSchemaValid = schemas.some((s) => s.toLowerCase() === rawSchema.toLowerCase());
        const tableAsSchema = !isSchemaValid
          ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
          : undefined;
        if (tableAsSchema !== undefined) {
          normalized = { ...rec, table: rec["schema"], schema: tableAsSchema };
        }
      }
    } else if (isCodeMode && typeof rec["table"] === "string" && rec["schema"] === undefined) {
      const parsed = parseTableReference(rec["table"].trim());
      if (
        parsed.schema !== undefined &&
        parsed.schema.trim() !== "" &&
        parsed.table.trim() !== "" &&
        parseTableReference(parsed.table.trim()).schema === undefined
      ) {
        const schemas = await getDatabaseSchemas(adapter).catch(() => ["main", "temp"]);
        const firstPart = parsed.schema.trim();
        const secondPart = parsed.table.trim();
        const isFirstSchema = schemas.some((s) => s.toLowerCase() === firstPart.toLowerCase());
        const matchedSchema = !isFirstSchema
          ? schemas.find((s) => s.toLowerCase() === secondPart.toLowerCase())
          : undefined;
        if (matchedSchema !== undefined) {
          const literalCheck = await adapter
            .executeReadQuery(
              `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) LIMIT 1`,
              [unquoteIdentifier(rec["table"].trim())],
            )
            .catch(() => ({ rows: [] }));
          if ((literalCheck.rows?.length ?? 0) === 0) {
            const swappedTable = formatQualifiedTableCandidate(matchedSchema, firstPart);
            if ((await validateConvenienceTableExists(adapter, swappedTable)) === null) {
              normalized = { ...rec, table: swappedTable };
            }
          }
        }
      }
    }
  }
  return skipLegacyTablePreprocess
    ? normalized
    : preprocessTableParams(normalized);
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
  let input = initialInput;
  let validationError = await validateConvenienceTableExists(
    adapter,
    input.table,
    isCodeMode,
  );
  if (
    isCodeMode &&
    validationError?.code === "TABLE_NOT_FOUND" &&
    input.idColumn !== undefined &&
    parseTableReference(input.table.trim()).schema === undefined
  ) {
    const rawFirst = unquoteIdentifier(input.table.trim()).trim();
    const rawSecond = unquoteIdentifier(input.idColumn.trim()).trim();
    const schemas = await getDatabaseSchemas(adapter).catch(() => ["main", "temp"]);
    const matchedSchema = schemas.find((s) => s.toLowerCase() === rawFirst.toLowerCase());
    const swappedSchema =
      matchedSchema === undefined
        ? schemas.find((s) => s.toLowerCase() === rawSecond.toLowerCase())
        : undefined;
    const resolvedSchema = matchedSchema ?? swappedSchema;
    const unquotedTbl = matchedSchema !== undefined ? rawSecond : rawFirst;
    if (resolvedSchema !== undefined) {
      const combinedTable = formatQualifiedTableCandidate(resolvedSchema, unquotedTbl);
      if ((await validateConvenienceTableExists(adapter, combinedTable, isCodeMode)) === null) {
        input = applyCombinedTableToInput(input, combinedTable, parseWithConditions);
        validationError = null;
      }
    }
  } else if (
    isCodeMode &&
    validationError === null &&
    input.idColumn !== undefined &&
    parseTableReference(input.table.trim()).schema === undefined
  ) {
    const rawSchemaCandidate = unquoteIdentifier(input.idColumn.trim()).trim();
    const schemas = await getDatabaseSchemas(adapter).catch(() => ["main", "temp"]);
    const matchedSchema = schemas.find((s) => s.toLowerCase() === rawSchemaCandidate.toLowerCase());
    if (matchedSchema !== undefined) {
      const unquotedTbl = unquoteIdentifier(input.table.trim()).trim();
      const combinedTable = formatQualifiedTableCandidate(matchedSchema, unquotedTbl);
      if ((await validateConvenienceTableExists(adapter, combinedTable, isCodeMode)) === null) {
        const colCheck = await adapter
          .executeReadQuery(
            `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE hidden != 1 AND LOWER(name) = LOWER(?) LIMIT 1`,
            [unquotedTbl, matchedSchema, rawSchemaCandidate],
          )
          .catch(() => ({ rows: [] }));
        if ((colCheck.rows?.length ?? 0) === 0) {
          input = applyCombinedTableToInput(input, combinedTable, parseWithConditions);
        }
      }
    }
  } else if (
    isCodeMode &&
    validationError?.code === "TABLE_NOT_FOUND" &&
    input.idColumn === undefined &&
    (input.rowId !== undefined || input.whereClause !== undefined)
  ) {
    const hasExplicitSchema =
      typeof rawParams === "object" &&
      rawParams !== null &&
      ("schema" in rawParams || "database" in rawParams || "db" in rawParams || "alias" in rawParams);
    let parsedRef = parseTableReference(input.table.trim());
    if (parsedRef.schema === undefined || parsedRef.schema.trim() === "") {
      const unquotedRaw = unquoteIdentifier(input.table.trim()).trim();
      if (unquotedRaw !== input.table.trim()) {
        parsedRef = parseTableReference(unquotedRaw);
      }
    }
    if (parsedRef.schema !== undefined && parsedRef.schema.trim() !== "" && parsedRef.table.trim() !== "") {
      const resolveGuessedTableAndIdCol = (resolvedTable: string, resolvedIdCol: string): void => {
        if (input.rowId !== undefined) {
          input = { ...input, table: resolvedTable, idColumn: resolvedIdCol };
        } else {
          const restInput: T = { ...input, table: resolvedTable, idColumn: resolvedIdCol, rowId: input.whereClause };
          Reflect.deleteProperty(restInput, "whereClause");
          input = restInput;
        }
        validationError = null;
      };
      const schemas = await getDatabaseSchemas(adapter).catch(() => ["main", "temp"]);
      const matchedSchema = schemas.find((s) => s.toLowerCase() === parsedRef.schema?.trim().toLowerCase());
      if (matchedSchema === undefined && !hasExplicitSchema) {
        if ((await validateConvenienceTableExists(adapter, parsedRef.schema)) === null) {
          resolveGuessedTableAndIdCol(parsedRef.schema, parsedRef.table);
        } else {
          const innerRef = parseTableReference(parsedRef.table.trim());
          if (innerRef.schema !== undefined && innerRef.schema.trim() !== "" && innerRef.table.trim() !== "") {
            const dottedTableCandidate = quoteSingleIdentifier(`${parsedRef.schema.trim()}.${innerRef.schema.trim()}`);
            if ((await validateConvenienceTableExists(adapter, dottedTableCandidate)) === null) {
              resolveGuessedTableAndIdCol(dottedTableCandidate, innerRef.table);
            }
          }
        }
      } else if (matchedSchema !== undefined) {
        const innerRef = parseTableReference(parsedRef.table.trim());
        if (innerRef.schema !== undefined && innerRef.schema.trim() !== "" && innerRef.table.trim() !== "") {
          const candidateTable = formatQualifiedTableCandidate(matchedSchema, innerRef.schema.trim());
          if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
            resolveGuessedTableAndIdCol(candidateTable, innerRef.table);
          }
        }
      }
    }
  }
  return { input, validationError };
}

export async function validateVersioningColumnMetadata(
  adapter: SqliteAdapter,
  inputTable: string,
  table: string,
  schema: string,
): Promise<
  | {
      ok: true;
      pragmaRows: Record<string, unknown>[];
      versionColName: string;
      safeVersionCol: string;
    }
  | { ok: false; errorResponse: ReturnType<typeof formatHandlerError> }
> {
  const pragmaCheck = await adapter.executeReadQuery(
    `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
    [table, schema],
  );
  const pragmaRows = pragmaCheck.rows ?? [];
  const versionColObj = pragmaRows.find(
    (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
  );
  if (!versionColObj) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ConfigurationError(`Table '${inputTable}' does not appear to have versioning enabled (missing _version column).`),
      ),
    };
  }
  const hiddenFlag = Number(versionColObj["hidden"]);
  if (hiddenFlag === 2 || hiddenFlag === 3) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ConfigurationError(`Table '${inputTable}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`),
      ),
    };
  }
  if (Number(versionColObj["pk"]) > 0) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ConfigurationError(`Table '${inputTable}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`),
      ),
    };
  }
  const colType = typeof versionColObj["type"] === "string" ? versionColObj["type"].toUpperCase() : "";
  if (colType !== "" && !colType.includes("INT") && colType !== "NUMERIC") {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ConfigurationError(`Table '${inputTable}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`),
      ),
    };
  }
  const versionColName = String(versionColObj["name"]);
  return {
    ok: true,
    pragmaRows,
    versionColName,
    safeVersionCol: quoteSingleIdentifier(versionColName),
  };
}

export async function resolveVersioningRowTargetAndWhere(
  adapter: SqliteAdapter,
  input: VersioningTargetInputBase,
  target: { safeTable: string; schema: string; table: string },
  pragmaRows: Record<string, unknown>[],
  operationVerb: "check version on" | "conditionally update",
  isCodeMode = false,
): Promise<
  | { ok: true; whereSql: string; whereParams: unknown[] }
  | { ok: false; errorResponse: ReturnType<typeof formatHandlerError> }
> {
  const { schema, table } = target;
  const hasWhereClause = input.whereClause !== undefined && input.whereClause.trim().length > 0;
  const hasConditions = input.conditions !== undefined && input.conditions.length > 0;
  const whereParams: unknown[] = [];

  if (hasConditions || hasWhereClause) {
    const clauses: string[] = [];
    if (hasWhereClause && input.whereClause !== undefined) {
      clauses.push(`(${sanitizeWhereClause(input.whereClause)})`);
    }
    if (hasConditions && input.conditions !== undefined) {
      const resolvedColMap = new Map<string, string>();
      for (const cond of input.conditions) {
        if (!cond.isExpression) {
          const resolved = await resolveConvenienceColumn(adapter, input.table, target, cond.column);
          if (!resolved.isImplicitRowid && resolved.resolvedCol !== undefined) {
            resolvedColMap.set(cond.column, resolved.resolvedCol);
          }
        }
      }
      const clause = buildWhereClause(normalizeConvenienceConditions(input.conditions, table, resolvedColMap, schema));
      if (clause.sql !== "") {
        clauses.push(`(${clause.sql})`);
        whereParams.push(...clause.params.map(normalizeValue));
      }
    }
    return { ok: true, whereSql: clauses.join(" AND "), whereParams };
  }

  let idCol: string;
  if (input.idColumn !== undefined && input.idColumn !== "") {
    let resolvedIdCol: { sqlExpr: string; resolvedCol?: string; isImplicitRowid: boolean };
    try {
      resolvedIdCol = await resolveConvenienceColumn(adapter, input.table, target, input.idColumn);
    } catch (err: unknown) {
      if (isCodeMode && typeof input.rowId === "string" && input.rowId.trim() !== "") {
        try {
          resolvedIdCol = await resolveConvenienceColumn(adapter, input.table, target, input.rowId);
          input.rowId = input.idColumn;
        } catch {
          throw err;
        }
      } else {
        throw err;
      }
    }
    idCol = resolvedIdCol.sqlExpr;
  } else {
    const existingColsLower = new Set(pragmaRows.map((col: Record<string, unknown>) => String(col["name"]).toLowerCase()));
    const pkColumns = pragmaRows
      .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
      .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a["pk"]) - Number(b["pk"]))
      .map((col: Record<string, unknown>) => String(col["name"]));

    if (pkColumns.length > 1) {
      return {
        ok: false,
        errorResponse: formatHandlerError(
          new ValidationError(`Table '${input.table}' has a composite primary key. You must use 'conditions' instead of 'rowId' to specify the row, or explicitly provide 'idColumn'.`),
        ),
      };
    }
    if (pkColumns.length === 1 && pkColumns[0] !== undefined) {
      idCol = quoteSingleIdentifier(pkColumns[0]);
    } else {
      const rowidAlias = ["rowid", "_rowid_", "oid"].find((alias) => !existingColsLower.has(alias));
      if (!rowidAlias) {
        return {
          ok: false,
          errorResponse: formatHandlerError(
            new ConfigurationError(`Cannot ${operationVerb} table '${input.table}' by rowId because it has no primary key and all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns. Use 'conditions' instead.`),
          ),
        };
      }
      idCol = rowidAlias;
    }
  }
  whereParams.push(normalizeValue(input.rowId));
  return { ok: true, whereSql: `${idCol} = ?`, whereParams };
}
