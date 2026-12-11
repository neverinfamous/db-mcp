import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { quoteTableColumn } from "../../../sqlite/tools/core/convenience.js";
import { extractBareColumnName } from "../../../sqlite/tools/stats/helpers.js";
import {
  resolveWindowTableMetadata,
  ROWID_ALIASES,
  validateColumnInTable,
  validateWindowTableExists,
  type WindowTableMetadata,
} from "./table-column-validation.js";

const TEXT_TYPES: readonly string[] = [
  "text",
  "blob",
  "clob",
  "varchar",
  "nvarchar",
  "char",
  "json",
  "jsonb",
];

const LONG_CONTENT_PATTERNS = [
  "description",
  "body",
  "bio",
  "content",
  "notes",
  "summary",
  "comment",
  "details",
  "html",
  "markdown",
  "text",
  "message",
  "payload",
  "raw",
  "data",
  "log",
  "blob",
  "doc",
  "json",
  "jsonb",
  "metadata",
  "embedding",
  "vector",
];

async function collectWildcardProjectedColumns(
  adapter: NativeSqliteAdapter,
  resolvedTable: string,
  resolvedSchema: string | null,
  addProjectedCol: (colName: string) => void,
): Promise<void> {
  let wcInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    wcInfo = await adapter.executeReadQuery(
      `SELECT name FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
      [resolvedTable, resolvedSchema],
    );
  } catch {
    // Ignore
  }
  if (!wcInfo?.rows || wcInfo.rows.length === 0) {
    try {
      wcInfo = await adapter.executeReadQuery(
        `SELECT name FROM pragma_table_xinfo(?) WHERE hidden != 1`,
        [resolvedTable],
      );
    } catch {
      // Ignore
    }
  }
  for (const r of wcInfo?.rows ?? []) {
    const name = rowString(r, "name");
    if (name !== "") addProjectedCol(name);
  }
}

async function resolveExplicitTableMeta(
  adapter: NativeSqliteAdapter,
  table: string,
  selectColumns: readonly string[],
  allowSwapped: boolean,
  resolvedMeta?: WindowTableMetadata,
): Promise<WindowTableMetadata> {
  if (resolvedMeta !== undefined) {
    return resolvedMeta;
  }
  if (selectColumns.some((c) => c.trim() !== "*")) {
    return resolveWindowTableMetadata(adapter, table, allowSwapped);
  }
  const tableCheck = await validateWindowTableExists(
    adapter,
    table,
    allowSwapped,
  );
  return {
    table: tableCheck.table,
    schema: tableCheck.schema ?? null,
    columnsByLower: null,
  };
}

async function resolveExplicitSelectColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  selectColumns: string[],
  allowSwapped: boolean,
  includeProjectedColumns: boolean | undefined,
  resolvedMeta?: WindowTableMetadata,
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  const tableMeta = await resolveExplicitTableMeta(
    adapter,
    table,
    selectColumns,
    allowSwapped,
    resolvedMeta,
  );
  const resolvedTable = tableMeta.table;
  const resolvedSchema = tableMeta.schema;
  const sanitizedCols: string[] = [];
  const projectedCols: string[] = [];
  const seenCols = new Set<string>();
  const addProjectedCol = (colName: string): void => {
    const lower = colName.toLowerCase();
    if (!seenCols.has(lower)) {
      seenCols.add(lower);
      projectedCols.push(colName);
    }
  };
  let hasWildcard = false;

  await selectColumns.reduce<Promise<void>>(
    (prev, c) =>
      prev.then(async () => {
        const trimmed = c.trim();
        const isWildcard =
          trimmed === "*" ||
          (!/["'`\]]\s*$/.test(trimmed) &&
            extractBareColumnName(trimmed, resolvedTable, resolvedSchema ?? undefined) === "*");
        if (isWildcard) {
          if (!hasWildcard) {
            hasWildcard = true;
            sanitizedCols.push("*");
          }
          return;
        }
        const resolvedCol = await validateColumnInTable(adapter, table, trimmed, allowSwapped, tableMeta);
        const lowerCol = resolvedCol.toLowerCase();
        if (seenCols.has(lowerCol)) return;
        addProjectedCol(resolvedCol);
        sanitizedCols.push(
          ROWID_ALIASES.has(lowerCol)
            ? `${quoteSingleIdentifier(resolvedCol)} AS ${quoteSingleIdentifier(resolvedCol)}`
            : quoteSingleIdentifier(resolvedCol),
        );
      }),
    Promise.resolve(),
  );

  if (includeProjectedColumns && hasWildcard) {
    if (tableMeta.columns !== undefined) {
      for (const col of tableMeta.columns) {
        if (col.hidden !== 1) addProjectedCol(col.name);
      }
    } else {
      await collectWildcardProjectedColumns(adapter, resolvedTable, resolvedSchema, addProjectedCol);
    }
  }
  return {
    columnList: sanitizedCols.join(", "),
    ...(includeProjectedColumns && projectedCols.length > 0
      ? { projectedColumns: projectedCols }
      : {}),
  };
}

async function fetchVisibleTableColumns(
  adapter: NativeSqliteAdapter,
  resolvedTable: string,
  resolvedSchema: string | null,
): Promise<Record<string, unknown>[]> {
  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT name, type FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
      [resolvedTable, resolvedSchema],
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT name, type FROM pragma_table_xinfo(?) WHERE hidden != 1`,
        [resolvedTable],
      );
    } catch {
      // Ignore
    }
  }
  return tableInfo?.rows ?? [];
}

function partitionVisibleColumns(
  columnRows: readonly { name: string; type: string }[],
  resolvedTable: string,
  rankCol: string | undefined,
): { included: string[]; excluded: string[] } {
  const excluded: string[] = [];
  const included: string[] = [];
  const unquotedRankCol = rankCol ? unquoteIdentifier(rankCol).toLowerCase() : undefined;
  const normalizedRankCol = rankCol
    ? unquoteIdentifier(quoteTableColumn(rankCol, resolvedTable)).toLowerCase()
    : undefined;

  for (const c of columnRows) {
    const colName = c.name;
    const colType = c.type.toLowerCase();
    const nameLower = colName.toLowerCase();
    const isText = TEXT_TYPES.some(
      (t) => colType === t || colType.startsWith(t),
    );
    const isRankCol =
      (unquotedRankCol !== undefined && nameLower === unquotedRankCol) ||
      (normalizedRankCol !== undefined && nameLower === normalizedRankCol);
    const isLongContent =
      LONG_CONTENT_PATTERNS.some(
        (p) =>
          nameLower === p ||
          nameLower.endsWith(`_${p}`) ||
          nameLower.startsWith(`${p}_`),
      ) ||
      colType === "blob" ||
      colType === "clob";

    if (isText && !isRankCol && isLongContent) {
      excluded.push(colName);
    } else {
      included.push(colName);
    }
  }
  return { included, excluded };
}

async function resolveDefaultFilteredColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  resolvedTable: string,
  resolvedSchema: string | null,
  rankCol: string | undefined,
  includeProjectedColumns: boolean | undefined,
  resolvedMeta?: WindowTableMetadata,
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  const columnRows: readonly { name: string; type: string }[] =
    resolvedMeta?.columns !== undefined
      ? resolvedMeta.columns.filter((c) => c.hidden !== 1)
      : (
          await fetchVisibleTableColumns(
            adapter,
            resolvedTable,
            resolvedSchema,
          )
        ).map((c) => ({
          name: rowString(c, "name"),
          type: rowString(c, "type"),
        }));
  const { included, excluded } = partitionVisibleColumns(
    columnRows,
    resolvedTable,
    rankCol,
  );

  if (included.length > 10) {
    throw new ValidationError(
      `Table '${table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
      "INVALID_INPUT",
    );
  }
  if (excluded.length > 0) {
    if (included.length === 0) {
      throw new ValidationError(
        `All columns in table '${table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
        "INVALID_INPUT",
      );
    }
    return {
      columnList: included.map((c) => quoteSingleIdentifier(c)).join(", "),
      hint: `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`,
      ...(includeProjectedColumns && included.length > 0
        ? { projectedColumns: included }
        : {}),
    };
  }
  return {
    columnList: "*",
    ...(includeProjectedColumns && included.length > 0
      ? { projectedColumns: included }
      : {}),
  };
}

/** Helper to format column selection and omit long content columns by default. */
export async function resolveSelectColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  selectColumns: string[] | undefined,
  rankCol?: string,
  options?: {
    includeProjectedColumns?: boolean;
    allowSwappedSchema?: boolean;
    resolvedMeta?: WindowTableMetadata;
  },
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  const allowSwapped = options?.allowSwappedSchema ?? false;
  if (selectColumns && selectColumns.length > 0) {
    return resolveExplicitSelectColumns(
      adapter,
      table,
      selectColumns,
      allowSwapped,
      options?.includeProjectedColumns,
      options?.resolvedMeta,
    );
  }
  const tableCheck = options?.resolvedMeta
    ? {
        table: options.resolvedMeta.table,
        ...(options.resolvedMeta.schema !== null
          ? { schema: options.resolvedMeta.schema }
          : {}),
      }
    : await validateWindowTableExists(adapter, table, allowSwapped);
  const resolvedTable = tableCheck.table;
  const resolvedSchema = tableCheck.schema ?? null;
  return resolveDefaultFilteredColumns(
    adapter,
    table,
    resolvedTable,
    resolvedSchema,
    rankCol,
    options?.includeProjectedColumns,
    options?.resolvedMeta,
  );
}
