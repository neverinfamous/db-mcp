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
  formatQualifiedTableCandidate,
  normalizeConvenienceConditions,
  resolveConvenienceColumn,
} from "./convenience.js";
import { normalizeBindValue as normalizeValue } from "./bind-values.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  resolveVersioningTableTargetInput,
  type VersioningTargetInputBase,
} from "./versioning-target-helpers.js";

export { resolveVersioningTableTargetInput, type VersioningTargetInputBase };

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

async function normalizeTableParamSwap(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
  initialNormalized: unknown,
  isCodeMode: boolean,
): Promise<unknown> {
  if (!isCodeMode) {
    return initialNormalized;
  }
  if (typeof rec["table"] === "string" && typeof rec["schema"] === "string") {
    const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
    const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
    if (
      rawSchema !== "" &&
      rawTable !== "" &&
      parseTableReference(rec["table"].trim()).schema === undefined
    ) {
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
      if (tableAsSchema !== undefined) {
        return { ...rec, table: rec["schema"], schema: tableAsSchema };
      }
    }
    return initialNormalized;
  }

  if (
    !isCodeMode ||
    typeof rec["table"] !== "string" ||
    rec["schema"] !== undefined
  ) {
    return initialNormalized;
  }

  const parsed = parseTableReference(rec["table"].trim());
  if (
    parsed.schema === undefined ||
    parsed.schema.trim() === "" ||
    parsed.table.trim() === "" ||
    parseTableReference(parsed.table.trim()).schema !== undefined
  ) {
    return initialNormalized;
  }

  const schemas = await getDatabaseSchemas(adapter).catch(() => [
    "main",
    "temp",
  ]);
  const firstPart = parsed.schema.trim();
  const secondPart = parsed.table.trim();
  const isFirstSchema = schemas.some(
    (s) => s.toLowerCase() === firstPart.toLowerCase(),
  );
  const matchedSchema = !isFirstSchema
    ? schemas.find((s) => s.toLowerCase() === secondPart.toLowerCase())
    : undefined;
  if (matchedSchema === undefined) return initialNormalized;

  const literalCheck = await adapter
    .executeReadQuery(
      `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) LIMIT 1`,
      [unquoteIdentifier(rec["table"].trim())],
    )
    .catch(() => ({ rows: [] }));
  if ((literalCheck.rows?.length ?? 0) > 0) return initialNormalized;

  const swappedTable = formatQualifiedTableCandidate(matchedSchema, firstPart);
  if ((await validateConvenienceTableExists(adapter, swappedTable)) === null) {
    return { ...rec, table: swappedTable };
  }
  return initialNormalized;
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
  const aliased = resolveAliases(safeParams, {
    tableName: "table",
    table_name: "table",
    name: "table",
    tbl: "table",
    database: "schema",
    db: "schema",
    alias: "schema",
  });
  if (isRecord(aliased)) {
    const rec: Record<string, unknown> = { ...aliased };
    const isTableAllowed = !isDisallowedValueObject(rec["table"]);
    const unpackedTbl =
      isTableAllowed && isSetIterable(rec["table"])
        ? Array.from(rec["table"])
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
    normalized = await normalizeTableParamSwap(
      adapter,
      rec,
      normalized,
      isCodeMode,
    );
  }
  return skipLegacyTablePreprocess
    ? normalized
    : preprocessTableParams(normalized);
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
    (col: Record<string, unknown>) =>
      String(col["name"]).toLowerCase() === "_version",
  );
  if (!versionColObj) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ConfigurationError(
          `Table '${inputTable}' does not appear to have versioning enabled (missing _version column).`,
        ),
      ),
    };
  }
  const hiddenFlag = Number(versionColObj["hidden"]);
  if (hiddenFlag === 2 || hiddenFlag === 3) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ConfigurationError(
          `Table '${inputTable}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
        ),
      ),
    };
  }
  if (Number(versionColObj["pk"]) > 0) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ConfigurationError(
          `Table '${inputTable}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
        ),
      ),
    };
  }
  const colType =
    typeof versionColObj["type"] === "string"
      ? versionColObj["type"].toUpperCase()
      : "";
  if (colType !== "" && !colType.includes("INT") && colType !== "NUMERIC") {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ConfigurationError(
          `Table '${inputTable}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`,
        ),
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

async function buildConditionWhereSql(
  adapter: SqliteAdapter,
  input: VersioningTargetInputBase,
  target: { safeTable: string; schema: string; table: string },
  whereParams: unknown[],
  isCodeMode = false,
): Promise<string> {
  const { schema, table } = target;
  const clauses: string[] = [];
  if (input.whereClause !== undefined && input.whereClause.trim().length > 0) {
    clauses.push(`(${sanitizeWhereClause(input.whereClause)})`);
  }
  if (input.conditions !== undefined && input.conditions.length > 0) {
    const resolvedColMap = new Map<string, string>();
    await input.conditions.reduce<Promise<void>>(async (chain, cond) => {
      await chain;
      if (cond.isExpression) return;
      const resolved = await resolveConvenienceColumn(
        adapter,
        input.table,
        target,
        cond.column,
        isCodeMode,
      );
      if (!resolved.isImplicitRowid && resolved.resolvedCol !== undefined) {
        resolvedColMap.set(cond.column, resolved.resolvedCol);
      }
    }, Promise.resolve());

    const clause = buildWhereClause(
      normalizeConvenienceConditions(input.conditions, table, resolvedColMap, schema),
    );
    if (clause.sql !== "") {
      clauses.push(`(${clause.sql})`);
      whereParams.push(...clause.params.map(normalizeValue));
    }
  }
  return clauses.join(" AND ");
}

async function resolveExplicitIdColumnSql(
  adapter: SqliteAdapter,
  input: VersioningTargetInputBase,
  target: { safeTable: string; schema: string; table: string },
  explicitIdCol: string,
  isCodeMode: boolean,
): Promise<string> {
  try {
    const resolved = await resolveConvenienceColumn(
      adapter,
      input.table,
      target,
      explicitIdCol,
      isCodeMode,
    );
    return resolved.sqlExpr;
  } catch (err: unknown) {
    if (
      !isCodeMode ||
      typeof input.rowId !== "string" ||
      input.rowId.trim() === ""
    ) {
      throw err;
    }
    try {
      const swapped = await resolveConvenienceColumn(
        adapter,
        input.table,
        target,
        input.rowId,
        isCodeMode,
      );
      input.rowId = input.idColumn;
      return swapped.sqlExpr;
    } catch {
      throw err;
    }
  }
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
  const hasWhereClause =
    input.whereClause !== undefined && input.whereClause.trim().length > 0;
  const hasConditions =
    input.conditions !== undefined && input.conditions.length > 0;
  const whereParams: unknown[] = [];

  if (hasConditions || hasWhereClause) {
    const whereSql = await buildConditionWhereSql(
      adapter,
      input,
      target,
      whereParams,
      isCodeMode,
    );
    return { ok: true, whereSql, whereParams };
  }

  let idCol: string;
  if (input.idColumn !== undefined && input.idColumn !== "") {
    idCol = await resolveExplicitIdColumnSql(
      adapter,
      input,
      target,
      input.idColumn,
      isCodeMode,
    );
  } else {
    const existingColsLower = new Set(
      pragmaRows.map((col: Record<string, unknown>) =>
        String(col["name"]).toLowerCase(),
      ),
    );
    const pkColumns = pragmaRows
      .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
      .sort(
        (a: Record<string, unknown>, b: Record<string, unknown>) =>
          Number(a["pk"]) - Number(b["pk"]),
      )
      .map((col: Record<string, unknown>) => String(col["name"]));

    if (pkColumns.length > 1) {
      return {
        ok: false,
        errorResponse: formatHandlerError(
          new ValidationError(
            `Table '${input.table}' has a composite primary key. You must use 'conditions' instead of 'rowId' to specify the row, or explicitly provide 'idColumn'.`,
          ),
        ),
      };
    }
    if (pkColumns.length === 1 && pkColumns[0] !== undefined) {
      idCol = quoteSingleIdentifier(pkColumns[0]);
    } else {
      const rowidAlias = ["rowid", "_rowid_", "oid"].find(
        (alias) => !existingColsLower.has(alias),
      );
      if (!rowidAlias) {
        return {
          ok: false,
          errorResponse: formatHandlerError(
            new ConfigurationError(
              `Cannot ${operationVerb} table '${input.table}' by rowId because it has no primary key and all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns. Use 'conditions' instead.`,
            ),
          ),
        };
      }
      idCol = rowidAlias;
    }
  }
  whereParams.push(normalizeValue(input.rowId));
  return { ok: true, whereSql: `${idCol} = ?`, whereParams };
}
