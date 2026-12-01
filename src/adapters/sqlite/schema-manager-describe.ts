/**
 * SQLite Schema Manager - Table Describe Implementation
 */

import type { QueryResult, TableInfo, ColumnInfo } from "../../types/index.js";
import type { QueryExecutor } from "./schema-manager.js";
import {
  DbMcpError,
  ErrorCategory,
  suggestTableName,
} from "../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../utils/index.js";
import { rowNumber, rowString } from "../../utils/row-accessors.js";

interface DescribeTarget {
  schema?: string;
  table: string;
}

function parseDescribeTarget(tableName: string): {
  unquoted: string;
  parsed: DescribeTarget;
} {
  const trimmedTableName = tableName.trim();
  const unquoted = unquoteIdentifier(trimmedTableName);
  let parsed: DescribeTarget = parseTableReference(trimmedTableName);
  if (parsed.schema === "") {
    parsed = { table: unquoted };
  } else if (parsed.schema !== undefined) {
    parsed = {
      schema: unquoteIdentifier(parsed.schema.trim()),
      table: unquoteIdentifier(parsed.table.trim()),
    };
  }
  return { unquoted, parsed };
}

async function queryDescribePragma(
  executor: QueryExecutor,
  target: DescribeTarget,
): Promise<QueryResult> {
  const xinfoSql = target.schema
    ? 'SELECT name, type, "notnull", pk, dflt_value, hidden FROM pragma_table_xinfo(?, ?)'
    : 'SELECT name, type, "notnull", pk, dflt_value, hidden FROM pragma_table_xinfo(?)';
  const params = target.schema ? [target.table, target.schema] : [target.table];
  let res = await executor.executeReadQuery(xinfoSql, params);
  if (!res.rows || res.rows.length === 0) {
    const infoSql = target.schema
      ? 'SELECT name, type, "notnull", pk, dflt_value, 0 AS hidden FROM pragma_table_info(?, ?)'
      : 'SELECT name, type, "notnull", pk, dflt_value, 0 AS hidden FROM pragma_table_info(?)';
    res = await executor.executeReadQuery(infoSql, params);
  }
  return res;
}

async function safeQueryDescribePragma(
  executor: QueryExecutor,
  target: DescribeTarget,
): Promise<QueryResult> {
  try {
    return await queryDescribePragma(executor, target);
  } catch {
    return { rows: [], columns: [] };
  }
}

async function hasObjectInMaster(
  executor: QueryExecutor,
  masterTable: string,
  unquoted: string,
): Promise<boolean> {
  try {
    const res = await executor.executeReadQuery(
      `SELECT 1 FROM ${masterTable} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
      [unquoted],
    );
    return (res.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

async function findLiteralDottedSchema(
  executor: QueryExecutor,
  unquoted: string,
): Promise<string | undefined> {
  if (await hasObjectInMaster(executor, "sqlite_temp_master", unquoted)) {
    return "temp";
  }
  if (await hasObjectInMaster(executor, "sqlite_master", unquoted)) {
    return "main";
  }
  try {
    const dbList = await executor.executeReadQuery("PRAGMA database_list");
    const auxNames = (dbList.rows ?? [])
      .map((dbRow) => rowString(dbRow, "name"))
      .filter((n) => n !== "" && n.toLowerCase() !== "main" && n.toLowerCase() !== "temp");
    return await auxNames.reduce<Promise<string | undefined>>(
      async (accPromise, dbName) => {
        const found = await accPromise;
        if (found !== undefined) return found;
        const exists = await hasObjectInMaster(
          executor,
          `${quoteSingleIdentifier(dbName)}.sqlite_master`,
          unquoted,
        );
        return exists ? dbName : undefined;
      },
      Promise.resolve(undefined),
    );
  } catch {
    return undefined;
  }
}

async function resolveFallbackDescribeResult(
  executor: QueryExecutor,
  parsed: DescribeTarget,
  unquoted: string,
  initialResult: QueryResult,
): Promise<{ parsed: DescribeTarget; result: QueryResult }> {
  if (initialResult.rows && initialResult.rows.length > 0) {
    return { parsed, result: initialResult };
  }
  if (parsed.schema) {
    const resolvedLiteralSchema = await findLiteralDottedSchema(
      executor,
      unquoted,
    );
    if (resolvedLiteralSchema !== undefined) {
      const nextParsed = { schema: resolvedLiteralSchema, table: unquoted };
      return {
        parsed: nextParsed,
        result: await safeQueryDescribePragma(executor, nextParsed),
      };
    }
    return { parsed, result: initialResult };
  }
  const innerParsed = parseTableReference(parsed.table);
  if (
    innerParsed.schema !== undefined &&
    innerParsed.schema.trim() !== "" &&
    innerParsed.table.trim() !== ""
  ) {
    try {
      const innerRes = await queryDescribePragma(executor, innerParsed);
      if (innerRes.rows && innerRes.rows.length > 0) {
        return { parsed: innerParsed, result: innerRes };
      }
    } catch {
      // ignore
    }
  }
  return { parsed, result: initialResult };
}

async function verifyTableExistsOrThrow(
  executor: QueryExecutor,
  parsed: DescribeTarget,
  tableName: string,
): Promise<void> {
  let tablesResult: QueryResult;
  if (parsed.schema) {
    try {
      const masterTbl =
        parsed.schema.toLowerCase() === "temp"
          ? "sqlite_temp_master"
          : `${quoteSingleIdentifier(parsed.schema)}.sqlite_master`;
      tablesResult = await executor.executeReadQuery(
        `SELECT name FROM ${masterTbl} WHERE type IN ('table', 'view')`,
      );
    } catch {
      tablesResult = await executor.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')",
      );
    }
  } else {
    try {
      tablesResult = await executor.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') UNION ALL SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view')",
      );
    } catch {
      tablesResult = await executor.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')",
      );
    }
  }
  const allTables = (tablesResult.rows ?? []).map((r) => rowString(r, "name"));
  const parsedTableName = parsed.table;
  if (allTables.some((t) => t.toLowerCase() === parsedTableName.toLowerCase())) {
    return;
  }

  const displayTableName =
    tableName.startsWith('"') && tableName.endsWith('"')
      ? parsedTableName
      : tableName;
  let suggestion = suggestTableName(parsedTableName, allTables);
  if (!suggestion.includes("Did you mean")) {
    const innerCheck = parseTableReference(parsedTableName);
    if (
      innerCheck.schema !== undefined &&
      innerCheck.schema.trim() !== "" &&
      innerCheck.table.trim() !== ""
    ) {
      const innerSuggestion = suggestTableName(innerCheck.table, allTables);
      if (innerSuggestion.includes("Did you mean")) {
        suggestion = innerSuggestion;
      }
    }
  }
  throw new DbMcpError(
    `Table '${displayTableName}' does not exist`,
    "TABLE_NOT_FOUND",
    ErrorCategory.RESOURCE,
    {
      suggestion,
      details: { resourceType: "table", resourceName: displayTableName },
    },
  );
}

function extractDescribeColumns(rows: Record<string, unknown>[]): ColumnInfo[] {
  const columns: ColumnInfo[] = [];
  for (const row of rows) {
    if (rowNumber(row, "hidden") === 1) continue;
    columns.push({
      name: rowString(row, "name"),
      type: rowString(row, "type"),
      nullable: row["notnull"] === 0,
      primaryKey: rowNumber(row, "pk") > 0,
      pkIndex: rowNumber(row, "pk"),
      defaultValue: row["dflt_value"],
    });
  }
  return columns;
}

async function readDescribeTableOptions(
  executor: QueryExecutor,
  parsed: DescribeTarget,
): Promise<{ strict: boolean; withoutRowid: boolean }> {
  try {
    const listResult = await executor.executeReadQuery(
      "SELECT schema, strict, wr FROM pragma_table_list(?)",
      [parsed.table],
    );
    if (listResult.rows && listResult.rows.length > 0) {
      const targetSchema = parsed.schema?.toLowerCase() ?? "temp";
      const matchingRow = parsed.schema
        ? listResult.rows.find(
            (r) =>
              typeof r["schema"] === "string" &&
              r["schema"].toLowerCase() === targetSchema,
          )
        : (listResult.rows.find(
            (r) =>
              typeof r["schema"] === "string" &&
              r["schema"].toLowerCase() === "temp",
          ) ?? listResult.rows[0]);
      return {
        strict: matchingRow?.["strict"] === 1,
        withoutRowid: matchingRow?.["wr"] === 1,
      };
    }
    return { strict: false, withoutRowid: false };
  } catch {
    try {
      const masterQuery = parsed.schema
        ? `SELECT sql FROM ${quoteSingleIdentifier(parsed.schema)}.sqlite_master WHERE type IN ('table', 'view') AND name = ?`
        : "SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?";
      const ddlResult = await executor.executeReadQuery(masterQuery, [
        parsed.table,
      ]);
      const ddl = rowString(ddlResult.rows?.[0], "sql");
      const unquotedNoComments = ddl.replace(
        /('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/)/g,
        " ",
      );
      const lastParenIdx = unquotedNoComments.lastIndexOf(")");
      const tableOptionsSuffix =
        lastParenIdx !== -1 ? unquotedNoComments.slice(lastParenIdx + 1) : "";
      return {
        strict: /\bSTRICT\b/i.test(tableOptionsSuffix),
        withoutRowid: /\bWITHOUT\s+ROWID\b/i.test(tableOptionsSuffix),
      };
    } catch {
      return { strict: false, withoutRowid: false };
    }
  }
}

export async function describeTableMetadata(
  executor: QueryExecutor,
  tableName: string,
): Promise<TableInfo> {
  const { unquoted, parsed: initialParsed } = parseDescribeTarget(tableName);
  const initialResult = await safeQueryDescribePragma(executor, initialParsed);
  const { parsed, result } = await resolveFallbackDescribeResult(
    executor,
    initialParsed,
    unquoted,
    initialResult,
  );

  if (!result.rows || result.rows.length === 0) {
    await verifyTableExistsOrThrow(executor, parsed, tableName);
  }

  const columns = extractDescribeColumns(result.rows ?? []);
  const { strict, withoutRowid } = await readDescribeTableOptions(
    executor,
    parsed,
  );

  return {
    name: tableName,
    type: "table",
    strict,
    withoutRowid,
    columns,
  };
}
