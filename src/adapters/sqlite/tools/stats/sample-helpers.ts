import { extractBareColumnName, validateColumnsExist } from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import type { StatsSampleInput } from "../../schemas/stats.js";

export type { StatsSampleInput };
export {
  resolveSampleInputAndTarget,
  splitSampleTargetWithOuterUnwrap,
} from "./sample-target.js";

export const SAMPLE_TEXT_TYPES = new Set([
  "text", "blob", "clob", "varchar", "nvarchar", "char", "json", "jsonb",
]);

export const SAMPLE_LONG_CONTENT_PATTERNS = [
  "description", "body", "bio", "content", "notes", "summary", "comment",
  "details", "html", "markdown", "text", "message", "payload", "raw", "data",
  "log", "blob", "doc", "json", "jsonb", "metadata", "embedding", "vector",
];

export function isWildcardColumn(
  col: string,
  tableCheck: { schema: string; table: string },
): boolean {
  return (
    col === "*" ||
    (!/["'`\]]\s*$/.test(col) &&
      extractBareColumnName(col, tableCheck.table, tableCheck.schema) === "*")
  );
}

export async function fetchTableColumns(
  adapter: SqliteAdapter,
  rawTable: string,
  tableCheck: { schema: string; table: string },
): Promise<{ name: string; type?: string }[]> {
  const pragmaQuery = tableCheck.schema
    ? "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)"
    : "SELECT name, type, hidden FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = tableCheck.schema
    ? [tableCheck.table, tableCheck.schema]
    : [tableCheck.table];
  let cols: { name: string; type?: string }[];
  try {
    const pragmaRes = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    cols = (pragmaRes.rows ?? [])
      .filter((r) => Number(r["hidden"] ?? 0) !== 1)
      .map((r) => ({
        name:
          typeof r["name"] === "string"
            ? r["name"]
            : typeof r["name"] === "number"
              ? String(r["name"])
              : "",
        type: typeof r["type"] === "string" ? r["type"] : "",
      }))
      .filter((c) => c.name !== "");
  } catch {
    cols = [];
  }
  if (cols.length === 0) {
    try {
      const tableInfo = await adapter.describeTable(rawTable);
      cols = tableInfo.columns ?? [];
    } catch {
      cols = [];
    }
  }
  return cols;
}

function classifySampleColumns(
  cols: { name: string; type?: string }[],
  resolvedStrataCol: string | undefined,
): { included: string[]; excluded: string[] } {
  const excluded: string[] = [];
  const included: string[] = [];

  for (const c of cols) {
    const typeLower = (c.type ?? "").toLowerCase();
    const nameLower = c.name.toLowerCase();
    const isStrataCol = nameLower === resolvedStrataCol?.toLowerCase();
    const isBlob =
      typeLower === "blob" ||
      typeLower === "clob" ||
      typeLower.includes("blob");
    const isText = [...SAMPLE_TEXT_TYPES].some(
      (t) => typeLower === t || typeLower.startsWith(t),
    );
    const isLongContent = SAMPLE_LONG_CONTENT_PATTERNS.some(
      (p) =>
        nameLower === p ||
        nameLower.endsWith(`_${p}`) ||
        nameLower.startsWith(`${p}_`),
    );

    if (!isStrataCol && (isBlob || (isText && isLongContent))) {
      excluded.push(c.name);
    } else {
      included.push(c.name);
    }
  }
  return { included, excluded };
}

export function filterLongContentColumns(
  cols: { name: string; type?: string }[],
  table: string,
  resolvedStrataCol: string | undefined,
): {
  columnList: string;
  projectedCols: string[];
  hasWildcard: boolean;
  hint: string | undefined;
} {
  const { included, excluded } = classifySampleColumns(cols, resolvedStrataCol);

  if (included.length > 10) {
    throw new ValidationError(
      `Table '${table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
      "VALIDATION_ERROR",
    );
  }

  if (excluded.length > 0) {
    if (
      included.length === 0 &&
      resolvedStrataCol !== undefined &&
      ["rowid", "_rowid_", "oid"].includes(resolvedStrataCol.toLowerCase())
    ) {
      included.push(resolvedStrataCol.toLowerCase());
    }
    if (included.length === 0) {
      throw new ValidationError(
        `All columns in table '${table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
        "VALIDATION_ERROR",
      );
    }
    const columnList = included
      .map((col) => {
        const quotedCol = quoteSingleIdentifier(col);
        return `${quotedCol} AS ${quotedCol}`;
      })
      .join(", ");
    const hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
    return { columnList, projectedCols: included, hasWildcard: false, hint };
  }
  if (included.length > 0) {
    const columnList = included
      .map((col) => {
        const quotedCol = quoteSingleIdentifier(col);
        return `${quotedCol} AS ${quotedCol}`;
      })
      .join(", ");
    return {
      columnList,
      projectedCols: included,
      hasWildcard: false,
      hint: undefined,
    };
  }
  return {
    columnList: "*",
    projectedCols: [],
    hasWildcard: true,
    hint: undefined,
  };
}

export interface SampleProjection {
  columnList: string;
  projectedCols: string[];
  hasWildcard: boolean;
  hint: string | undefined;
  outputTableName: string;
}

function appendWildcardColumns(
  cachedWildcardCols: { name: string; type?: string }[] | undefined,
  seenCols: Set<string>,
  projectedCols: string[],
  innerParts: string[],
): boolean {
  if (cachedWildcardCols === undefined || cachedWildcardCols.length === 0) {
    return false;
  }
  for (const wc of cachedWildcardCols) {
    const lowerWc = wc.name.toLowerCase();
    if (seenCols.has(lowerWc)) continue;
    seenCols.add(lowerWc);
    projectedCols.push(wc.name);
    const quotedWc = quoteSingleIdentifier(wc.name);
    innerParts.push(`${quotedWc} AS ${quotedWc}`);
  }
  return true;
}

function buildExplicitSampleProjection(
  trimmedCols: string[],
  resolvedSelectCols: string[],
  tableCheck: { schema: string; table: string },
  cachedWildcardCols: { name: string; type?: string }[] | undefined,
): { columnList: string; projectedCols: string[]; hasWildcard: boolean } {
  const projectedCols: string[] = [];
  let hasWildcard = false;
  let resolvedIdx = 0;
  const seenCols = new Set<string>();
  const innerParts: string[] = [];

  for (const trimmed of trimmedCols) {
    if (isWildcardColumn(trimmed, tableCheck)) {
      const expanded = appendWildcardColumns(
        cachedWildcardCols,
        seenCols,
        projectedCols,
        innerParts,
      );
      if (!expanded && !hasWildcard) {
        hasWildcard = true;
        innerParts.push("*");
      }
      continue;
    }
    const resolvedCol =
      resolvedSelectCols[resolvedIdx++] ??
      extractBareColumnName(trimmed, tableCheck.table, tableCheck.schema);
    const lowerCol = resolvedCol.toLowerCase();
    if (seenCols.has(lowerCol)) continue;
    seenCols.add(lowerCol);
    projectedCols.push(resolvedCol);
    const quotedCol = quoteSingleIdentifier(resolvedCol);
    innerParts.push(`${quotedCol} AS ${quotedCol}`);
  }
  return { columnList: innerParts.join(", "), projectedCols, hasWildcard };
}

export async function resolveSampleProjection(
  adapter: SqliteAdapter,
  input: StatsSampleInput,
  tableCheck: { schema: string; table: string },
  initialOutputTableName: string,
  resolvedStrataCol: string | undefined,
  isCodeMode: boolean,
): Promise<SampleProjection> {
  let outputTableName = initialOutputTableName;
  let resolvedSelectCols: string[] = [];

  if (input.selectColumns && input.selectColumns.length > 0) {
    const trimmedCols = input.selectColumns.map((c) => c.trim());
    const colsToValidate = trimmedCols.filter(
      (c) => !isWildcardColumn(c, tableCheck),
    );
    if (colsToValidate.length > 0) {
      try {
        resolvedSelectCols = await validateColumnsExist(
          adapter,
          input.table,
          colsToValidate,
          isCodeMode,
        );
      } catch (selectErr: unknown) {
        const isSwappedSchemaOnly =
          isCodeMode &&
          colsToValidate.length === 1 &&
          tableCheck.schema !== "" &&
          unquoteIdentifier(colsToValidate[0] ?? "").toLowerCase() ===
            tableCheck.schema.toLowerCase();
        if (!isSwappedSchemaOnly) throw selectErr;
        input.table = `${tableCheck.schema}.${tableCheck.table}`;
        outputTableName = input.table;
        Reflect.deleteProperty(input, "selectColumns");
      }
    }
  }

  if (input.selectColumns && input.selectColumns.length > 0) {
    const trimmedCols = input.selectColumns.map((c) => c.trim());
    const needsWildcardLookup = trimmedCols.some((c) =>
      isWildcardColumn(c, tableCheck),
    );
    const cachedWildcardCols = needsWildcardLookup
      ? await fetchTableColumns(adapter, input.table, tableCheck)
      : undefined;
    const explicit = buildExplicitSampleProjection(
      trimmedCols,
      resolvedSelectCols,
      tableCheck,
      cachedWildcardCols,
    );
    return { ...explicit, hint: undefined, outputTableName };
  }

  const cols = await fetchTableColumns(adapter, input.table, tableCheck);
  const filtered = filterLongContentColumns(
    cols,
    outputTableName,
    resolvedStrataCol,
  );
  return { ...filtered, outputTableName };
}
