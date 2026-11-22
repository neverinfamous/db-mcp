import {
  validateColumnExists,
  extractBareColumnName,
} from "../helpers.js";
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

export const VALID_ORDER_MODIFIERS =
  /^(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))$/;
export const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

export async function sanitizePartitionBy(
  partitionBy: string,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = true,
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

  const sanitized: string[] = [];
  for (const col of columns) {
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
        sanitized.push(quoteSingleIdentifier(resolvedCol));
        continue;
      } catch (err: unknown) {
        if (columns.length === 1 && /^["'`[].*["'`\]]$/.test(col)) {
          const inner = unquoteIdentifier(col).trim();
          if (inner !== "" && inner !== col) {
            return sanitizePartitionBy(
              inner,
              resolvedTableName,
              adapter,
              table,
              allowSwappedSchema,
            );
          }
        }
        throw err;
      }
    }
    if (resolvedTableName !== undefined) {
      sanitized.push(quoteTableColumn(col, resolvedTableName));
      continue;
    }
    const isQuoted = /^["'`[].*["'`\]]$/.test(col);
    if (isQuoted) {
      sanitized.push(quoteSingleIdentifier(unquoteIdentifier(col)));
    } else {
      if (colName.includes(".")) {
        const segments = colName.split(".");
        sanitized.push(
          segments
            .map((s) => quoteIdentifier(s.replace(/^["'`[]|["'`\]]$/g, "")))
            .join("."),
        );
      } else {
        sanitized.push(quoteIdentifier(colName));
      }
    }
  }
  return sanitized.join(", ");
}

export async function sanitizeOrderByExpr(
  orderBy: string,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
  allowSwappedSchema = true,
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
  const sanitized: string[] = [];
  for (const part of parts) {
    const tokens =
      part
        .trim()
        .match(
          /(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|\S)+/g,
        ) ?? [];
    const firstToken = tokens[0];
    if (!firstToken) continue;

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
          await validateColumnExists(
            adapter,
            table,
            multiWordCandidate,
            allowSwappedSchema,
          );
          colCandidate = multiWordCandidate;
          restTokens = suffix;
          break;
        } catch {
          // Fall back to next split or single-token column + modifier validation
        }
      }
    }

    const colName = colCandidate.replace(/^["'`[]|["'`\]]$/g, "");
    if (/[;()+*/|]/.test(colName)) {
      throw new ValidationError(
        `Invalid ORDER BY expression: '${colName}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
        "NATIVE_WINDOW_INVALID_ORDERBY",
      );
    }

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

    let sanitizedColName: string;
    if (adapter !== undefined && table !== undefined) {
      try {
        const resolvedCol = await validateColumnExists(
          adapter,
          table,
          colCandidate,
          allowSwappedSchema,
        );
        sanitizedColName = quoteSingleIdentifier(resolvedCol);
      } catch (err: unknown) {
        if (
          parts.length === 1 &&
          restTokens.length === 0 &&
          /^["'`[].*["'`\]]$/.test(colCandidate)
        ) {
          const inner = unquoteIdentifier(colCandidate).trim();
          if (inner !== "" && inner !== colCandidate) {
            return sanitizeOrderByExpr(
              inner,
              resolvedTableName,
              adapter,
              table,
              allowSwappedSchema,
            );
          }
        }
        throw err;
      }
    } else if (resolvedTableName !== undefined) {
      sanitizedColName = quoteTableColumn(colCandidate, resolvedTableName);
    } else if (/^["'`[].*["'`\]]$/.test(colCandidate)) {
      sanitizedColName = quoteSingleIdentifier(unquoteIdentifier(colCandidate));
    } else {
      if (colName.includes(".")) {
        const segments = colName.split(".");
        sanitizedColName = segments
          .map((s) => quoteIdentifier(s.replace(/^["'`[]|["'`\]]$/g, "")))
          .join(".");
      } else {
        sanitizedColName = quoteIdentifier(colName);
      }
    }

    if (restTokens.length > 0) {
      sanitized.push(`${sanitizedColName} ${restTokens.join(" ")}`);
    } else {
      sanitized.push(sanitizedColName);
    }
  }
  return sanitized.join(", ");
}

export async function getWindowColumnList(
  adapter: SqliteAdapter,
  table: string,
  selectColumns?: string[],
  resolvedTableName?: string,
  rankCol?: string,
  resolvedSchema?: string,
  allowSwappedSchema = true,
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  let columnList: string;
  let hint: string | undefined;
  let projectedColumns: string[] | undefined;

  const describeTarget =
    resolvedTableName !== undefined
      ? resolvedSchema
        ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(resolvedTableName)}`
        : quoteSingleIdentifier(resolvedTableName)
      : table;

  if (selectColumns && selectColumns.length > 0) {
    const sanitizedCols: string[] = [];
    const projected: string[] = [];
    const seenCols = new Set<string>();
    const addProjectedCol = (colName: string): void => {
      const lower = colName.toLowerCase();
      if (!seenCols.has(lower)) {
        seenCols.add(lower);
        projected.push(colName);
      }
    };
    let hasWildcard = false;
    for (const col of selectColumns) {
      const trimmed = col.trim();
      const isWildcard =
        trimmed === "*" ||
        (!/["'`\]]\s*$/.test(trimmed) &&
          resolvedTableName !== undefined &&
          extractBareColumnName(trimmed, resolvedTableName, resolvedSchema) ===
            "*");
      if (isWildcard) {
        if (!hasWildcard) {
          hasWildcard = true;
          sanitizedCols.push("*");
        }
        continue;
      }
      if (resolvedTableName !== undefined) {
        const resolvedCol = await validateColumnExists(
          adapter,
          table,
          trimmed,
          allowSwappedSchema,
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
      } else if (/^["`[].*["`\]]$/.test(trimmed)) {
        const unquoted = unquoteIdentifier(trimmed);
        const lowerCol = unquoted.toLowerCase();
        if (seenCols.has(lowerCol)) continue;
        addProjectedCol(unquoted);
        sanitizedCols.push(quoteSingleIdentifier(unquoted));
      } else {
        const lowerCol = trimmed.toLowerCase();
        if (seenCols.has(lowerCol)) continue;
        addProjectedCol(trimmed);
        sanitizedCols.push(quoteIdentifier(trimmed));
      }
    }
    if (hasWildcard && resolvedTableName !== undefined) {
      const tableInfo = await adapter.describeTable(describeTarget);
      for (const c of tableInfo.columns ?? []) {
        if (c.name !== "") addProjectedCol(c.name);
      }
    }
    columnList = sanitizedCols.join(", ");
    if (projected.length > 0) projectedColumns = projected;
  } else {
    // Auto-limit: exclude TEXT/BLOB columns likely to hold long content
    const tableInfo = await adapter.describeTable(describeTarget);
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
      "embedding",
      "vector",
      "metadata",
    ];
    const cols = tableInfo.columns ?? [];
    const excluded: string[] = [];
    const included: string[] = [];

    const unquotedRankCol = rankCol
      ? unquoteIdentifier(rankCol).toLowerCase()
      : undefined;
    const normalizedRankCol = rankCol
      ? unquoteIdentifier(
          resolvedTableName !== undefined
            ? quoteTableColumn(rankCol, resolvedTableName)
            : rankCol,
        ).toLowerCase()
      : undefined;

    for (const c of cols) {
      const typeLower = (c.type ?? "").toLowerCase();
      const nameLower = c.name.toLowerCase();
      const isText = [...TEXT_TYPES].some(
        (t) => typeLower === t || typeLower.startsWith(t),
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
        typeLower === "blob" ||
        typeLower === "clob";

      if (isText && !isRankCol && isLongContent) {
        excluded.push(c.name);
      } else {
        included.push(c.name);
      }
    }

    if (included.length > 10) {
      throw new ValidationError(
        `Table '${table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
        "VALIDATION_ERROR",
      );
    }

    if (excluded.length > 0) {
      if (included.length === 0) {
        throw new ValidationError(
          `All columns in table '${table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
          "VALIDATION_ERROR",
        );
      }
      columnList = included.map((col) => quoteSingleIdentifier(col)).join(", ");
      hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
    } else {
      columnList = "*";
    }
    if (included.length > 0) projectedColumns = included;
  }

  return {
    columnList,
    ...(hint ? { hint } : {}),
    ...(projectedColumns ? { projectedColumns } : {}),
  };
}
