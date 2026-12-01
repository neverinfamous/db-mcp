import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  tryResolveSingleOrderByColumn,
  tryResolveSinglePartitionByColumn,
} from "../../../sqlite/tools/stats/window/single-column-clause.js";
import {
  resolveWindowTableMetadata,
  validateColumnInTable,
  type WindowTableMetadata,
} from "./table-column-validation.js";

export { resolveSelectColumns } from "./select-column-helpers.js";

const VALID_ORDER_MODIFIERS =
  /^(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))$/;

function resolveMultiWordOrderByCandidate(
  adapter: NativeSqliteAdapter,
  table: string,
  tokens: string[],
  modStartIdx: number,
  allowSwappedSchema: boolean,
  resolvedMeta?: WindowTableMetadata,
): Promise<{ colCandidate: string; restTokens: string[] }> {
  const initialCandidate = tokens[0] ?? "";
  const initialRest = tokens.slice(1).map((t) => t.toUpperCase());
  if (tokens.length <= 1) {
    return Promise.resolve({
      colCandidate: initialCandidate,
      restTokens: initialRest,
    });
  }

  const indices: number[] = [];
  for (let k = Math.max(2, modStartIdx); k <= tokens.length; k++) {
    indices.push(k);
  }

  return indices
    .reduce<Promise<{ colCandidate: string; restTokens: string[] } | null>>(
      (foundPromise, k) =>
        foundPromise.then(async (found) => {
          if (found !== null) return found;
          const suffix = tokens.slice(k).map((t) => t.toUpperCase());
          if (
            suffix.length > 0 &&
            !VALID_ORDER_MODIFIERS.test(suffix.join(" "))
          ) {
            return null;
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
              resolvedMeta,
            );
            return { colCandidate: multiWordCandidate, restTokens: suffix };
          } catch {
            return null;
          }
        }),
      Promise.resolve(null),
    )
    .then(
      (match) =>
        match ?? { colCandidate: initialCandidate, restTokens: initialRest },
    );
}

async function sanitizeSingleOrderByPart(
  adapter: NativeSqliteAdapter,
  table: string,
  part: string,
  allowSwappedSchema: boolean,
  resolvedMeta?: WindowTableMetadata,
): Promise<string | null> {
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

  const { colCandidate, restTokens } = await resolveMultiWordOrderByCandidate(
    adapter,
    table,
    tokens,
    modStartIdx,
    allowSwappedSchema,
    resolvedMeta,
  );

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

  const resolvedCol = await validateColumnInTable(
    adapter,
    table,
    colCandidate,
    allowSwappedSchema,
    resolvedMeta,
  );
  const quotedCol = quoteSingleIdentifier(resolvedCol);
  return restTokens.length > 0
    ? `${quotedCol} ${restTokens.join(" ")}`
    : quotedCol;
}

/**
 * Return true when `value` begins and ends with a matching SQLite identifier quote pair.
 */
export function hasMatchingOuterDelimiters(value: string): boolean {
  if (value.length < 2) return false;
  const first = value[0];
  const last = value[value.length - 1];
  return (
    (first === '"' && last === '"') ||
    (first === "'" && last === "'") ||
    (first === "`" && last === "`") ||
    (first === "[" && last === "]")
  );
}

/**
 * Validate that column names referenced in an ORDER BY clause exist in the table.
 * Handles multi-column ordering (comma-separated) and directional keywords (ASC/DESC/NULLS FIRST/LAST).
 */
export async function validateOrderByColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  orderBy: string,
  allowSwappedSchema = false,
  depth = 0,
  resolvedMeta?: WindowTableMetadata,
): Promise<string> {
  const tableMeta =
    resolvedMeta ??
    (await resolveWindowTableMetadata(adapter, table, allowSwappedSchema));

  const directSingle = await tryResolveSingleOrderByColumn(orderBy, (col) =>
    validateColumnInTable(adapter, table, col, allowSwappedSchema, tableMeta),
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

  const trimmedOrderBy = orderBy.trim();
  const parts =
    orderBy.match(
      /(?:[^,`"'[]|"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\])+/g,
    ) ?? [];
  if (depth === 0 && parts.length === 1 && hasMatchingOuterDelimiters(trimmedOrderBy)) {
    const unquotedWhole = unquoteIdentifier(trimmedOrderBy).trim();
    if (
      unquotedWhole !== "" &&
      unquotedWhole !== trimmedOrderBy &&
      (unquotedWhole.includes(",") ||
        /\S+\s+(?:asc|desc|nulls)\b/i.test(unquotedWhole))
    ) {
      try {
        await validateColumnInTable(
          adapter,
          table,
          trimmedOrderBy,
          allowSwappedSchema,
          tableMeta,
        );
      } catch {
        return validateOrderByColumns(
          adapter,
          table,
          unquotedWhole,
          allowSwappedSchema,
          depth + 1,
          tableMeta,
        );
      }
    }
  }

  const sanitizedParts = await parts.reduce<Promise<string[]>>(
    (prevPromise, part) =>
      prevPromise.then(async (acc) => {
        const formatted = await sanitizeSingleOrderByPart(
          adapter,
          table,
          part,
          allowSwappedSchema,
          tableMeta,
        );
        if (formatted !== null) {
          acc.push(formatted);
        }
        return acc;
      }),
    Promise.resolve([]),
  );

  if (sanitizedParts.length === 0) {
    throw new ValidationError(
      "ORDER BY clause must contain at least one valid column",
      "INVALID_INPUT",
    );
  }

  return sanitizedParts.join(", ");
}

async function tryResolveSingleUnquotedPartitionList(
  adapter: NativeSqliteAdapter,
  table: string,
  trimmedPartitionBy: string,
  allowSwappedSchema: boolean,
  resolvedMeta: WindowTableMetadata,
): Promise<string | null> {
  const unquotedWhole = unquoteIdentifier(trimmedPartitionBy).trim();
  if (
    unquotedWhole === "" ||
    unquotedWhole === trimmedPartitionBy ||
    !unquotedWhole.includes(",")
  ) {
    return null;
  }
  try {
    await validateColumnInTable(
      adapter,
      table,
      trimmedPartitionBy,
      allowSwappedSchema,
      resolvedMeta,
    );
    return null;
  } catch {
    return unquotedWhole;
  }
}

async function sanitizePartitionColumnsList(
  adapter: NativeSqliteAdapter,
  table: string,
  columns: readonly string[],
  allowSwappedSchema: boolean,
  resolvedMeta: WindowTableMetadata,
): Promise<string> {
  const sanitizedCols = await columns.reduce<Promise<string[]>>(
    (prevPromise, col) =>
      prevPromise.then(async (acc) => {
        const colName = col.replace(/^["'`[]|["'`\]]$/g, "");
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
          resolvedMeta,
        );
        acc.push(quoteSingleIdentifier(resolvedCol));
        return acc;
      }),
    Promise.resolve([]),
  );
  return sanitizedCols.join(", ");
}

/**
 * Validate that column names referenced in a PARTITION BY clause exist in the table.
 */
export async function validatePartitionByColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  partitionBy: string,
  allowSwappedSchema = false,
  depth = 0,
  resolvedMeta?: WindowTableMetadata,
): Promise<string> {
  const tableMeta =
    resolvedMeta ??
    (await resolveWindowTableMetadata(adapter, table, allowSwappedSchema));

  const directSingle = await tryResolveSinglePartitionByColumn(
    partitionBy,
    (col) => validateColumnInTable(adapter, table, col, allowSwappedSchema, tableMeta),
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

  const trimmedPartitionBy = partitionBy.trim();
  const columns = (
    partitionBy.match(
      /(?:[^,`"'[]|"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\])+/g,
    ) ?? []
  )
    .map((c) => c.trim())
    .filter(Boolean);

  if (
    depth === 0 &&
    columns.length === 1 &&
    hasMatchingOuterDelimiters(trimmedPartitionBy)
  ) {
    const fallbackList = await tryResolveSingleUnquotedPartitionList(
      adapter,
      table,
      trimmedPartitionBy,
      allowSwappedSchema,
      tableMeta,
    );
    if (fallbackList !== null) {
      return validatePartitionByColumns(
        adapter,
        table,
        fallbackList,
        allowSwappedSchema,
        depth + 1,
        tableMeta,
      );
    }
  }

  if (columns.length === 0) {
    throw new ValidationError(
      "PARTITION BY clause must contain at least one valid column",
      "INVALID_INPUT",
    );
  }

  return sanitizePartitionColumnsList(
    adapter,
    table,
    columns,
    allowSwappedSchema,
    tableMeta,
  );
}
