/**
 * Migration Risks Tool
 *
 * Analyze DDL statements for SQLite-specific migration risks.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  type ErrorResponse,
  formatHandlerError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import {
  MigrationRisksCodeModeValidationSchema,
  MigrationRisksOutputSchema,
  MigrationRisksSchema,
  MigrationRisksValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { quoteSingleIdentifier } from "../../../../../utils/identifiers.js";
import { mapStrictAliases } from "../graph/helpers.js";
import { splitSqlStatements } from "./risks-sql-parser.js";
import {
  evaluateStatementPartRisks,
  type Risk,
  type RiskLevel,
  type RiskBatchState,
} from "./risks-evaluator.js";

function truncateStatementSurrogateSafe(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  let end = maxLen;
  if (end > 0) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end--;
    }
  }
  return `${str.slice(0, end)}...`;
}

function normalizeToStatementArray(
  val: string | string[] | undefined,
): string[] {
  if (val === undefined) return [];
  return typeof val === "string" ? [val] : val;
}

interface RawTableNameProvider {
  getRawTableNames: () => Promise<unknown>;
}

function isRawTableNameProvider(val: unknown): val is RawTableNameProvider {
  return isRecord(val) && typeof val["getRawTableNames"] === "function";
}

async function loadExistingTableNames(adapter: SqliteAdapter): Promise<string[]> {
  const sm: unknown =
    "schemaManager" in adapter
      ? (Reflect.get(adapter, "schemaManager") as unknown)
      : undefined;
  if (isRawTableNameProvider(sm)) {
    const rawNames = await sm.getRawTableNames();
    if (Array.isArray(rawNames)) {
      return rawNames.filter((item): item is string => typeof item === "string");
    }
  }
  const tablesResult = await adapter.executeReadQuery(
    `SELECT name FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' ORDER BY name`,
  );
  return (tablesResult.rows ?? []).map((r) => rowString(r, "name"));
}

function addDependentEdge(
  dependentMap: Map<string, Set<string>>,
  dependentTable: string,
  referencedTable: string,
): void {
  const refLower = referencedTable.toLowerCase();
  if (dependentTable.toLowerCase() === refLower) return;
  let set = dependentMap.get(refLower);
  if (!set) {
    set = new Set();
    dependentMap.set(refLower, set);
  }
  set.add(dependentTable);
}

async function loadDependentTableMap(
  adapter: SqliteAdapter,
  tableNames: string[],
): Promise<Map<string, Set<string>>> {
  // Pre-compute FK dependencies to avoid N+1 queries (explicitly targeting main schema
  // so TEMP tables with matching names cannot shadow foreign key lists)
  const dependentMap = new Map<string, Set<string>>();
  try {
    const fkResult = await adapter.executeReadQuery(
      `WITH user_tables AS (
         SELECT name FROM main.sqlite_master 
         WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
       )
       SELECT t.name as dependent_table, f."table" as referenced_table
       FROM user_tables t
       JOIN pragma_foreign_key_list(t.name, 'main') f`,
    );
    for (const row of fkResult.rows ?? []) {
      addDependentEdge(
        dependentMap,
        rowString(row, "dependent_table"),
        rowString(row, "referenced_table"),
      );
    }
    return dependentMap;
  } catch {
    // Fallback for backends that do not support pragma_foreign_key_list table-valued function
    await Promise.all(
      tableNames.map(async (t) => {
        try {
          const fkRes = await adapter.executeReadQuery(
            `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(t)})`,
          );
          for (const row of fkRes.rows ?? []) {
            addDependentEdge(dependentMap, t, rowString(row, "table"));
          }
        } catch {
          // ignore individual table errors
        }
      }),
    );
    return dependentMap;
  }
}

function analyzeMigrationStatements(
  statementsToAnalyze: string[],
  batchState: RiskBatchState,
): { risks: Risk[]; totalStatements: number; highestRisk: RiskLevel } {
  const risks: Risk[] = [];
  const riskOrder: Record<RiskLevel, number> = {
    low: 0,
    medium: 1,
    high: 2,
    critical: 3,
  };
  let highestRisk: RiskLevel = "low";
  let totalStatements = 0;

  for (let i = 0; i < statementsToAnalyze.length; i++) {
    const rawStmt = statementsToAnalyze[i];
    if (rawStmt === undefined || rawStmt.length === 0) continue;

    const cleanedStmt = rawStmt
      .replace(/^(?:\s*(?:--[^\n]*(?:\r?\n|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/))*\s*/g, "")
      .trim();
    if (cleanedStmt.length === 0) continue;

    const parts = splitSqlStatements(cleanedStmt);
    totalStatements += parts.length;

    for (const stmtPart of parts) {
      const cleanedPart = stmtPart
        .replace(/^(?:\s*(?:--[^\n]*(?:\r?\n|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/))*\s*/g, "")
        .trim();
      if (cleanedPart.length === 0) {
        totalStatements--;
        continue;
      }

      const addRisk = (
        riskLevel: RiskLevel,
        category: string,
        description: string,
        mitigation?: string,
      ): void => {
        risks.push({
          statement: truncateStatementSurrogateSafe(cleanedPart, 100),
          statementIndex: i,
          riskLevel,
          category,
          description,
          ...(mitigation !== undefined ? { mitigation } : {}),
        });
        if (riskOrder[riskLevel] > riskOrder[highestRisk]) {
          highestRisk = riskLevel;
        }
      };

      evaluateStatementPartRisks(cleanedPart, batchState, addRisk);
    }
  }

  return { risks, totalStatements, highestRisk };
}

async function handleMigrationRisks(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    // [INVARIANT] Gate Code Mode alias/container/JSON-array coercions behind
    // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
    const isCodeMode = context.isCodeMode === true;
    const rawParams = params === undefined ? {} : params;
    const input = isCodeMode
      ? MigrationRisksCodeModeValidationSchema.parse(
          isMappableIntrospectionContainer(rawParams)
            ? mapStrictAliases(rawParams, {
                query: "sql",
                queries: "statements",
                ddl: "statements",
              })
            : rawParams,
        )
      : MigrationRisksValidationSchema.parse(params);

    const statementsFromPrimary = normalizeToStatementArray(input.statements);
    const statementsFromSingle = normalizeToStatementArray(input.statement);
    const statementsFromSql = normalizeToStatementArray(input.sql);
    const statementsToAnalyze =
      statementsFromPrimary.length > 0
        ? statementsFromPrimary
        : statementsFromSingle.length > 0
          ? statementsFromSingle
          : statementsFromSql;

    const tableNames = await loadExistingTableNames(adapter);
    const dependentMap = await loadDependentTableMap(adapter, tableNames);
    const batchState: RiskBatchState = {
      existingTables: new Set(tableNames.map((name) => name.toLowerCase())),
      createdInBatch: new Set<string>(),
      tempCreatedInBatch: new Set<string>(),
      dependentMap,
    };

    const { risks, totalStatements, highestRisk } = analyzeMigrationStatements(
      statementsToAnalyze,
      batchState,
    );

    return {
      success: true,
      risks,
      summary: {
        totalStatements,
        totalRisks: risks.length,
        highestRisk,
      },
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

// =============================================================================
// Tool Creator
// =============================================================================

export function createMigrationRisksTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_risks",
    description:
      "Analyze DDL statements for SQLite-specific migration risks. Detects ALTER TABLE limitations, large table operations, column type changes, destructive operations, and FTS5 rebuild requirements.",
    group: "introspection",
    inputSchema: MigrationRisksSchema,
    outputSchema: MigrationRisksOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Migration Risks"),
    handler: (params: unknown, context: RequestContext) =>
      handleMigrationRisks(adapter, params, context),
  };
}
