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
  tryResolveSingleOrderByColumn,
  tryResolveSinglePartitionByColumn,
} from "../../../sqlite/tools/stats/window/single-column-clause.js";
import {
  ROWID_ALIASES,
  validateColumnInTable,
  validateWindowTableExists,
} from "./table-column-validation.js";

const VALID_ORDER_MODIFIERS =
  /^(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))$/;

/**
 * Validate that column names referenced in an ORDER BY clause exist in the table.
 * Handles multi-column ordering (comma-separated) and directional keywords (ASC/DESC/NULLS FIRST/LAST).
 */
export async function validateOrderByColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  orderBy: string,
  allowSwappedSchema = true,
): Promise<string> {
  const directSingle = await tryResolveSingleOrderByColumn(orderBy, (col) =>
    validateColumnInTable(adapter, table, col, allowSwappedSchema),
  );
  if (directSingle !== null) return directSingle;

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
  if (parts.length === 1 && /^["'`[].*["'`\]]$/.test(orderBy.trim())) {
    const unquotedWhole = unquoteIdentifier(orderBy.trim()).trim();
    if (
      unquotedWhole !== "" &&
      (unquotedWhole.includes(",") ||
        /\S+\s+(?:asc|desc|nulls)\b/i.test(unquotedWhole))
    ) {
      try {
        await validateColumnInTable(adapter, table, orderBy.trim(), allowSwappedSchema);
      } catch {
        return validateOrderByColumns(adapter, table, unquotedWhole, allowSwappedSchema);
      }
    }
  }
  let validColumnCount = 0;
  const sanitizedParts: string[] = [];
  for (const part of parts) {
    const tokens =
      part
        .trim()
        .match(
          /(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|\S)+/g,
        ) ?? [];
    const firstToken = tokens[0];
    if (!firstToken) continue;
    validColumnCount++;

    // Peel trailing ORDER BY modifier tokens (ASC, DESC, NULLS, FIRST, LAST)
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

    if (tokens.length > 1) {
      for (let k = Math.max(2, modStartIdx); k <= tokens.length; k++) {
        const suffix = tokens.slice(k).map((t) => t.toUpperCase());
        if (
          suffix.length > 0 &&
          !VALID_ORDER_MODIFIERS.test(suffix.join(" "))
        ) {
          continue;
        }
        const multiWordCandidate = tokens.slice(0, k).join(" ");
        const unquotedMulti = multiWordCandidate.replace(
          /^["'`[]|["'`\]]$/g,
          "",
        );
        if (/[;()+*/|]/.test(unquotedMulti)) {
          throw new ValidationError(
            `Invalid ORDER BY expression: '${unquotedMulti}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
            "NATIVE_WINDOW_INVALID_ORDERBY",
          );
        }
        try {
          await validateColumnInTable(
            adapter,
            table,
            multiWordCandidate,
            allowSwappedSchema,
          );
          colCandidate = multiWordCandidate;
          restTokens = suffix;
          break;
        } catch {
          // Not a multi-word column in table at split k; try next candidate split
        }
      }
    }

    const colName = colCandidate.replace(/^["'`[]|["'`\]]$/g, "");
    // Reject expression-like tokens instead of skipping them (CWE-89 remediation)
    if (/[;()+*/|]/.test(colName)) {
      throw new ValidationError(
        `Invalid ORDER BY expression: '${colName}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
        "NATIVE_WINDOW_INVALID_ORDERBY",
      );
    }

    // Validate additional tokens (must form a valid SQLite ORDER BY modifier sequence)
    if (restTokens.length > 0) {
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

    const resolvedCol = await validateColumnInTable(
      adapter,
      table,
      colCandidate,
      allowSwappedSchema,
    );
    const quotedCol = quoteSingleIdentifier(resolvedCol);
    sanitizedParts.push(
      restTokens.length > 0 ? `${quotedCol} ${restTokens.join(" ")}` : quotedCol,
    );
  }

  if (validColumnCount === 0) {
    throw new ValidationError(
      "ORDER BY clause must contain at least one valid column",
      "INVALID_INPUT",
    );
  }

  return sanitizedParts.join(", ");
}

/**
 * Validate that column names referenced in a PARTITION BY clause exist in the table.
 */
export async function validatePartitionByColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  partitionBy: string,
  allowSwappedSchema = true,
): Promise<string> {
  const directSingle = await tryResolveSinglePartitionByColumn(
    partitionBy,
    (col) => validateColumnInTable(adapter, table, col, allowSwappedSchema),
  );
  if (directSingle !== null) return directSingle;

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

  if (columns.length === 1 && /^["'`[].*["'`\]]$/.test(partitionBy.trim())) {
    const unquotedWhole = unquoteIdentifier(partitionBy.trim()).trim();
    if (unquotedWhole !== "" && unquotedWhole.includes(",")) {
      try {
        await validateColumnInTable(adapter, table, partitionBy.trim(), allowSwappedSchema);
      } catch {
        return validatePartitionByColumns(adapter, table, unquotedWhole, allowSwappedSchema);
      }
    }
  }

  if (columns.length === 0) {
    throw new ValidationError(
      "PARTITION BY clause must contain at least one valid column",
      "INVALID_INPUT",
    );
  }

  const sanitizedCols: string[] = [];
  for (const col of columns) {
    const colName = col.replace(/^["'`[]|["'`\]]$/g, "");

    // Reject expression-like tokens (CWE-89 remediation parity with validateOrderByColumns)
    if (/[;()+*/|]/.test(colName)) {
      throw new ValidationError(
        `Invalid PARTITION BY expression: '${colName}' contains disallowed characters. Only column names are permitted.`,
        "NATIVE_WINDOW_INVALID_PARTITIONBY",
      );
    }

    const resolvedCol = await validateColumnInTable(
      adapter,
      table,
      col,
      allowSwappedSchema,
    );
    sanitizedCols.push(quoteSingleIdentifier(resolvedCol));
  }

  return sanitizedCols.join(", ");
}

/**
 * Helper to format column selection and omit long content columns by default
 */
export async function resolveSelectColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  selectColumns: string[] | undefined,
  rankCol?: string,
  options?: { includeProjectedColumns?: boolean; allowSwappedSchema?: boolean },
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  const allowSwapped = options?.allowSwappedSchema ?? true;
  const tableCheck = await validateWindowTableExists(
    adapter,
    table,
    allowSwapped,
  );
  const resolvedTable = tableCheck.table;
  const resolvedSchema = tableCheck.schema ?? null;

  if (selectColumns && selectColumns.length > 0) {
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
    for (const c of selectColumns) {
      const trimmed = c.trim();
      const isWildcard =
        trimmed === "*" ||
        (!/["'`\]]\s*$/.test(trimmed) &&
          extractBareColumnName(
            trimmed,
            resolvedTable,
            resolvedSchema ?? undefined,
          ) === "*");
      if (isWildcard) {
        if (!hasWildcard) {
          hasWildcard = true;
          sanitizedCols.push("*");
        }
        continue;
      }
      const resolvedCol = await validateColumnInTable(
        adapter,
        table,
        trimmed,
        allowSwapped,
      );
      const lowerCol = resolvedCol.toLowerCase();
      if (seenCols.has(lowerCol)) continue;
      addProjectedCol(resolvedCol);
      if (ROWID_ALIASES.has(lowerCol)) {
        sanitizedCols.push(
          `${quoteSingleIdentifier(resolvedCol)} AS ${quoteSingleIdentifier(resolvedCol)}`,
        );
      } else {
        sanitizedCols.push(quoteSingleIdentifier(resolvedCol));
      }
    }
    if (options?.includeProjectedColumns && hasWildcard) {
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
    return {
      columnList: sanitizedCols.join(", "),
      ...(options?.includeProjectedColumns && projectedCols.length > 0
        ? { projectedColumns: projectedCols }
        : {}),
    };
  }

  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
      [resolvedTable, resolvedSchema],
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT * FROM pragma_table_xinfo(?) WHERE hidden != 1`,
        [resolvedTable],
      );
    } catch {
      // Ignore
    }
  }

  const TEXT_TYPES = new Set([
    "text",
    "blob",
    "clob",
    "varchar",
    "nvarchar",
    "char",
    "json",
    "jsonb",
  ]);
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

  const excluded: string[] = [];
  const included: string[] = [];

  const unquotedRankCol = rankCol ? unquoteIdentifier(rankCol).toLowerCase() : undefined;
  const normalizedRankCol = rankCol
    ? unquoteIdentifier(quoteTableColumn(rankCol, resolvedTable)).toLowerCase()
    : undefined;

  for (const c of tableInfo?.rows ?? []) {
    const colName = rowString(c, "name");
    const colType = rowString(c, "type").toLowerCase();
    const nameLower = colName.toLowerCase();

    const isText = [...TEXT_TYPES].some(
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
      ...(options?.includeProjectedColumns && included.length > 0
        ? { projectedColumns: included }
        : {}),
    };
  }

  return {
    columnList: "*",
    ...(options?.includeProjectedColumns && included.length > 0
      ? { projectedColumns: included }
      : {}),
  };
}
