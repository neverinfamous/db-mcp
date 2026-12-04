/**
 * Database Storage Statistics Tool (dbstat)
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  DbStatCodeModeValidationSchema,
  DbStatSchema,
  DbStatValidationSchema,
  DbstatOutputSchema,
  type DbStatInput,
} from "../../schemas/virtual.js";
import { rowString, rowNumber, rowStringOrNull } from "../../../../utils/row-accessors.js";
import { getAttachedDatabaseNames } from "../admin/helpers.js";
import {
  validateDbStatInputs,
  runDbStatCatalogQuery,
  resolveDbStatTarget,
  buildAllowedDbStatTablesSql,
  checkDbStatTargetExists,
  type ResolvedDbStatTarget,
} from "./dbstat-helpers.js";

function resolveDbStatCatalogNames(tableName: string): {
  dbstatName: string;
  outputName: string;
} {
  if (tableName === "sqlite_master" || tableName === "sqlite_schema") {
    return { dbstatName: "sqlite_schema", outputName: "sqlite_schema" };
  }
  if (
    tableName === "sqlite_temp_master" ||
    tableName === "sqlite_temp_schema"
  ) {
    return { dbstatName: "sqlite_schema", outputName: "sqlite_temp_schema" };
  }
  return { dbstatName: tableName, outputName: tableName };
}

async function buildDbStatTableFilterSql(
  adapter: SqliteAdapter,
  dbName: string,
  dbstatName: string,
): Promise<string> {
  const schemaPrefix =
    dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
  let vtSql: string | null;
  try {
    const vtCheck = await runDbStatCatalogQuery(
      adapter,
      `SELECT sql FROM ${schemaPrefix}sqlite_master WHERE type='table' AND name='${dbstatName.replace(/'/g, "''")}' COLLATE NOCASE`,
    );
    vtSql = rowStringOrNull(vtCheck?.rows?.[0], "sql");
  } catch {
    vtSql = null;
  }
  const vtUpper = vtSql?.toUpperCase() ?? "";
  const isVirtual = vtUpper.includes("VIRTUAL TABLE");
  const isFts = isVirtual && vtUpper.includes("FTS");
  const isRtree =
    isVirtual &&
    (vtUpper.includes("RTREE") || vtUpper.includes("GEOPOLY"));

  if (isFts) {
    const names = [
      dbstatName,
      `${dbstatName}_content`,
      `${dbstatName}_segments`,
      `${dbstatName}_segdir`,
      `${dbstatName}_docsize`,
      `${dbstatName}_stat`,
      `${dbstatName}_data`,
      `${dbstatName}_idx`,
      `${dbstatName}_config`,
      `${dbstatName}_vocab`,
    ];
    const inClause = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ");
    return ` WHERE name IN (${inClause})`;
  }
  if (isRtree) {
    const names = [
      dbstatName,
      `${dbstatName}_node`,
      `${dbstatName}_rowid`,
      `${dbstatName}_parent`,
    ];
    const inClause = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ");
    return ` WHERE name IN (${inClause})`;
  }
  return ` WHERE name = '${dbstatName.replace(/'/g, "''")}'`;
}

interface DbStatSummaryRow {
  name: string;
  pageCount: number;
  totalPayload: number;
  totalUnused: number;
  totalCells: number;
  maxPayload: number;
}

async function executeDbStatSummarize(
  adapter: SqliteAdapter,
  input: DbStatInput,
  target: ResolvedDbStatTarget,
  allowedTablesSql: string,
): Promise<Record<string, unknown>> {
  const { dbName, dbNameEscaped, tableName, displayTable } = target;
  let sql = `SELECT
      name,
      COUNT(*) as page_count,
      SUM(payload) as total_payload,
      SUM(unused) as total_unused,
      SUM(ncell) as total_cells,
      MAX(mx_payload) as max_payload
    FROM dbstat('${dbNameEscaped}')`;

  let outputNameForEmpty = tableName;
  if (tableName !== undefined) {
    const { dbstatName, outputName } = resolveDbStatCatalogNames(tableName);
    outputNameForEmpty = outputName;
    sql = `SELECT
      '${outputName.replace(/'/g, "''")}' as name,
      COUNT(*) as page_count,
      SUM(payload) as total_payload,
      SUM(unused) as total_unused,
      SUM(ncell) as total_cells,
      MAX(mx_payload) as max_payload
    FROM dbstat('${dbNameEscaped}')`;
    sql += await buildDbStatTableFilterSql(adapter, dbName, dbstatName);
    sql += " GROUP BY 1";
  } else if (input.excludeSystemTables) {
    sql += allowedTablesSql;
    sql += ` GROUP BY name ORDER BY name LIMIT ${input.limit}`;
  } else {
    sql += ` GROUP BY name ORDER BY name LIMIT ${input.limit}`;
  }

  const result = await adapter.executeQuery(sql);
  const tables: DbStatSummaryRow[] = (result.rows ?? []).map((row) => ({
    name: rowString(row, "name"),
    pageCount: rowNumber(row, "page_count"),
    totalPayload: rowNumber(row, "total_payload"),
    totalUnused: rowNumber(row, "total_unused"),
    totalCells: rowNumber(row, "total_cells"),
    maxPayload: rowNumber(row, "max_payload"),
  }));

  if (tableName !== undefined && tables.length === 0) {
    const { exists } = await checkDbStatTargetExists(
      adapter,
      dbName,
      tableName,
      false,
    );
    if (!exists) {
      throw new ResourceNotFoundError(
        `Table '${displayTable}' not found`,
        "TABLE_NOT_FOUND",
        {
          suggestion: "Run sqlite_list_tables to see available tables",
          resourceType: "table",
          resourceName: displayTable,
        },
      );
    }
    tables.push({
      name: outputNameForEmpty ?? tableName,
      pageCount: 0,
      totalPayload: 0,
      totalUnused: 0,
      totalCells: 0,
      maxPayload: 0,
    });
  }

  return {
    success: true,
    summarized: true,
    objectCount: tables.length,
    objects: tables,
  };
}

async function executeDbStatRaw(
  adapter: SqliteAdapter,
  input: DbStatInput,
  target: ResolvedDbStatTarget,
  allowedTablesSql: string,
): Promise<Record<string, unknown>> {
  const { dbName, dbNameEscaped, tableName, displayTable } = target;
  let sql = `SELECT name, path, pageno, pagetype, ncell, payload, unused, mx_payload
              FROM dbstat('${dbNameEscaped}')`;

  if (tableName !== undefined) {
    const { dbstatName } = resolveDbStatCatalogNames(tableName);
    sql += await buildDbStatTableFilterSql(adapter, dbName, dbstatName);
  } else if (input.excludeSystemTables) {
    sql += allowedTablesSql;
  }
  sql += ` LIMIT ${input.limit}`;

  const result = await adapter.executeQuery(sql);
  const stats = result.rows ?? [];

  if (tableName !== undefined && stats.length === 0) {
    const { exists } = await checkDbStatTargetExists(
      adapter,
      dbName,
      tableName,
      false,
    );
    if (!exists) {
      throw new ResourceNotFoundError(
        `Table '${displayTable}' not found`,
        "TABLE_NOT_FOUND",
        {
          suggestion: "Run sqlite_list_tables to see available tables",
          resourceType: "table",
          resourceName: displayTable,
        },
      );
    }
  }

  return {
    success: true,
    rowCount: stats.length,
    stats,
  };
}

async function executeDbStatFallback(
  adapter: SqliteAdapter,
  input: DbStatInput,
  target: ResolvedDbStatTarget,
): Promise<Record<string, unknown> | ErrorResponse> {
  const { dbName, tableName, effectiveTableInput, displayTable } = target;
  // [INTENT] Fallback to PRAGMA page_count + COUNT(*) estimates when SQLite is compiled without SQLITE_ENABLE_DBSTAT_VTAB (e.g., sql.js WASM).
  try {
    const pageCountResult = await adapter.executeReadQuery(
      dbName === "main"
        ? "PRAGMA page_count"
        : `PRAGMA ${quoteSingleIdentifier(dbName)}.page_count`,
    );
    const totalPageCount =
      pageCountResult?.rows?.[0]?.["page_count"] ??
      pageCountResult?.rows?.[0]?.[0];
    const totalPages =
      typeof totalPageCount === "number"
        ? totalPageCount
        : Number(totalPageCount);

    if (typeof tableName === "string") {
      const schemaPrefix =
        dbName !== "main" ? `${quoteSingleIdentifier(dbName)}.` : "";
      const { exists, objType } = await checkDbStatTargetExists(
        adapter,
        dbName,
        tableName,
        true,
      );
      if (!exists) {
        throw new ResourceNotFoundError(
          `Table '${displayTable}' not found`,
          "TABLE_NOT_FOUND",
          {
            suggestion: "Run sqlite_list_tables to see available tables",
            resourceType: "table",
            resourceName: displayTable,
          },
        );
      }

      let rowCount = 0;
      if (objType === "table") {
        const countResult = await adapter.executeReadQuery(
          `SELECT COUNT(*) as count FROM ${schemaPrefix}${quoteSingleIdentifier(tableName)}`,
        );
        rowCount = Number(countResult?.rows?.[0]?.["count"] ?? 0);
      }
      const estimatedPages = Math.max(1, Math.ceil(rowCount / 100));

      return {
        success: true,
        table: effectiveTableInput ?? input.table,
        rowCount,
        estimatedPages,
        totalDatabasePages: totalPages,
        note: "dbstat virtual table not available; page count is estimated from row count (~100 rows/page)",
      };
    }

    const countSchemaPrefix =
      dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
    const tableCountResult = await adapter.executeReadQuery(
      `SELECT COUNT(*) as cnt FROM ${countSchemaPrefix}sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
    );
    const tableCount = Number(tableCountResult?.rows?.[0]?.["cnt"] ?? 0);

    return {
      success: true,
      pageCount: totalPages,
      tableCount,
      note: "dbstat virtual table not available, showing basic stats",
    };
  } catch (fallbackErr: unknown) {
    return formatHandlerError(fallbackErr);
  }
}

async function validateDbStatTargetAccess(
  adapter: SqliteAdapter,
  resolvedTarget: ResolvedDbStatTarget,
): Promise<ErrorResponse | undefined> {
  const { dbName, tableName, displayTable } = resolvedTarget;
  if (dbName !== "main" && dbName !== "temp") {
    const attachedDbs = await getAttachedDatabaseNames(adapter);
    if (!attachedDbs.some((d) => d.toLowerCase() === dbName.toLowerCase())) {
      return formatHandlerError(
        new ResourceNotFoundError(
          `Unknown database "${dbName}"`,
          "DATABASE_NOT_FOUND",
          {
            resourceType: "database",
            resourceName: dbName,
            suggestion:
              "Specify 'main', 'temp', or an attached database alias from sqlite_pragma_database_list.",
          },
        ),
      );
    }
  }

  if (
    (tableName === "sqlite_temp_master" ||
      tableName === "sqlite_temp_schema") &&
    dbName.toLowerCase() !== "temp"
  ) {
    return formatHandlerError(
      new ResourceNotFoundError(
        `Table '${displayTable}' not found`,
        "TABLE_NOT_FOUND",
        {
          suggestion: "Run sqlite_list_tables to see available tables",
          resourceType: "table",
          resourceName: displayTable,
        },
      ),
    );
  }
  return undefined;
}

async function handleDbStat(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: DbStatInput;
  let resolvedTarget: ResolvedDbStatTarget;
  try {
    // [INVARIANT] Gate Code Mode container/string/BigInt/snake_case/swapping
    // heuristics behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? DbStatCodeModeValidationSchema.parse(params)
      : DbStatValidationSchema.parse(params);
    const normalizedSchema = validateDbStatInputs(input, isCodeMode);
    resolvedTarget = await resolveDbStatTarget(
      adapter,
      input,
      normalizedSchema,
      isCodeMode,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  const accessError = await validateDbStatTargetAccess(adapter, resolvedTarget);
  if (accessError !== undefined) {
    return accessError;
  }

  const { dbName, tableName } = resolvedTarget;

  try {
    const allowedTablesSql =
      tableName === undefined && input.excludeSystemTables
        ? await buildAllowedDbStatTablesSql(adapter, dbName)
        : "";
    return input.summarize
      ? await executeDbStatSummarize(
          adapter,
          input,
          resolvedTarget,
          allowedTablesSql,
        )
      : await executeDbStatRaw(
          adapter,
          input,
          resolvedTarget,
          allowedTablesSql,
        );
  } catch (err: unknown) {
    if (
      err instanceof ResourceNotFoundError &&
      err.details?.["resourceName"] !== "dbstat"
    ) {
      return formatHandlerError(err);
    }
    if (err instanceof Error && err.message.includes("sqlite_master")) {
      return formatHandlerError(err);
    }
    return executeDbStatFallback(adapter, input, resolvedTarget);
  }
}

export function createDbStatTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_dbstat",
    description: "Get database storage statistics using dbstat virtual table.",
    group: "admin",
    inputSchema: DbStatSchema,
    outputSchema: DbstatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Database Stats"),
    handler: (params: unknown, context: RequestContext) =>
      handleDbStat(adapter, params, context),
  };
}
