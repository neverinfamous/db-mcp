import {
  validateTableExists,
  validateColumnExists,
  extractBareColumnName,
  splitDottedTableColumn,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { StatsSampleSchema } from "../../schemas/stats.js";
import type { z } from "zod";

export type StatsSampleInput = z.infer<typeof StatsSampleSchema>;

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

export function splitSampleTargetWithOuterUnwrap(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedTableColumn(val) ??
    splitDottedTableColumn(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(direct.table.trim()) &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim())
  ) {
    const inner = splitDottedTableColumn(unquoteIdentifier(direct.column));
    if (inner !== null) {
      return {
        table: `${direct.table}.${inner.table}`,
        column: inner.column,
      };
    }
  }
  return direct;
}

export async function resolveSampleInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: StatsSampleInput;
  tableCheck: { schema: string; table: string };
  resolvedStrataCol: string | undefined;
}> {
  let unsplitTableCandidate: string | undefined;
  let resolvedParams = unwrapStatsTupleOrMapParams(params, "statsSample");
  if (
    typeof resolvedParams === "object" &&
    resolvedParams !== null &&
    !Array.isArray(resolvedParams)
  ) {
    const rec = { ...(resolvedParams as Record<string, unknown>) };
    const tableCandidate =
      rec["table"] ?? rec["tableName"] ?? rec["name"] ?? rec["tbl"];
    const strataCandidate =
      rec["strataColumn"] ??
      rec["strata"] ??
      rec["stratum"] ??
      rec["stratifyBy"] ??
      rec["strataCol"] ??
      rec["groupBy"] ??
      rec["groupByColumn"] ??
      rec["groupColumn"] ??
      rec["partitionBy"] ??
      rec["partition"] ??
      rec["partitionColumn"] ??
      rec["column"] ??
      rec["col"] ??
      rec["columnName"] ??
      rec["field"] ??
      rec["targetColumn"];
    if (tableCandidate === undefined && typeof strataCandidate === "string") {
      const split = splitSampleTargetWithOuterUnwrap(strataCandidate);
      if (split !== null) {
        unsplitTableCandidate = strataCandidate;
        rec["table"] = split.table;
        rec["strataColumn"] = split.column;
        resolvedParams = rec;
      }
    }
  }
  const input = StatsSampleSchema.parse(resolvedParams);

  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, input.table);
  } catch (err: unknown) {
    if (unsplitTableCandidate !== undefined) {
      let unsplitExists = false;
      try {
        await validateTableExists(adapter, unsplitTableCandidate);
        unsplitExists = true;
      } catch {
        // ignore
      }
      if (unsplitExists) {
        throw new ValidationError(
          "table: Invalid input: expected string, received undefined",
          "VALIDATION_ERROR",
        );
      }
    }
    const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
    if (input.table.includes(".")) {
      const parsedFailed = parseTableReference(input.table);
      let recoveredCheck: { schema: string; table: string } | undefined;
      if (
        parsedFailed.schema !== undefined &&
        parsedFailed.schema !== "" &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
      ) {
        const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
          parsedFailed.schema,
        )
          ? parsedFailed.schema
          : quoteSingleIdentifier(parsedFailed.schema);
        const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
        try {
          recoveredCheck = await validateTableExists(
            adapter,
            swappedSchemaTable,
          );
          input.table = swappedSchemaTable;
        } catch {
          // fall through
        }
      }
      if (!recoveredCheck) {
        const split = splitSampleTargetWithOuterUnwrap(input.table);
        if (split !== null) {
          if (
            input.strataColumn === undefined &&
            input.method === "stratified"
          ) {
            try {
              recoveredCheck = await validateTableExists(adapter, split.table);
              input.table = split.table;
              input.strataColumn = split.column;
            } catch {
              // fall through
            }
          }
          if (
            !recoveredCheck &&
            input.strataColumn !== undefined &&
            input.strataColumn.trim() !== ""
          ) {
            const cleanStrataSchema = unquoteIdentifier(
              input.strataColumn.trim(),
            );
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanStrataSchema)) {
              const schemaTableCandidate = `${cleanStrataSchema}.${split.table}`;
              try {
                recoveredCheck = await validateTableExists(
                  adapter,
                  schemaTableCandidate,
                );
                input.table = schemaTableCandidate;
                input.strataColumn = split.column;
              } catch {
                // fall through
              }
            }
          }
          if (!recoveredCheck && split.table.includes(".")) {
            const innerSplit = splitSampleTargetWithOuterUnwrap(split.table);
            const cleanTrailingSchema = unquoteIdentifier(split.column.trim());
            if (
              innerSplit !== null &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTrailingSchema)
            ) {
              const schemaTableCandidate = `${cleanTrailingSchema}.${innerSplit.table}`;
              try {
                recoveredCheck = await validateTableExists(
                  adapter,
                  schemaTableCandidate,
                );
                input.table = schemaTableCandidate;
                input.strataColumn ??= innerSplit.column;
              } catch {
                // fall through
              }
            }
            if (!recoveredCheck && innerSplit !== null) {
              const dottedColCandidate = `${unquoteIdentifier(innerSplit.column)}.${unquoteIdentifier(split.column)}`;
              try {
                const tblCheck = await validateTableExists(
                  adapter,
                  innerSplit.table,
                );
                await validateColumnExists(
                  adapter,
                  innerSplit.table,
                  dottedColCandidate,
                );
                recoveredCheck = tblCheck;
                input.table = innerSplit.table;
                if (
                  input.strataColumn === undefined &&
                  input.method === "stratified"
                ) {
                  input.strataColumn = dottedColCandidate;
                }
              } catch {
                // fall through
              }
            }
          }
        }
      }
      if (!recoveredCheck) {
        throw err;
      }
      tableCheck = recoveredCheck;
    } else if (
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
      input.strataColumn !== undefined &&
      input.strataColumn.trim() !== ""
    ) {
      const rawStrata = input.strataColumn;
      if (input.method !== "stratified") {
        const candidateTable = `${cleanSchemaCandidate}.${rawStrata.trim()}`;
        try {
          tableCheck = await validateTableExists(adapter, candidateTable);
          input.table = candidateTable;
          input.strataColumn = undefined;
        } catch {
          const swappedTable = `${unquoteIdentifier(rawStrata.trim())}.${input.table.trim()}`;
          try {
            tableCheck = await validateTableExists(adapter, swappedTable);
            input.table = swappedTable;
            input.strataColumn = undefined;
          } catch {
            throw err;
          }
        }
      } else {
        const splitStrata = splitSampleTargetWithOuterUnwrap(rawStrata);
        if (splitStrata !== null) {
          const candidateTable = `${cleanSchemaCandidate}.${splitStrata.table.trim()}`;
          try {
            tableCheck = await validateTableExists(adapter, candidateTable);
            input.table = candidateTable;
            input.strataColumn = splitStrata.column;
          } catch {
            throw err;
          }
        } else if (input.selectColumns?.length === 1) {
          const singleSelect = input.selectColumns[0] ?? "";
          const candidateTable = `${cleanSchemaCandidate}.${rawStrata.trim()}`;
          try {
            tableCheck = await validateTableExists(adapter, candidateTable);
            input.table = candidateTable;
            input.strataColumn = singleSelect;
            input.selectColumns = undefined;
          } catch {
            const swappedTable = `${unquoteIdentifier(rawStrata.trim())}.${input.table.trim()}`;
            try {
              tableCheck = await validateTableExists(adapter, swappedTable);
              input.table = swappedTable;
              input.strataColumn = singleSelect;
              input.selectColumns = undefined;
            } catch {
              throw err;
            }
          }
        } else {
          throw err;
        }
      }
    } else if (
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
      input.selectColumns?.length === 1
    ) {
      const singleSelect = (input.selectColumns[0] ?? "").trim();
      const candidateTable = `${cleanSchemaCandidate}.${singleSelect}`;
      try {
        tableCheck = await validateTableExists(adapter, candidateTable);
        input.table = candidateTable;
        input.selectColumns = undefined;
      } catch {
        const swappedTable = `${unquoteIdentifier(singleSelect)}.${input.table.trim()}`;
        try {
          tableCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          input.selectColumns = undefined;
        } catch {
          throw err;
        }
      }
    } else {
      throw err;
    }
  }

  let resolvedStrataCol: string | undefined;
  if (input.method === "stratified") {
    if (input.strataColumn === undefined || input.strataColumn === "") {
      throw new ValidationError(
        "strataColumn is required when method is 'stratified'",
        "VALIDATION_ERROR",
      );
    }
    try {
      resolvedStrataCol = await validateColumnExists(
        adapter,
        input.table,
        input.strataColumn,
      );
    } catch (strataErr: unknown) {
      const cleanStrataSchema = unquoteIdentifier(input.strataColumn.trim());
      if (
        input.selectColumns?.length === 1 &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanStrataSchema)
      ) {
        const swappedTable = `${cleanStrataSchema}.${tableCheck.table}`;
        try {
          tableCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          input.strataColumn = input.selectColumns[0];
          input.selectColumns = undefined;
          resolvedStrataCol = await validateColumnExists(
            adapter,
            input.table,
            input.strataColumn ?? "",
          );
        } catch {
          throw strataErr;
        }
      } else {
        throw strataErr;
      }
    }
  }

  return { input, tableCheck, resolvedStrataCol };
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
