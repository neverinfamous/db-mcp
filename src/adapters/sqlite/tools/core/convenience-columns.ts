import {
  buildWhereClause,
  sanitizeWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/classes.js";
import { resolveAliases } from "../../types.js";
import { getDatabaseSchemas } from "../schema/system-filters.js";
import { validateColumnExists } from "../column-validation.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { CountCodeModeValidationSchema } from "../../schemas/core.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";

const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

/**
 * Quote a column reference against a resolved table name, preserving literal dotted
 * columns (e.g. "my.col") while resolving table-qualified columns (e.g. "users.id").
 */
export function quoteTableColumn(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): string {
  const trimmedRef = colRef.trim();
  const rawUnquoted = unquoteIdentifier(trimmedRef);
  if (rawUnquoted.trim() === "") {
    throw new ValidationError(
      "Column name cannot be empty",
      "INVALID_IDENTIFIER",
    );
  }
  quoteSingleIdentifier(rawUnquoted);
  const colParsed = parseTableReference(trimmedRef);
  if (colParsed.schema !== undefined && colParsed.table === "") {
    quoteSingleIdentifier("");
  }
  const prefix = `${resolvedTableName.toLowerCase()}.`;
  const schemaTablePrefix = resolvedSchema
    ? `${resolvedSchema.toLowerCase()}.${prefix}`
    : "";
  if (
    schemaTablePrefix !== "" &&
    rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) &&
    rawUnquoted.length > schemaTablePrefix.length
  ) {
    return quoteSingleIdentifier(
      unquoteIdentifier(rawUnquoted.slice(schemaTablePrefix.length)),
    );
  }
  if (
    rawUnquoted.toLowerCase().startsWith(prefix) &&
    rawUnquoted.length > prefix.length
  ) {
    return quoteSingleIdentifier(
      unquoteIdentifier(rawUnquoted.slice(prefix.length)),
    );
  }
  if (colParsed.schema !== undefined && colParsed.schema !== "") {
    if (colParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()) {
      return quoteSingleIdentifier(colParsed.table);
    }
    if (
      resolvedSchema === undefined ||
      resolvedSchema === null ||
      resolvedSchema === "" ||
      colParsed.schema.toLowerCase() === resolvedSchema.toLowerCase()
    ) {
      const innerUnquoted = unquoteIdentifier(colParsed.table);
      if (
        innerUnquoted.toLowerCase().startsWith(prefix) &&
        innerUnquoted.length > prefix.length
      ) {
        return quoteSingleIdentifier(
          unquoteIdentifier(innerUnquoted.slice(prefix.length)),
        );
      }
      const innerParsed = parseTableReference(colParsed.table);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()
      ) {
        if (innerParsed.table === "") {
          quoteSingleIdentifier("");
        }
        return quoteSingleIdentifier(innerParsed.table);
      }
    }
  }
  return quoteSingleIdentifier(rawUnquoted);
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

export async function resolveConvenienceColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  target: { safeTable: string; schema: string; table: string },
  colRef: string,
): Promise<{
  sqlExpr: string;
  resolvedCol?: string;
  isImplicitRowid: boolean;
}> {
  const quotedCandidate = quoteTableColumn(
    colRef,
    target.table,
    target.schema,
  );
  try {
    const resolvedCol = await validateColumnExists(adapter, rawTable, colRef);
    return {
      sqlExpr: quoteSingleIdentifier(resolvedCol),
      resolvedCol,
      isImplicitRowid: false,
    };
  } catch (colErr: unknown) {
    const bareCol = unquoteIdentifier(quotedCandidate);
    if (ROWID_ALIASES.has(bareCol.toLowerCase())) {
      const lowerRowid = bareCol.toLowerCase();
      try {
        await adapter.executeReadQuery(
          `SELECT ${lowerRowid} FROM ${target.safeTable} LIMIT 0`,
        );
        return {
          sqlExpr: lowerRowid,
          isImplicitRowid: true,
        };
      } catch {
        throw colErr;
      }
    }
    throw colErr;
  }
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
  if (
    typeof aliased === "object" &&
    aliased !== null &&
    !Array.isArray(aliased)
  ) {
    const rec: Record<string, unknown> = {
      ...(aliased as Record<string, unknown>),
    };
    const unpackedTbl =
      rec["table"] instanceof Set ||
      Object.prototype.toString.call(rec["table"]) === "[object Set]"
        ? Array.from(rec["table"] as Iterable<unknown>)
        : rec["table"];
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
      const val =
        rec[k] instanceof Set ||
        Object.prototype.toString.call(rec[k]) === "[object Set]"
          ? Array.from(rec[k] as Iterable<unknown>)
          : rec[k];
      if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
        rec[k] = val[0];
      }
    }
    if (
      typeof rec["table"] === "string" &&
      typeof rec["schema"] === "string"
    ) {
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
    }
    return rec;
  }
  return aliased;
}

export function formatQualifiedTableCandidate(
  matchedSchema: string,
  matchedTable: string,
): string {
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedTable);
  return isSimple
    ? `${matchedSchema}.${matchedTable}`
    : `"${matchedSchema.replace(/"/g, '""')}"."${matchedTable.replace(/"/g, '""')}"`;
}

export async function buildConvenienceWhereFilter(
  adapter: SqliteAdapter,
  rawTable: string,
  target: { safeTable: string; schema: string; table: string },
  whereClause: string | undefined,
  conditions: WhereCondition[] | undefined,
  queryParams: unknown[],
): Promise<string> {
  const resolvedColMap = new Map<string, string>();
  if (conditions !== undefined && conditions.length > 0) {
    for (const cond of conditions) {
      if (!cond.isExpression && !resolvedColMap.has(cond.column)) {
        const resolved = await resolveConvenienceColumn(
          adapter,
          rawTable,
          target,
          cond.column,
        );
        if (!resolved.isImplicitRowid && resolved.resolvedCol !== undefined) {
          resolvedColMap.set(cond.column, resolved.resolvedCol);
        }
      }
    }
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

function getDottedSplits(raw: string): { table: string; column: string }[] {
  const collect = (s: string): { table: string; column: string }[] => {
    const trimmed = s.trim();
    let quoteChar: string | null = null;
    const dotIndices: number[] = [];
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i] ?? "";
      if (quoteChar !== null) {
        if (
          (quoteChar === "[" && ch === "]") ||
          (quoteChar !== "[" && ch === quoteChar)
        ) {
          if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
            i++;
          } else {
            quoteChar = null;
          }
        }
      } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
        quoteChar = ch;
      } else if (ch === ".") {
        dotIndices.push(i);
      }
    }
    const results: { table: string; column: string }[] = [];
    for (let j = dotIndices.length - 1; j >= 0; j--) {
      const idx = dotIndices[j];
      if (idx === undefined || idx <= 0 || idx >= trimmed.length - 1) continue;
      const tablePart = trimmed.slice(0, idx).trim();
      const columnPart = trimmed.slice(idx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        continue;
      }
      results.push({ table: tablePart, column: columnPart });
    }
    return results;
  };
  const primary = collect(raw);
  const unquoted = unquoteIdentifier(raw);
  if (unquoted !== raw) {
    primary.push(...collect(unquoted));
  }
  return primary;
}

export async function recoverDottedCountTarget<
  T extends { table: string; column?: string | undefined; distinct?: boolean | undefined },
>(adapter: SqliteAdapter, input: T): Promise<T | null> {
  if (!input.table.includes(".") && !(input.column?.includes(".") ?? false)) {
    return null;
  }
  const splits = input.table.includes(".") ? getDottedSplits(input.table) : [];
  if (splits.length === 0 && !(input.column?.includes(".") ?? false)) {
    return null;
  }

  const isValidRecoveredCol = async (
    tbl: string,
    col: string,
  ): Promise<boolean> => {
    const trimmed = col.trim();
    if (trimmed === "*" || (trimmed === "1" && !/^["'`[]/.test(trimmed))) {
      return true;
    }
    const target = await resolveConvenienceTableTarget(adapter, tbl);
    try {
      await resolveConvenienceColumn(adapter, tbl, target, col);
      return true;
    } catch {
      return (
        !/["'`\]]\s*$/.test(trimmed) &&
        unquoteIdentifier(
          quoteTableColumn(trimmed, target.table, target.schema),
        ) === "*"
      );
    }
  };

  if (input.column !== undefined) {
    const schemaCandidate = !input.column.includes(".")
      ? unquoteIdentifier(input.column.trim()).trim()
      : !input.table.includes(".")
        ? unquoteIdentifier(input.table.trim()).trim()
        : "";
    const candidateSplits = !input.column.includes(".")
      ? splits
      : getDottedSplits(input.column);
    if (schemaCandidate !== "") {
      for (const split of candidateSplits) {
        const combinedTable = formatQualifiedTableCandidate(
          schemaCandidate,
          unquoteIdentifier(split.table),
        );
        if (
          (await validateConvenienceTableExists(adapter, combinedTable)) ===
            null &&
          (await isValidRecoveredCol(combinedTable, split.column))
        ) {
          return { ...input, table: combinedTable, column: split.column };
        }
      }
    }
    for (const split of getDottedSplits(`${input.table}.${input.column}`)) {
      if (
        (await validateConvenienceTableExists(adapter, split.table)) === null &&
        (await isValidRecoveredCol(split.table, split.column))
      ) {
        return { ...input, table: split.table, column: split.column };
      }
    }
    for (const split of splits) {
      if (
        (await validateConvenienceTableExists(adapter, split.table)) === null &&
        (await isValidRecoveredCol(split.table, split.column))
      ) {
        CountCodeModeValidationSchema.parse({
          ...input,
          table: split.table,
          column: split.column,
          distinct: input.column,
        });
      }
    }
    return null;
  }

  if (input.column === undefined) {
    for (const split of splits) {
      if (
        (await validateConvenienceTableExists(adapter, split.table)) === null &&
        (await isValidRecoveredCol(split.table, split.column))
      ) {
        return { ...input, table: split.table, column: split.column };
      }
      for (const innerSplit of getDottedSplits(
        unquoteIdentifier(split.column),
      )) {
        const combinedTable = formatQualifiedTableCandidate(
          unquoteIdentifier(split.table),
          unquoteIdentifier(innerSplit.table),
        );
        if (
          (await validateConvenienceTableExists(adapter, combinedTable)) ===
            null &&
          (await isValidRecoveredCol(combinedTable, innerSplit.column))
        ) {
          return {
            ...input,
            table: combinedTable,
            column: innerSplit.column,
          };
        }
      }
    }
  }
  return null;
}
