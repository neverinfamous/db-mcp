import { validateColumnExists } from "../helpers.js";
import { quoteTableColumn } from "../../core/convenience.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import {
  pickSafeWindowAlias,
  tryResolveSingleOrderByColumn,
  tryResolveSinglePartitionByColumn,
} from "./single-column-clause.js";

export { pickSafeWindowAlias };
export { getWindowColumnList } from "./column-list-helpers.js";

export const VALID_ORDER_MODIFIERS =
  /^(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))$/;
export const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

const RETRY_QUOTED_SINGLE = Symbol("RETRY_QUOTED_SINGLE");

function formatUnvalidatedColumn(
  col: string,
  colName: string,
  resolvedTableName?: string,
): string {
  if (resolvedTableName !== undefined) {
    return quoteTableColumn(col, resolvedTableName);
  }
  if (/^["'`[].*["'`\]]$/.test(col)) {
    return quoteSingleIdentifier(unquoteIdentifier(col));
  }
  if (colName.includes(".")) {
    return colName
      .split(".")
      .map((s) => quoteIdentifier(s.replace(/^["'`[]|["'`\]]$/g, "")))
      .join(".");
  }
  return quoteIdentifier(colName);
}

async function resolvePartitionColumnItem(
  col: string,
  totalCols: number,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = false,
): Promise<string | typeof RETRY_QUOTED_SINGLE> {
  const colName = col.replace(/^["'`[]|["'`\]]$/g, "");
  if (/[;()+*/|]/.test(colName)) {
    throw new ValidationError(
      `Invalid PARTITION BY expression: '${colName}' contains disallowed characters. Only column names are permitted.`,
      "NATIVE_WINDOW_INVALID_PARTITIONBY",
    );
  }
  if (adapter !== undefined && table !== undefined) {
    try {
      const resolvedCol = await validateColumnExists(
        adapter,
        table,
        col,
        allowSwappedSchema,
      );
      return quoteSingleIdentifier(resolvedCol);
    } catch (err: unknown) {
      if (totalCols === 1 && /^["'`[].*["'`\]]$/.test(col)) {
        const inner = unquoteIdentifier(col).trim();
        if (inner !== "" && inner !== col) {
          return RETRY_QUOTED_SINGLE;
        }
      }
      throw err;
    }
  }
  return formatUnvalidatedColumn(col, colName, resolvedTableName);
}

async function stepPartitionColumns(
  columns: readonly string[],
  index: number,
  out: string[],
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = false,
): Promise<string> {
  const col = columns[index];
  if (col === undefined) return out.join(", ");
  const item = await resolvePartitionColumnItem(
    col,
    columns.length,
    resolvedTableName,
    adapter,
    table,
    allowSwappedSchema,
  );
  if (item === RETRY_QUOTED_SINGLE) {
    return sanitizePartitionBy(
      unquoteIdentifier(col).trim(),
      resolvedTableName,
      adapter,
      table,
      allowSwappedSchema,
    );
  }
  out.push(item);
  return stepPartitionColumns(
    columns,
    index + 1,
    out,
    resolvedTableName,
    adapter,
    table,
    allowSwappedSchema,
  );
}

export async function sanitizePartitionBy(
  partitionBy: string,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = false,
): Promise<string> {
  if (adapter !== undefined && table !== undefined) {
    const directSingle = await tryResolveSinglePartitionByColumn(
      partitionBy,
      (col) => validateColumnExists(adapter, table, col, allowSwappedSchema),
    );
    if (directSingle !== null) return directSingle;
  }
  const masked = partitionBy.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    "col",
  );
  if (
    masked.trim().startsWith(",") ||
    masked.trim().endsWith(",") ||
    /,\s*,/.test(masked)
  ) {
    throw new ValidationError(
      `Invalid PARTITION BY expression: '${partitionBy}' contains empty column segments.`,
      "NATIVE_WINDOW_INVALID_PARTITIONBY",
    );
  }

  const columns = (
    partitionBy.match(
      /(?:[^,`"'[]|"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\])+/g,
    ) ?? []
  )
    .map((c) => c.trim())
    .filter(Boolean);

  if (columns.length === 0) {
    throw new ValidationError(
      "PARTITION BY clause must contain at least one valid column",
      "INVALID_INPUT",
    );
  }

  return stepPartitionColumns(
    columns,
    0,
    [],
    resolvedTableName,
    adapter,
    table,
    allowSwappedSchema,
  );
}

async function stepMultiWordOrderCandidate(
  adapter: SqliteAdapter,
  table: string,
  tokens: readonly string[],
  k: number,
  allowSwappedSchema: boolean,
): Promise<{ colCandidate: string; restTokens: string[] } | null> {
  if (k > tokens.length) return null;
  const suffix = tokens.slice(k).map((t) => t.toUpperCase());
  if (suffix.length > 0 && !VALID_ORDER_MODIFIERS.test(suffix.join(" "))) {
    return stepMultiWordOrderCandidate(
      adapter,
      table,
      tokens,
      k + 1,
      allowSwappedSchema,
    );
  }
  const multiWordCandidate = tokens.slice(0, k).join(" ");
  const unquotedMulti = multiWordCandidate.replace(/^["'`[]|["'`\]]$/g, "");
  if (/[;()+*/|]/.test(unquotedMulti)) {
    throw new ValidationError(
      `Invalid ORDER BY expression: '${unquotedMulti}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
      "NATIVE_WINDOW_INVALID_ORDERBY",
    );
  }
  try {
    await validateColumnExists(
      adapter,
      table,
      multiWordCandidate,
      allowSwappedSchema,
    );
    return { colCandidate: multiWordCandidate, restTokens: suffix };
  } catch {
    return stepMultiWordOrderCandidate(
      adapter,
      table,
      tokens,
      k + 1,
      allowSwappedSchema,
    );
  }
}

function validateOrderModifiers(restTokens: readonly string[]): void {
  if (restTokens.length === 0) return;
  for (const token of restTokens) {
    if (!["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(token)) {
      throw new ValidationError(
        `Invalid ORDER BY expression: unrecognized token '${token}'. Only ASC, DESC, NULLS FIRST, and NULLS LAST are permitted after the column name.`,
        "NATIVE_WINDOW_INVALID_ORDERBY",
      );
    }
  }
  if (!VALID_ORDER_MODIFIERS.test(restTokens.join(" "))) {
    throw new ValidationError(
      `Invalid ORDER BY modifier sequence '${restTokens.join(" ")}'. Expected optional ASC/DESC followed by optional NULLS FIRST/LAST.`,
      "NATIVE_WINDOW_INVALID_ORDERBY",
    );
  }
}

async function resolveSanitizedOrderByColumnName(
  colCandidate: string,
  colName: string,
  restTokens: readonly string[],
  totalParts: number,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = false,
): Promise<string | typeof RETRY_QUOTED_SINGLE> {
  if (adapter === undefined || table === undefined) {
    return formatUnvalidatedColumn(colCandidate, colName, resolvedTableName);
  }
  try {
    const resolvedCol = await validateColumnExists(
      adapter,
      table,
      colCandidate,
      allowSwappedSchema,
    );
    return quoteSingleIdentifier(resolvedCol);
  } catch (err: unknown) {
    if (
      totalParts === 1 &&
      restTokens.length === 0 &&
      /^["'`[].*["'`\]]$/.test(colCandidate)
    ) {
      const inner = unquoteIdentifier(colCandidate).trim();
      if (inner !== "" && inner !== colCandidate) {
        return RETRY_QUOTED_SINGLE;
      }
    }
    throw err;
  }
}

async function resolveOrderByPart(
  part: string,
  totalParts: number,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = false,
): Promise<string | typeof RETRY_QUOTED_SINGLE | null> {
  const tokens =
    part
      .trim()
      .match(
        /(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|\S)+/g,
      ) ?? [];
  const firstToken = tokens[0];
  if (!firstToken) return null;

  let modStartIdx = tokens.length;
  while (modStartIdx > 1) {
    const candidateMod = tokens[modStartIdx - 1]?.toUpperCase() ?? "";
    if (["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(candidateMod)) {
      modStartIdx--;
    } else {
      break;
    }
  }

  let colCandidate = firstToken;
  let restTokens = tokens.slice(1).map((t) => t.toUpperCase());
  if (tokens.length > 1 && adapter !== undefined && table !== undefined) {
    const multi = await stepMultiWordOrderCandidate(
      adapter,
      table,
      tokens,
      Math.max(2, modStartIdx),
      allowSwappedSchema,
    );
    if (multi !== null) {
      colCandidate = multi.colCandidate;
      restTokens = multi.restTokens;
    }
  }

  const colName = colCandidate.replace(/^["'`[]|["'`\]]$/g, "");
  if (/[;()+*/|]/.test(colName)) {
    throw new ValidationError(
      `Invalid ORDER BY expression: '${colName}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
      "NATIVE_WINDOW_INVALID_ORDERBY",
    );
  }
  validateOrderModifiers(restTokens);

  const sanitizedColName = await resolveSanitizedOrderByColumnName(
    colCandidate,
    colName,
    restTokens,
    totalParts,
    resolvedTableName,
    adapter,
    table,
    allowSwappedSchema,
  );
  if (sanitizedColName === RETRY_QUOTED_SINGLE) {
    return RETRY_QUOTED_SINGLE;
  }

  return restTokens.length > 0
    ? `${sanitizedColName} ${restTokens.join(" ")}`
    : sanitizedColName;
}

async function stepOrderByParts(
  parts: readonly string[],
  index: number,
  out: string[],
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = false,
): Promise<string> {
  const part = parts[index];
  if (part === undefined) return out.join(", ");
  const item = await resolveOrderByPart(
    part,
    parts.length,
    resolvedTableName,
    adapter,
    table,
    allowSwappedSchema,
  );
  if (item === RETRY_QUOTED_SINGLE) {
    const inner = unquoteIdentifier(part.trim()).trim();
    return sanitizeOrderByExpr(
      inner,
      resolvedTableName,
      adapter,
      table,
      allowSwappedSchema,
    );
  }
  if (item !== null) out.push(item);
  return stepOrderByParts(
    parts,
    index + 1,
    out,
    resolvedTableName,
    adapter,
    table,
    allowSwappedSchema,
  );
}

export async function sanitizeOrderByExpr(
  orderBy: string,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = false,
): Promise<string> {
  if (adapter !== undefined && table !== undefined) {
    const directSingle = await tryResolveSingleOrderByColumn(orderBy, (col) =>
      validateColumnExists(adapter, table, col, allowSwappedSchema),
    );
    if (directSingle !== null) return directSingle;
  }
  const masked = orderBy.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    "col",
  );
  if (
    masked.trim().startsWith(",") ||
    masked.trim().endsWith(",") ||
    /,\s*,/.test(masked)
  ) {
    throw new ValidationError(
      `Invalid ORDER BY expression: '${orderBy}' contains empty column segments.`,
      "NATIVE_WINDOW_INVALID_ORDERBY",
    );
  }

  const parts =
    orderBy.match(
      /(?:[^,`"'[]|"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\])+/g,
    ) ?? [];
  return stepOrderByParts(
    parts,
    0,
    [],
    resolvedTableName,
    adapter,
    table,
    allowSwappedSchema,
  );
}
