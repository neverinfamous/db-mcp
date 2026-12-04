import {
  buildWhereClause,
  sanitizeWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliases } from "../../types.js";
import { getDatabaseSchemas } from "../schema/system-filters.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  quoteTableColumn,
  resolveConvenienceColumn,
  formatQualifiedTableCandidate,
  recoverDottedCountTarget,
} from "./convenience-dotted-helpers.js";

export {
  quoteTableColumn,
  resolveConvenienceColumn,
  formatQualifiedTableCandidate,
  recoverDottedCountTarget,
};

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

function coerceSetToArray(val: unknown): unknown {
  return isSetIterable(val) ? Array.from(val) : val;
}

/**
 * Normalize condition column identifiers so literal dotted columns (e.g. "my.col")
 * are preserved as single quoted identifiers while table-qualified columns (e.g. "users.id")
 * resolve to the target column.
 */
export function normalizeConvenienceConditions<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  conditions: T[],
  resolvedTableName: string,
  resolvedColumnMap?: ReadonlyMap<string, string>,
  resolvedSchema?: string | null,
): T[] {
  return conditions.map((cond) => {
    if (cond.isExpression) return cond;
    const mappedCol = resolvedColumnMap?.get(cond.column);
    if (mappedCol !== undefined) {
      return {
        ...cond,
        column: quoteSingleIdentifier(mappedCol),
      };
    }
    const quotedCol = quoteTableColumn(
      cond.column,
      resolvedTableName,
      resolvedSchema,
    );
    const bareCol = unquoteIdentifier(quotedCol);
    if (/^(rowid|_rowid_|oid)$/i.test(bareCol)) {
      return {
        ...cond,
        column: bareCol.toLowerCase(),
        isExpression: true,
      };
    }
    return {
      ...cond,
      column: quotedCol,
    };
  });
}

export async function normalizeSwappedSchemaTableParam(
  adapter: SqliteAdapter,
  params: unknown,
  extraAliases?: Record<string, string>,
): Promise<unknown> {
  let aliased = resolveAliases(params, {
    tableName: "table",
    table_name: "table",
    name: "table",
    tbl: "table",
    database: "schema",
    db: "schema",
    alias: "schema",
    ...(extraAliases ?? {}),
  });
  aliased = resolveAliases(aliased, {
    condition: "conditions",
    filter: "conditions",
    where: "whereClause",
    where_clause: "whereClause",
  });
  if (!isRecord(aliased)) return aliased;

  const rec: Record<string, unknown> = { ...aliased };
  const unpackedTbl = coerceSetToArray(rec["table"]);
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
    const val = coerceSetToArray(rec[k]);
    if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
      rec[k] = val[0];
    }
  }
  if (typeof rec["table"] !== "string" || typeof rec["schema"] !== "string") {
    return rec;
  }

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
  return rec;
}

export async function buildConvenienceWhereFilter(
  adapter: SqliteAdapter,
  rawTable: string,
  target: { safeTable: string; schema: string; table: string },
  whereClause: string | undefined,
  conditions: WhereCondition[] | undefined,
  queryParams: unknown[],
  isCodeMode = false,
): Promise<string> {
  const resolvedColMap = new Map<string, string>();
  if (conditions !== undefined && conditions.length > 0) {
    await conditions.reduce<Promise<void>>(async (chain, cond) => {
      await chain;
      if (cond.isExpression || resolvedColMap.has(cond.column)) return;
      const resolved = await resolveConvenienceColumn(
        adapter,
        rawTable,
        target,
        cond.column,
        isCodeMode,
      );
      if (!resolved.isImplicitRowid && resolved.resolvedCol !== undefined) {
        resolvedColMap.set(cond.column, resolved.resolvedCol);
      }
    }, Promise.resolve());
  }

  const clauses: string[] = [];
  if (whereClause !== undefined && whereClause.trim().length > 0) {
    clauses.push(`(${sanitizeWhereClause(whereClause)})`);
  }
  if (conditions !== undefined && conditions.length > 0) {
    const normalizedConditions = normalizeConvenienceConditions(
      conditions,
      target.table,
      resolvedColMap,
      target.schema,
    );
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
    );
    if (whereSql !== "") {
      clauses.push(`(${whereSql})`);
      queryParams.push(...whereParams);
    }
  }
  return clauses.length > 0 ? ` WHERE ` + clauses.join(" AND ") : "";
}
