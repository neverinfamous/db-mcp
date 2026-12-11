import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { SchemaInfo, TableInfo, IndexInfo } from "../../../types/index.js";
import { DbMcpError, ErrorCategory } from "../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../utils/index.js";
import { stripSqlComments } from "../../../utils/sql-comments.js";
import { scanSqlCommentsAndLiterals } from "../../query-validation-scanner.js";
import type { ColumnInfo } from "../../../types/index.js";

const CREATE_UNIQUE_INDEX_RE = /^\s*CREATE\s+UNIQUE\s+INDEX\b/i;

async function resolveQualifiedDescribePragma(
  adapter: SqliteAdapter,
  tableName: string,
  schemaPart: string,
  tablePart: string,
): Promise<{ pragmaQuery: string; isQualified: boolean }> {
  try {
    const mainCheck = await adapter.executeReadQuery(
      "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
      [tableName],
    );
    if ((mainCheck.rows?.length ?? 0) === 0) {
      return {
        pragmaQuery: `PRAGMA ${quoteSingleIdentifier(schemaPart)}.table_info(${quoteSingleIdentifier(tablePart)})`,
        isQualified: true,
      };
    }
    return {
      pragmaQuery: `PRAGMA table_info(${quoteSingleIdentifier(tableName)})`,
      isQualified: false,
    };
  } catch {
    return {
      pragmaQuery: `PRAGMA ${quoteSingleIdentifier(schemaPart)}.table_info(${quoteSingleIdentifier(tablePart)})`,
      isQualified: true,
    };
  }
}

function buildDescribeColumnBase(row: Record<string, unknown>): ColumnInfo {
  return {
    name: rowString(row, "name"),
    type: rowString(row, "type"),
    nullable: row["notnull"] === SQLITE_PRAGMA_NULLABLE,
    primaryKey: rowNumber(row, "pk") > 0,
    pkIndex: rowNumber(row, "pk"),
    defaultValue: row["dflt_value"],
  };
}
import { rowString, rowNumber, rowStringOrNull } from "../../../utils/row-accessors.js";
import {
  SQLITE_PRAGMA_NULLABLE,
} from "../../../constants/sqlite-pragmas.js";

export async function fallBackGetSchema(
  adapter: SqliteAdapter,
): Promise<SchemaInfo> {
  const tables = await adapter.listTables();
  const indexes = await adapter.getIndexes();
  return { tables, indexes };
}

export async function fallBackListTables(
  adapter: SqliteAdapter,
): Promise<TableInfo[]> {
  const result = await adapter.executeReadQuery(
    `SELECT 
       m.name as tableName, 
       m.type as tableType, 
       m.sql as sqlDef,
       p.name as columnName, 
       p.type as dataType, 
       p."notnull", 
       p.pk, 
       p.dflt_value
     FROM sqlite_master m
     LEFT JOIN pragma_table_info(m.name) p
     WHERE m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite_%'
     ORDER BY m.name, p.cid`
  );

  const tableMap = new Map<string, TableInfo>();

  for (const row of result.rows ?? []) {
    const name = rowString(row, "tableName");
    const type = row["tableType"] === "view" ? "view" : "table";
    const sqlDef = rowString(row, "sqlDef");
    const columnName = rowStringOrNull(row, "columnName");

    if (!tableMap.has(name)) {
      const unquotedNoComments =
        type === "table" && !sqlDef.toUpperCase().includes("VIRTUAL TABLE")
          ? scanSqlCommentsAndLiterals(sqlDef).strippedAll
          : "";
      const lastParenIdx = unquotedNoComments.lastIndexOf(")");
      const tableOptionsSuffix =
        lastParenIdx !== -1 ? unquotedNoComments.slice(lastParenIdx + 1) : "";
      tableMap.set(name, {
        name,
        type,
        strict: /\bSTRICT\b/i.test(tableOptionsSuffix),
        withoutRowid: /\bWITHOUT\s+ROWID\b/i.test(tableOptionsSuffix),
        columns: [],
      });
    }

    if (columnName) {
      const tableInfo = tableMap.get(name);
      if (tableInfo?.columns) {
        tableInfo.columns.push({
          name: columnName,
          type: rowString(row, "dataType") || "UNKNOWN",
          nullable: row["notnull"] === SQLITE_PRAGMA_NULLABLE,
  
          primaryKey: rowNumber(row, "pk") > 0,
          pkIndex: rowNumber(row, "pk"),
          defaultValue: row["dflt_value"],
        });
      }
    }
  }

  return Array.from(tableMap.values());
}

async function resolveDescribeStrictFlag(
  adapter: SqliteAdapter,
  tableName: string,
  safeTable: string,
  isQualified: boolean,
  parts: readonly string[],
): Promise<boolean> {
  try {
    const listQuery =
      isQualified && parts[0] && parts[1]
        ? `PRAGMA ${quoteSingleIdentifier(parts[0])}.table_list(${quoteSingleIdentifier(parts[1])})`
        : `PRAGMA table_list(${safeTable})`;
    const listResult = await adapter.executeReadQuery(listQuery);
    if (listResult.rows && listResult.rows.length > 0) {
      return listResult.rows[0]?.["strict"] === 1;
    }
    return false;
  } catch {
    try {
      const actualTable = isQualified && parts[1] ? parts[1] : tableName;
      const ddlResult = await adapter.executeReadQuery(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
        [actualTable],
      );
      const ddl = rowString(ddlResult.rows?.[0], "sql");
      const unquotedNoComments = scanSqlCommentsAndLiterals(ddl).strippedAll;
      const lastParenIdx = unquotedNoComments.lastIndexOf(")");
      const tableOptionsSuffix =
        lastParenIdx !== -1 ? unquotedNoComments.slice(lastParenIdx + 1) : "";
      return /\bSTRICT\b/i.test(tableOptionsSuffix);
    } catch {
      return false;
    }
  }
}

export async function fallBackDescribeTable(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<TableInfo> {
  if (!/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(tableName)) {
    throw new DbMcpError(
      "Invalid table name",
      "SQLITE_INVALID_TABLE",
      ErrorCategory.VALIDATION,
    );
  }

  const safeTable = quoteSingleIdentifier(tableName);
  let pragmaQuery = `PRAGMA table_info(${safeTable})`;
  let isQualified = false;
  const parts = tableName.split(".");
  if (parts.length === 2 && parts[0] && parts[1]) {
    ({ pragmaQuery, isQualified } = await resolveQualifiedDescribePragma(
      adapter,
      tableName,
      parts[0],
      parts[1],
    ));
  } else if (parts.length > 2) {
    throw new DbMcpError(`Invalid table identifier: ${tableName}`, "INVALID_TABLE", ErrorCategory.VALIDATION);
  }

  const result = await adapter.executeReadQuery(pragmaQuery);
  const rows = result.rows ?? [];
  if (rows.length === 0) {
    throw new DbMcpError(
      `Table '${tableName}' does not exist`,
      "TABLE_NOT_FOUND",
      ErrorCategory.RESOURCE,
      {
        suggestion: "Table not found. Run sqlite_list_tables to see available tables.",
        details: { resourceType: "table", resourceName: tableName }
      }
    );
  }
  const n = rows.length;
  const columns: ColumnInfo[] = [];
  for (let i = 0; i < n; i++) {
    const row = rows[i];
    if (row) {
      columns.push(buildDescribeColumnBase(row));
    }
  }
  const qualifiedTarget =
    isQualified && parts[0] && parts[1]
      ? `${quoteSingleIdentifier(parts[0])}.${quoteSingleIdentifier(parts[1])}`
      : safeTable;
  const countResult = await adapter.executeReadQuery(
    `SELECT COUNT(*) as count FROM ${qualifiedTarget}`,
  );
  const rowCount = rowNumber(countResult.rows?.[0], "count");
  const strict = await resolveDescribeStrictFlag(
    adapter,
    tableName,
    safeTable,
    isQualified,
    parts,
  );

  return {
    name: tableName,
    type: "table",
    strict,
    columns,
    rowCount,
  };
}

export async function fallBackGetIndexes(
  adapter: SqliteAdapter,
  table?: string,
): Promise<IndexInfo[]> {
  let sql = `SELECT 
               m.name as indexName, 
               m.tbl_name as tableName, 
               m.sql as sqlDef,
               p.name as columnName,
               p.seqno as colSeq
             FROM sqlite_master m
             LEFT JOIN pragma_index_info(m.name) p
             WHERE m.type = 'index' AND m.sql IS NOT NULL`;
  let params: unknown[] | undefined;
  if (table) {
    sql += ` AND m.tbl_name = ?`;
    params = [table];
  }
  
  sql += ` ORDER BY m.name, p.seqno`;

  const result = await adapter.executeReadQuery(sql, params);

  const indexMap = new Map<string, IndexInfo>();

  for (const row of result.rows ?? []) {
    const indexName = rowString(row, "indexName");
    const tableName = rowString(row, "tableName");
    const sqlDef = rowString(row, "sqlDef");
    const columnName = rowStringOrNull(row, "columnName");

    if (!indexMap.has(indexName)) {
      indexMap.set(indexName, {
        name: indexName,
        tableName,
        columns: [],
        unique: sqlDef ? CREATE_UNIQUE_INDEX_RE.test(stripSqlComments(sqlDef)) : false,
      });
    }

    if (columnName) {
      const indexInfo = indexMap.get(indexName);
      if (indexInfo) {
        indexInfo.columns.push(columnName);
      }
    }
  }

  return Array.from(indexMap.values());
}
