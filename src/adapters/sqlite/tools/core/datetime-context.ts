import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { validateColumnsExist } from "../column-validation.js";
import { resolveConvenienceTableTarget } from "./convenience-schemas.js";
import { quoteTableColumn } from "./convenience-columns.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isDateLiteral } from "./datetime-preprocess.js";

export interface TableColumnMetadata {
  columnNames: string[];
  lowerMap: Map<string, string>;
}

export async function fetchTableColumnMetadata(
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

export function resolveDottedRowidLiteralsFromMeta(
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

export function isWildcardSelectColumn(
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

export function formatSafe64BitSelectExpr(
  quotedCol: string,
  aliasCol = quotedCol,
): string {
  return `CASE WHEN typeof(${quotedCol}) = 'integer' AND (${quotedCol} > 9007199254740991 OR ${quotedCol} < -9007199254740991) THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END AS ${aliasCol}`;
}

export async function validateImplicitRowidSupported(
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

export async function prepareDateMathContext(
  adapter: SqliteAdapter,
  table: string,
  operandCols: string[],
  selectColumns: string[] | undefined,
  conditions:
    | { column: string; isExpression?: boolean | undefined }[]
    | undefined,
  allowSwappedSchema = true,
): Promise<{
  target: { safeTable: string; schema: string; table: string };
  selectCols: string;
  resolvedColMap: Map<string, string>;
}> {
  const target = await resolveConvenienceTableTarget(
    adapter,
    table,
    allowSwappedSchema,
  );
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
      allowSwappedSchema,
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

export function normalizeJulianDiffValue(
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
