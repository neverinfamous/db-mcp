import {
  buildWhereClause,
} from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { DateAddSchema, DateDiffSchema } from "../../schemas/core.js";
import { DateMathOutputSchema } from "../../schemas/core.js";
import {
  validateColumnsExist,
} from "../column-validation.js";
import { resolveAliases } from "../../types.js";
import { getDatabaseSchemas } from "../schema/system-filters.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  normalizeConvenienceConditions,
  quoteTableColumn,
} from "./convenience.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

async function preprocessDateMathParams(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (typeof params === "object" && params !== null && !Array.isArray(params)) {
    const rec = resolveAliases(params, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
    }) as Record<string, unknown>;
    if (
      rec["schema"] === undefined &&
      Array.isArray(rec["conditions"]) &&
      rec["conditions"].length === 1
    ) {
      const cond0: unknown = rec["conditions"][0];
      if (
        typeof cond0 === "object" &&
        cond0 !== null &&
        (cond0 as Record<string, unknown>)["column"] === "schema" &&
        ((cond0 as Record<string, unknown>)["operator"] === "=" ||
          (cond0 as Record<string, unknown>)["operator"] === undefined) &&
        typeof (cond0 as Record<string, unknown>)["value"] === "string"
      ) {
        const candSchema = unquoteIdentifier(
          ((cond0 as Record<string, unknown>)["value"] as string).trim(),
        ).trim();
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const matchedSchema = schemas.find(
          (s) => s.toLowerCase() === candSchema.toLowerCase(),
        );
        if (matchedSchema !== undefined && typeof rec["table"] === "string") {
          const rawTbl = unquoteIdentifier(rec["table"].trim()).trim();
          const colCheck = await adapter
            .executeReadQuery(
              `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = 'schema' LIMIT 1`,
              [rawTbl, matchedSchema],
            )
            .catch(() => ({ rows: [] }));
          if ((colCheck.rows?.length ?? 0) === 0) {
            const nextRec: Record<string, unknown> = {
              ...rec,
              schema: matchedSchema,
            };
            delete nextRec["conditions"];
            return preprocessTableParams(nextRec);
          }
        }
      }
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
          return preprocessTableParams({
            ...rec,
            table: rec["schema"],
            schema: tableAsSchema,
          });
        }
      }
    }
    if (rec["schema"] === undefined && typeof rec["table"] === "string") {
      const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
      const col1Key =
        typeof rec["column"] === "string"
          ? "column"
          : typeof rec["col"] === "string"
            ? "col"
            : typeof rec["columnName"] === "string"
              ? "columnName"
              : typeof rec["column_name"] === "string"
                ? "column_name"
                : typeof rec["field"] === "string"
                  ? "field"
                  : typeof rec["column1"] === "string"
                    ? "column1"
                    : typeof rec["col1"] === "string"
                      ? "col1"
                      : typeof rec["columnName1"] === "string"
                        ? "columnName1"
                        : typeof rec["endColumn"] === "string"
                          ? "endColumn"
                          : undefined;
      const col2Key =
        typeof rec["column2"] === "string"
          ? "column2"
          : typeof rec["col2"] === "string"
            ? "col2"
            : typeof rec["columnName2"] === "string"
              ? "columnName2"
              : typeof rec["startColumn"] === "string"
                ? "startColumn"
                : undefined;
      const rawColCandidate =
        col1Key !== undefined && typeof rec[col1Key] === "string"
          ? rec[col1Key]
          : undefined;
      const rawCol2Candidate =
        col2Key !== undefined && typeof rec[col2Key] === "string"
          ? rec[col2Key]
          : undefined;
      const rawTupleCols =
        Array.isArray(rec["columns"]) ||
        rec["columns"] instanceof Set ||
        Object.prototype.toString.call(rec["columns"]) === "[object Set]"
          ? Array.from(rec["columns"] as Iterable<unknown>).filter(
              (item): item is string => typeof item === "string",
            )
          : typeof rec["columns"] === "string"
            ? (() => {
                const trimmedCols = rec["columns"].trim();
                if (
                  trimmedCols.startsWith("[") &&
                  trimmedCols.endsWith("]")
                ) {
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
              })()
            : [];
      const allOperandCandidates = [
        ...(rawColCandidate !== undefined ? [rawColCandidate] : []),
        ...(rawCol2Candidate !== undefined ? [rawCol2Candidate] : []),
        ...(col1Key === undefined &&
        (rawTupleCols.length === 1 || rawTupleCols.length === 2)
          ? rawTupleCols
          : []),
      ].filter((c) => c.trim() !== "");
      if (rawTable !== "" && allOperandCandidates.length > 0) {
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const tableMatchesSchema =
          parseTableReference(rec["table"].trim()).schema === undefined
            ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
            : undefined;
        if (
          tableMatchesSchema !== undefined &&
          allOperandCandidates.some(
            (cand) => cand.includes(".") && !isDateLiteral(cand),
          )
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
            delete nextRec["table"];
            return nextRec;
          }
        }
        if (
          rawColCandidate !== undefined &&
          rawColCandidate.trim() !== "" &&
          col1Key !== undefined
        ) {
          const rawColUnquoted = unquoteIdentifier(
            rawColCandidate.trim(),
          ).trim();
          const colMatchesSchema =
            parseTableReference(rawColCandidate.trim()).schema === undefined
              ? schemas.find(
                  (s) => s.toLowerCase() === rawColUnquoted.toLowerCase(),
                )
              : undefined;
          if (
            colMatchesSchema !== undefined &&
            rec["table"].includes(".") &&
            !isDateLiteral(rec["table"])
          ) {
            const directCheck = await validateConvenienceTableExists(
              adapter,
              rec["table"],
            );
            if (directCheck !== null) {
              const isDiffOperand =
                col1Key === "column1" ||
                col1Key === "col1" ||
                col1Key === "columnName1" ||
                col1Key === "endColumn" ||
                col2Key !== undefined;
              const targetColKey = isDiffOperand ? "column1" : "column";
              const nextRec: Record<string, unknown> = {
                ...rec,
                schema: colMatchesSchema,
                [targetColKey]: rec["table"],
              };
              if (col1Key !== targetColKey) {
                Reflect.deleteProperty(nextRec, col1Key);
              }
              delete nextRec["table"];
              return nextRec;
            }
          }
        }
      }
    }
  }
  return params;
}

const ISO_DATE_LITERAL_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function isDateLiteral(val: string): boolean {
  if (!val || val.trim() === "") return false;
  const trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (inner.includes("\x00")) return false;
    const withoutPairs = inner.replace(/''/g, "");
    if (!withoutPairs.includes("'")) return true;
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return true;
  if (ISO_DATE_LITERAL_REGEX.test(trimmed)) return true;
  const upper = trimmed.toUpperCase();
  if (
    upper === "CURRENT_TIMESTAMP" ||
    upper === "CURRENT_DATE" ||
    upper === "CURRENT_TIME"
  ) {
    return true;
  }
  return false;
}

function formatDateOperand(
  val: string,
  resolvedTableName: string,
  resolvedColMap?: ReadonlyMap<string, string>,
  resolvedSchema?: string | null,
): string {
  const trimmed = val.trim();
  if (isDateLiteral(val)) {
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed;
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return trimmed;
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

interface TableColumnMetadata {
  columnNames: string[];
  lowerMap: Map<string, string>;
}

async function fetchTableColumnMetadata(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
): Promise<TableColumnMetadata> {
  const pragmaRes = await adapter.executeReadQuery(
    `SELECT name FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
    [table, schema],
  );
  const columnNames: string[] = [];
  const lowerMap = new Map<string, string>();
  for (const row of pragmaRes.rows ?? []) {
    if (typeof row["name"] === "string") {
      columnNames.push(row["name"]);
      lowerMap.set(row["name"].toLowerCase(), row["name"]);
    }
  }
  return { columnNames, lowerMap };
}

function resolveDottedRowidLiteralsFromMeta(
  lowerMap: ReadonlyMap<string, string>,
  candidates: string[],
  resolvedColMap: Map<string, string>,
): void {
  for (const cand of candidates) {
    const rawUnquoted = unquoteIdentifier(cand.trim());
    const match = lowerMap.get(rawUnquoted.toLowerCase());
    if (match !== undefined) {
      resolvedColMap.set(cand, match);
    }
  }
}

function isWildcardSelectColumn(
  col: string,
  table: string,
  schema: string,
  lowerMap: ReadonlyMap<string, string>,
): boolean {
  const trimmed = col.trim();
  if (trimmed === "*") return true;
  if (/["'`\]]\s*$/.test(trimmed)) return false;
  if (lowerMap.has("*")) return false;
  try {
    const quoted = quoteTableColumn(col, table, schema);
    return unquoteIdentifier(quoted) === "*";
  } catch {
    return false;
  }
}

function formatSafe64BitSelectExpr(
  quotedCol: string,
  aliasCol = quotedCol,
): string {
  return `CASE WHEN typeof(${quotedCol}) = 'integer' AND (${quotedCol} > 9007199254740991 OR ${quotedCol} < -9007199254740991) THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END AS ${aliasCol}`;
}

async function validateImplicitRowidSupported(
  adapter: SqliteAdapter,
  safeTable: string,
  rawTableInput: string,
  rawCol: string,
  bareCol = "rowid",
): Promise<void> {
  const safeRowidKeyword = /^(rowid|_rowid_|oid)$/i.test(bareCol)
    ? bareCol
    : "rowid";
  try {
    await adapter.executeReadQuery(
      `SELECT ${safeRowidKeyword} FROM ${safeTable} LIMIT 0`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const causeMsg =
      err instanceof Error && err.cause instanceof Error
        ? err.cause.message
        : "";
    if (/no such column|column .* not found/i.test(`${msg} ${causeMsg}`)) {
      throw new ResourceNotFoundError(
        `Column '${rawCol}' not found in table '${rawTableInput}'`,
        "COLUMN_NOT_FOUND",
        {
          suggestion:
            "Table is a WITHOUT ROWID table or view and does not have an implicit rowid column.",
          resourceType: "column",
          resourceName: rawCol,
        },
      );
    }
    throw err;
  }
}

async function prepareDateMathContext(
  adapter: SqliteAdapter,
  table: string,
  operandCols: string[],
  selectColumns: string[] | undefined,
  conditions:
    | { column: string; isExpression?: boolean | undefined }[]
    | undefined,
): Promise<{
  target: { safeTable: string; schema: string; table: string };
  selectCols: string;
  resolvedColMap: Map<string, string>;
}> {
  const target = await resolveConvenienceTableTarget(adapter, table);
  const colsToValidate: string[] = [];
  const dottedRowidCandidates: string[] = [];
  const rowidRefCandidates: { raw: string; bare: string }[] = [];
  const resolvedColMap = new Map<string, string>();

  for (const opCol of operandCols) {
    if (!isDateLiteral(opCol)) {
      const quotedOpCol = quoteTableColumn(opCol, target.table, target.schema);
      const bareOpCol = unquoteIdentifier(quotedOpCol);
      if (!/^(rowid|_rowid_|oid)$/i.test(bareOpCol)) {
        colsToValidate.push(opCol);
      } else {
        rowidRefCandidates.push({ raw: opCol, bare: bareOpCol });
        if (unquoteIdentifier(opCol.trim()).includes(".")) {
          dottedRowidCandidates.push(opCol);
        }
      }
    }
  }

  const needsColMeta =
    (selectColumns !== undefined && selectColumns.length > 0) ||
    (conditions !== undefined && conditions.length > 0) ||
    rowidRefCandidates.length > 0 ||
    dottedRowidCandidates.length > 0;
  const colMeta: TableColumnMetadata = needsColMeta
    ? await fetchTableColumnMetadata(adapter, target.table, target.schema)
    : { columnNames: [], lowerMap: new Map<string, string>() };

  if (selectColumns && selectColumns.length > 0) {
    const extraCols = selectColumns.filter(
      (c: string) =>
        !isWildcardSelectColumn(
          c,
          target.table,
          target.schema,
          colMeta.lowerMap,
        ),
    );
    for (const col of extraCols) {
      const quotedSelCol = quoteTableColumn(col, target.table, target.schema);
      const bareSelCol = unquoteIdentifier(quotedSelCol);
      if (!/^(rowid|_rowid_|oid)$/i.test(bareSelCol)) {
        colsToValidate.push(col);
      } else {
        rowidRefCandidates.push({ raw: col, bare: bareSelCol });
        if (unquoteIdentifier(col.trim()).includes(".")) {
          dottedRowidCandidates.push(col);
        }
      }
    }
  }

  if (conditions && conditions.length > 0) {
    for (const cond of conditions) {
      if (!cond.isExpression) {
        const quotedCondCol = quoteTableColumn(
          cond.column,
          target.table,
          target.schema,
        );
        const bareCondCol = unquoteIdentifier(quotedCondCol);
        if (!/^(rowid|_rowid_|oid)$/i.test(bareCondCol)) {
          colsToValidate.push(cond.column);
        } else {
          rowidRefCandidates.push({ raw: cond.column, bare: bareCondCol });
          if (unquoteIdentifier(cond.column.trim()).includes(".")) {
            dottedRowidCandidates.push(cond.column);
          }
        }
      }
    }
  }

  if (colsToValidate.length > 0) {
    const resolvedCols = await validateColumnsExist(
      adapter,
      table,
      colsToValidate,
    );
    for (let i = 0; i < colsToValidate.length; i++) {
      const orig = colsToValidate[i];
      const resolved = resolvedCols[i];
      if (orig !== undefined && resolved !== undefined) {
        resolvedColMap.set(orig, resolved);
      }
    }
  }

  resolveDottedRowidLiteralsFromMeta(
    colMeta.lowerMap,
    dottedRowidCandidates,
    resolvedColMap,
  );

  for (const cand of rowidRefCandidates) {
    if (resolvedColMap.has(cand.raw)) continue;
    const physicalMatch = colMeta.lowerMap.get(cand.bare.toLowerCase());
    if (physicalMatch !== undefined) {
      resolvedColMap.set(cand.raw, physicalMatch);
    } else {
      await validateImplicitRowidSupported(
        adapter,
        target.safeTable,
        table,
        cand.raw,
        cand.bare,
      );
    }
  }

  let selectCols = "";
  if (selectColumns && selectColumns.length > 0) {
    selectCols =
      selectColumns
        .map((c: string) => {
          if (
            isWildcardSelectColumn(
              c,
              target.table,
              target.schema,
              colMeta.lowerMap,
            )
          ) {
            return colMeta.columnNames.length > 0
              ? colMeta.columnNames
                  .map((colName) =>
                    formatSafe64BitSelectExpr(quoteSingleIdentifier(colName)),
                  )
                  .join(", ")
              : "*";
          }
          const resolvedSel = resolvedColMap.get(c);
          return resolvedSel !== undefined
            ? formatSafe64BitSelectExpr(quoteSingleIdentifier(resolvedSel))
            : formatSafe64BitSelectExpr(
                quoteTableColumn(c, target.table, target.schema),
                '"rowid"',
              );
        })
        .join(", ") + ", ";
  }

  return { target, selectCols, resolvedColMap };
}

function normalizeJulianDiffValue(
  val: unknown,
  unit: "days" | "hours" | "minutes" | "seconds",
): unknown {
  if (typeof val !== "number" || !Number.isFinite(val)) return val;
  const roundedMs = Math.round(val * 1000) / 1000;
  const tolerance =
    unit === "seconds"
      ? 1e-4
      : unit === "minutes"
        ? 5e-6
        : unit === "hours"
          ? 1e-7
          : 1e-8;
  if (Math.abs(val - roundedMs) <= tolerance) {
    return roundedMs === 0 ? 0 : roundedMs;
  }
  return val === 0 ? 0 : val;
}

/**
 * Add time to a date column
 */
export function createDateAddTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_date_add",
    description: "Add or subtract time from a date column",
    group: "core",
    inputSchema: DateAddSchema,
    outputSchema: DateMathOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Date/Time Add"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DateAddSchema.parse(
          await preprocessDateMathParams(adapter, params),
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const { table, column, amount, unit, limit, selectColumns } = input;

      const tableError = await validateConvenienceTableExists(adapter, table);
      if (tableError) return tableError;

      let target: { safeTable: string; schema: string; table: string };
      let formattedColumn: string;
      let selectCols: string;
      let resolvedColMap: Map<string, string>;
      try {
        const ctx = await prepareDateMathContext(
          adapter,
          table,
          [column],
          selectColumns,
          input.conditions,
        );
        target = ctx.target;
        selectCols = ctx.selectCols;
        resolvedColMap = ctx.resolvedColMap;
        formattedColumn = formatDateOperand(
          column,
          target.table,
          resolvedColMap,
          target.schema,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // Map unit to SQLite modifier
      const modifier = `${amount > 0 ? "+" : ""}${amount} ${unit}`;

      const queryParams: unknown[] = [];
      let query = `SELECT ${selectCols}datetime(${formattedColumn}, 'auto', '${modifier}') as date_add_result FROM ${target.safeTable}`;

      try {
        const normalizedConditions =
          input.conditions !== undefined
            ? normalizeConvenienceConditions(
                input.conditions,
                target.table,
                resolvedColMap,
                target.schema,
              )
            : undefined;
        const { sql: whereSql, params: whereParams } = buildWhereClause(
          normalizedConditions,
          input.whereClause,
        );
        if (whereSql !== "") {
          query += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (limit !== undefined && limit !== null) {
        query += ` LIMIT ${limit}`;
      }

      try {
        const result = await adapter.executeReadQuery(query, queryParams);

        return {
          success: true,
          rows: result.rows,
          count: result.rows?.length ?? 0,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Calculate the difference between two date columns
 */
export function createDateDiffTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_date_diff",
    description: "Calculate the difference between two date/time columns",
    group: "core",
    inputSchema: DateDiffSchema,
    outputSchema: DateMathOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Date/Time Diff"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DateDiffSchema.parse(
          await preprocessDateMathParams(adapter, params),
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const { table, column1, column2, unit, limit, selectColumns } = input;

      const tableError = await validateConvenienceTableExists(adapter, table);
      if (tableError) return tableError;

      let target: { safeTable: string; schema: string; table: string };
      let quotedCol1: string;
      let quotedCol2: string;
      let selectCols: string;
      let resolvedColMap: Map<string, string>;
      try {
        const ctx = await prepareDateMathContext(
          adapter,
          table,
          [column1, column2],
          selectColumns,
          input.conditions,
        );
        target = ctx.target;
        selectCols = ctx.selectCols;
        resolvedColMap = ctx.resolvedColMap;
        quotedCol1 = formatDateOperand(
          column1,
          target.table,
          resolvedColMap,
          target.schema,
        );
        quotedCol2 = formatDateOperand(
          column2,
          target.table,
          resolvedColMap,
          target.schema,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // SQLite's julianday() returns days. We convert based on requested unit.
      let multiplier = 1;
      if (unit === "hours") multiplier = 24;
      else if (unit === "minutes") multiplier = 24 * 60;
      else if (unit === "seconds") multiplier = 24 * 60 * 60;

      const diffExpr = `(julianday(${quotedCol1}, 'auto') - julianday(${quotedCol2}, 'auto')) * ${multiplier}`;

      const queryParams: unknown[] = [];
      let query = `SELECT ${selectCols}${diffExpr} as date_diff_result FROM ${target.safeTable}`;
      try {
        const normalizedConditions =
          input.conditions !== undefined
            ? normalizeConvenienceConditions(
                input.conditions,
                target.table,
                resolvedColMap,
                target.schema,
              )
            : undefined;
        const { sql: whereSql, params: whereParams } = buildWhereClause(
          normalizedConditions,
          input.whereClause,
        );
        if (whereSql !== "") {
          query += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (limit !== undefined && limit !== null) {
        query += ` LIMIT ${limit}`;
      }

      try {
        const result = await adapter.executeReadQuery(query, queryParams);
        const normalizedRows = result.rows?.map((row) => ({
          ...row,
          date_diff_result: normalizeJulianDiffValue(
            row["date_diff_result"],
            unit,
          ),
        }));

        return {
          success: true,
          rows: normalizedRows,
          count: normalizedRows?.length ?? 0,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
