/**
 * FTS5 Search & Headline Shared Helpers
 *
 * Target table/column qualification splitting, SELECT column list construction,
 * and swapped-schema positional fallback helpers for FTS5 tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  resolveFtsTableTarget,
  verifyFts5Table,
} from "./fts-utils.js";

export interface FtsTableTargetContext {
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
  safeTableBaseName: string;
  safeTable: string;
  allCols: { name: string; index: number }[];
  validColumnsSearch: string[];
  derivedColumn?: string | undefined;
}

export function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function splitUnquotedDots(ref: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

export function splitQualifiedTableColumn(
  rawTable: string,
): { candidateTable: string; candidateCol: string } | undefined {
  const trimmedTbl = rawTable.trim();
  let dotParts = splitUnquotedDots(trimmedTbl);
  if (
    dotParts.length === 1 &&
    trimmedTbl.replace(/^["'`[]|["'`\]]$/g, "").trim() !== trimmedTbl
  ) {
    dotParts = splitUnquotedDots(
      trimmedTbl.replace(/^["'`[]|["'`\]]$/g, "").trim(),
    );
  }
  const candidateTable =
    dotParts.length === 2 &&
    dotParts[0] !== undefined &&
    dotParts[0] !== "" &&
    dotParts[1] !== undefined &&
    dotParts[1] !== ""
      ? dotParts[0]
      : dotParts.length === 3 &&
          dotParts[0] !== undefined &&
          dotParts[0] !== "" &&
          dotParts[1] !== undefined &&
          dotParts[1] !== "" &&
          dotParts[2] !== undefined &&
          dotParts[2] !== ""
        ? `${dotParts[0]}.${dotParts[1]}`
        : undefined;
  const candidateCol =
    dotParts.length === 2
      ? dotParts[1]
      : dotParts.length === 3
        ? dotParts[2]
        : undefined;
  if (candidateTable !== undefined && candidateCol !== undefined) {
    return { candidateTable, candidateCol };
  }
  return undefined;
}

export async function resolveFtsTableOrQualifiedColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  rawSchema: string | undefined,
  allowSwappedPositional = false,
): Promise<{
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
  derivedColumn?: string;
}> {
  try {
    const resolved = await resolveFtsTableTarget(
      adapter,
      rawTable,
      rawSchema,
      allowSwappedPositional,
    );
    const createSql = await verifyFts5Table(
      adapter,
      resolved.displayTable,
      resolved,
    );
    return { resolved, createSql };
  } catch (err: unknown) {
    if (err instanceof ResourceNotFoundError) {
      const splitTable = splitQualifiedTableColumn(rawTable);
      if (splitTable !== undefined) {
        const resolved = await resolveFtsTableTarget(
          adapter,
          splitTable.candidateTable,
          rawSchema,
          allowSwappedPositional,
        );
        const createSql = await verifyFts5Table(
          adapter,
          resolved.displayTable,
          resolved,
        );
        return {
          resolved,
          createSql,
          derivedColumn: splitTable.candidateCol,
        };
      }
      if (allowSwappedPositional && rawSchema !== undefined) {
        const splitSchemaAsTable = splitQualifiedTableColumn(rawSchema);
        if (splitSchemaAsTable !== undefined) {
          const resolved = await resolveFtsTableTarget(
            adapter,
            splitSchemaAsTable.candidateTable,
            rawTable,
            true,
          );
          const createSql = await verifyFts5Table(
            adapter,
            resolved.displayTable,
            resolved,
          );
          return {
            resolved,
            createSql,
            derivedColumn: splitSchemaAsTable.candidateCol,
          };
        }
      }
    }
    throw err;
  }
}

export function buildFtsSelectColumns(
  includeRowData: boolean,
  validColumns: string[],
): string {
  const rowidSelect =
    "CASE WHEN typeof(rowid) = 'integer' AND (rowid > 9007199254740991 OR rowid < -9007199254740991) THEN CAST(rowid AS TEXT) ELSE rowid END AS rowid";
  if (!includeRowData) {
    return rowidSelect;
  }
  if (validColumns.length === 0) {
    return `${rowidSelect}, *`;
  }
  const colSelects = validColumns.map((col) => {
    const qCol = quoteSingleIdentifier(col);
    return `CASE WHEN typeof(${qCol}) = 'integer' AND (${qCol} > 9007199254740991 OR ${qCol} < -9007199254740991) THEN CAST(${qCol} AS TEXT) ELSE ${qCol} END AS ${qCol}`;
  });
  return `${rowidSelect}, ${colSelects.join(", ")}`;
}

export async function loadFtsTableTargetContext(
  adapter: SqliteAdapter,
  resolved: { schema: string; table: string; displayTable: string },
  createSql: string,
  derivedColumn?: string,
): Promise<FtsTableTargetContext> {
  const safeTableBaseName = quoteSingleIdentifier(resolved.table);
  const safeTable = resolved.schema
    ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
    : safeTableBaseName;
  const pragmaSchema = resolved.schema
    ? `${quoteSingleIdentifier(resolved.schema)}.`
    : "";
  const colRes = await adapter.executeReadQuery(
    `PRAGMA ${pragmaSchema}table_info(${safeTableBaseName})`,
    [],
  );
  const allCols = (colRes.rows ?? []).map((r, i) => ({
    name: String(r["name"]),
    index: i,
  }));
  return {
    resolved,
    createSql,
    safeTableBaseName,
    safeTable,
    allCols,
    validColumnsSearch: allCols.map((c) => c.name),
    ...(derivedColumn !== undefined ? { derivedColumn } : {}),
  };
}

export async function trySwapSecondArgAsFtsSchema(
  adapter: SqliteAdapter,
  rawTable: string,
  rawQueryAsSchema: string,
): Promise<FtsTableTargetContext | undefined> {
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  const cleanSecond = rawQueryAsSchema
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();
  const isSecondKnownSchema = (dbList.rows ?? []).some((r) => {
    const s = typeof r["name"] === "string" ? r["name"].toLowerCase() : "";
    return s !== "" && s === cleanSecond;
  });
  if (!isSecondKnownSchema) {
    return undefined;
  }
  try {
    const swappedRes = await resolveFtsTableOrQualifiedColumn(
      adapter,
      rawTable,
      rawQueryAsSchema,
      true,
    );
    return await loadFtsTableTargetContext(
      adapter,
      swappedRes.resolved,
      swappedRes.createSql,
      swappedRes.derivedColumn,
    );
  } catch {
    return undefined;
  }
}

export async function resolveSwappedSchemaFallbackContext(
  adapter: SqliteAdapter,
  rawTable: string,
  rawQueryAsSchema: string,
  allowQualifiedColumn: boolean,
  fallbackError: unknown,
): Promise<FtsTableTargetContext> {
  if (allowQualifiedColumn) {
    let swappedRes: Awaited<ReturnType<typeof resolveFtsTableOrQualifiedColumn>>;
    try {
      swappedRes = await resolveFtsTableOrQualifiedColumn(
        adapter,
        rawTable,
        rawQueryAsSchema,
        true,
      );
    } catch {
      throw fallbackError;
    }
    return loadFtsTableTargetContext(
      adapter,
      swappedRes.resolved,
      swappedRes.createSql,
      swappedRes.derivedColumn,
    );
  }
  let swappedResolved: { schema: string; table: string; displayTable: string };
  try {
    swappedResolved = await resolveFtsTableTarget(
      adapter,
      rawTable,
      rawQueryAsSchema,
    );
  } catch {
    throw fallbackError;
  }
  const swappedCreateSql = await verifyFts5Table(
    adapter,
    swappedResolved.displayTable,
    swappedResolved,
  );
  return loadFtsTableTargetContext(adapter, swappedResolved, swappedCreateSql);
}
