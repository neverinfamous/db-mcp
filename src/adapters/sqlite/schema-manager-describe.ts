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

export async function describeTableMetadata(
  executor: QueryExecutor,
  tableName: string,
): Promise<TableInfo> {
  const trimmedTableName = tableName.trim();
  const unquoted = unquoteIdentifier(trimmedTableName);
  let parsed = parseTableReference(trimmedTableName);
  if (parsed.schema === "") {
    parsed = { table: unquoted };
  } else if (parsed.schema !== undefined) {
    parsed = {
      schema: unquoteIdentifier(parsed.schema.trim()),
      table: unquoteIdentifier(parsed.table.trim()),
    };
  }

  const queryPragma = async (target: {
    schema?: string;
    table: string;
  }): Promise<QueryResult> => {
    const tbl = quoteSingleIdentifier(target.table);
    const xinfoSql = target.schema
      ? `PRAGMA ${quoteSingleIdentifier(target.schema)}.table_xinfo(${tbl})`
      : `PRAGMA table_xinfo(${tbl})`;
    let res = await executor.executeReadQuery(xinfoSql);
    if (!res.rows || res.rows.length === 0) {
      const infoSql = target.schema
        ? `PRAGMA ${quoteSingleIdentifier(target.schema)}.table_info(${tbl})`
        : `PRAGMA table_info(${tbl})`;
      res = await executor.executeReadQuery(infoSql);
    }
    return res;
  };

  let result: QueryResult;
  try {
    result = await queryPragma(parsed);
  } catch {
    result = { rows: [], columns: [] };
  }

  // If schema-qualified lookup returned 0 rows, check whether tableName is a literal dotted table/view name
  if ((!result.rows || result.rows.length === 0) && parsed.schema) {
    let resolvedLiteralSchema: string | undefined;
    let resolvedLiteral = false;
    try {
      const tempCheck = await executor.executeReadQuery(
        "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
        [unquoted],
      );
      if ((tempCheck.rows?.length ?? 0) > 0) {
        resolvedLiteralSchema = "temp";
        resolvedLiteral = true;
      }
    } catch {
      // ignore
    }
    if (!resolvedLiteral) {
      try {
        const mainCheck = await executor.executeReadQuery(
          "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
          [unquoted],
        );
        if ((mainCheck.rows?.length ?? 0) > 0) {
          resolvedLiteralSchema = "main";
          resolvedLiteral = true;
        }
      } catch {
        // ignore
      }
    }
    if (!resolvedLiteral) {
      try {
        const dbList = await executor.executeReadQuery("PRAGMA database_list");
        for (const dbRow of dbList.rows ?? []) {
          const dbName = rowString(dbRow, "name");
          if (
            !dbName ||
            dbName.toLowerCase() === "main" ||
            dbName.toLowerCase() === "temp"
          ) {
            continue;
          }
          const auxCheck = await executor.executeReadQuery(
            `SELECT 1 FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
            [unquoted],
          );
          if ((auxCheck.rows?.length ?? 0) > 0) {
            resolvedLiteralSchema = dbName;
            resolvedLiteral = true;
            break;
          }
        }
      } catch {
        // ignore
      }
    }

    if (resolvedLiteral && resolvedLiteralSchema !== undefined) {
      parsed = { schema: resolvedLiteralSchema, table: unquoted };
      try {
        result = await queryPragma(parsed);
      } catch {
        result = { rows: [], columns: [] };
      }
    }
  } else if (!result.rows || result.rows.length === 0) {
    const innerParsed = parseTableReference(parsed.table);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== ""
    ) {
      try {
        const innerRes = await queryPragma(innerParsed);
        if (innerRes.rows && innerRes.rows.length > 0) {
          parsed = innerParsed;
          result = innerRes;
        }
      } catch {
        // ignore
      }
    }
  }

  const safeTable = quoteSingleIdentifier(parsed.table);

  if (!result.rows || result.rows.length === 0) {
    let tablesResult;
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
    const allTables = (tablesResult.rows ?? []).map((r) =>
      rowString(r, "name"),
    );

    const parsedTableName = parsed.table;

    if (
      !allTables.some((t) => t.toLowerCase() === parsedTableName.toLowerCase())
    ) {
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
          const innerSuggestion = suggestTableName(
            innerCheck.table,
            allTables,
          );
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
  }

  const rows = result.rows ?? [];
  const n = rows.length;
  const columns: ColumnInfo[] = [];
  for (let i = 0; i < n; i++) {
    const row = rows[i];
    if (row) {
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
  }

  let strict = false;
  let withoutRowid = false;
  try {
    let listQuery = `PRAGMA table_list(${safeTable})`;
    if (parsed.schema) {
      listQuery = `PRAGMA ${quoteSingleIdentifier(parsed.schema)}.table_list(${safeTable})`;
    }
    const listResult = await executor.executeReadQuery(listQuery);
    if (listResult.rows && listResult.rows.length > 0) {
      const targetSchema = parsed.schema?.toLowerCase();
      const matchingRow = targetSchema
        ? (listResult.rows.find(
            (r) =>
              typeof r["schema"] === "string" &&
              r["schema"].toLowerCase() === targetSchema,
          ) ?? listResult.rows[0])
        : (listResult.rows.find(
            (r) =>
              typeof r["schema"] === "string" &&
              r["schema"].toLowerCase() === "temp",
          ) ?? listResult.rows[0]);
      strict = matchingRow?.["strict"] === 1;
      withoutRowid = matchingRow?.["wr"] === 1;
    }
  } catch {
    try {
      let masterQuery =
        "SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?";
      let masterArgs = [parsed.table];
      if (parsed.schema) {
        masterQuery = `SELECT sql FROM ${quoteSingleIdentifier(parsed.schema)}.sqlite_master WHERE type IN ('table', 'view') AND name = ?`;
        masterArgs = [parsed.table];
      }
      const ddlResult = await executor.executeReadQuery(
        masterQuery,
        masterArgs,
      );
      const ddl = rowString(ddlResult.rows?.[0], "sql");
      const unquotedNoComments = ddl.replace(
        /('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/)/g,
        " ",
      );
      const lastParenIdx = unquotedNoComments.lastIndexOf(")");
      const tableOptionsSuffix =
        lastParenIdx !== -1 ? unquotedNoComments.slice(lastParenIdx + 1) : "";
      if (/\bSTRICT\b/i.test(tableOptionsSuffix)) {
        strict = true;
      }
      if (/\bWITHOUT\s+ROWID\b/i.test(tableOptionsSuffix)) {
        withoutRowid = true;
      }
    } catch {
      // ignore
    }
  }

  return {
    name: tableName,
    type: "table",
    strict,
    withoutRowid,
    columns,
  };
}
